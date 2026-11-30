# Blink: notes for coding agents

A cross-platform (Windows, macOS) desktop app that reminds people to blink and rest their eyes. Tauri 2 shell,
Rust core, TypeScript frontend. Read `README.md` for the architecture.

## Layout

- `crates/core`: `blink-core`, the scheduler state machine, settings and stats. No UI or OS code; time is passed in.
- `src-tauri`: the app shell. Tray, windows (`surfaces.rs`), tick loop (`engine.rs`), OS adapters (`platform/`).
- `ui`: Vite multi-page frontend. `settings` is React; `nudge`, `break` and `toast` are framework-free TypeScript.
  Visual effects live in `ui/src/effects` as framework-agnostic WebGL2 modules.
- `schema`: JSON Schemas generated from the core types.

## Commands

```bash
cargo test -p blink-core                                  # core tests (fast, run these for core changes)
cargo run -p blink-core --example simulate                # print a simulated work session
cargo run -p blink-core --example gen_schema              # regenerate schema/ after changing core types
npm ci && npm run build                                   # type-check and build the frontend
npm run tauri dev                                         # run the app (needs Windows/macOS, or WebKitGTK dev libs on Linux)
cargo fmt --all && cargo clippy -p blink-core --all-targets
```

## Rules

- Keep `blink-core` free of Tauri and OS code. Every behaviour change there gets a test in `crates/core/tests`.
- The frontend types in `ui/src/lib/api.ts` mirror the Rust types by hand. Change both, then regenerate `schema/`.
- Overlay animations derive progress from shared timestamps (`startedAt`, `endsAt`) so windows on different
  monitors stay in sync. Stop every animation loop when a window is hidden.
- This Linux machine has no WebKitGTK headers, so the app itself can't be built here. Windows and macOS builds run
  in CI (`.github/workflows/ci.yml`). Use `cargo check --target x86_64-pc-windows-msvc` or
  `--target aarch64-apple-darwin` to type-check the shell locally; those builds need stub `llvm-rc`/`cc`/`ar`
  tools on `PATH` (they never link), see README "Type-checking on Linux".
