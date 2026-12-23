# Roadmap and bugs

What's in progress, what's broken, and what's next. Finished work goes to [CHANGELOG.md](CHANGELOG.md). The detailed version of this list (until 2026-11-20) is in [docs/archive/roadmap-2026-11.md](docs/archive/roadmap-2026-11.md).

## Now

**USB**
- [ ] macOS, step 36: a Mac user connects once, first click, and sends Copy diagnostics. If it connects in about 3 s with "no answer to the first HELLO … reopening the port", remove `withHelloRetry` in [usbSession.ts](src/lib/usb/usbSession.ts). Don't rename "no serial port granted…" upstream, our step pattern matches it. → [device-test-plan.md, round 4](docs/usbuploader/device-test-plan.md#i-macos-one-person-with-a-mac)
- [ ] Linux: not run, the test laptop broke. One user reports the `dialout` fix works for them. If a machine turns up: first **without** `dialout` (the error names it, `UsbLinuxHelp` shows, its command and a restart connect), then a first connect right after the switch (the ModemManager wait). → [device-test-plan.md, G](docs/usbuploader/device-test-plan.md#g-linux)
- [ ] Bay Mud: Edge connects, his Chrome never gets MIDI access. Next: a Chrome Guest window. → [debugging_serialnotstarting.md](docs/usbuploader/debugging_serialnotstarting.md#round-3-bay-mud-oct-28)
- [ ] The damaged SD card from the device tests: not reproduced. → [device-test-plan.md](docs/usbuploader/device-test-plan.md)

**Other**
- [ ] Code health: one item per session, from the list below.
- [ ] Both decks on one MIDI channel: only Deck A responds, as the firmware checks A's channel first (`else if` in `_process_note_on` and `_process_cc`). The manual's MIDI › MIDI Channel section said "You can also specify the same channel for both decks" and now says "Give each deck its own channel: on a shared channel, only Deck A responds." Asked Vlad on PR #32 whether both decks should respond; if so, it's a small firmware change. Waiting on an answer. → [PR #32 comment](https://github.com/Synthux-Academy/Spotykach/pull/32#issuecomment-7970070271)
- [x] The wave sliding out from under the Slicer's markers on a zoom, on `fix/slicer-zoom-drift`: click-tested. The changelog entry comes with the release.
- [ ] *Pick slices* in Pitch and Denoise, *Find quiet* in the Cutter and Slice at sounds in the Slicer. Steps 1 to 4 done on `feat/pitch-layout`, `feat/pitch-slices`, `feat/denoise-slices` and `feat/find-quiet`, step 4 not click-tested. → [slice-tools-plan.md](docs/slice-tools-plan.md)
  - [ ] Click-test step 1, the pitch layout, on `feat/pitch-layout`:
    - [ ] A sliced drum loop, a part over one slice at +12: Preview, and the markers after it come earlier with the audio, each on its hit. Apply: the markers in the new version are the same.
    - [ ] A part over two slices at −12: the marker inside it stays on its hit, now twice as far from the part's start.
    - [ ] The hit at the start of a shifted part, and the one right after the part, keep their attack. The joins don't click.
    - [ ] The slider moved during a preview: the markers stay where the preview has them.
    - [ ] The shift now uses the Mangler's resampler: up an octave, the top end sounds cleaner than before, not duller. OK?
    - [ ] After a Pitch Apply, Normalize no longer says "Normalization has already been applied".
  - [ ] Click-test step 2, *Pick slices* in Pitch, on `feat/pitch-slices`:
    - [ ] A sliced loop, Pitch, *Pick slices*: the starting part in the middle goes, and a click on a slice adds it at the slider's value.
    - [ ] Three slices at +5, then one of them clicked and set to −3: Preview plays each at its own pitch, with the markers on their hits.
    - [ ] Shift+click two parts and move the slider: both change.
    - [ ] Delete or the part's bin removes the selected part. Ctrl+Z takes back a pick, and History names it.
    - [ ] Apply: the version is "Pitch (+7 st on 2 parts, -3 st on 1)", or whatever the shifts are.
    - [ ] A click on a picked slice selects it, where the Cutter would take it out. Delete takes it out. OK?
    - [ ] *Pick slices* off: double-click and dragging work as before.
    - [ ] The bin of a selected part stays still under the mouse, and a click on it removes the part. It shook before.
  - [ ] Click-test step 3, Denoise on picked slices, on `feat/denoise-slices`:
    - [ ] A sliced loop with hiss, Denoise, *Pick slices*: a click picks a slice, a second click takes it out. The button counts them, and Apply says "Apply to 2 slices".
    - [ ] Preview: the hiss goes only in the picked slices, with no click at their edges. Hear original switches it.
    - [ ] Hear removed plays only what is taken out of the picked slices.
    - [ ] Loop on: only the picked slices play, in turn, also during the preview.
    - [ ] From noise: with *Pick slices* off a double-click marks noise, with it on a click picks a slice, and both show.
    - [ ] Apply: "Denoised (…) on 2 slices", the slices stay for a second pass, and the file is up to date.
    - [ ] Ctrl+Z takes back a pick, and History names it. Reset Tool clears the picks.
    - [ ] No slices picked: Denoise works on the whole file, as before.
    - [ ] The CLEAN slices in light cyan and the NOISE parts in dark cyan look different enough. OK?
  - [ ] Click-test step 4, *Find quiet* and Sounds, on `feat/find-quiet`:
    - [ ] A take of four hits with silence between them: *Find quiet* marks the three gaps and both ends, 10 ms before each hit and 50 ms after its tail. Apply: the hits play one after the other, with no click at the joins.
    - [ ] A noisy take: the panel shows the noise floor. Level a few dB over it finds the gaps, and under it finds none.
    - [ ] Ctrl+Z takes back the whole Find. A second *Find quiet* changes nothing.
    - [ ] Drawn cuts stay, and a found part that overlaps one joins it.
    - [ ] The same take in the Slicer, Detect with Sounds: four slices, each marker on a hit. Then *Find quiet* and Apply in the Cutter: four slices, each marker on its hit just after a join.
    - [ ] Level changed in the Cutter shows the same in the Slicer.
    - [ ] Crossfade at 30 ms, then *Find quiet*: the hits keep their attack.
    - [ ] Detect's list reads "Hits: Auto" to "Hits: Aggressive", then "Sounds", under "Detect:". OK?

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

- **Editor:** stereo tools. A pitch shift that keeps the timing, next to varispeed ([slice-tools-plan.md](docs/slice-tools-plan.md#later)). Auto-save in place of Save, now that undo and History are there. Where a file came from (its pack, an import, a card) in an info block, in the header or above History.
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
