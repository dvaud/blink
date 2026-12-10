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
    <a href="#minimal-mode">Minimal mode</a> ·
    <a href="#staying-out-of-the-way">Features</a> ·
    <a href="#shortcuts">Shortcuts</a> ·
    <a href="#development">Development</a>
  </p>
</div>

<br />

<table>
  <tr>
    <td width="50%" align="center">
      <img src="docs/images/nudge.png" alt="Blink nudge: translucent aurora light dipping from the top edge over a workspace" />
      <br />
      <sub><strong>Blink nudge</strong> · every 5 min — translucent, click-through light that dips like an eyelid</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/images/warning.png" alt="Pre-break warning pill at the top of the screen with Start now, Snooze, and Skip" />
      <br />
      <sub><strong>Break warning</strong> · 10 s heads-up to start now, snooze, or skip</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="docs/images/eye-break.png" alt="Eye break screen with a calm aurora night sky and 20-second countdown" />
      <br />
      <sub><strong>Eye break</strong> · 20 s every 20 min — dims every screen with a soft closing chime</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/images/long-break.png" alt="Long break screen: folds of dark violet silk with the countdown over them" />
      <br />
      <sub><strong>Long break</strong> · 5 min every hour — aurora light that settles into slow folds of silk</sub>
    </td>
  </tr>
</table>

## Minimal mode

<p align="center">
  <img src="docs/images/minimal.png" alt="Minimal eye break hairline running around the edges of a fullscreen video" width="720" />
</p>

Over fullscreen apps — or everywhere, with **Always minimised** — reminders shrink to a thin hairline on the screen edges. Nothing is covered, nothing steals focus, and no sound plays. With a fullscreen app on one display and your work on another, the break covers only the display you work on; the fullscreen app gets the hairline.

A break you snooze twice in a row comes back this way too (**Minimise on second snooze**, on by default): the first return closes the screen as promised, and after a second "not now" Blink stops covering it.

## Staying out of the way

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/settings-dark.png" />
    <source media="(prefers-color-scheme: light)" srcset="docs/images/settings-light.png" />
    <img src="docs/images/settings-dark.png" alt="Blink settings window showing the Overview page with next break timer and 7-day stats" width="720" />
  </picture>
</p>

- **Smart pause** — Stops while you're away, waits while your microphone is in use, and switches to minimal mode over fullscreen apps.
- **Excluded apps** — Choose apps that pause Blink completely for as long as they are open.
- **Work hours** — Optional schedule by day and time, including overnight shifts and automatic time-zone updates.
- **Honest stats** — 400-day local history separating breaks you rested from breaks you worked through.
- **Accessible & native** — Light and dark themes, *Reduce Motion*, *Increase Contrast*, full keyboard navigation, VoiceOver, and optional strict mode.
- **Local-first** — No accounts, no cloud, no telemetry. Only an optional background check for signed updates.

## Install

Download from **[GitHub Releases](https://github.com/dvaud/blink/releases)**:

- **macOS** *(12+, Apple Silicon & Intel)* — universal `.dmg`
- **Windows** *(10 / 11)* — `.exe` or `.msi`

<details>
<summary>Opening unsigned preview builds</summary>

- **macOS**: Drag Blink to **Applications**, then run `xattr -dr com.apple.quarantine /Applications/Blink.app` once.
- **Windows**: Click **More info → Run anyway** in SmartScreen.

</details>

## Shortcuts

Global shortcuts work from any app and can be changed in **Settings → Shortcuts**:

| Action | macOS | Windows |
| --- | --- | --- |
| Take a break | `⌥⇧⌘B` | `Ctrl+Alt+Shift+B` |
| Pause / resume | `⌥⇧⌘P` | `Ctrl+Alt+Shift+P` |
| Skip break | `⌥⇧⌘S` | `Ctrl+Alt+Shift+S` |
| Snooze break | `⌥⇧⌘N` | `Ctrl+Alt+Shift+N` |

## Development

Built with Rust (`crates/core`), [Tauri 2](https://v2.tauri.app/) (`src-tauri`), and TypeScript + React + WebGL2 (`ui`). Requires Rust 1.90+ and Node 22.

```bash
npm ci
cargo test -p blink-core && npm test
npm run tauri dev
```

Architecture, Linux smoke testing, manual checklist, logs, and release signing are documented in **[docs/development.md](docs/development.md)**.

## License

MIT

The reminders are set in [Josefin Sans](https://fonts.google.com/specimen/Josefin+Sans) (SIL Open Font License 1.1),
which ships with the app together with its licence (`ui/public/licenses/josefin-sans.txt`).
