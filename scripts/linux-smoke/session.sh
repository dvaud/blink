#!/usr/bin/env bash
# Runs inside the container (see scripts/linux-smoke.sh): builds Blink with the frontend embedded,
# runs one short session under Xvfb, restarts it once, and checks the log. SMOKE_STYLE is the
# reminder style to run it with: full (the default) or minimal.
set -uo pipefail
out=/out
style="${SMOKE_STYLE:-full}"
rm -rf "${out:?}"/* && mkdir -p "$out/home"

echo "==> building blink-app (debug, frontend embedded)"
export CARGO_TARGET_DIR=/work/target/linux-smoke-build CARGO_PROFILE_DEV_DEBUG=0
(cd /work && cargo build ${CARGO_JOBS:+-j "$CARGO_JOBS"} -p blink-app --features tauri/custom-protocol) \
  > "$out/build.log" 2>&1 || { tail -30 "$out/build.log"; exit 1; }
app="$CARGO_TARGET_DIR/debug/blink"

export HOME="$out/home" XDG_CONFIG_HOME="$out/home/.config" XDG_DATA_HOME="$out/home/.local/share"
export WEBKIT_DISABLE_DMABUF_RENDERER=1 LIBGL_ALWAYS_SOFTWARE=1 NO_AT_BRIDGE=1 RUST_BACKTRACE=1
config="$XDG_CONFIG_HOME/com.blinkreminder.desktop"
data="$XDG_DATA_HOME/com.blinkreminder.desktop"
mkdir -p "$config" "$data"
# Short intervals: a nudge at 30 s, a warning at 90 s, a 6 s break after it. The minimal style
# has no warning: its break starts at 90 s.
cat > "$config/settings.json" <<JSON
{ "blink": {"enabled": true, "intervalSecs": 30, "durationSecs": 3},
  "shortBreak": {"enabled": true, "intervalSecs": 90, "durationSecs": 6},
  "longBreak": {"enabled": false, "intervalSecs": 3600, "durationSecs": 300},
  "preBreakWarningSecs": 5,
  "style": "$style" }
JSON

# Six earlier days of stats, so the settings window's history chart has something to show.
{
  printf '{"days":{'
  for ago in 6 5 4 3 2 1; do
    printf '"%s":{"blinkNudges":%d,"breaksCompleted":%d,"breaksSkipped":%d,"breaksSnoozed":1,"activeMs":%d},' \
      "$(date -d "-$ago day" +%F)" $((ago * 9)) $((ago * 3)) $((ago % 3)) $((ago * 4100000))
  done
  printf '"%s":{}}}' "$(date +%F)"
} > "$data/stats.json"

Xvfb :99 -screen 0 1600x1000x24 > "$out/xvfb.log" 2>&1 &
export DISPLAY=:99
sleep 1
eval "$(dbus-launch --sh-syntax)"

echo "==> running a 113 s session"
"$app" > "$out/stdout.log" 2>&1 &
pid=$!
start=$(date +%s)
at() { while [ $(($(date +%s) - start)) -lt "$1" ]; do sleep 0.2; done; }
snap() {
  import -window root "$out/$1.png" 2> /dev/null
  xwininfo -root -tree > "$out/$1.windows.txt"
}
# A second launch must hand over to the running instance and open its settings window.
at 4 && "$app" > "$out/second-launch.log" 2>&1
second=$?
at 8 && snap 1-settings
at 32 && snap 2-nudge
if [ "$style" = minimal ]; then
  at 93 && snap 3-break
  at 99 && snap 4-after-break
else
  at 93 && snap 3-warning
  at 99 && snap 4-break
  at 108 && snap 5-after-break
fi
# The default global shortcut for pause/resume (CmdOrCtrl is Ctrl on Linux), twice.
at 109 && xdotool key ctrl+alt+shift+p
at 111 && xdotool key ctrl+alt+shift+p
at 113
kill "$pid" 2> /dev/null
wait "$pid" 2> /dev/null
cp "$data/state.json" "$out/" 2> /dev/null

# A restart continues from the timers the first run saved (every minute).
echo "==> restarting"
"$app" > "$out/stdout-restart.log" 2>&1 &
pid=$!
sleep 6
kill "$pid" 2> /dev/null
wait "$pid" 2> /dev/null
kill %1 2> /dev/null
cp "$data/logs/Blink.log" "$out/" 2> /dev/null

echo "==> checking"
log="$out/Blink.log"
failed=0
expect() {
  local name="$1"
  shift
  if "$@"; then echo "ok    $name"; else echo "FAIL  $name"; failed=1; fi
}
# shellcheck disable=SC2329 # called through expect
not() { ! "$@"; }
expect "second launch exits cleanly" test "$second" -eq 0
expect "no panic" not grep -q "panicked" "$out/stdout.log" "$out/stdout-restart.log"
expect "no errors logged (Rust or pages)" not grep -q "\]\[ERROR\]" "$log"
expect "blink nudge" grep -q "event: BlinkNudge" "$log"
if [ "$style" = minimal ]; then
  expect "the nudge is minimal" grep -q "event: BlinkNudge {.*minimal: true" "$log"
  expect "the light overlay played it" grep -q "minimal nudge played" "$log"
  expect "no warning" not grep -q "event: WarningStarted" "$log"
  expect "the break is minimal" grep -q "event: BreakStarted { kind: Short.*minimal: true" "$log"
else
  expect "the nudge is full" grep -q "event: BlinkNudge {.*minimal: false" "$log"
  expect "warning, then break" grep -q "event: WarningEnded { kind: Short, outcome: Started }" "$log"
  expect "the break is full" grep -q "event: BreakStarted { kind: Short.*minimal: false" "$log"
fi
expect "break completed" grep -q "event: BreakEnded { kind: Short, outcome: Completed }" "$log"
expect "timers saved" grep -q '"savedAt"' "$out/state.json"
expect "global shortcuts registered" grep -q "4 global shortcuts registered, 0 unavailable" "$log"
expect "pause shortcut pauses" grep -q "event: Paused { until: None }" "$log"
expect "pressed again, it resumes" grep -q "event: Resumed" "$log"
expect "timers restored after the restart" grep -q "restored timers saved" "$log"
exit "$failed"
