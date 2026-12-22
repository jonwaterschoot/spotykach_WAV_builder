# Roadmap and bugs

What's in progress, what's broken, and what's next. Finished work goes to [CHANGELOG.md](CHANGELOG.md). The detailed version of this list (until 2026-11-20) is in [docs/archive/roadmap-2026-11.md](docs/archive/roadmap-2026-11.md).

## Now

**USB**
- [ ] macOS, step 36: a Mac user connects once, first click, and sends Copy diagnostics. If it connects in about 3 s with "no answer to the first HELLO … reopening the port", remove `withHelloRetry` in [usbSession.ts](src/lib/usb/usbSession.ts). Don't rename "no serial port granted…" upstream, our step pattern matches it. → [device-test-plan.md, round 4](docs/usbuploader/device-test-plan.md#i-macos-one-person-with-a-mac)
- [ ] Linux: not run, the test laptop broke. One user reports the `dialout` fix works for them. If a machine turns up: first **without** `dialout` (the error names it, `UsbLinuxHelp` shows, its command and a restart connect), then a first connect right after the switch (the ModemManager wait). → [device-test-plan.md, G](docs/usbuploader/device-test-plan.md#g-linux)
- [ ] Bay Mud: Edge connects, his Chrome never gets MIDI access. Next: a Chrome Guest window. → [debugging_serialnotstarting.md](docs/usbuploader/debugging_serialnotstarting.md#round-3-bay-mud-oct-28)
- [ ] The damaged SD card from the device tests: not reproduced. → [device-test-plan.md](docs/usbuploader/device-test-plan.md)

**Other**
- [x] Click-test, in 4.8.0: done.
- [x] Normalize on parts, on `feat/normalize-parts`: click-tested. The changelog entry comes with the release.
- [x] Normalize staying open, on `feat/normalize-stays-open`: click-tested. The changelog entry comes with the release.
- [x] The Limiter's Normalize, on `feat/limiter-normalize`: click-tested. The changelog entry comes with the release.
- [x] Denoise in the editor, with Auto, From noise and Hear removed, and Hear original in Denoise, Automation, EQ, the Limiter and Normalize: click-tested, steps 1 to 6. The changelog entry comes with the release. → [denoise-plan.md](docs/denoise-plan.md)
- [ ] EQ on parts, and Loop over the parts. Steps 1 to 3 done on `feat/eq-parts-engine`, `feat/eq-parts` and `feat/loop-parts`, not click-tested. → [eq-parts-plan.md](docs/eq-parts-plan.md)
  - [ ] Click-test step 2, EQ on parts, on `feat/eq-parts`:
    - [ ] Two parts on a hissy loop, High at −12 dB: Preview, and only the parts lose their top. Hear original switches it.
    - [ ] A band at +12 dB: the edges of the parts don't click.
    - [ ] *Pick slices*: a click adds a whole slice as a part, again takes it out.
    - [ ] Ctrl+Z takes back a part, and History names it. With a band moved, undo stops as before.
    - [ ] Apply: "EQ (…) on 2 parts", EQ closes, the parts are gone, and Ctrl+Z goes back to before it.
    - [ ] Parts with all bands at 0: Apply is off, and the 10-band window's Apply says "No EQ changes to apply".
    - [ ] The 10-band window with parts: Preview, Hear original, and Apply on the parts only.
    - [ ] Parts with all bands at 0, then another tool: no question, and the parts are there when EQ opens again.
    - [ ] Reset Tool clears the parts, and Ctrl+Z brings them back.
  - [ ] Click-test step 3, Loop over the parts, on `feat/loop-parts`:
    - [ ] Normalize with two parts, Loop on, Play: only the parts play, in turn, and round again.
    - [ ] During Normalize's preview: the same, and Hear original switches while it loops.
    - [ ] A click on the wave between the parts: it plays on from the next part. In a part: from there.
    - [ ] One part: it loops on its own, with no gap at the wrap.
    - [ ] Loop off: the whole file plays again.
    - [ ] EQ with parts, and during its preview: the same as Normalize.
    - [ ] A part's edge dragged while the parts loop: the loop follows.
    - [ ] Loop off, a click on the wave in Normalize or EQ: the cursor goes there. Dragging a part doesn't move it.
    - [ ] The Loop tool and Trim still loop their selection as before.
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
