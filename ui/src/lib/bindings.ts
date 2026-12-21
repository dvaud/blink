// Generated from the Rust types in crates/core by `cargo run -p blink-core --example codegen`.
// Do not edit by hand.

export type Settings = { version: number, 
/**
 * How the reminders look everywhere: in full (the default), or always as their minimal
 * forms. An advanced setting: what happens over a fullscreen app is
 * [`SmartPause::fullscreen`].
 */
style: ReminderStyle, 
/**
 * Short, click-through nudges to blink.
 */
blink: ReminderSettings, 
/**
 * Eye breaks (20-20-20 rule by default).
 */
shortBreak: ReminderSettings, 
/**
 * Longer breaks to get up and move.
 */
longBreak: ReminderSettings, 
/**
 * Seconds of warning before a break starts (0 starts breaks without warning).
 */
preBreakWarningSecs: number, 
/**
 * How long "Snooze" postpones a break.
 */
snoozeSecs: number, 
/**
 * A break snoozed twice in a row comes back in its minimal form (and stays so while it is
 * snoozed on): whoever says "not now" twice is busy, so it stops covering the screen. Not
 * in strict mode, where a break that comes is a break that closes the screen.
 */
minimiseOnSecondSnooze: boolean, 
/**
 * Strict mode removes Skip, Snooze and Pause while a break is running.
 */
strictMode: boolean, 
/**
 * Play a soft chime when a break has run its full length: eyes are off the screen then.
 */
breakEndSound: boolean, 
/**
 * Draw the reminders' light at fewer frames per second, for less CPU, GPU and battery:
 * about 30 fps while it moves, and 10 to 15 fps once a break is calm. Off by default:
 * every movement is then drawn on every frame of the display.
 */
powerSaving: boolean, 
/**
 * Which sound plays when a break ends.
 */
breakEndChime: BreakChime, smartPause: SmartPause, 
/**
 * Apps that pause Blink completely while they are open; none by default.
 */
excludedApps: Array<DesktopApp>, 
/**
 * The days and hours in which reminders come by themselves; off by default.
 */
workHours: WorkHours, launchAtLogin: boolean, 
/**
 * Global keyboard shortcuts; each works in any app.
 */
shortcuts: Shortcuts, 
/**
 * Check for updates in the background and download them, ready to install on a restart.
 */
autoUpdate: boolean, 
/**
 * Show Blink's icon in the menu bar (macOS) or the notification area (Windows). Without it
 * Blink runs unseen: opening the app again shows the settings window, and the shortcuts
 * keep working.
 */
menuBarIcon: boolean, 
/**
 * macOS: show the time to the next break next to the menu bar icon. Without it the icon
 * alone is shown, and it closes its eye while Blink is paused.
 */
menuBarTimer: boolean, };

export type BreakChime = "kalimba" | "marimba" | "feltPiano" | "modern";

export type ReminderStyle = "full" | "minimal";

export type RemindPolicy = "never" | "minimal" | "always";

export type ReminderSettings = { enabled: boolean, 
/**
 * Seconds of active use between reminders.
 */
intervalSecs: number, 
/**
 * How long the reminder or break lasts, in seconds.
 */
durationSecs: number, };

export type SmartPause = { 
/**
 * Stop the timers while the user is away from the keyboard and mouse.
 */
idleEnabled: boolean, 
/**
 * Seconds without input after which the user counts as away.
 */
idleThresholdSecs: number, 
/**
 * What reminders do while a fullscreen app (video, game, presentation) is in front. With
 * `never` they wait for as long as one is open, whatever is in front.
 */
fullscreen: RemindPolicy, 
/**
 * What reminders do during a call or meeting (the microphone is in use). With `always` the
 * microphone is ignored.
 */
calls: RemindPolicy, };

export type DesktopApp = { 
/**
 * What the OS knows the app by: its bundle identifier on macOS (`com.apple.iWork.Keynote`),
 * the name of its program file on Windows (`POWERPNT.EXE`). Upper and lower case are the
 * same app.
 */
id: string, 
/**
 * Its name, as shown to the user.
 */
name: string, };

