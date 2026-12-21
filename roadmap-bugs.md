# Roadmap and bugs

What's in progress, what's broken, and what's next. Finished work goes to [CHANGELOG.md](CHANGELOG.md). The detailed version of this list (until 2026-11-20) is in [docs/archive/roadmap-2026-11.md](docs/archive/roadmap-2026-11.md).

## Now

**USB**
- [ ] Device test round on firmware [1.4.1](https://github.com/Synthux-Academy/Spotykach/releases/tag/v1.4.1) (Nov 25, the first with `usb-transfer` on the device side too), one for both: `spotykach-transfer` 1.3.1 (the first on `usb-transfer`; pinned, local checks pass) and the `config.txt` fix. Connect, upload, download, `config.txt` over USB, then a USB build's `README.md` and `SK/project.json` in a card reader. → [device-test-plan.md, round 3](docs/usbuploader/device-test-plan.md#round-3-firmware-141-and-spotykach-transfer-131)
  - [x] Windows 11 (Nov 25): passed, `config.txt` applied on the device after a power cycle.
  - [ ] Linux: not run, the test laptop broke. One user reports the `dialout` fix works for them. Still open if a machine turns up: first **without** `dialout` (error names it, `UsbLinuxHelp` shows, its command and restart connect), then a first connect right after the switch (the ModemManager wait).
  - macOS: not tested, assumed to work unless reported
- [ ] Bay Mud: Edge connects, his Chrome never gets MIDI access. Next: a Chrome Guest window. → [debugging_serialnotstarting.md](docs/usbuploader/debugging_serialnotstarting.md#round-3-bay-mud-oct-28)
- [ ] `spotykach-transfer` 1.3.2 with `usb-transfer` 1.3.0 (Dec 21), and firmware [1.4.2](https://github.com/Synthux-Academy/Spotykach/releases/tag/v1.4.2). Done on `chore/spotykach-transfer-1.3.2`. → [device-test-plan.md, round 4](docs/usbuploader/device-test-plan.md#round-4-firmware-142-and-spotykach-transfer-132)
  - [x] Windows 11: steps 29 to 35 passed (Dec 21): connect, cable pull, push and pull, cue points, the firmware link.
  - [x] Fixed for 1.4.2, passed on a device: a slot with a lone slice marker at 0, or a marker less than 1 ms from the end, showed as changed and was sent again on every sync. 1.4.2 doesn't list those cue points, so slot files no longer carry them. Such a slot is written once more after the update.
- [ ] Upstream PRs to `usb-transfer`: both merged, on npm as 1.3.0 (Dec 14), in here through `spotykach-transfer` 1.3.2.
  - [x] [#2](https://github.com/Synthux-Academy/usb-transfer/pull/2) macOS first HELLO: a ~1 s first try, then a reopen in `handshake()`. CI passes. → [debugging_mac_first_hello.md](docs/usbuploader/debugging_mac_first_hello.md#proposal-for-the-package)
  - [x] [#3](https://github.com/Synthux-Academy/usb-transfer/pull/3) serial plug and unplug events as `onStep` lines in `connect()`. Optional. CI passes.
  - [x] `package-lock.json` has 1.3.0, and `npm run check:wav` passes.
  - [x] `withSerialEvents` removed from [usbSession.ts](src/lib/usb/usbSession.ts): the package logs the events now.
  - [ ] Ask a Mac user to connect once, first click, and send Copy diagnostics. If it connects in about 3 s with "no answer to the first HELLO … reopening the port", remove `withHelloRetry` in [usbSession.ts](src/lib/usb/usbSession.ts). Don't rename "no serial port granted…" upstream, our step pattern matches it.
  - [x] The `lib/usb-transfer` submodule in Spotykach is on 1.3.0 since firmware 1.4.2, so the Manager page has both too.
  - [x] Not proposed: a 4-byte alignment check in `spotykach-transfer`'s `checkUploadable`. Firmware 1.4.0 and later play misaligned audio (`Card::_read_from`), and USB uploads need 1.4.0. Ours in `usbBackend.validate` is removed (Nov 25).
- [ ] The damaged SD card from the device tests: not reproduced. → [device-test-plan.md](docs/usbuploader/device-test-plan.md)

**Other**
- [x] Build & Import: a Skip button for `config.txt` and for `README.md` with `SK/project.json`, in Simple and Advanced. Done on `fix/import-skip-card-files`. Click-tested (Dec 21).
  - [x] Import SD ▸ Import to pool: both are on Skip. Import, and the card's `README.md` and `config.txt` are still the other project's.
  - [x] Click → on `config.txt`: the README row says "With this build", and the count at the bottom goes up by two. Skip undoes both.
  - [x] Build SD: Skip on `config.txt` leaves the card's settings. The README is written with every build, as before.
- [x] Build & Import, fixed on the same branch. Click-tested (Dec 21).
  - [x] Open Import / Build and switch to Import SD: Import to pool is selected and nothing goes to the card. Back on Build SD, the standard build is selected again. A choice made by hand stays when switching.
  - [x] Take only `config.txt` into the project, no slots: the project has the card's settings, and the log says so.
  - [x] After any import from the card, Save shows unsaved changes. Before, closing or switching projects gave no warning.
- [x] Editor: cue points and cutting slices. Done on `feat/editor-cues`. Click-tested (Dec 21).
  - [x] Open a sliced file: its cue points show before any tool is open. **Cues** above the wave goes from lines to small marks to hidden, and the choice is still there after closing the editor.
  - [x] **Slicer / Cue** ▸ Cut slice: the slice's audio is gone, the other markers are still on their hits, and the version before it is in History.
  - [x] Cutter ▸ Pick slices: click slices to cut them, click again to keep them, then Preview and Apply.
  - [x] Type in a marker's time field with Delete and Backspace: only the text changes. Outside a field, Delete removes the marker under the mouse, or the start marker of the selected slice.
  - [x] A cut in the Cutter with the default crossfade: the slices behind it start on the hit. They were 10 ms late.
- [ ] Editor: undo and redo. Done on `feat/editor-undo`. Click-tested (Dec 21), except on a phone.
  - [x] Drag two markers, then Ctrl+Z twice: each press takes back one whole drag. Ctrl+Shift+Z or Ctrl+Y puts them back, and so do the buttons above the wave.
  - [x] Cut slice, then Ctrl+Z: the audio and all markers are back. Both versions stay in History.
  - [x] Draw cuts in the Cutter, Apply, then Ctrl+Z: the Cutter opens with the cuts still drawn, to change and apply again. The next Ctrl+Z takes back the last cut.
  - [x] The same for Automation and Pitch. Discard can be undone too.
  - [x] Move a marker, Save to File, then Ctrl+Z: the marker moves back, and the file is on the version before the save.
  - [x] Type in a marker's time field: Ctrl+Z there only changes the text.
  - [x] Hold Ctrl+Z: failed, it ran through all steps. Fixed on `fix/click-test-notes`, see below.
  - [x] Change the EQ and press Ctrl+Z: a message says undo doesn't cover it. Same for Trim/Fade, Limiter and Loop.
  - [x] Edit a slice from the Mangler's sequencer: Ctrl+Z works in the editor only. After closing it, in the sequencer again.
  - [ ] On a phone: Undo and Redo are at the end of the zoom row.
- [x] Studio: undo and redo on the tapes and in the pool. Done on `feat/tape-undo`. Click-tested (Dec 21).
  - [x] Move a slot, swap two, remove one, then Ctrl+Z three times: each press takes back one change, and a message names it. Ctrl+Shift+Z, Ctrl+Y and the buttons left of Save do the same.
  - [x] Delete a file that is in a slot, save the project, then Ctrl+Z: it is back in its slot and in its place in the pool, and it plays. Save and open the project again: still there.
  - [x] Select several slots or pool files and move or delete them: one Ctrl+Z takes back all of them.
  - [x] Edit a file, save the edit and close the editor, then Ctrl+Z: the file is on the version from before you opened it. The edits stay in History.
  - [x] Import from the card into slots, close the transfer window, then Ctrl+Z: the slots, the files and the `config.txt` settings are as before. The card is not touched.
  - [x] With one tape on screen, undo a change on another tape: Studio shows that tape.
  - [x] Type in the notes or a file name: Ctrl+Z there only changes the text.
  - [x] Record two or more parts into slots with one click: one Ctrl+Z takes them out again.
  - [x] After Clean Up Project, or after opening another project, Undo and Redo are off.
  - [x] Fixed on the same branch: a file deleted within a second of adding it to a slot stays deleted. On a window under 1180 px wide, the header's last buttons are on screen: the app's name makes way.
- [x] From the click-test notes (Dec 21). Done on `fix/click-test-notes`. Click-tested (Dec 21).
  - [x] Hold Ctrl+Z on the tapes, in the editor and in the Mangler's sequencer: one press is one step. The repeat comes from the system's keyboard settings, so the app ignores it.
  - [x] Move a slot, then Ctrl+Z: Save is off again. Save, undo, redo: on, then off. A changed note or setting keeps it on.
  - [x] Edit a file, close the editor and save: Save goes off. It stayed on before.
  - [x] `config.txt`: Cue points and One slice at a time are together under Slice mode, and the text behind ⓘ is larger.
  - [x] Editor: more room between Replace with recording and the ✕.
- [x] Lists of steps, and cleaning up versions. Done on `feat/undo-lists`. Click-tested (Dec 21).
  - [x] Studio: the arrow right of Undo and Redo opens the list. Click a step to go there, also to undone ones (struck through). It stays open while you move slots, and the slots show through it.
  - [x] The step that was saved says "saved". Going there turns Save off.
  - [x] Editor ▸ History ▸ Actions: every marker, cut, volume and pitch edit, and the versions between them. Click one to go there, also back over a version.
  - [x] Editor ▸ History ▸ Versions ▸ Clean up: keeps the original and the current version, or only the current one. Off when there is nothing in between.
  - [x] Keep only the current version, close the editor, then Ctrl+Z on the tapes: the original is back.
- [ ] From the second click-test notes (Dec 21). Done on `feat/undo-lists` (the link) and `feat/config-window`, not click-tested.
  - [ ] Editor ▸ History ▸ Versions ▸ Clean up: the dialog links to Clean Up Project, which closes the editor. With unsaved edits the link is off and says why.
  - [ ] `config.txt` window: drag an edge or the corner to resize it. Narrow, the file moves below the settings. Close and open it again, or reload: same size.
  - [ ] Its card and USB buttons are one row each, with Done on the right.
  - [ ] Studio at 820 px wide with USB on: the Settings button is on screen. Notes shows only its icon below 1024 px.
- [x] `config.txt`: Record right away (`rec_nw_a`/`rec_nw_b`) tested on a device, passed (Dec 15).
- [ ] News: the cue point modes (Ignore / Snap / Free) with a demo video.
- [ ] Sample Mangler: the "Later" items and checks on a real phone. → [mangler-v2-plan.md](docs/sample_mangler/mangler-v2-plan.md)
- [ ] Code health: one item per session, from the list below.

## Bugs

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

- **Editor:** stereo tools. Auto-save in place of Save, which needs undo and history first. Where a file came from (its pack, an import, a card) in an info block, in the header or above History.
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
