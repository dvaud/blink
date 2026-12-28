<div align="center">
  <img src="src-tauri/icons/128x128@2x.png" alt="Blink app icon" width="88" height="88" />
  <h1>Blink</h1>
  <p><strong>Rest your eyes without losing flow.</strong></p>
  <p>
    A quiet reminder app for <strong>macOS</strong> and <strong>Windows</strong> — soft blink nudges, 20-20-20 eye breaks,
    and longer rests synced across every monitor.
  </p>
  <p>
    <a href="#install">Install</a> ·
    <a href="#staying-out-of-the-way">Features</a> ·
    <a href="#shortcuts">Shortcuts</a> ·
    <a href="#help">Help</a> ·
    <a href="#development">Development</a>
  </p>
</div>

<br />

<table>
  <tr>
    <td width="50%" align="center">
      <img src="docs/images/nudge.png" alt="Blink nudge: translucent aurora light dipping from the top edge over a workspace" />
      <br />
      <sub><strong>Blink nudge</strong> · every 5 min — a click-through light that blinks</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/images/warning.png" alt="Pre-break warning pill at the top of the screen with Start now, Snooze, and Skip" />
      <br />
      <sub><strong>Break warning</strong> · 10 s heads-up to start now, snooze, or skip</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="docs/images/eye-break.png" alt="Eye break screen: teal aurora curtains over the night with the countdown in thin numerals" />
      <br />
      <sub><strong>Eye break</strong> · 20 s every 20 min — dims screens, a soft chime</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/images/long-break.png" alt="Long break screen: folds of dark violet silk with the countdown over them" />
      <br />
      <sub><strong>Long break</strong> · 5 min every hour — aurora that settles into silk</sub>
    </td>
  </tr>
</table>

## Staying out of the way

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/settings-dark.png" />
    <source media="(prefers-color-scheme: light)" srcset="docs/images/settings-light.png" />
    <img src="docs/images/settings-dark.png" alt="Blink settings window showing the Overview page with next break timer and 7-day stats" width="720" />
  </picture>
</p>

- **Smart pause** — Stops while you're away and switches to minimal mode during calls.
- **Minimal mode** — Over fullscreen apps, during calls, or always if you prefer, reminders shrink to a hairline on the screen edges: nothing covered, no focus taken, no sound. A break snoozed twice in a row comes back this way too.
- **Excluded apps** — Choose apps that pause Blink completely for as long as they are open.
- **Work hours** — Optional schedule by day and time, including overnight shifts and automatic time-zone updates.
- **Honest stats** — 400-day local history separating breaks you rested from breaks you worked through.
- **Accessible & native** — Light and dark themes, *Reduce Motion*, *Increase Contrast*, full keyboard navigation, VoiceOver, and optional strict mode.
- **Local-first** — No accounts, no cloud, no telemetry. Only an optional background check for signed updates.

## Install

Download from **[GitHub Releases](https://github.com/dvaud/blink/releases/latest)**:

- **macOS** *(12+, Apple Silicon & Intel)* — the `.dmg`
- **Windows** *(10 / 11)* — the `-setup.exe` (or the `.msi`, if you prefer that kind of installer)

Blink isn't code-signed yet, so your system warns you the first time:

- **macOS** says that Blink is damaged or can't be checked. Drag it to **Applications**, open **Terminal** and run
  this once: `xattr -dr com.apple.quarantine /Applications/Blink.app`
- **Windows** shows a blue SmartScreen window. Click **More info → Run anyway**.

Later versions install from within Blink.

## Shortcuts

Global shortcuts work from any app and can be changed in **Settings → Shortcuts**:

| Action | macOS | Windows |
| --- | --- | --- |
| Take a break | `⌥⇧⌘B` | `Ctrl+Alt+Shift+B` |
| Pause / resume | `⌥⇧⌘P` | `Ctrl+Alt+Shift+P` |
| Skip break | `⌥⇧⌘S` | `Ctrl+Alt+Shift+S` |
| Snooze break | `⌥⇧⌘N` | `Ctrl+Alt+Shift+N` |

## Help

**Something isn't right?** [Open an issue](https://github.com/dvaud/blink/issues) and attach Blink's log, which says why a
reminder came or didn't. It can name apps you had open, so look through it first.

- **macOS**: `~/Library/Logs/com.blinkreminder.desktop/Blink.log`
- **Windows**: `%LOCALAPPDATA%\com.blinkreminder.desktop\logs\Blink.log`

**Uninstall**: turn off **Settings → General → Launch Blink at login** and quit Blink. Then move it from **Applications** to the
Trash (macOS), or remove it under **Settings → Apps** (Windows). Your settings and history stay in
`~/Library/Application Support/com.blinkreminder.desktop` (macOS) or `%APPDATA%\com.blinkreminder.desktop` (Windows)
until you delete that folder.

For a security problem, see [SECURITY.md](SECURITY.md).

## Development

Built with Rust (`crates/core`), [Tauri 2](https://v2.tauri.app/) (`src-tauri`), and TypeScript + React + WebGL2 (`ui`). Requires Rust 1.92+ and Node 22.

```bash
npm ci
cargo test -p blink-core && npm test
npm run tauri dev
```

Architecture, Linux smoke testing, manual checklist, logs, and release signing are documented in **[docs/development.md](docs/development.md)**.

## License

[MIT](LICENSE). The software Blink is built with, and its licences, are in
[THIRD-PARTY-LICENSES.txt](THIRD-PARTY-LICENSES.txt), which is installed with the app. The reminders are set in
[Josefin Sans](https://fonts.google.com/specimen/Josefin+Sans) (SIL Open Font License 1.1).