export type WorkHours = { 
/**
 * Off by default: reminders come whenever the user is at the screen.
 */
enabled: boolean, 
/**
 * The days on which the hours begin.
 */
days: Array<Weekday>, 
/**
 * When the hours begin, in minutes after local midnight (540 is 09:00).
 */
startMinute: number, 
/**
 * When they end, in minutes after local midnight. Earlier than the start means the next
 * day: 22:00 to 06:00 is a night that belongs to the day it starts on.
 */
endMinute: number, };

export type Weekday = "mon" | "tue" | "wed" | "thu" | "fri" | "sat" | "sun";

export type Shortcuts = { 
/**
 * Start an eye break now, or the break a warning announces.
 */
takeBreak: string | null, 
/**
 * Pause until resumed; resume when paused.
 */
togglePause: string | null, 
/**
 * Skip the warning or break that is showing.
 */
skipBreak: string | null, 
/**
 * Snooze the warning or break that is showing.
 */
snoozeBreak: string | null, };

export type SettingsError = { 
/**
 * The camelCase path of the field, such as `shortBreak.intervalSecs`, or the group
 * (`shortBreak`) when the problem involves several of its fields.
 */
field: string, 
/**
 * The rest of a sentence that starts with the field's name: "must be between 30 s and 24 h".
 */
message: string, };

export type BlinkEvent = { "type": "blinkNudge", startedAt: number, durationMs: number, 
/**
 * Shown in its minimal form.
 */
minimal: boolean, } | { "type": "warningStarted", kind: BreakKind, startedAt: number, endsAt: number, } | { "type": "warningEnded", kind: BreakKind, outcome: Outcome, } | { "type": "breakStarted", kind: BreakKind, startedAt: number, endsAt: number, strict: boolean, 
/**
 * Shown in its minimal form: the screen stays open and usable.
 */
minimal: boolean, } | { "type": "breakEnded", kind: BreakKind, outcome: Outcome, } | { "type": "paused", until: number | null, } | { "type": "resumed" };

export type BreakKind = "short" | "long";

export type Outcome = "completed" | "workedThrough" | "started" | "skipped" | "snoozed" | "cancelled";

export type Status = { state: State, 
/**
 * What holds the reminders back; set while the state is `busy`, `excluded` or `offHours`.
 */
heldBy: Hold | null, 
/**
 * What held the reminders back for so long ([`MAX_HOLD_MS`]) that they now play anyway, in
 * their minimal form, until it is gone.
 */
outlasted: Hold | null, 
/**
 * Set while paused; `None` with state `paused` means paused until resumed.
 */
pausedUntil: number | null, current: CurrentPhase | null, nextBreak: Upcoming | null, nextBlinkInMs: number | null, 
/**
 * When the work hours begin again; set while the state is `offHours`.
 */
hoursBegin: HoursStart | null, 
/**
 * The break was snoozed twice in a row, so it comes back (or is playing) in its minimal
 * form ([`Settings::minimise_on_second_snooze`]).
 */
minimisedBySnooze: boolean, };

export type State = "working" | "idle" | "busy" | "paused" | "excluded" | "offHours" | "warning" | "onBreak";

export type Hold = "fullscreen" | "call" | "offHours" | "excludedApp" | "tour";

export type HoursStart = { day: Weekday, 
/**
 * Minutes after local midnight.
 */
minute: number, 
/**
 * Days from today: 0 is later today, 1 tomorrow.
 */
inDays: number, };

export type CurrentPhase = { phase: PhaseKind, kind: BreakKind, startedAt: number, endsAt: number, strict: boolean, 
/**
 * A break shown in its minimal form. Always false for a warning.
 */
minimal: boolean, };

export type PhaseKind = "warning" | "break";

export type Upcoming = { kind: BreakKind, 
/**
 * Active time left until the break is due.
 */
inMs: number, };

