# Roadmap and bugs

What's in progress, what's broken, and what's next. Finished work goes to [CHANGELOG.md](CHANGELOG.md). The detailed version of this list (until 2026-11-20) is in [docs/archive/roadmap-2026-11.md](docs/archive/roadmap-2026-11.md).

## Now

**USB**
- [ ] Device test round on firmware [1.4.1](https://github.com/Synthux-Academy/Spotykach/releases/tag/v1.4.1) (Nov 25, the first with `usb-transfer` on the device side too), one for both: `spotykach-transfer` 1.3.1 (the first on `usb-transfer`; pinned, local checks pass) and the `config.txt` fix. Connect, upload, download, `config.txt` over USB, then a USB build's `README.md` and `SK/project.json` in a card reader. → [device-test-plan.md, round 3](docs/usbuploader/device-test-plan.md#round-3-firmware-141-and-spotykach-transfer-131)
  - [x] Windows 11 (Nov 25): passed, `config.txt` applied on the device after a power cycle.
  - [ ] Linux: not run, the test laptop broke. One user reports the `dialout` fix works for them. Still open if a machine turns up: first **without** `dialout` (error names it, `UsbLinuxHelp` shows, its command and restart connect), then a first connect right after the switch (the ModemManager wait).
  - macOS: not tested, assumed to work unless reported
- [ ] Bay Mud: Edge connects, his Chrome never gets MIDI access. Next: a Chrome Guest window. → [debugging_serialnotstarting.md](docs/usbuploader/debugging_serialnotstarting.md#round-3-bay-mud-oct-28)
- [ ] Upstream PRs to `usb-transfer`, sent to Vlad Nov 26. Both bump js to 1.2.0: the second to merge takes 1.3.0.
  - [ ] [#2](https://github.com/Synthux-Academy/usb-transfer/pull/2) macOS first HELLO: a ~1 s first try, then a reopen in `handshake()`. CI passes. → [debugging_mac_first_hello.md](docs/usbuploader/debugging_mac_first_hello.md#proposal-for-the-package)
  - [ ] [#3](https://github.com/Synthux-Academy/usb-transfer/pull/3) serial plug and unplug events as `onStep` lines in `connect()`. Optional. CI passes.
  - [ ] When merged and published to npm: `spotykach-transfer` takes `usb-transfer` `^1.1.0`, so `npm update @synthuxacademy/usb-transfer` here picks it up without a new `spotykach-transfer`. Check `package-lock.json` shows the new version, then `npm run check:wav`.
  - [ ] After #3 is in: remove `withSerialEvents` in [usbSession.ts](src/lib/usb/usbSession.ts), or every event shows twice in diagnostics.
  - [ ] After #2 is in: ask a Mac user to connect once, first click, and send Copy diagnostics. If it connects in about 3 s with "no answer to the first HELLO … reopening the port", remove `withHelloRetry` in [usbSession.ts](src/lib/usb/usbSession.ts). Don't rename "no serial port granted…" upstream, our step pattern matches it.
  - [ ] Ask Vlad to bump the `lib/usb-transfer` submodule in Spotykach, so the Manager page gets both too.
  - [x] Not proposed: a 4-byte alignment check in `spotykach-transfer`'s `checkUploadable`. Firmware 1.4.0 and later play misaligned audio (`Card::_read_from`), and USB uploads need 1.4.0. Ours in `usbBackend.validate` is removed (Nov 25).
- [ ] The damaged SD card from the device tests: not reproduced. → [device-test-plan.md](docs/usbuploader/device-test-plan.md)

**Other**
- [ ] Studio stuck on its spinner after a reload: fixed on `fix/studio-restore-spinner`, not click-tested. With a work folder connected, reload `/#/studio` a few times: Studio opens. The hang itself only reproduced with a faked IndexedDB, so the real check is that it doesn't come back.
- [ ] Audio recording → [recording-plan.md](docs/recording-plan.md)
  - [x] Steps 1 to 3, the window and Studio: done on `feature/record-window`, `feature/record-studio` and `feature/record-editor-library`. Tested Dec 3: works as intended, and Replace with recording stays in the editor's header.
  - [x] Step 4, Edit One File, Browse and the Sample Mangler: done on `feature/record-standalone`. Tested Dec 3: works as intended, Browse's pool header included. Phones not tried, none at hand; a narrow browser window looks right.
  - [x] Step 5, Split into parts and Snap to bars: done on `feature/record-faster-cutting`. Tested Dec 3: works as intended.
  - [x] Part markers by hand: done on `feature/record-part-markers`. Tested Dec 3: all works.
  - [x] Step 6, Tab or screen: done on `feature/record-tab-audio`. Tested Dec 3 on Windows: works as intended.
  - [ ] Step 7, `User_Library/` subfolders: done on `feature/library-subfolders`, not click-tested. Also fixes the SD library backup push deleting the backup's other files. Click-test with a work folder connected:
    - Save a recording to the User Library from Studio: it lands in `User_Library/Recordings/`. The Library folder field remembers a change, and an empty field saves at the root.
    - Save one from Browse or the Mangler: it lands in its folder the next time Studio opens.
    - Move a library file into a subfolder in Explorer, then Rescan Folder in the Library Manager: same file, tags kept, its folder shown in the list.
    - Sample Browser, Curated Library: the files are grouped by folder.
    - Rename a file that sits in a subfolder: it is renamed in place.
    - Library sync with a backup folder: the paths show, and a push keeps the backup files it doesn't push.
    - Workspace backup: `Library/` keeps the folders.
  - [ ] Step 8, Start at sound: done on `feature/record-threshold-start`, stacked on step 7, not click-tested. Click-test:
    - Tick Start at sound: the meter shows a line at -40 dB. Press R: Waiting for a sound. Play something: the take starts, with the first sound about 0.25 s in.
    - R while waiting goes back to Ready. The X closes the window without asking.
    - Tab or screen: tick it, press R, switch to the shared tab and press play there. The take starts at the sound.
- [x] The empty slot's choice without Synth: done on `chore/slot-choice-no-synth`. Tested Dec 3: the choice looks right with Sample Mangler and Record.
- [ ] The empty slot always asks: done on `chore/slot-choice-always-ask`, merged with the recording stack on Dec 3 before a click-test, as asked. Click-test: an empty slot shows the choice every time, also for someone who had ticked Remember this choice; Settings (System) and the Library Manager's settings tab no longer offer a browser choice reset.
- [ ] News: the cue point modes (Ignore / Snap / Free) with a demo video.
- [ ] Sample Mangler: the "Later" items and checks on a real phone. → [mangler-v2-plan.md](docs/sample_mangler/mangler-v2-plan.md)
- [ ] Code health: one item per session, from the list below.

## Bugs

- **Auto-save's recovery copy never comes back with a project folder connected.** Returning to Studio or restoring a session reloads the project from the folder over it, so the setting's promise ("a closed tab or a crash doesn't lose the open project") doesn't hold. Decide: offer to recover when the browser copy is newer than the folder.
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
- **Maybe:** `presets[]` from `generate-manifest.mjs`, project images, trash and undo, non-destructive editing (a different data model), right-click menus on cards, offline sample packs.
- **Long term:** desktop app, cloud sync, Studio on phones.

## Settled, don't reopen

- **Filename case:** SD writes `1.WAV`, downloads are lowercase, and the firmware reads both.
- **Restructure, not rebuild:** decided in v4.
- **Cleanup** stays in Project ▸ Advanced, not in the editor.
- **No auto-deploy:** pushing to main doesn't publish; `npm run deploy` does. Reasons in [deployment_guidelines.md](docs/deployment_guidelines.md) §2.
- **`storageNamespace.ts` stays:** 41 call sites, and it keys the saved folder handles.
- **Import and export (Nov 26):** a project file carries the original and the current version of each file, Replace on import overwrites after a confirmation, audio files stay an export choice, Browser Cache Mode warns and offers a work folder, and presets are made only through Prepare a submission. → [Decisions](docs/import-export-plan.md#decisions-2026-11-26)
