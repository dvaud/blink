#!/usr/bin/env node
// Writes THIRD-PARTY-LICENSES.txt: the licences of everything that ends up inside the app, which ships
// next to it (`bundle.resources` in src-tauri/tauri.conf.json). Rust crates come from `cargo metadata`
// for the targets that are released (without build scripts, procedural macros and dev-dependencies, which
// aren't in the app), npm packages from package-lock.json.
//
//   node scripts/third-party-licenses.mjs            # after a dependency was added or removed (npm ci first)
//   node scripts/third-party-licenses.mjs --check    # fails while the file is stale (CI)
//
// Versions are left out, so an ordinary update of a dependency doesn't make the file stale.

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const out = join(root, "THIRD-PARTY-LICENSES.txt");
const TARGETS = ["x86_64-pc-windows-msvc", "aarch64-apple-darwin", "x86_64-apple-darwin"];

const mit = (holder) => `Copyright (c) ${holder}

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.`;

// LICENSE.txt of the NuGet package Microsoft.Web.WebView2; webview2-com-sys carries its loader without it.
const WEBVIEW2 = `Copyright (C) Microsoft Corporation. All rights reserved.

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are
met:

   * Redistributions of source code must retain the above copyright
notice, this list of conditions and the following disclaimer.
   * Redistributions in binary form must reproduce the above
copyright notice, this list of conditions and the following disclaimer
in the documentation and/or other materials provided with the
distribution.
   * The name of Microsoft Corporation, or the names of its contributors
may not be used to endorse or promote products derived from this
software without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS
"AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT
LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR
A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT
OWNER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL,
SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT
LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE,
DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY
THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT
(INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.`;

/** The licence texts in a package's folder (and in its LICENSES folder, if it has one). */
function texts(dir) {
  const found = [];
  for (const name of readdirSync(dir).sort()) {
    if (!/^(licen[cs]es?|copying|unlicense|notice|copyright)([-_. ].*)?$/i.test(name) || /\.(rs|js|json|toml)$/i.test(name)) continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      for (const inner of readdirSync(path).sort()) {
        if (statSync(join(path, inner)).isFile()) found.push(read(join(path, inner)));
      }
    } else found.push(read(path));
  }
  return found.filter(Boolean);
}
const read = (path) =>
  readFileSync(path, "utf8").replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n").replace(/[ \t]+$/gm, "").trim();

const isMit = (text) => /Permission is hereby granted, free of charge/i.test(text);

/** The texts that apply: of a choice of licences the MIT one, where there is one; otherwise all. */
function chosen(licence, all) {
  const choice = /\bOR\b|\//.test(licence) && !/\bAND\b/.test(licence);
  const mits = all.filter(isMit);
  return choice && mits.length ? mits : all;
}

/** Every crate in the app: name → package. */
function crates() {
  const shipped = new Map();
  for (const target of TARGETS) {
    const args = ["metadata", "--locked", "--format-version", "1", "--filter-platform", target];
    const meta = JSON.parse(execFileSync("cargo", args, { cwd: root, maxBuffer: 1 << 28, stdio: ["ignore", "pipe", "inherit"] }));
    const packages = new Map(meta.packages.map((p) => [p.id, p]));
    const nodes = new Map(meta.resolve.nodes.map((n) => [n.id, n]));
    const seen = new Set();
    const queue = meta.packages.filter((p) => p.name === "blink-app").map((p) => p.id);
    while (queue.length) {
      const id = queue.pop();
      const pkg = packages.get(id);
      if (seen.has(id) || pkg.targets.some((t) => t.kind.includes("proc-macro"))) continue;
      seen.add(id);
      if (pkg.source) shipped.set(id, pkg);
      for (const dep of nodes.get(id).deps) if (dep.dep_kinds.some((k) => k.kind === null)) queue.push(dep.pkg);
    }
  }
  return [...shipped.values()];
}

