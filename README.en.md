# Nexus-Mixer

**A studio audio console for Windows: 8 sources, 15 buses and 12 virtual cables.**
Microphone, music, browser, games and Discord in one console with DSP, routing and
real-time voice effects.

[Русская версия](README.md)

[![Release](https://img.shields.io/github/v/release/roma1231jjj-cpu/Nexus-mixer?style=flat-square&label=release&color=8b5cf6)](https://github.com/roma1231jjj-cpu/Nexus-mixer/releases/latest)
[![Tests](https://img.shields.io/badge/tests-184%20passed-2ea043?style=flat-square)](#tests)
[![Windows](https://img.shields.io/badge/platform-Windows%2010%2F11-4b5563?style=flat-square)](#installation)
[![Tauri](https://img.shields.io/badge/Tauri-2-24c8db?style=flat-square)](https://tauri.app)
[![Rust](https://img.shields.io/badge/Rust-realtime-b7410e?style=flat-square)](https://www.rust-lang.org)

> **Nexus × AutSquad** · v0.6.3 · Windows 10/11 x64 · Russian and English UI

Three themes in the English interface:

| Nexus-Studio | Nexus-Dark | Nexus-Frost |
| --- | --- | --- |
| ![](docs/screenshots/en-theme-studio.png) | ![](docs/screenshots/en-theme-dark.png) | ![](docs/screenshots/en-theme-light.png) |

| Settings | Guide |
| --- | --- |
| ![](docs/screenshots/en-settings.png) | ![](docs/screenshots/en-guide.png) |

The Voice AI panel — the RVC voice changer with the «Аниме-тянка»,
«Аниме-парень» and «Ведущая радио» presets (Ctrl+Alt+1/2/3/0) and an honest
latency indicator:

| Voice AI (RU) | Voice AI (EN) |
| --- | --- |
| ![](docs/screenshots/ru-voice-ai.png) | ![](docs/screenshots/en-voice-ai.png) |

Russian interface:

| Console | Settings | Guide |
| --- | --- | --- |
| ![](docs/screenshots/ru-rack.png) | ![](docs/screenshots/ru-settings.png) | ![](docs/screenshots/ru-guide.png) |

An instrument panel, not a website: channels, meters, routing and buses are visible
at once, with no tabs and no extra clicks.

---

## Interface language

The whole interface is bilingual — Russian and English. Switching is instant: no
window reload, no engine restart.

- **RU / EN** button in the toolbar, on the right next to the guide.
- **Settings → Interface and behaviour → Interface language** — the same two-state
  switch inside the settings drawer.
- The choice is stored in `localStorage` under the key `nm-lang` and survives an
  app restart. Russian is the default.
- Channel, bus and preset names follow the language; names you typed yourself are
  left untouched.
- Store descriptions, READMEs and release pages are bilingual too.

Deliberately not translated: technology names (Voicemeeter, ASIO, VBAN, WASAPI,
VAC, dB, Hz), file paths and Windows device names.

---

## Three characters

One console, three skins. Switch in the toolbar or in
**Settings → Interface and behaviour**.

| **Nexus-Noir** — default | **Nexus-Studio** — dark matte | **Nexus-Frost** — light |
| --- | --- | --- |
| Near-black · amber | Graphite · amber | Warm white · amber |
| ![](docs/screenshots/en-theme-dark.png) | ![](docs/screenshots/en-theme-studio.png) | ![](docs/screenshots/en-theme-light.png) |

A theme is not just a colour swap: text contrast, borders, glow, faders, meters,
device selectors and modal surfaces are rebuilt for each skin.

---

## What is new in 0.6.3

- **Audit 4 is fully closed (17 findings).** Deleting a source no longer hides
  the last active channel, undo restores the vacant-slot map, bus deviceIds,
  cue/phantom/aiPresetId and channel colour. A partial full preset and scenes
  with broken nested FX are rejected before the atomic apply; held momentary
  mute can no longer be bypassed by a preset, undo or scene.
- **The preset shelf is safe:** overwriting an existing name demands an
  explicit confirmation, saving writes a temp file with an atomic replace,
  renaming writes the new file before removing the old one, and Cyrillic
  names count characters, not bytes.
- **Voice AI without races or invisible errors:** the control client no
  longer retunes the live converter, offline conversion runs on a separate
  converter instance, a knob does not reload the already loaded model, the
  overload flag starts from `rtf < 1` and does not latch, download progress
  is active from the reset, and a failed sidecar start is shown as an error.

## What is new in 0.6.2

- **Audit 3 is fully closed.** PANIC no longer unmutes a hot microphone (new
  and freed slots inherit mute and are pinned into the baseline); deleting a
  source keeps its slot empty — routes, VCAs and macros survive; a full
  preset is deeply validated and applied in one transaction, a corrupted file
  rolls back entirely; undo covers devices, AI, engine, recorder, macros and
  saved presets; the Voice AI sidecar ships inside NSIS and the portable
  build; RVC conversion is fixed where it matters — pitch/formant/speaker_id
  are really applied, offline conversion preserves the source duration, short
  segments convert with padding, `.npy` without `.index` loads, and AI-path
  overload now shows a warning in the panel.
- **Preset shelf:** the current mix is saved under a name with a short
  description to `Documents/Nexus-Mixer/Presets` — list, load with a
  confirmation, rename, delete; an imported file joins the shelf.
- **Living animations:** theme changes dissolve in a crossfade, panels slide
  in from the side of their toggle, soft amber circles drift slowly behind
  the console. The «Анимации» toggle in Settings restores instant behaviour.
- **Responsiveness:** clickable elements answer within 40 ms, long operations
  show a pulsing skeleton with a status line instead of a frozen layout. The
  LED meter is verified against reality: green to −18 dB, amber to −6 dB,
  red above, peaks hold and decay at 20 dB/s.

## What is new in 0.6.1

- **The window no longer freezes.** On machines where the WebView2 compositor
  (D3D11 via ANGLE) spins on resizing its service D3D window, the main thread
  burned a full core and the app stopped answering any command. WebView2 now
  starts on the ANGLE D3D9 backend: idle CPU dropped from 5–7 s per 6 s to
  0.7 s and IPC answers in single-digit milliseconds.
- **Meter levels are visible.** An LED ladder with one step per level is drawn
  over both the coloured fill and the dark part, the zones have hard edges
  (amber from −18 dB, red from −6 dB) and the 6 dB ticks stand out more. The
  ladder never scales with the level, so the scale reads in silence too.

## What is new in 0.6.0

- **A real RVC voice changer in the Voice AI panel.** Presets «Аниме-тянка»,
  «Аниме-парень» and «Ведущая радио»: one button downloads the model from HF,
  applies it to the live stream, shows progress and an honest latency that is
  measured per chunk, not made up. Inference runs as ONNX on CPU inside the
  sidecar; control commands live on a separate socket so they never block
  realtime frames. Own models import with one click; audio files convert
  offline. Hotkeys `Ctrl+Alt+1/2/3/0`.
- **Engineering-grade meter with ticks:** compressed scale (red from −6 dB ≈
  80% of the track), 6 dB tick segments overlaid on the fill, faster
  ballistics (8/180 ms), dB-domain peak hold.
- **Sources can be deleted:** × button or right-click with a confirm dialog,
  neighbouring cards shift left, devices and routes are freed.
- **Double-click resets** the fader and mute to defaults.
- **Animations work everywhere:** the quiet mode moved into Settings — the
  system-wide `prefers-reduced-motion` no longer silently kills the app.
- **2–5× faster rack tabs:** panels stay mounted, switching is a display
  toggle (Pads 179 → 23 ms), lazy chunks are prefetched in idle.
- **One-file preset export:** channels with FX and routes, buses, macros,
  VCA, master EQ, AI state — all in one validated JSON, undo reverts it.

## What is new in 0.5.12

- **The classic meter scale is back:** green at the bottom (safe),
  yellow/orange above, red at the top (peak) — instead of a solid amber
  column. The fill now grows bottom-up for good: the bar starts at the
  bottom edge of the track and rises towards the red cap. Ballistics are
  untouched (attack ~15 ms, release ~250 ms).

## What is new in 0.5.11

- **Meters are now one solid amber column.** A single continuous bar growing
  bottom-up instead of a stack of segments with a red cap: exponential
  ballistics (attack ~15 ms, release ~250 ms), no steps or lag; the dB scale
  and peak hold stay.
- **Settings button** — own SVG gear (1.5 px) with hover/pressed/focus states
  on a 4/8 grid.
- **Smooth animations** for windows, panels and scenes — 150–200 ms ease-out,
  fade + shift, `prefers-reduced-motion` respected.
- **Nexus-Studio theme** — warm matte graphite #121110 with muted amber
  #d9893d; all three themes are distinct at a glance.

## What is new in 0.5.10

- **New v2-mixer-1 logo.** The app icon — three buses with faders from the
  agency v2 set on a dark gradient: a full set of Tauri icons (ico, PNG,
  Windows tiles, icns, mobile), the favicon and the console header icon.
  Screenshots retaken.

## What is new in 0.5.9

- **Devices can be unplugged live.** A missing input or output no longer stops
  the engine: the unopenable stream is skipped and the master output moves to
  another openable endpoint. A graph rebuild happens only when the clock master
  is lost or a device returns, so meters and faders never freeze.
- **Selecting a cable no longer kills the sound.** A 350 ms start retry survives
  `AUDCLNT_E_DEVICE_IN_USE` during the WASAPI endpoint hand-off.
- **Noise suppression without the gurgle.** The gate uses a mean-square envelope
  with a 2 ms attack, a 150–400 ms release and a soft knee instead of hard
  open/close.
- **Quick setup reaches every cable.** Echo, width and limiter apply to every
  bus the selected source is routed to.
- **Meters and motion.** A held peak with 24 dB/s release plus UI interpolation,
  one `requestAnimationFrame` for every meter, an anchored gradient; staggered
  card entrances, smooth hover and a selected-channel glow.
- **Performance.** `Strip` and `Bus` are memoised, meter polling never overlaps
  itself and pauses while the window is hidden.

## What is new in 0.5.8

- **Auto-update is back.** The 0.5.7 release shipped without latest.json, so the
  update channel went silent. release.ps1 now builds and uploads the manifest
  itself, then re-reads the published release the way the updater does: every
  asset present, version and signature matching.
- **The build no longer trips over lucide-react.** The dependency was removed
  long ago but stayed in the chunk map, breaking `npm run build` on a clean
  machine.
- **A macro held from two sides stays held.** Keyboard + mouse on one momentary
  macro used to fight each other: releasing the mouse unmuted the channel while
  the key was still down. Holds now stack.
- **PANIC got stubborn.** Restarting the app with PANIC latched no longer loses
  the original mute state; scenes and undo apply as a whole even for a channel
  under a momentary mute. Scene import validates the format before saving.
- **Small things:** the browser build shows the real version, a `?theme=`
  preview no longer overwrites your choice, the default among same-named devices
  is picked by WASAPI endpoint id instead of name.

## What is new in 0.5.7

- **The Studio fix actually ships in the binaries.** The 0.5.6 release files were
  built before commit 87e147d, so the Nexus-Studio tokens (warm matte graphite
  #121110 with amber #d9893d) never lived in the installer or the portable build —
  Studio still fell back to the dark Noir tokens there. In 0.5.7 the binaries are
  rebuilt with the fix; the theme code did not change after 87e147d, and the README
  screenshots were already shot from a correct build.

## What is new in 0.5.6

- **Nexus-Studio is distinct from Noir.** The theme got its own tokens — warm matte
  graphite #121110 with amber #d9893d: before that Studio fell back to the dark Noir
  tokens and the two themes looked like twins. Studio screenshots re-shot from the
  release build.
- **Design system v2.** Amber accent everywhere (#E8A33D on near-black #0B0C0E,
  #9A650D on warm light #F6F4EF); the signature "AI violet" #8B5CF6 is gone from
  all themes, including the spectrum analyzer.
- **Glass and blobs removed.** backdrop-blur and "liquid" panels are replaced with
  flat surfaces and hairline borders; aurora blobs, brand gradients and background
  glows are gone.
- **Own icons instead of Lucide:** ~50 thin SVG icons (1.5px stroke); sparks and
  rockets replaced with neutral glyphs.
- **Skeletons with an alpha pulse** (no shimmer gradient), keyboard focus outlines,
  radii 4/6/8/12, font stacks Golos Text + JetBrains Mono with a system fallback.
- **Copy without em dashes** in the ru/en locales.

## What is new in 0.5.5

- **Macros cannot bypass PANIC.** Every mute change — macro, manual edit or
  panel — goes through one validation: while a momentary macro holds a strip's
  mute, an edit cannot punch through the PANIC overlay, and releasing the hold
  never unmutes the channel behind the base snapshot.
- **Keyboard holds survive panel close.** A hold is tagged with its source
  (`panel`/`keyboard`): closing the macro panel releases only its own holds,
  while a hotkey hold keeps working until the key is released.
- **Device changes queue across start/stop.** Engine start/stop track a busy
  counter: a status poll no longer reports "not running" mid-operation, and a
  device restart deferred by a running start/stop is applied right after it.
- **Three AI presets restore exactly.** Overlapping preset macros replay in
  hold order: releasing the top one re-applies the remaining preset, and after
  the last one the strip returns to its original state.

## What is new in 0.5.0

- **PADS plays through the engine, not the browser.** A sample is uploaded to the
  Rust bank and sounds through the selected strip, bus or master, including that
  path's FX, EQ and pan. Sample files live in IndexedDB, so a restart keeps them;
  a sample whose file is gone is marked "no file" and repaired with one button.
- **The sequencer lands on the grid.** Steps are scheduled against audio time with
  25 ms lookahead instead of a React timer; the pattern, BPM and swing persist.
- **The recorder keeps its tail.** The queue is drained into the WAV before the
  file closes, settings apply to the next session instead of the running one, and
  hitting the RIFF limit rolls over into a new segment. An empty bus mask is an
  error, not a silent recording into A1.
- **Devices stop swapping places.** Duplicate names get a stable `#2` suffix, a
  capture device with a different sample rate is resampled in the callback, and
  I16/U16/I32/F64 formats are supported next to F32.
- **Clocks stop drifting.** Input/output drift is compensated from ring fill
  (±300 ppm), so a long take does not click.
- **Undo/Redo and scenes cover everything:** faders, pan, mute/solo, routing,
  names, FX, buses, master EQ, VCA, device assignments and the AI block.
- **PANIC restores the previous state** instead of blanket-unmuting, and momentary
  macros release correctly.
- **Errors are visible.** Every engine call has its own result, start/stop can no
  longer race, and the status reports the real buffer size.

Full list — in [CHANGELOG.md](CHANGELOG.md).

---

## What is new in 0.4.0

- **Bilingual UI** — Russian and English, switchable in the toolbar and in settings,
  without a reload.
- **Nexus-Noir** — the default black-and-violet glass theme with glow borders.
- **Nexus-Studio** — the familiar matte theme kept as a separate skin.
- **Nexus-Frost** — white-and-blue glass for a bright workspace.
- **Three delivery formats** — installer, single portable `.exe`, portable `.zip`.
- **Nexus × AutSquad signature** in the title bar.
- The portable `.exe` runs without a `resources` folder — the cable script is embedded.
- Old settings migrate to **Nexus-Studio**, so an update does not change the look
  of the console on its own.

Full list — in [CHANGELOG.md](CHANGELOG.md).

---

## What it is

Nexus-Mixer sits between your microphone, your apps and your output devices. We
collect the audio in one mixer, process every channel, spread it across physical and
virtual buses — and hand it to Discord, OBS, Zoom and games as a regular microphone.

- **8 inputs** — 6 hardware + 2 virtual.
- **3 physical outputs** — headphones, a second pair, speakers.
- **12 independent virtual cables** — VAC 4.70, lines `Nexus Cable B1…B12`.
- **8 × 15 matrix** with send level.
- **Realtime Rust/WASAPI engine**, not Web Audio.
- **Local voice presets** — work immediately, no Python and no model downloads.

---

## Features

### Mixer

| | |
| --- | --- |
| Sources | `hw1…hw6`, `vaio`, `aux` — 8 slots, 5 visible by default |
| Outputs | `A1` headphones, `A2` headphones 2, `A3` speakers, `B1…B12` cables |
| Channel | gain, pan, phase, mono, mute, solo, 48V, tilt |
| Bus | EQ, limiter, delay 0–500 ms, stereo width 0–200 %, dim |
| Routing | click to toggle, drag for the send level, keyboard accessible |
| VCA | groups with one fader and mute, assignable to channels |

### Processing

**Channel:** gate → compressor → 10-band EQ → de-esser → saturator → voice tilt.

- hum notches and a high-pass for budget condenser microphones;
- the "velvet" chain: warm low end, boxiness control, a soft top;
- a fully closing gate — fans and background noise never reach Discord;
- 10-band parametric EQ with an interactive curve;
- split-band de-esser, saturator and tilt.

**Bus:** 10-band EQ, lookahead limiter, delay, width, gain/dim/mute.

### Real-time voice

The local DSP engine runs without internet, Python or ONNX models:

- **Monster** — deep and heavy;
- **Demon** — as low as it gets;
- **Giant** — big and calm;
- **Child** — high and childlike;
- **Female** — a soft female timbre;
- **Alien** — thin and strange;
- **Robot** — ring modulation;
- **Whisper** — airy;
- **No effect** — the natural voice.

Plus the **PITCH / FORMANT / MIX** knobs, a source picker and the
**OFF / DSP / AI / HYBRID** modes. Real RVC models still go through the local Python
sidecar — it is optional for the built-in voices, and the single portable `.exe`
does not carry its files: you need the installer, the portable archive as a whole
and your own Python environment (`tools/ai-sidecar/requirements.txt`).

### Updates

- Update check on launch and manually: **Settings → Updates**.
- **0.5.8 restores auto-update:** the release ships with a signed `latest.json`,
  and release.ps1 re-reads the published release to verify every asset landed.
  Updating 0.5.7 → 0.5.8 works normally; older versions (0.5.1–0.5.6, built
  without the manifest) update manually.

### More

- Tray icon, close to tray, "Show window / Quit" menu.
- WAV recorder, 16/24/32-bit, with bus selection.
- Macros and hotkeys.
- MIDI Learn over Web MIDI.
- Undo/Redo covers every mixer parameter: faders, pan, mute/solo, routing, names, FX, buses, master EQ and VCA.
- Scenes keep channel names, device assignments, engine settings and the full AI block.
- PADS (soundpad): samples play through the engine instead of Web Audio, so they pass through the selected strip, bus or master processing; sample files live in IndexedDB and survive a restart; the sequencer schedules steps against audio time and keeps its pattern.
- State persistence, custom frameless title bar.
- Deep links: `?tab=ai`, `?strip=hw1`, `?bus=B1`, `?theme=studio|dark|light`,
  `?drawer=settings`, `?lang=ru|en`.

---

## Download

All builds live on [GitHub Releases](https://github.com/roma1231jjj-cpu/Nexus-mixer/releases/latest)
and are grouped by version.

| Format | File | Purpose |
| --- | --- | --- |
| Installer | `Nexus-Mixer_0.5.10_x64-setup.exe` | regular install |
| Single portable | `Nexus-Mixer_0.5.10_x64-portable.exe` | run without installing |
| Portable archive | `Nexus-Mixer-0.5.10-portable.zip` | portable `.exe` + README |

> **Voice AI is not a single file.** The standalone portable `.exe` does not
> include the sidecar Python scripts: for the RVC voice changer you need either
> the installer or the whole portable archive, plus your own Python environment
> (`tools/ai-sidecar/requirements.txt`). The mixer, DSP effects and built-in
> voice presets work everywhere without Python.

Inside the project the artifacts go to `release/vX.Y.Z/` and never mix with working
files. The layout is described in [release/README.md](release/README.md).

### Installation

1. Open the [latest release](https://github.com/roma1231jjj-cpu/Nexus-mixer/releases/latest).
2. Download the installer or the portable build.
3. Launch **Nexus-Mixer**.
4. For virtual cables install **Virtual Audio Cable 4.70** (12 lines). Without it the
   physical outputs work, but the virtual buses stay unavailable.

The installer puts the app into `%LOCALAPPDATA%` (or a folder of your choice).
Since 0.5.8 auto-update works again: releases ship with a signed latest.json
(see “Updates”). The portable build is always updated manually.

---

## Building from source

You need **Node.js 22+**, **Rust 1.77+**, **MSVC Build Tools**, the **Windows SDK**
and WebView2.

```powershell
npm ci
npm run dev            # UI in the browser
npm run desktop:dev    # Tauri dev window
npm run desktop:build  # release NSIS
```

Checks before a commit:

```powershell
npm run typecheck
npm run build
```

Build without updater signing:

```powershell
npx tauri build --no-bundle    # raw exe for the portable build
npx tauri build --bundles nsis # NSIS only, no .sig/latest.json
```

Build with auto-update (only when the private key is available):

```powershell
$env:TAURI_SIGNING_PRIVATE_KEY = "C:\path\to\nexus-updater.key"
$env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD = ""
npx tauri build --no-bundle
npx tauri build --bundles nsis # NSIS + .sig + latest.json
```

`scripts/release.ps1` builds all three formats, puts them into
`release/vX.Y.Z/`, computes SHA-256, creates the GitHub Release and uploads a
signed `latest.json` only when the key is present.

### Tests

```powershell
cd src-tauri
cargo test --all-targets
```

54 engine tests: DSP, routing, VCA, meters, limiter, recorder, the local voice
pitch shifter.

---

## Versions

| Version | Highlights |
| --- | --- |
| **0.5.5** | macro/PANIC validation, keyboard holds survive panel close, device restart queue, exact AI preset replay |
| **0.5.0** | engine-routed pads, loss-free recorder, device and clock-drift fixes, full undo/redo |
| **0.4.0** | bilingual UI, Nexus-Studio / Nexus-Noir / Nexus-Frost, 3 delivery formats |
| 0.3.1 | verified end-to-end auto-update |
| 0.3.0 | local voices, updater, GitHub Releases |
| 0.2.1 | 12 VAC cables, velvet chain, stable engine start |

---

## CI / Release

| Workflow | What it does |
| --- | --- |
| [`ci.yml`](docs/workflows/ci.yml) | typecheck + Vite build + vitest + Rust tests |
| [`release.yml`](docs/workflows/release.yml) | manual fallback template: NSIS, signing, GitHub Release, `latest.json` |

Releases are built by the local `scripts/release.ps1` (it owns the signing key,
portable zip and latest.json). The workflow files live in `docs/workflows` as
templates: uploading to `.github/workflows` requires a token with the `workflow`
scope, without which the push is rejected.

A release is created by a tag:

```powershell
git tag v0.5.8
git push origin v0.5.7
```

Repository secrets:

| Secret | Value |
| --- | --- |
| `TAURI_SIGNING_PRIVATE_KEY` | the contents of `nexus-updater.key` |

`GITHUB_TOKEN` is provided by Actions automatically.

---

## Architecture

```
src/
  App.tsx                 shell, deep links, auto-update check
  i18n/                   ru.ts + en.ts, per-section dictionaries, useT()/t()
  components/             Strip, Bus, RoutingMatrix, UpdateBanner, SettingsDrawer
  components/rack/        FX, Voice AI, Macros, Recorder, VCA Groups
  store/useMixer.ts       zustand + persist + theme migration
  store/useUpdater.ts     Tauri updater state machine
  lib/engineBridge.ts     typed invoke bridge
  lib/useEngineBridge.ts  sync, meters, device hot-plug
  styles/                 studio.css + console-v2.css + glass.css + lang.css

src-tauri/
  src/engine/             realtime graph, WASAPI runtime, DSP, recorder
  src/engine/dsp.rs       Biquad, gate, compressor, de-esser, pitch shifter
  src/engine/graph.rs     strip → routing → bus, local voice stage
  src/lib.rs              Tauri commands, tray, updater plugins
  tauri.conf.json         window, bundle, updater endpoint

docs/screenshots/         RU and EN interface shots
release/vX.Y.Z/           installer + portable exe + zip + latest.json
docs/workflows/           CI and signed release recipes
tools/ai-sidecar/         optional Python RVC sidecar
docs/                     architecture, AI, driver, roadmap
```

### Signal path

```
WASAPI input → strip gain/pan → gate → compressor → EQ
             → de-esser → saturator → local voice
             → routing matrix → bus EQ/limiter/gain → WASAPI output
```

Everything happens in the audio callback without allocations, locks or panics.
Parameters arrive as a `Copy` snapshot between blocks.

---

## Documentation

- [Architecture](docs/ARCHITECTURE.md)
- [AI / Voice](docs/AI.md)
- [AI sidecar protocol](docs/AI_SIDECAR.md)
- [Virtual driver](docs/DRIVER.md)
- [Roadmap](docs/ROADMAP.md)
- [Changelog](CHANGELOG.md)
- [Release workflow](docs/workflows/release.yml)
- [License](LICENSE)
- [Security](SECURITY.md)

---

## Limitations

- Windows only; WASAPI shared is the main mode.
- Virtual cables require VAC 4.70; the VAC licence is separate.
- Built-in voices are DSP effects, not a neural voice clone. RVC models are connected
  through the sidecar.
- The recorder writes WAV; FLAC/MP3 are on the roadmap.
- The portable build does not install auto-update — update it manually.

---

## License

**Proprietary.** © 2026 Nexus × AutSquad. All rights reserved.

The source code is published for transparency and collaboration. Commercial use,
repackaging and redistribution under another name require written permission from
the authors.
