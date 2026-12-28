#!/usr/bin/env bash
# Runs the real app on Linux in a podman container: builds it with the frontend embedded, plays a
# short session (settings window, a blink nudge, a warning and a break, the pause shortcut) on a
# virtual display, and checks the log for the expected events and for errors.
#
#   scripts/linux-smoke.sh              # CARGO_JOBS=2 by default; set CARGO_JOBS= for no limit
#   scripts/linux-smoke.sh minimal      # the same session with the minimal reminder style
#   scripts/linux-smoke.sh recover      # the minimal session with the pages' web processes killed
#                                       # half-way: the next reminder must be shown all the same
#   scripts/linux-smoke.sh first-run    # launches from no settings file: the first writes it
#                                       # and opens settings, the second opens nothing, a third
#                                       # finds its files damaged and keeps a copy of them, and
#                                       # a fourth is clicked through the welcome tour
#   scripts/linux-smoke.sh displays     # the full session on two displays with a fullscreen app
#                                       # on the second: the reminders play in full on the first
#                                       # and as their line on the second (both are stand-ins:
#                                       # the virtual display split in two, see platform/other.rs)
#   scripts/linux-smoke.sh long         # the full session with a long break in the eye break's
#                                       # place: its first seconds leave the screen to the user
#                                       # (shown open), then it takes it; and two that give way
#                                       # to a fullscreen app (a stand-in) instead
#
# Results go to target/linux-smoke/ (target/linux-smoke-minimal/, -recover/, -first-run/,
# -displays/, -long/): a screenshot and window list per step, Blink.log, stdout.
# Linux has no idle/fullscreen/call detection, but windows, pages, commands and events are the
# same code as on Windows and macOS. Transparent windows show black (Xvfb has no compositor).
# Needs podman and Node; uses the host's Rust toolchain (mounted), so the host must be Linux.
set -euo pipefail
cd "$(dirname "$0")/.."

style="${1:-full}"
case "$style" in
  full) out="$PWD/target/linux-smoke" ;;
  minimal) out="$PWD/target/linux-smoke-minimal" ;;
  recover) out="$PWD/target/linux-smoke-recover" ;;
  first-run) out="$PWD/target/linux-smoke-first-run" ;;
  displays) out="$PWD/target/linux-smoke-displays" ;;
  long) out="$PWD/target/linux-smoke-long" ;;
  *)
    echo "usage: scripts/linux-smoke.sh [minimal|recover|first-run|displays|long]" >&2
    exit 2
    ;;
esac
image=localhost/blink-linux-smoke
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
  -e CARGO_HOME=/cargo -e RUSTUP_HOME=/rustup -e CARGO_JOBS="${CARGO_JOBS-2}" -e SMOKE_STYLE="$style" \
  -e PATH=/cargo/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin \
  "$image" bash /work/scripts/linux-smoke/session.sh || status=$?
echo "Results in $out"
exit "$status"
