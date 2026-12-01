#!/usr/bin/env bash
# Lints the app shell (src-tauri) for Windows and macOS from Linux, where the app itself can't be
# built (no WebKitGTK). `cargo clippy` never links, so stand-in tools that only create their output
# files replace the Windows resource compiler (llvm-rc) and the macOS C compiler and archiver.
#
#   scripts/check-targets.sh            # both targets
#   scripts/check-targets.sh windows    # one of: windows, macos
#
# Extra cargo arguments can go in CHECK_ARGS, e.g. CHECK_ARGS="-j2".
set -euo pipefail

cd "$(dirname "$0")/.."
# A fixed place, so the compiler paths cargo sees stay the same and reruns are incremental.
stubs="$PWD/target/target-stubs"
# Only llvm-rc goes on PATH: host tools (the linker for proc macros) must stay the real ones.
mkdir -p "$stubs/path"

# llvm-rc: write an empty resource file wherever /fo points.
cat > "$stubs/path/llvm-rc" <<'STUB'
#!/usr/bin/env bash
prev=""
for a in "$@"; do
  case "$prev" in /fo | -fo | /FO | -FO) : > "$a" ;; esac
  case "$a" in /fo?* | -fo?*) : > "${a:3}" ;; esac
  prev="$a"
done
STUB
# cc: write an empty object wherever -o points.
cat > "$stubs/cc" <<'STUB'
#!/usr/bin/env bash
prev=""
for a in "$@"; do
  [ "$prev" = "-o" ] && : > "$a"
  prev="$a"
done
STUB
# ar: create the archive file (`ar crs x.a`, or `lib.exe`-style `-out:x.lib` for Windows).
cat > "$stubs/ar" <<'STUB'
#!/usr/bin/env bash
for a in "$@"; do
  case "$a" in
    -out:* | /out:* | -OUT:* | /OUT:*) : > "${a#*:}" ;;
    *.a | *.lib) [ -e "$a" ] || : > "$a" ;;
  esac
done
STUB
chmod +x "$stubs"/cc "$stubs"/ar "$stubs"/path/llvm-rc

targets=("$@")
[ ${#targets[@]} -eq 0 ] && targets=(windows macos)

for name in "${targets[@]}"; do
  case "$name" in
    windows) triple=x86_64-pc-windows-msvc ;;
    macos) triple=aarch64-apple-darwin ;;
    *) echo "unknown target: $name (use windows or macos)" >&2; exit 2 ;;
  esac
  if command -v rustup > /dev/null && ! rustup target list --installed | grep -qx "$triple"; then
    rustup target add "$triple"
  fi
  echo "==> clippy blink-app for $name ($triple)"
  env_name="${triple//-/_}"
  # shellcheck disable=SC2086 # CHECK_ARGS is a list of words
  env PATH="$stubs/path:$PATH" "CC_${env_name}=$stubs/cc" "AR_${env_name}=$stubs/ar" \
    cargo clippy -p blink-app --target "$triple" ${CHECK_ARGS:-} -- -D warnings
done
