#!/usr/bin/env bash
# Runs inside the container (see scripts/linux-smoke.sh): builds Blink with the frontend embedded,
# runs one short session under Xvfb, restarts it once, and checks the log. SMOKE_STYLE is the
# reminder style to run it with: full (the default) or minimal. "recover" is the minimal session
# with the pages' web processes killed after the nudge: the break must be drawn all the same.
# "first-run" starts without a settings file instead: the first launch writes it and opens the
# settings window (the welcome), the second launch does neither, a third finds its files damaged, and
# a fourth, a first run again, is clicked through the welcome tour to "Start Blink".
# "displays" is the full session on a screen twice as wide that counts as two displays, with a
# fullscreen app on the right one (BLINK_TEST_DISPLAYS, BLINK_TEST_FULLSCREEN: stand-ins in
# platform/other.rs): the reminders must play in full on the left and as their line on the right.
# "long" is the full session with a 12 s long break in the eye break's place: for its first 5 s
# its screen is shown open (click-through, the keyboard left where it was), then it takes it. After it,
# two breaks that must give way to a fullscreen app instead (BLINK_TEST_FULLSCREEN_FRONT).
set -uo pipefail
out=/out
mode="${SMOKE_STYLE:-full}"
style="$mode"
[ "$mode" = recover ] && style=minimal
[ "$mode" = displays ] && style=full
[ "$mode" = long ] && style=full
# The break the session plays, as the log names it.
kind=Short
[ "$mode" = long ] && kind=Long
screen=1600x1000
if [ "$mode" = displays ]; then
  screen=3200x1000
  export BLINK_TEST_DISPLAYS=2 BLINK_TEST_FULLSCREEN=1600,0,1600,1000
fi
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

if [ "$mode" = first-run ]; then
  Xvfb :99 -screen 0 1600x1000x24 > "$out/xvfb.log" 2>&1 &
  export DISPLAY=:99
  sleep 1
  eval "$(dbus-launch --sh-syntax)"
  launch() {
    "$app" > "$out/stdout-$1.log" 2>&1 &
    local pid=$!
    sleep 8
    import -window root "$out/$1.png" 2> /dev/null
    xwininfo -root -tree > "$out/$1.windows.txt"
    kill "$pid" 2> /dev/null
    wait "$pid" 2> /dev/null
  }
  echo "==> first launch, no settings file"
  launch 1-first-launch
  cp "$config/settings.json" "$out/" 2> /dev/null
  echo "==> second launch"
  launch 2-second-launch
  # Damaged files: settings that aren't even text, stats cut off half-way.
  printf '{"style": "minimal\377' > "$config/settings.json"
  printf '{"days":{"2026-01-01":{"blink' > "$data/stats.json"
  cp "$config/settings.json" "$out/damaged-settings.json"
  cp "$data/stats.json" "$out/damaged-stats.json"
  echo "==> third launch, damaged settings and stats"
  launch 3-damaged-files
  # A first run again, gone through with the pointer to its end: "See how it works", then the button
  # at the bottom right, which is the way on from every page and "Start Blink" on the last. Clicks
  # during a page turn do nothing, so it is clicked until the window has gone.
  echo "==> fourth launch, through the welcome tour"
  rm -f "$config/settings.json"
  # shellcheck disable=SC2329 # also called through expect
  tour_window() { xwininfo -root -tree | grep -E '"Blink": \("blink" "Blink"\) +880x660'; }
  "$app" > "$out/stdout-4-tour.log" 2>&1 &
  pid=$!
  sleep 8
  read -r x y < <(tour_window | sed -nE 's/.* \+([0-9]+)\+([0-9]+)$/\1 \2/p' | head -1)
  click() { xdotool mousemove "$((x + $1))" "$((y + $2))" click 1; }
  tour_window > "$out/4-tour-open.windows.txt"
  click 440 372
  for _ in $(seq 15); do
    sleep 2
    tour_window > /dev/null || break
    click 800 625
  done
  import -window root "$out/4-tour-done.png" 2> /dev/null
  xwininfo -root -tree > "$out/4-tour-done.windows.txt"
  sleep 1
  kill "$pid" 2> /dev/null
  wait "$pid" 2> /dev/null
  kill %1 2> /dev/null
  cp "$data/logs/Blink.log" "$out/" 2> /dev/null
  echo "==> checking"
  failed=0
  expect() {
    local name="$1"
    shift
    if "$@"; then echo "ok    $name"; else echo "FAIL  $name"; failed=1; fi
  }
  # shellcheck disable=SC2329 # called through expect
  not() { ! "$@"; }
  # The checks below that something is absent mean nothing without the files they look in.
  for log in Blink stdout-1-first-launch stdout-2-second-launch stdout-3-damaged-files stdout-4-tour; do
    expect "$log.log is there" test -s "$out/$log.log"
  done
  expect "no panic" not grep -q "panicked" "$out"/stdout-*.log
  expect "no errors logged" not grep -q "\]\[ERROR\]" "$out/Blink.log"
  expect "the first launch writes the settings" grep -q '"shortBreak"' "$out/settings.json"
  # The settings window is titled "Blink" while the welcome tour fills it, as on a first run, and
  # "Blink Settings" otherwise. The light overlays are named "Blink" too, but have the display's size.
  settings_window='"Blink( Settings)?": \("blink" "Blink"\) +880x660'
  expect "the first launch opens settings" grep -Eq "$settings_window" "$out/1-first-launch.windows.txt"
  expect "with the welcome tour, which holds the reminders" grep -q "holding reminders, the welcome tour is open" "$out/Blink.log"
  expect "and the tour's first page is shown" grep -Eq "welcome tour (shown under the closed lids|fades in)" "$out/Blink.log"
  expect "the second launch doesn't" not grep -Eq "$settings_window" "$out/2-second-launch.windows.txt"
  expect "damaged settings are kept as a copy" cmp -s "$out/damaged-settings.json" "$config/settings.json.bak"
  expect "damaged stats are kept as a copy" cmp -s "$out/damaged-stats.json" "$data/stats.json.bak"
  expect "Blink starts all the same" test "$(grep -c "reminders: style" "$out/Blink.log")" -eq 4
  expect "and doesn't take it for a first run" not grep -Eq "$settings_window" "$out/3-damaged-files.windows.txt"
  expect "the tour opens" test -s "$out/4-tour-open.windows.txt"
  expect "Start Blink closes the window at the end of the tour" not grep -Eq "$settings_window" "$out/4-tour-done.windows.txt"
  expect "and Blink goes on, free to remind" test "$(grep -E "state: " "$out/stdout-4-tour.log" | tail -1 | grep -c "state: active")" -eq 1
  exit "$failed"
