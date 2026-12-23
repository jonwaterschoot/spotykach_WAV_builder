# Spotykach WAV Builder

[![Live Application](https://img.shields.io/badge/Live_App-Open-23E073?style=for-the-badge)](https://jonwaterschoot.github.io/spotykach_WAV_builder/)

> **Desktop Chrome or Edge recommended.** Browse Samples works on a phone; the other parts open folders on your drive or lay out grids and waveforms a phone screen can't hold.

A specialized tool for preparing audio files for the **Synthux Spotykach Looper playground**. It streamlines the process of converting, trimming, and organizing samples and projects to meet the strict firmware requirements (48 kHz stereo, 32-bit float WAV).

![WAVbuilder_screenshot-tape-notes](public/img/screenshots/WAVbuilder_screenshot-tape-notes.png)

Core concept: allow to either import audio files recorded with Spotykach or make a collection of audio files and upload those to the SD card.

Spotykach has 6 tapes, each tape has 6 slots. Each slot can hold a mono or stereo sample. (only the first 42 seconds of each sample are used)

## Where to start

The app opens on a hub, grouped by what you came to do:

-   **Get sounds onto your Spotykach**
    -   **Browse Samples**: listen through the sample packs, collect what you like, and download it as a ready card (6×6) or as loose files. No setup; works on a phone.
    -   **Preset to SD Card**: a ready-made card from a curated set, written straight to your SD card.
-   **Make your own set**
    -   **Studio**: the full workspace. Projects of 6 tapes × 6 slots with notes, the waveform editor, and building and syncing the card. Needs a work folder on your drive.
    -   **Edit One File**: Studio's editor for a single file, no project needed.
-   **Tools & extras**
    -   **Device Config**: edit the Spotykach's `config.txt` (MIDI channels, preloading, transport, slice mode).
    -   **Sample Mangler**: random snippets from the packs or your own files, joined into one 42 s file.
-   **Submit a pack**: turn your own sounds into a sample pack or preset for this app.

## Features

-   **SD card build and sync**: build the `SK/` folder straight onto the card (File System Access API, Chrome/Edge), or import a card into a project. The preview shows every slot's fate before anything is written, and recognises what the project wrote before.
-   **USB transfer**: with [firmware 1.4.0](https://www.synthux.academy/firmware/spotykach/spotykach/v1.4.0) or later, reach the card while it stays in the Spotykach, through its rear USB port: the slots, `config.txt`, the card's README and `SK/project.json` (one file is at most 32 KB over USB; a project of more than about 115 samples gets a shorter `project.json`). On by default; Settings ▸ System turns it off. The card reader is faster (about 35 s per full slot over USB) and still the only route for the project copy and the SK backup; connect directly to a USB-A port, not through a hub.
-   **Audio Processing**: drag and drop any audio format, with automatic conversion to 48 kHz stereo 32-bit float WAV.
-   **Tape-Based Organization**: 6 color-coded tapes with 6 slots each, mirroring the hardware, with notes per tape and per project in `project.json`.
-   **Undo on the tapes**: Ctrl+Z and Ctrl+Shift+Z, or the buttons in the header, step through the changes to the slots and the pool: moves, renames, imports, edits and deleted files. The arrow next to them opens the list of steps: click one to go straight to it. The steps last until you open another project or run *Clean Up Project*.
-   **Device settings**: `config.txt` is kept in the project and written to the card with it.


![WAVbuilder_screenshot-editorEQ](public/img/screenshots/WAVbuilder_screenshot-editorEQ.png)

-   **Waveform Editor**: 
    -   The editor uses a destructive workflow, yet a history of each iteration is kept in the project and shown per file in the editor's history panel. This allows you to go back to any previous iteration of the file.

    -   **Main Controls**: Global playback, waveform display, and file management. *Cues* shows the cue points as lines, as small marks, or not at all.
    -   **Trim / Fade**: Set start/end trim points and apply fade-in/fade-out curves. **Hardware Constraints**: Visual indicators for the strictly enforced 42-second hardware buffer limit.
    -   **Automation**: Draw volume automation envelopes over time (ramps, dips, custom shapes).
    -   **Loop**: Seamless loops, sample-accurate in playback. *Free* takes any selection and folds a crossfade over the seam. *BPM Sync* makes the loop a whole number of bars at a BPM (read from the file's name or tag, or detected), with an optional fade into the downbeat and slice markers per bar or beat.
    -   **EQ**: 3-band, or 10-band equalizer for tonal shaping of the audio. On the whole file, or mark parts on the wave, or *Pick slices*: the EQ fades in and out inside each part so the edges don't click, and the audio round the parts stays as it was.
    -   **Pitch**: Shift the whole sample or parts of it by semitones, as on tape: up is shorter, down is longer, and the slice markers move with the audio. Double-click the wave to add a part, or in a sliced file *Pick slices*: each part has its own semitones, and Shift+click selects more than one for the slider to set together.
    -   **Denoise**: Turn down steady noise, such as hiss, hum or room tone, and leave the music. *Auto* finds the noise in the quietest moments of each frequency. *From noise* learns it from parts you mark on the wave where only the noise plays, 0.25 s or more in all. *Hear removed* plays what it takes out. A note held through the whole file looks like noise to Auto, so mark the noise for that one. In a sliced file, *Pick slices* denoises only the slices you click, fading in and out inside each end, and Loop plays only them. The tool stays open after Apply, with its slices, for a second pass.
    -   **Limiter**: Ceiling limiter to prevent clipping and control peak output level. *Normalize -1 dB*, on to start, brings the peak to -1 dB after limiting.
    -   **Normalize**: Bring the file's peak to a level. Or mark parts on the wave, or *Pick slices*: each part's peak goes to the same level, and the gain fades in and out inside the part so the edges don't click. *Preview* plays it before Apply.
    -   **Hear original**: During a preview in Automation, EQ, Denoise, the Limiter or Normalize, switch to the file as it is, from the same moment, for A/B listening. Switch back and forth while it plays, with no gap.
    -   **Loop over the parts**: In Normalize and EQ, with parts on the wave, the Loop button plays only the parts, one after the other, then from the first again. Also during a preview, and Hear original switches while it loops. A click on the wave plays on from there, or between the parts from the next one.
    -   **Cutter**: Cut out unwanted sections and merge remaining pieces with a crossfade. In a sliced file, *Pick slices* cuts whole slices with a click. *Find quiet* cuts every part under a level (−50 dBFS to start) for at least 0.2 s, and keeps 10 ms before each sound and 50 ms after it. The panel shows the file's noise floor, so the level can go a few dB over it.
    -   **Slicer / Cue**: Up to 128 slices, as many as MIDI CC 20 (Position, 0–127) can pick, with keyboard/MIDI auditioning. *Detect* puts markers at the hits, or with *Sounds* where each sound starts after a quiet part, with the same Level and Shortest as *Find quiet*. *Cut slice* takes a slice's audio out of the file. They reach the card as cue points, which the Spotykach's slice mode plays.
    -   **Undo and redo**: Ctrl+Z and Ctrl+Shift+Z step through markers, cuts, volume, pitch, normalize and EQ parts, noise parts and Denoise's picked slices, then back through the saved versions. *History ▸ Actions* lists every step: click one to go straight to it. The settings of Trim/Fade, EQ, Limiter, Denoise and Loop are not covered yet.
    -   **Clean up**: *History ▸ Versions ▸ Clean up* removes a file's versions in between and keeps the original and the current one, or only the current one.
    -   **Stereo**: split stereo files into two mono files with visual feedback of the two channels.
    -   **Mangler**: a new take from random snippets of the open file, with a cue point at each snippet.
-   **Sample Browser**:
    -   **Curated Packs**: Browse and import community-contributed sample packs.
    -   **Open archives**: search Openverse, Wikimedia Commons, the Internet Archive, NASA, the Library of Congress's Citizen DJ and Freesound, filtered by licence; each sound keeps its author and licence.
    -   **Library Management**: Build a persistent user library and pull samples from other local projects.
-   **Sample Mangler**: random snippets from a pool of sources joined into one file of up to 42 s, with seeds, pitch detection and licences that follow the snippets used.
-   **Recording**: record from an audio input, or a tab's or the screen's sound, lossless. Cut the take with Snap to bars, Split into parts (at sounds, equal or at your own markers) and Start at sound, then save each cut to a slot, the Project Pool or the User Library (`User_Library/Recordings/` by default).
-   **Project Portability**: *Project ▸ Export ▸ Project file* zips a project with the original and current version of each file. *Import project file* opens it, or an older export, as a project in your work folder. With *Keep project copies on SD* in Settings, the SD card carries the project too.

![WAVbuilder_screenshot-editorCutter](public/img/screenshots/WAVbuilder_screenshot-editorCutter.png)

## Technology Stack

This project is built using:

-   **[React](https://react.dev/)**: UI Framework.
-   **[Vite](https://vitejs.dev/)**: Build tool and dev server.
-   **[Tailwind CSS](https://tailwindcss.com/)**: Styling.
-   **[WaveSurfer.js](https://wavesurfer.xyz/)**: Audio visualization and manipulation.
-   **[@synthuxacademy/spotykach-transfer](https://github.com/Synthux-Academy/Spotykach/tree/main/web/spotykach-transfer)**: Synthux's own package. It writes every slot file (the same encoder as the firmware's uploader page) and runs USB transfer, over the shared transport in [@synthuxacademy/usb-transfer](https://github.com/Synthux-Academy/usb-transfer).
-   **[ffmpeg.wasm](https://ffmpegwasm.netlify.app/)**: Converting audio formats the browser can't decode, served from this origin.
-   Written with LLM assistance: set up in Google Antigravity, continued with Claude Code.

## Getting Started

1.  **Clone the repository**
    ```bash
    git clone https://github.com/jonwaterschoot/spotykach_WAV_builder.git
    cd spotykach_WAV_builder
    ```

2.  **Install Dependencies**
    ```bash
    npm install
    ```

3.  **Run Development Server**
    ```bash
    npm run dev
    ```

4.  **Build**
    ```bash
    npm run build
    ```

5.  **Checks** (no browser needed)
    ```bash
    npm run check:wav      # WAV headers against ports of both firmwares' parsers
    npm run check:slots    # slot files from the transfer package
    npm run check:card     # export and sync end to end, card reader and USB
    npm run check:project-file   # project file out and back, older exports through the importer and the Submit tool
    npm run check:mangler
    npm run check:online
    ```

## Live Demo

Check out the live version here: [https://jonwaterschoot.github.io/spotykach_WAV_builder/](https://jonwaterschoot.github.io/spotykach_WAV_builder/)

## Privacy

The app runs entirely in your browser. Audio, projects and settings live in IndexedDB and — if
you grant access — in folders you pick yourself through the File System Access API. Nothing is
uploaded, and there is no analytics or telemetry of any kind.

Rendering the page contacts no third party: **fonts are self-hosted** from
[`public/fonts/`](public/fonts/) under the SIL Open Font License 1.1, and the ffmpeg core is
served from this origin rather than a CDN. The app makes outbound requests on your behalf only
when you ask for something:

-   downloading sample and preset packs, from Cloudflare R2;
-   searching open archives: Openverse, Wikimedia Commons, the Internet Archive and NASA directly,
    Citizen DJ's clips from its Amazon S3 bucket (its catalogue ships with the app, so a search
    sends nothing; a clip is fetched when you play or add it),
    and Freesound through a small Cloudflare Worker that holds a shared key (or directly, with
    your own key).

USB transfer talks only to the Spotykach on your desk, through the browser's serial port access.
Recording uses the microphone, or a tab or screen you share, only while the Record window is
open, and a take stays in the browser until you save a cut.

## Publishing (maintainers)

The live site is published **manually, from a maintainer's machine**. There is no Actions
workflow, so **pushing to `main` does not update the site** — main can be ahead of what is live.

```bash
npm run deploy        # builds, then pushes dist/ to the gh-pages branch
```

Commit first: the deploy ships the working tree, not `main`. It takes about half a minute end to
end, so small changes — one new screenshot in a news article — are deployed the same way as a
release. On Windows, use `npm.cmd run deploy` if PowerShell blocks the script.

Full detail in [docs/deployment_guidelines.md](docs/deployment_guidelines.md).


## Roadmap

### Priority Features

- **Onboarding**: Improved first-run flow explaining projects and tapes before entering the app.
- **Editor UX**: Clearer destructive-workflow messaging, "Done" close button, improved history panel.
- **Trashcan** *(under consideration)*: Keeps deleted files after the project closes. While it is open, undo brings them back.
- **Right-Click Context Menu**: Quick actions (Edit, Move, Delete, Show in browser) on sample cards.
- **SD Card: Prepare empty project**: Erase/format SD card with warnings and content comparison.
- **Sync User Library**: Sync personal sample library to SD card *(almost done — needs final testing)*.
- **Offline Sample Packs**: Download GitHub sample packs for offline use.

### Long Term

- **Desktop App**: Electron/PWA wrapper for native dialogs and offline use.
- **Cloud Sync**: Google Drive/Dropbox integration?
- **Mobile Optimization**: Improved layout for tablets/phones *(not a priority)*.

## Documentation & Guides

Whether you are a musician contributing a sample pack, a user sharing a project layout, or a developer/maintainer working on the app, check out the relevant guides below:

*   **For Musicians & Preset Creators**:
    *   [Sample & Preset Submission Guide](docs/presets-samples/README.md) – What to know before opening the app's submission tool, which collects and checks the rest for you.
*   **For Developers & Maintainers**:
    *   [Preset Upload & Integration Guide](public/presets/README.md) – Developer instructions on integrating presets, JSON schema specs, and deploying sample packs.
    *   [Audio Processing & Normalization Scripts](scripts/normalize-audio.md) – Documentation for running scripts to normalize, FLAC-compress, and tag audio files.
    *   [Documentation Index](docs/README.md) – Every documentation file in the repository, what it covers, and whether it is still current.

## Contributing

We welcome contributions!
-   **Found a bug?** Open an issue on [GitHub](https://github.com/jonwaterschoot/spotykach_WAV_builder/issues).
-   **Have an idea?** Discuss it with us on the **Synthux Academy Discord**.
-   **Want to build locally?** Check out our [Contribution Guide](CONTRIBUTING.md).

## License

**DO WHAT THE FUCK YOU WANT TO PUBLIC LICENSE**
Version 2, December 2004

Copyright (C) 2026 @jonwaterschoot

Everyone is permitted to copy and distribute verbatim or modified copies of this license document, and changing it is allowed as long as the name is changed.

DO WHAT THE FUCK YOU WANT TO PUBLIC LICENSE
TERMS AND CONDITIONS FOR COPYING, DISTRIBUTION AND MODIFICATION

0. You just DO WHAT THE FUCK YOU WANT TO.
