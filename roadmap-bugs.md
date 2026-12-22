# Roadmap and bugs

What's in progress, what's broken, and what's next. Finished work goes to [CHANGELOG.md](CHANGELOG.md). The detailed version of this list (until 2026-11-20) is in [docs/archive/roadmap-2026-11.md](docs/archive/roadmap-2026-11.md).

## Now

**USB**
- [ ] macOS, step 36: a Mac user connects once, first click, and sends Copy diagnostics. If it connects in about 3 s with "no answer to the first HELLO … reopening the port", remove `withHelloRetry` in [usbSession.ts](src/lib/usb/usbSession.ts). Don't rename "no serial port granted…" upstream, our step pattern matches it. → [device-test-plan.md, round 4](docs/usbuploader/device-test-plan.md#i-macos-one-person-with-a-mac)
- [ ] Linux: not run, the test laptop broke. One user reports the `dialout` fix works for them. If a machine turns up: first **without** `dialout` (the error names it, `UsbLinuxHelp` shows, its command and a restart connect), then a first connect right after the switch (the ModemManager wait). → [device-test-plan.md, G](docs/usbuploader/device-test-plan.md#g-linux)
- [ ] Bay Mud: Edge connects, his Chrome never gets MIDI access. Next: a Chrome Guest window. → [debugging_serialnotstarting.md](docs/usbuploader/debugging_serialnotstarting.md#round-3-bay-mud-oct-28)
- [ ] The damaged SD card from the device tests: not reproduced. → [device-test-plan.md](docs/usbuploader/device-test-plan.md)

**Other**
- [ ] Click-test, in 4.8.0:
  - [ ] Editor ▸ History ▸ Versions ▸ Clean up: the dialog links to Clean Up Project, which closes the editor. With unsaved edits the link is off and says why.
  - [ ] `config.txt` window: the card and USB buttons are one row each, with Done on the right.
  - [ ] Studio at 820 px wide with USB on: the Settings button is on screen. Notes shows only its icon below 1024 px.
  - [ ] Editor on a phone: Undo and Redo are at the end of the zoom row.
- [x] Normalize on parts, on `feat/normalize-parts`: click-tested. The changelog entry comes with the release.
- [ ] Click-test Normalize staying open, on `feat/normalize-stays-open`:
  - [ ] After Normalize the tool is still open, the parts are gone, and a second Normalize (other parts or level) makes one more version.
  - [ ] Apply & Switch from Normalize opens the next tool. Save stopped on parts, then Apply Normalize: the open tool stays as it was.
- [ ] Click-test the Limiter's Normalize, on `feat/limiter-normalize`:
  - [ ] The Limiter opens with *Normalize -1 dB* on. Auto at threshold -24 dB: after Apply the peak is at -1 dB, and the wave no longer fills the view.
  - [ ] Preview with Normalize on, then off: the preview follows it.
  - [ ] Normalize on: Ceiling is dimmed, and its hint says why. Off: Ceiling works as before.
  - [ ] Peak with Normalize: limited, then brought up to -1 dB. The version reads "Peak Limited (-6dB, normalized -1dB)".
  - [ ] EQ ▸ Norm: the hint says "Normalize after the EQ".
- [ ] Denoise in the editor: a spectral gate with Auto and From noise, in three steps. → [denoise-plan.md](docs/denoise-plan.md)
  - [ ] Step 1, the engine, done on `feat/denoise-engine`: `npm run check:denoise` passes. No UI yet, so it is click-tested with step 2.
  - [ ] Click-test step 2, the tool with Auto, on `feat/denoise-tool`:
    - [ ] A hissy recording (an Internet Archive or Citizen DJ sample): with Auto at the defaults the hiss is clearly lower, and the hits keep their attack.
    - [ ] Hear removed plays only hiss. With Threshold up, some music comes into it.
    - [ ] Amount 0: Preview sounds like the original.
    - [ ] A pad held through the whole file: Auto turns it down too (a known limit).
    - [ ] 42 s of stereo: Preview is ready within about 2 s, and the editor doesn't freeze meanwhile.
    - [ ] Apply: the version's name, the slice markers in place, and undo back to before it.
    - [ ] After Apply: Denoise is still open with the same settings, and a second Apply makes a second version from the first.
    - [ ] Save right after Apply goes through. Change a setting, then Save: it stops on Denoise.
    - [ ] Apply & Switch from Denoise opens the other tool and keeps it open.
    - [ ] The defaults on three or four real samples: note any sample where 12 dB or 8 dB is clearly wrong.
    - [ ] Any tool: Preview pressed during playback plays the preview, and doesn't only stop.
  - [ ] Click-test step 3, From noise, on `feat/denoise-noise-parts`:
    - [ ] Mark 0.5 s of hiss only on the pad file: the pad keeps its level, and the hiss goes down.
    - [ ] Two noise parts count together, and "2 parts, 1.4 s" shows.
    - [ ] Under 0.25 s marked: Preview and Apply are off, and the hint says how much is needed.
    - [ ] Ctrl+Z takes back a noise part, and History names it.
    - [ ] After Apply the noise parts are still there, and a second Apply turns down what noise is left.
    - [ ] From noise Apply, then a Trim or a Cut: the noise parts are gone, and Denoise is clean. Ctrl+Z back brings them back.
    - [ ] Before any Apply: switch to From noise, mark a part, and Ctrl+Z takes it back.
  - [ ] Click-test step 4, Hear original, on `feat/denoise-ab`:
    - [ ] Preview, then Hear original on and off while it plays: no gap, no jump, and the hiss comes and goes.
    - [ ] A click on the wave with Hear original on: it plays on from there, still the file.
    - [ ] Pause, then Play: Hear original stays as it was.
    - [ ] Hear removed, then Hear original: from what is taken out to the file.
    - [ ] Stop: Hear original is off, and Play plays the file as before.
  - [ ] Click-test step 5, Hear original in EQ, the Limiter and Normalize, on `feat/hear-original-tools`:
    - [ ] EQ with a band moved: Preview, then Hear original on and off. No gap, and the EQ comes and goes.
    - [ ] The Advanced EQ window: its Hear original does the same.
    - [ ] Limiter: Preview, Hear original, then Stop. The preview stops, and Play plays the file.
    - [ ] Normalize: Preview and Hear original. A new level: Preview plays it, from the same place.
    - [ ] Normalize with a part: Preview, and only the part is louder.
    - [ ] A Limiter preview at its defaults, then Denoise: Denoise's Hear original is off.
  - [ ] Click-test step 6, Hear original in Automation, on `feat/hear-original-automation`:
    - [ ] Automation with a point moved: Preview, then Hear original on and off. No gap, and the envelope comes and goes.
- [ ] EQ on parts, and Loop over the parts: a plan with four open questions. → [eq-parts-plan.md](docs/eq-parts-plan.md)
- [ ] News: the cue point modes (Ignore / Snap / Free) with a demo video.
- [ ] Sample Mangler: the "Later" items and checks on a real phone. → [mangler-v2-plan.md](docs/sample_mangler/mangler-v2-plan.md)
- [ ] Code health: one item per session, from the list below.

## Bugs

- **Limiter Auto with Normalize off goes past its Ceiling.** The makeup gain is ceiling minus threshold, on top of the compressor node's own automatic makeup gain, and nothing holds the result under the ceiling. Found in the code, not measured. Decide: Auto always ends with a peak at the ceiling, or Normalize can't be turned off in Auto (`applyLimiter` in `audioProcessor.ts`).
- **Auto-save's recovery copy never comes back with a project folder connected.** Returning to Studio or restoring a session reloads the project from the folder over it, so the setting's promise ("a closed tab or a crash doesn't lose the open project") doesn't hold. Decide: offer to recover when the browser copy is newer than the folder.
- **Import to pool can't be confirmed in Simple view when a slot differs.** It asks to resolve the conflicts in Advanced, though the card's file goes to the pool and nothing is overwritten (`handleConfirm` in `ExportPreviewModal.tsx`).
- **Renaming the open project breaks the link to its audio.** The rename copies the folder and deletes the old one, and the open project still reads from the old one: nothing plays, and Save reports missing files until the project is opened again. Seen in a browser test of `renameProject`, not on a real disk. Fix: read the audio from the new folder after the rename (`handleRenameProject` in `App.tsx`).
- **Never tested:** browsers without `showDirectoryPicker`, `move()` on an SD card, the backup's rollback when the disk fills, and the Project Manager with a card that already has projects. Full list in the archive.

## Code health

Details and line references: [docs/optimization-plan.md](docs/optimization-plan.md). Best payoff first.

1. Delete `HelpModal.tsx`: nothing imports it, and it holds the last copied Escape listener.
2. One ffmpeg instance instead of two. Not a straight move to module scope: one instance runs one `exec` at a time.
3. Byte and duration formatters: 12 versions that disagree. Merging them changes what users see, so decide the format first.
4. Four `sanitize*` functions. They name files on disk and the SD card, so compare them before merging.
5. `exportUtils.ts`, then `App.tsx`, never in one pass.
6. Lint: make `no-explicit-any`, `no-unused-vars` and `ban-ts-comment` warnings, so errors mean something.
7. The two ComparisonTables: share the preview logic and row layout. Low priority.
8. `usbSession.ts` says the USB package loads as its own chunk on connect. It doesn't: `manualChunks` puts it in `vendor`, and `slotFile.ts` imports it anyway. Fix the comment, or split it if the size matters. Low priority.

## Ideas

- **Editor:** stereo tools. Auto-save in place of Save, now that undo and History are there. Where a file came from (its pack, an import, a card) in an info block, in the header or above History.
- **Audio recording:** a count-in before a take, and the phone checks when a phone is at hand. → [recording-plan.md](docs/recording-plan.md)
- **SD card:** import only new files. More than one project per card: ask Vlad first, and `'SK'` is hardcoded in 8 files. Project title in `config.txt`: waiting on whether the firmware accepts unknown keys. Prepare (erase) a card.
- **Backup and projects:** a restore path, a backup reminder, cleanup as presets, remove the library → SD sync button, rename the old mirror states, recent projects and a File menu.
- **Library:** an intro on the Upload tab.
- **Onboarding:** a welcome screen before the wizard, and a walkthrough of Studio based on [ManglerTour.tsx](src/mangler/ui/ManglerTour.tsx).
- **Maybe:** `presets[]` from `generate-manifest.mjs`, project images, a trash that outlives the open project, non-destructive editing (a different data model), right-click menus on cards, offline sample packs.
- **Long term:** desktop app, cloud sync, Studio on phones.

## Settled, don't reopen

- **Filename case:** SD writes `1.WAV`, downloads are lowercase, and the firmware reads both.
- **Restructure, not rebuild:** decided in v4.
- **Cleanup** of the project stays in Project ▸ Advanced, not in the editor. The editor's Clean up only removes versions of the open file (Dec 21).
- **No auto-deploy:** pushing to main doesn't publish; `npm run deploy` does. Reasons in [deployment_guidelines.md](docs/deployment_guidelines.md) §2.
- **`storageNamespace.ts` stays:** 41 call sites, and it keys the saved folder handles.
- **Import and export (Nov 26):** a project file carries the original and the current version of each file, Replace on import overwrites after a confirmation, audio files stay an export choice, Browser Cache Mode warns and offers a work folder, and presets are made only through Prepare a submission. → [Decisions](docs/import-export-plan.md#decisions-2026-11-26)
