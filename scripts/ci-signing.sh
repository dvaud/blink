#!/usr/bin/env bash
# Sets up signing for `tauri build` in GitHub Actions from whichever secrets the step passes in
# its environment, and leaves the rest of the job ready to build:
#
#   macOS    APPLE_CERTIFICATE (base64 .p12), APPLE_CERTIFICATE_PASSWORD, APPLE_SIGNING_IDENTITY
#            sign with a Developer ID; with APPLE_ID, APPLE_PASSWORD (app-specific password) and
#            APPLE_TEAM_ID the app is notarized too. Without them the app is signed ad hoc.
#   Windows  AZURE_CLIENT_ID, AZURE_CLIENT_SECRET, AZURE_TENANT_ID and AZURE_SIGNING_ENDPOINT,
#            AZURE_SIGNING_ACCOUNT, AZURE_SIGNING_PROFILE sign with Azure Trusted Signing.
#            Without them the installers are unsigned.
#   Updates  TAURI_SIGNING_PRIVATE_KEY (+ _PASSWORD) signs the update packages. With
#            UPDATER=required (release builds) a missing key fails the job; otherwise no update
#            packages are built without it.
#
# Exports the variables Tauri reads to later steps (through $GITHUB_ENV), only when they have a
# value: Tauri treats an empty APPLE_CERTIFICATE as a certificate to import. Extra `tauri build`
# arguments end up in TAURI_BUILD_ARGS. Usage, in a workflow step:
#
#   - run: scripts/ci-signing.sh
#     shell: bash
#     env: { APPLE_CERTIFICATE: "${{ secrets.APPLE_CERTIFICATE }}", ... }
set -euo pipefail
cd "$(dirname "$0")/.."

: "${GITHUB_ENV:?run this in GitHub Actions}"
os="${RUNNER_OS:-$(uname)}"
args=()

# Passes a variable to later steps, if it is set and not empty.
pass() {
  local name value delimiter
  for name in "$@"; do
    value="${!name:-}"
    [ -n "$value" ] || continue
    delimiter="EOF_$RANDOM$RANDOM"
    printf '%s<<%s\n%s\n%s\n' "$name" "$delimiter" "$value" "$delimiter" >> "$GITHUB_ENV"
  done
}

# Whether every named variable has a value.
all_set() {
  local name
  for name in "$@"; do [ -n "${!name:-}" ] || return 1; done
}

case "$os" in
  macOS | Darwin)
    if all_set APPLE_CERTIFICATE APPLE_CERTIFICATE_PASSWORD APPLE_SIGNING_IDENTITY; then
      pass APPLE_CERTIFICATE APPLE_CERTIFICATE_PASSWORD APPLE_SIGNING_IDENTITY
      echo "macOS: signing as $APPLE_SIGNING_IDENTITY"
      if all_set APPLE_ID APPLE_PASSWORD APPLE_TEAM_ID; then
        pass APPLE_ID APPLE_PASSWORD APPLE_TEAM_ID
        echo "macOS: notarizing"
      else
        echo "::warning::macOS: signed but not notarized (APPLE_ID, APPLE_PASSWORD, APPLE_TEAM_ID missing); Gatekeeper will still warn"
      fi
    else
      echo "::warning::macOS: no Developer ID certificate in the secrets; the app is signed ad hoc"
    fi
    ;;
  Windows | MINGW* | MSYS*)
    if all_set AZURE_CLIENT_ID AZURE_CLIENT_SECRET AZURE_TENANT_ID \
      AZURE_SIGNING_ENDPOINT AZURE_SIGNING_ACCOUNT AZURE_SIGNING_PROFILE; then
      pass AZURE_CLIENT_ID AZURE_CLIENT_SECRET AZURE_TENANT_ID
      cargo install trusted-signing-cli --locked --quiet
      # Tauri runs this for every file it signs, with the file in place of %1.
      node -e '
        const [endpoint, account, profile] = process.argv.slice(1);
        const signCommand = { cmd: "trusted-signing-cli",
          args: ["-e", endpoint, "-a", account, "-c", profile, "-d", "Blink", "%1"] };
        require("fs").writeFileSync("src-tauri/tauri.signing.conf.json",
          JSON.stringify({ bundle: { windows: { signCommand } } }, null, 2));
      ' "$AZURE_SIGNING_ENDPOINT" "$AZURE_SIGNING_ACCOUNT" "$AZURE_SIGNING_PROFILE"
      args+=(--config src-tauri/tauri.signing.conf.json)
      echo "Windows: signing with Azure Trusted Signing ($AZURE_SIGNING_ACCOUNT/$AZURE_SIGNING_PROFILE)"
    else
      echo "::warning::Windows: no Azure Trusted Signing secrets; the installers are unsigned"
    fi
    ;;
  *)
    echo "nothing to sign on $os"
    ;;
esac

if all_set TAURI_SIGNING_PRIVATE_KEY; then
  pass TAURI_SIGNING_PRIVATE_KEY TAURI_SIGNING_PRIVATE_KEY_PASSWORD
  args+=(--config src-tauri/tauri.release.conf.json)
  echo "update packages: signed"
elif [ "${UPDATER:-}" = required ]; then
  echo "::error::TAURI_SIGNING_PRIVATE_KEY is not set: releases need signed update packages"
  exit 1
fi

# `:-`: bash 3.2 (macOS runners) calls an empty array unbound under `set -u`.
echo "TAURI_BUILD_ARGS=${args[*]:-}" >> "$GITHUB_ENV"