fi
# Short intervals: a nudge at 30 s, a warning at 90 s, a 6 s break after it. The minimal style
# has no warning: its break starts at 90 s. "long": a 12 s long break instead, from 95 s.
short='{"enabled": true, "intervalSecs": 90, "durationSecs": 6}'
long='{"enabled": false, "intervalSecs": 3600, "durationSecs": 300}'
if [ "$mode" = long ]; then
  short='{"enabled": false, "intervalSecs": 1200, "durationSecs": 20}'
  long='{"enabled": true, "intervalSecs": 90, "durationSecs": 12}'
fi
cat > "$config/settings.json" <<JSON
{ "blink": {"enabled": true, "intervalSecs": 30, "durationSecs": 3},
  "shortBreak": $short,
  "longBreak": $long,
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

Xvfb :99 -screen 0 "${screen}x24" > "$out/xvfb.log" 2>&1 &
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
# Two more pages of the settings window, by keyboard: the sidebar's first page takes the keyboard
# with Tab, Arrow Down steps to the reminders, End to "Advanced".
at 9 && xdotool key Tab key Down
at 10 && snap 1b-settings-reminders
xdotool key End
at 12 && snap 1c-settings-end
at 32 && snap 2-nudge
if [ "$mode" = recover ]; then
  # A dead web process takes the hidden light overlay with it. Kill it at 80 s (after the break's
  # overlay is built at 75 s, 15 s ahead of the 90 s break). Nothing reloads it on Linux, so the
  # break at 90 s finds it silent and must build a new one.
  at 80
  killed=0
  for proc in /proc/[0-9]*; do
    # The kernel keeps 15 characters of a process's name.
    if [ "$(cat "$proc/comm" 2> /dev/null)" = WebKitWebProces ]; then
      kill -KILL "${proc#/proc/}" && killed=$((killed + 1))
    fi
  done
  echo "web processes killed: $killed" | tee "$out/recover.txt"
fi
if [ "$mode" = recover ]; then
  # The break starts at 90 s; the silent overlay is given 4 s to answer before it is replaced.
  at 95 && snap 3-break
  at 99 && snap 4-after-break
elif [ "$style" = minimal ]; then
  at 93 && snap 3-break
  at 99 && snap 4-after-break
elif [ "$mode" = long ]; then
  at 93 && snap 3-warning
  # The break starts at 95 s. Open until 100 s: the aurora over the settings window, which still
  # has the keyboard. Then the count is in and the break has it.
  at 98 && snap 4-break-open
  xdotool getwindowfocus getwindowname > "$out/4-break-open.focus.txt" 2>&1
  at 105 && snap 5-break-taken
  xdotool getwindowfocus getwindowname > "$out/5-break-taken.focus.txt" 2>&1
  at 108 && snap 6-after-break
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

# A long break that finds a fullscreen app in front when it would take the screen (a stand-in, see
# platform/other.rs, that opens half a second before): with its own home and display, from timers that
# are nearly due. $1: "Reminders in fullscreen apps", $2: the display.
gives_way() {
  local dir="$out/gives-way-$1" front="$out/gives-way-$1/fullscreen-app" begun left
  mkdir -p "$dir/config/com.blinkreminder.desktop" "$dir/data/com.blinkreminder.desktop"
  cat > "$dir/config/com.blinkreminder.desktop/settings.json" <<JSON
{ "blink": {"enabled": false, "intervalSecs": 300, "durationSecs": 3}, "shortBreak": $short, "longBreak": $long,
  "preBreakWarningSecs": 5, "smartPause": {"fullscreen": "$1"} }
JSON
  printf '{"savedAt":%s,"blinkMs":0,"shortMs":0,"longMs":85000,"snoozes":0,"snoozedKind":null,"paused":false,"pausedUntil":null}' \
    "$(date +%s%3N)" > "$dir/data/com.blinkreminder.desktop/state.json"
  Xvfb ":$2" -screen 0 1600x1000x24 > "$dir/xvfb.log" 2>&1 &
  local xvfb=$!
  sleep 1
  DISPLAY=":$2" XDG_CONFIG_HOME="$dir/config" XDG_DATA_HOME="$dir/data" BLINK_TEST_FULLSCREEN_FRONT="$front" \
    dbus-run-session "$app" > "$dir/stdout.log" 2>&1 &
  local app_pid=$!
  for _ in $(seq 300); do
    begun="$(sed -nE 's/.*BreakStarted .*started_at: ([0-9]+).*/\1/p' "$dir/stdout.log" | head -1)"
    [ -n "$begun" ] && break
    sleep 0.1
  done
  left=$((${begun:-0} + 4500 - $(date +%s%3N)))
  [ "$left" -gt 0 ] && sleep "$(printf '%d.%03d' $((left / 1000)) $((left % 1000)))"
  touch "$front"
  sleep 6
  DISPLAY=":$2" import -window root "$dir/after.png" 2> /dev/null
  pkill -P "$app_pid" 2> /dev/null
  kill "$app_pid" "$xvfb" 2> /dev/null
  wait "$app_pid" "$xvfb" 2> /dev/null
}
if [ "$mode" = long ]; then
  echo "==> two long breaks that find a fullscreen app in front"
  gives_way never 97 &
  never=$!
  gives_way minimal 98 &
  wait "$never" "$!"
fi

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
# The checks below that something is absent mean nothing without the files they look in.
expect "the session and the restart logged" test -s "$log" -a -s "$out/stdout.log" -a -s "$out/stdout-restart.log"
expect "no panic" not grep -q "panicked" "$out/stdout.log" "$out/stdout-restart.log"
# shellcheck disable=SC2329 # called through expect
other_errors() { grep "\]\[ERROR\]" "$log" | grep -qv "a light overlay is not responding"; }
if [ "$mode" = recover ]; then
  expect "a web process was killed" not grep -q "killed: 0" "$out/recover.txt"
  expect "the silent overlay was noticed" grep -q "a light overlay is not responding; building new ones" "$log"
  expect "new overlays were built" test "$(grep -c "building nudge overlays" "$log")" -ge 3
  expect "no other errors logged" not other_errors
else
  expect "no errors logged (Rust or pages)" not grep -q "\]\[ERROR\]" "$log"
  expect "the overlays answered every check" not grep -q "did not answer" "$log"
fi
expect "the settings in use are logged" grep -q "reminders: style" "$log"
expect "the state is logged" grep -q "state: active" "$log"
expect "blink nudge" grep -q "event: BlinkNudge" "$log"
if [ "$style" = minimal ]; then
  expect "the nudge is minimal" grep -q "event: BlinkNudge {.*minimal: true" "$log"
  expect "the light overlay played it" grep -q "minimal nudge played" "$log"
  expect "no warning" not grep -q "event: WarningStarted" "$log"
  expect "the break is minimal" grep -q "event: BreakStarted { kind: Short.*minimal: true" "$log"
  expect "the light overlay played the break" grep -q "minimal eye break played" "$log"
else
  expect "the nudge is full" grep -q "event: BlinkNudge {.*minimal: false" "$log"
  expect "warning, then break" grep -q "event: WarningEnded { kind: $kind, outcome: Started }" "$log"
  expect "the break is full" grep -q "event: BreakStarted { kind: $kind.*minimal: false" "$log"
fi
if [ "$mode" = long ]; then
  # The lines are logged in this order only if the screen was left to the user first.
  expect "the long break's screen is shown open" grep -q "break-.* is shown open" "$log"
  expect "and takes the screen afterwards" test "$(grep -n "has taken the screen" "$log" | head -1 | cut -d: -f1)" \
    -gt "$(grep -n "is shown open" "$log" | head -1 | cut -d: -f1)"
  expect "it is on the screen while open" grep -Eq '"Long break": \("blink" "Blink"\) +1600x1000\+0\+0' "$out/4-break-open.windows.txt"
  expect "the keyboard is not the break's while it is open" not grep -q "Long break" "$out/4-break-open.focus.txt"
  for policy in never minimal; do
    way="$out/gives-way-$policy/stdout.log"
    # What came after the break had given way.
    sed -n '/the break gives way/,$p' "$way" > "$out/gives-way-$policy/after.log"
    after="$out/gives-way-$policy/after.log"
    expect "a break gives way to a fullscreen app ($policy)" grep -q "event: BreakEnded { kind: Long, outcome: Cancelled }" "$after"
    expect "and never takes the screen" not grep -q "has taken the screen" "$way"
    expect "with no error" not grep -Eq "\]\[ERROR\]|panicked" "$way"
    expect "and no warning over the app" not grep -q "event: WarningStarted" "$after"
  done
  expect "it goes on as its line where reminders are minimised" grep -q "event: BreakStarted { kind: Long.*minimal: true" "$out/gives-way-minimal/after.log"
  expect "and not at all where they are off" not grep -q "event: BreakStarted" "$out/gives-way-never/after.log"
fi
if [ "$mode" = displays ]; then
  # The left display is the one in use, the right one has the fullscreen app. A window list
  # names every window with its size and place, shown or not; the break screen is titled when
  # it starts, so only the one that plays is called "Eye break".
  expect "two displays" grep -q "building nudge overlays for 2 display(s)" "$log"
  expect "the fullscreen app on the other display is noticed" grep -q "fullscreen: an app is fullscreen on a display the user is not working on" "$log"
  expect "every reminder steps back there" test "$(grep -c "a fullscreen app is on another display (1): this reminder is minimised there" "$log")" -ge 3
  expect "the nudge plays in full on the display in use" grep -q "\[nudge\] nudge played" "$log"
  expect "and as its line on the other" grep -q "\[nudge\] minimal nudge played" "$log"
  expect "the warning pill is on the display in use" grep -Eq '"Blink": \("blink" "Blink"\) +420x[0-9]+\+590\+' "$out/3-warning.windows.txt"
  expect "the break screen plays on the display in use" grep -Eq '"Eye break": \("blink" "Blink"\) +1600x1000\+0\+0' "$out/4-break.windows.txt"
  expect "and not on the other" not grep -Eq '"Eye break": .*\+1600\+0' "$out/4-break.windows.txt"
  expect "where the break is its line" grep -q "minimal eye break played" "$log"
fi
# Linux has no idle detection (`platform/other.rs` reports input on every tick), so the break
# that runs its length counts as worked through here; on Windows and macOS it depends on the input.
expect "break ran its length" grep -Eq "event: BreakEnded \{ kind: $kind, outcome: (Completed|WorkedThrough) \}" "$log"
expect "timers saved" grep -q '"savedAt"' "$out/state.json"
expect "global shortcuts registered" grep -q "4 global shortcuts registered, 0 unavailable" "$log"
expect "pause shortcut pauses" grep -q "event: Paused { until: None }" "$log"
expect "pressed again, it resumes" grep -q "event: Resumed" "$log"
expect "timers restored after the restart" grep -q "restored timers saved" "$log"
exit "$failed"
