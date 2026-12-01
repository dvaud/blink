#!/usr/bin/env bash
# Runs the real app on Linux in a podman container: builds it with the frontend embedded, plays a
# short session (settings window, a blink nudge, a warning and a break, the pause shortcut) on a
# virtual display, and checks the log for the expected events and for errors.
#
#   scripts/linux-smoke.sh              # CARGO_JOBS=2 by default; set CARGO_JOBS= for no limit
#
# Results go to target/linux-smoke/: a screenshot and window list per step, Blink.log, stdout.
# Linux has no idle/fullscreen/call detection, but windows, pages, commands and events are the
# same code as on Windows and macOS. Transparent windows show black (Xvfb has no compositor).
# Needs podman and Node; uses the host's Rust toolchain (mounted), so the host must be Linux.
set -euo pipefail
cd "$(dirname "$0")/.."

image=localhost/blink-linux-smoke
out="$PWD/target/linux-smoke"
mkdir -p "$out"

if ! podman image exists "$image"; then
  echo "==> building the container image (once)"
  podman build -t "$image" scripts/linux-smoke
fi

echo "==> building the frontend"
npm run build > "$out/frontend.log" 2>&1 || { tail -20 "$out/frontend.log"; exit 1; }

status=0
podman run --rm --userns=keep-id \
  -v "$PWD:/work" \
  -v "${CARGO_HOME:-$HOME/.cargo}:/cargo" \
  -v "${RUSTUP_HOME:-$HOME/.rustup}:/rustup:ro" \
  -v "$out:/out" \
  -e CARGO_HOME=/cargo -e RUSTUP_HOME=/rustup -e CARGO_JOBS="${CARGO_JOBS-2}" \
  -e PATH=/cargo/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin \
  "$image" bash /work/scripts/linux-smoke/session.sh || status=$?
echo "Results in $out"
exit "$status"