export type Signals = { 
/**
 * Time since the last keyboard or mouse input.
 */
idleMs: number, 
/**
 * The window the user is working in is fullscreen ([`crate::layout::Fullscreen::in_front`]).
 */
fullscreen: boolean, 
/**
 * A fullscreen app is open, whether or not the user is working in it
 * ([`crate::layout::Fullscreen::open`]): also behind the window in front, or on another
 * display. It holds the reminders where they never play over a fullscreen app, and does
 * nothing else: it doesn't say that the user is there, and with the other choices it only
 * changes how a reminder is drawn on its display ([`crate::layout::Plan`]).
 */
fullscreenOpen: boolean, 
/**
 * The microphone is in use (a call or meeting, [`crate::microphone::in_use`]).
 */
inCall: boolean, 
/**
 * An app the user excluded ([`Settings::excluded_apps`]) is open.
 */
excludedApp: boolean, 
/**
 * The welcome tour is showing in the settings window.
 */
tour: boolean, };

export type DayStats = { blinkNudges: number, 
/**
 * Breaks that ran their full length while the user rested (or was away).
 */
breaksCompleted: number, 
/**
 * Breaks that ran their full length while the user kept typing or using the mouse
 * (`Outcome::WorkedThrough`). Stats saved before this was counted have none: their
 * `breaks_completed` include such breaks.
 */
breaksWorkedThrough: number, breaksSkipped: number, breaksSnoozed: number, 
/**
 * Active screen time counted by the scheduler.
 */
activeMs: number, };

export type HistoryDay = { 
/**
 * Local date, `YYYY-MM-DD`.
 */
date: string, stats: DayStats, };

export type Overview = { status: Status, 
/**
 * The latest detection readings, to make smart pause easy to test.
 */
signals: Signals, 
/**
 * A fullscreen app shows on a display other than the one the user works on
 * ([`crate::layout::aside`]): reminders step back there (they are minimised, or don't show,
 * as "Reminders in fullscreen apps" says) and play as usual on the other displays.
 */
fullscreenElsewhere: boolean, 
/**
 * The name of the excluded app that is open (the first, if several are); `None` while none
 * is. Blink is paused for as long as one is (`State::Excluded`).
 */
excludedApp: string | null, 
/**
 * The last seven days, oldest first; the last entry is today.
 */
history: Array<HistoryDay>, 
/**
 * The oldest day on record (`YYYY-MM-DD`), as far back as earlier weeks of the history go;
 * `None` before anything is recorded.
 */
firstDay: string | null, 
/**
 * `windows`, `macos` or `linux`.
 */
platform: string, 
/**
 * The app's version, such as `0.2.0`.
 */
version: string, 
/**
 * Shortcuts that are set but couldn't be registered, usually because another app holds
 * them. Fields are named as in [`SettingsError`] (`shortcuts.takeBreak`).
 */
shortcutProblems: Array<SettingsError>, update: UpdateStatus, 
/**
 * Blink is running for the first time: the settings window, opened by itself, welcomes
 * the user and says where Blink lives.
 */
welcome: boolean, };

export type UpdateStatus = { "state": "unavailable" } | { "state": "idle" } | { "state": "checking" } | { "state": "upToDate", checkedAt: number, } | { "state": "downloading", version: string, 
/**
 * Unknown until the server says how big the download is.
 */
percent: number | null, } | { "state": "ready", version: string, 
/**
 * The release notes, if the release has any.
 */
notes: string | null, } | { "state": "failed", message: string, checkedAt: number, };

export type AppError = { code: ErrorCode, 
/**
 * A sentence fit to show the user.
 */
message: string, 
/**
 * Per-field problems, for `invalidSettings`; empty otherwise.
 */
fields: Array<SettingsError>, };

export type ErrorCode = "strict" | "nothingToEnd" | "alreadyOnBreak" | "invalidSettings" | "storage" | "system" | "update";

export type SurfaceInfo = { 
/**
 * This window's monitor, in desktop units.
 */
rect: Rect, 
/**
 * The primary monitor: the welcome tour's effect plays there.
 */
primary: boolean, 
/**
 * This monitor shows what a reminder has only once: the light behind the warning pill, the
 * break screen that takes the keyboard, and the chime at the end of a break. The primary
 * monitor, unless a fullscreen app keeps the reminder off it ([`Plan`]).
 */
lead: boolean, };

export type Rect = { x: number, y: number, width: number, height: number, };

export type TourEffect = "intro" | "outro";

export type TourEffectPayload = { effect: TourEffect, 
/**
 * `windows`, `macos` or `linux`.
 */
platform: string, };

export type TourCue = "started" | "closed" | "skipped";