const entries = [];
const add = (name, licence, url, text) => entries.push({ name, licence, url, text });

const shipped = crates().map((p) => ({ ...p, texts: chosen(p.license ?? "", texts(dirname(p.manifest_path))) }));
const missing = [];
for (const p of shipped) {
  let own = p.texts;
  // Some packages leave the file out. Then: the one of a package from the same repository, the text of the
  // MPL (the same for everyone), or the MIT licence with the authors the package names.
  if (!own.length) own = shipped.find((o) => o.texts.length && o.repository && o.repository === p.repository && o.license === p.license)?.texts ?? [];
  if (!own.length && p.license === "MPL-2.0") own = shipped.find((o) => o.texts.length && o.license === "MPL-2.0")?.texts ?? [];
  if (!own.length && /\bMIT\b/.test(p.license ?? "") && !/\bAND\b/.test(p.license)) {
    const project = p.repository?.replace(/\.git$|\/$/, "").split("/").pop() ?? p.name;
    own = [mit(p.authors.map((a) => a.replace(/\s*<.*>/, "")).join(", ") || `the ${project} authors`)];
  }
  if (!own.length) missing.push(`${p.name} (${p.license})`);
  for (const text of own) add(p.name, p.license, p.repository, text);
}

const lock = JSON.parse(readFileSync(join(root, "package-lock.json"), "utf8"));
for (const [path, info] of Object.entries(lock.packages)) {
  if (!path || info.dev || info.optional || info.peer) continue;
  const dir = join(root, path);
  const name = path.replace(/^.*node_modules\//, "");
  const { license } = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  const own = chosen(license ?? "", texts(dir));
  if (!own.length) missing.push(`${name} (${license})`);
  for (const text of own) add(name, license, `https://www.npmjs.com/package/${name}`, text);
}
add("Rust standard library", "MIT OR Apache-2.0", "https://github.com/rust-lang/rust", mit("The Rust Project Contributors"));
add("Microsoft WebView2 loader (Windows)", "BSD-3-Clause", "https://www.nuget.org/packages/Microsoft.Web.WebView2", WEBVIEW2);

if (missing.length) {
  console.error(`No licence text found for: ${missing.join(", ")}`);
  process.exit(1);
}

// Packages with the same text share one section.
const sections = new Map();
for (const e of entries) {
  const key = e.text.replace(/\s+/g, " ");
  const section = sections.get(key) ?? { text: e.text, users: new Map() };
  section.users.set(e.name, `${e.name} (${e.licence})${e.url ? ` ${e.url.replace(/\.git$/, "")}` : ""}`);
  // The same words can be laid out differently: keep one, whichever order the packages come in.
  if (e.text < section.text) section.text = e.text;
  sections.set(key, section);
}
const byName = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const ordered = [...sections.values()]
  .map((s) => ({ text: s.text, users: [...s.users.values()].sort(byName) }))
  .sort((a, b) => byName(a.users[0], b.users[0]) || byName(a.text, b.text));

const rule = "=".repeat(80);
const file = `Blink includes the third-party software listed here, each under its own licence.
Where a licence asks for the source code to be available, it is at the address given.
Written by scripts/third-party-licenses.mjs.

${ordered.map((s) => `${rule}\n${s.users.join("\n")}\n${"-".repeat(80)}\n\n${s.text}\n`).join("\n")}`;

const names = new Set(entries.map((e) => e.name)).size;
if (process.argv.includes("--check")) {
  if (!existsSync(out) || readFileSync(out, "utf8").replaceAll("\r\n", "\n") !== file) {
    console.error("THIRD-PARTY-LICENSES.txt is stale: run node scripts/third-party-licenses.mjs");
    process.exit(1);
  }
  console.log(`THIRD-PARTY-LICENSES.txt is up to date (${names} packages)`);
} else {
  writeFileSync(out, file);
  console.log(`${names} packages, ${ordered.length} licence texts, ${Math.round(file.length / 1024)} KB`);
}
