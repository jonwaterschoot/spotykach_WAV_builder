# Spotykach USB transfer: where the protocol comes from

The protocol code is the npm package [`@synthuxacademy/spotykach-transfer`](https://www.npmjs.com/package/@synthuxacademy/spotykach-transfer), maintained by Synthux next to the firmware (`web/spotykach-transfer` in [Synthux-Academy/Spotykach](https://github.com/Synthux-Academy/Spotykach)). WAV Builder keeps no copy of it.

| | |
| --- | --- |
| Package | `1.3.2` (Dec 21), pinned exactly in `package.json`, with `usb-transfer` 1.3.0: the macOS first-HELLO reopen and the serial plug and unplug lines, both ours ([#2](https://github.com/Synthux-Academy/usb-transfer/pull/2), [#3](https://github.com/Synthux-Academy/usb-transfer/pull/3)) |
| Tested on | 1.3.2: local checks only, not on a device yet ([round 4](../../../docs/usbuploader/device-test-plan.md#round-4-firmware-142-and-spotykach-transfer-132)). 1.3.1: Windows 11 (Nov 25, firmware 1.4.1). Linux: not tested here, one user reports the `dialout` fix works. macOS: not tested, assumed to work unless reported |
| Protocol | 1.x (the package's major version follows it; `connect()` refuses another major) |
| Firmware | 1.4.0 or later. [1.4.1](https://github.com/Synthux-Academy/Spotykach/releases/tag/v1.4.1) (Nov 25) is the first on `usb-transfer` on the device side too ([Spotykach #21](https://github.com/Synthux-Academy/Spotykach/pull/21)). [1.4.2](https://github.com/Synthux-Academy/Spotykach/releases/tag/v1.4.2) (Dec 21) lists only the cue points it slices by ([Spotykach #27](https://github.com/Synthux-Academy/Spotykach/pull/27)) |

The pin is exact so that a new package version comes in only through a deliberate bump, with the checks below. `npm update` doesn't move it.

## Three layers

**[`usb-transfer`](https://github.com/Synthux-Academy/usb-transfer)** (npm `@synthuxacademy/usb-transfer`, since November 2026): the transport, shared with other Synthux devices. A C++ half for the firmware (`lib/usb-transfer` in the Spotykach repo) and a JS half.
- Frames (12-byte header, CRC32), the base commands and statuses, the error classes
- The SysEx switch over Web MIDI, with time limits on MIDI access and opening
- Finding the granted port, waiting for the new one, the port picker, opening with retries (24 attempts for a fresh port on Linux, past ModemManager)
- HELLO and the protocol check, keep-alive, retries after a lost or broken frame. A fresh port that doesn't answer the first HELLO within 1 s is reopened and asked again
- The `onStep` lines, serial plug and unplug events included, and `defineDevice(spec)`: a device brings its USB IDs, MIDI name, magic, status texts and `Link` subclass

**`spotykach-transfer`**: what is Spotykach's own.
- `DEVICE` (`0483:5740`, `"SK"`, protocol 1.2) and `SkLink`: LIST, upload, download, remove, `config.txt`, small text files
- `parseConfig` / `formatConfig`, `inspectWav`, `checkUploadable`, `encodeWav`, `convertAudio`
- `connect` / `handshake` / `authorizePort` with `DEVICE` filled in

**WAV Builder** imports only `spotykach-transfer`, never `usb-transfer`.

**Changing the protocol side:** don't patch it here. Transport fixes go to `usb-transfer` (its `test/run.sh`). Spotykach-specific ones go to `web/spotykach-transfer` in the Spotykach repo (`tests/transfer/run.sh`, which loads `usb-transfer` from the `lib/usb-transfer` submodule: move that too when a fix needs a newer one). Then bump here.

## Files

- `usbBackend.ts`: `CardBackend` over the package's `SkLink`. LIST, a 4 KB header read plus a tail read (for our `ICMT` on files from 4.1.3 and earlier), upload checks, free space.
- `usbSession.ts`: one connection shared by the UI and the console; loads the package only when connecting.
- `flag.ts`: the Settings switch (`useUsbTransferEnabled`, `setUsbTransferEnabled`), and `?usb=1` / `?usb=0`.
- `devConsole.ts`: `window.skUsb` for hardware tests.

## What WAV Builder adds on top

| | Where it lives | Stays? |
| --- | --- | --- |
| macOS HELLO retry: a second plain `connect()` when the first HELLO goes unanswered (`withHelloRetry` in `usbSession.ts`) | here | No: `usb-transfer` 1.3.0 does it in `handshake()`. Remove ours once a Mac has connected that way. [Proposal](../../../docs/usbuploader/debugging_mac_first_hello.md#proposal-for-the-package) |
| Alignment check: removed Nov 25. Firmware 1.4.0 and later read misaligned audio safely, and USB uploads need 1.4.0. Only a card that later goes into a 1.3.x Spotykach could still hit it, with a file WAV Builder didn't export | — | Not needed |
| `ICMT` tail read, for our id and hash in files from 4.1.3 and earlier | here | Yes: `ICMT` is WAV Builder's own |
| Cue points: only the ones the device keeps go into a slot file (`slotCueFrames` in `slotFile.ts`). A cue less than 1 ms from the previous one or from the end is left out, and so is a lone cue. Firmware 1.4.2 doesn't count those in LIST, and our card snapshot compares that count | here | Yes: `encodeWav` writes every cue it gets |
| Diagnostics: the trace, step names matched from `onStep` text, "Copy diagnostics" | here | Yes |

Uploads take files WAV Builder already encoded, with our `ICMT` (id, hash) before the audio. The package's `checkUploadable` checks format, length and cue count.

## Bumping the package

1. Read the package diff, and `usb-transfer`'s if its version moved.
2. Step names: the `STEPS` patterns in `usbSession.ts` still match the package's `onStep` lines (a renamed line silently loses the step name in errors).
3. Fixes listed above as moving upstream: remove ours only once the published package has them.
4. `npm run check:wav`. If the firmware's `wav.cpp` or `service.cpp` changed, re-port them and update the commits pinned in `scripts/check-wav-header.mjs`.
5. Device test on Windows, macOS and Linux: connect, upload, download, `config.txt`. → [device-test-plan.md](../../../docs/usbuploader/device-test-plan.md)
6. Update the table at the top.
