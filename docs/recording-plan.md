# Audio Recording Plan

Dec 3, 2026 · Jon (revised the same day after a review against the code)

## Goal

Add live audio recording across the app so users can capture microphones, audio interfaces, virtual loopback devices, and Chromium tab or desktop audio directly into 48 kHz WAV samples. The main case for this app is resampling: Spotykach out, into an audio interface, recorded, cut, and back into slots.

Core rules:
- **Chromium desktop first, phones supported.** `getUserMedia()` and `AudioWorklet` work in Chrome and Edge on desktop, Chrome on Android, and Safari on iPhone and iPad (iOS 14.5+; Chrome on iOS uses the same WebKit engine). `getDisplayMedia()` tab and desktop audio is an extra source shown on Chromium desktop only.
- **One shared Record & Cut window.** Every entry point opens the same modal component instead of adding miniature recorders to individual toolbars or panels.
- **Never save an untrimmed raw take by accident.** Recordings stay in RAM inside the Record & Cut window. Users extract one or more cuts from a take, and only the cut audio is encoded and written to a slot, pool, or library.
- **Never lose a take by accident either.** Closing the window, pressing Escape, leaving the page, or a device dropping out never discards a take with no saved cut without asking (see "Take safety").
- **Separate modules.** The capture engine and modal live under `src/lib/audio/` and `src/components/record/`, not in `App.tsx`. Reuse `sanitizeFileName` and `claimFileName` (`src/utils/fileName.ts`), `useEscapeKey` (`src/shell/escapeStack.ts`), `encodeWAV`, `detectHits`, and `SmartTagInput`.
- **Don't rebuild the editor.** The Record & Cut window picks ranges and extracts them. Fine trimming, fades, normalizing and slicing stay in `WaveformEditor` and `LooseFileEditor`, where they already exist.

## 1. Capture engine (`src/lib/audio/`)

### Sources

- **Input device (`getUserMedia`):** Covers microphones, USB/Thunderbolt audio interfaces, hardware loopback channels, and virtual cables (VB-Cable, BlackHole, PipeWire monitor sources). Remembers the last selected `deviceId` in `appStorage`.
- **Tab or desktop audio (`getDisplayMedia`, Chromium desktop only):** Opens the browser's share picker with `getDisplayMedia({ video: true, audio: { suppressLocalAudioPlayback: false }, systemAudio: 'include' })`. `systemAudio` is a top-level option, not part of `audio`. Stops the video track right after selection and keeps only the audio track. Tab audio works on every desktop OS. Whole-system audio depends on OS and Chrome version: check current Chrome release notes before writing the OS hint text, and don't ship version numbers we haven't confirmed.

### Permissions and privacy

- Ask for microphone permission only when the user clicks Record or Turn on input, never when the window opens. An input the browser already allows opens with the window, without a prompt, so the meter shows levels before Record.
- Call `enumerateDevices()` only after permission is granted. Device labels are empty before that, and listing early adds nothing.
- Store only `deviceId` and the channel mode per device in `appStorage`. No device labels.
- Show one line in the window: "Audio stays in this browser until you save a cut."

### Audio pipeline

- **Constraints:** `channelCount: 2`, `echoCancellation: false`, `noiseSuppression: false`, `autoGainControl: false`. Without `channelCount: 2` some devices arrive as mono. Voice processing sums to mono, clips transients, and pumps gain. Check on an iPhone whether Safari honours all three DSP-off constraints.
- **Channel mode:** `Stereo (1+2)`, `Mono (L)`, `Mono (R)`, `Mono (L+R)`. Default `Stereo (1+2)` on first use, remembered per `deviceId`. A single mic or guitar on input 1 of an interface arrives on the left channel only; `Mono (L)` duplicates it to both sides instead of recording it hard-panned.
- **Inputs 3 and up:** Chrome generally exposes only the first two channels of a multi-channel interface. The help text says so: route the source to inputs 1/2 or use the interface's loopback/mix channel.
- **Lossless PCM via `AudioWorklet`:** `audioContext.createMediaStreamSource(stream)` feeds a small `AudioWorkletProcessor` that posts raw float32 chunks. No `MediaRecorder`, which encodes lossy Opus or AAC.
- **Sample rate:** The `AudioContext` runs at the device's rate (often 44.1 kHz on phones and some interfaces). Each cut is resampled to 48 kHz with `audioProcessor.resample` and encoded with `encodeWAV` (stereo 32-bit float), like every other file in the app. Phones use the same output format.
- **Mono in RAM:** the mono channel modes keep one channel in RAM, on every device. The saved cut is still stereo 32-bit float via `encodeWAV`.
- **Clip indicator:** A peak-hold clip light per channel that stays lit until clicked. The browser can't set the hardware input gain, so the user has to see when they clipped.
- **Feedback prevention:** Never connect the captured stream to `audioContext.destination` by default. Opt-in monitor toggle for `getUserMedia()` inputs only, off for `getDisplayMedia()`. Monitoring through the browser adds latency; the help text points to the interface's direct monitoring instead.

### Take safety

- **Close guard:** Escape, the X, clicking outside, and "Record new take" ask before discarding a take that has no saved cut. Escape is wired through `useEscapeKey`, so the guard lives in its handler.
- **Leaving the page:** A `beforeunload` guard is active while a take with no saved cut exists.
- **Device dropped mid-take:** When the track ends (`ended` event: interface unplugged, share stopped from the browser bar, permission revoked), stop recording, keep what was captured, and open the Cut view with a notice.
- **Screen lock on phones:** Hold a Screen Wake Lock (`navigator.wakeLock`) while recording. A hidden tab may stop the microphone, especially on iOS; if `visibilitychange` fires mid-take, keep what was captured and show a notice when the tab returns.

### Live waveform and memory budget

- The worklet computes min/max peak pairs per block (about 40 per second) and posts them with the PCM chunks.
- A `<canvas>` draws the growing waveform, a stereo peak meter, the elapsed time, and a 42 s marker for the Spotykach per-slot limit.
- Stereo 48 kHz float32 uses about 384 KB/s (23 MB per minute). The take stays as a list of `Float32Array` chunks. Cuts and audition copy only the selected range; the whole take is never joined into one `AudioBuffer`, which would double the peak memory.
- Soft cap: 5 min on desktop, 2 min in phone mode, with a warning in the last 30 s and auto-stop at the cap.

## 2. The Record & Cut window

All recording happens in one modal (`src/components/record/RecordModal.tsx`) with two states sharing the same waveform area.

### One contract for every host

The modal knows nothing about slots, pools or libraries. The screen that opens it passes a list of save targets, and the modal calls back with each cut:

```ts
interface RecordTarget { id: string; label: string; primary?: boolean; keepsOpen?: boolean; disabledReason?: string; slot?: boolean }
interface RecordedCut { buffer: AudioBuffer; name: string; tags: string[] }
onCut(target: RecordTarget['id'], cut: RecordedCut): Promise<string | void>
```

`buffer` is already 48 kHz stereo. `onCut` may return where the cut went ("Blue tape, slot 4") for the window's list of saved cuts. `slot` marks a Spotykach slot, for the 42 s warning. The host encodes it, makes the `FileRecord`, and decides where it goes. That keeps the per-screen wiring to one callback and a target list.

### State A: Ready / Recording

- Source selector (`Audio input`, plus `Tab or screen` on Chromium on a computer), from step 6.
- Device dropdown, channel mode, live input meter with clip lights (active before Record so levels can be checked), and the optional monitor toggle.
- Record / Stop button (Space or R).
- Live waveform with elapsed time and the 42 s line.

### State B: Cut & Extract (after Stop)

- The take stays in RAM. Nothing is in IndexedDB, the project, or on disk yet.
- Waveform with zoom, click-to-play, loop audition of the selection, and draggable start/end handles.
- **Split into parts:** cuts the selection into a chosen number of parts, at sounds or of equal length, or at markers placed by hand, and lists them. At sounds, `detectHits` (`src/mangler/hits.ts`) finds where sounds start, on zero crossings. The user unticks the parts to skip and sends the rest to a target in one action.
- **Snap to bars:** with a BPM typed in, the handles snap to bar lengths, using the same bar maths as the editor's loop tools.
- **De-click:** a single toggle, on by default, that applies a 5 ms fade at both ends of each cut. Longer fades and shaping stay in the editor.
- Selection length readout with a soft warning above 42 s when the target is a Spotykach slot. Applying is still allowed; the device plays the first 42 s and the file can be trimmed later in the editor.
- **Multiple cuts from one take:** targets marked `keepsOpen` save the selection and leave the window open, so the user can move the handles and extract the next part or loop.
- **Trim-only save rule:** every target encodes only `take[selStart..selEnd]`.
- **Names:** editable base name (default `Recording YYYY-MM-DD HH-MM`) and `origin: 'Recorded'`. Each cut's name is made unique against the names already in the project pool and user library, not only against earlier cuts from this take. `saveUserLibraryToDirectory()` matches library files by name and deletes files it doesn't expect, so two cuts named the same would overwrite each other on disk.
- "Record new take" returns to State A, with the close guard.

## 3. Entry points

| Surface | Where Record lives | Primary target | Other targets |
| :--- | :--- | :--- | :--- |
| **Studio: empty slot** (`BrowserChoiceModal.tsx`) | Bottom row beside `Sample Mangler` | Assign to this slot | Assign to next empty slot; Send to Project Pool; Save to User Library |
| **Studio: Project Pool** (`FileBrowser.tsx`) | Compact `Record` button in the pool header | Add to Project Pool (`isParked: true`) | Assign to next empty slot; Save to User Library |
| **Studio: Waveform Editor** (`WaveformEditor.tsx`) | `Replace with recording` button in the editor header, not in `EditorToolPicker` | Replace this slot's file (new `FileRecord`, new `id`) | Send to Project Pool; Save to User Library |
| **Studio: Sample Browser & Library Manager** (`SampleBrowser.tsx`, `LibraryManager.tsx`) | `Record` button in the `My Library` view and the `LibraryManager` Upload tab | Save to User Library (tags + name) | Add to Project Pool (when opened from Studio) |
| **Hub: Edit One File** (`EditorMode.tsx`) | `Record audio` button below the dropzone, next to `Open a slot from the Spotykach` | Open in `LooseFileEditor` | Add to Browse Pool |
| **Browse Samples** (`BrowseMode.tsx`) | `Record` button in the temporary pool header | Add to Browse Pool | Save to User Library (`pendingDiskWrite: true`) |
| **Sample Mangler** (`MangleMode.tsx`) | `Record` button in the `Sources` station next to local files and packs | Add to Sources | Add to Slices; Save to User Library |

"Assign to next empty slot" fills empty slots in order on the tape the window came from, starting at its slot and wrapping, and keeps the window open. One long resampling take can fill several slots without reopening the window. When no slot is empty, the target is disabled with the reason as its tooltip.

### Rollout order

Ship the window from the empty slot and the Project Pool first, click-test it, then add the other entry points. Each later entry point is a target list and an `onCut` handler.

### Places intentionally excluded (no duplicates)

- **`SampleBrowser` in `picker` mode (inside Mangler):** Mangler's `Sources` station has the Record button one click up.
- **Hub screen:** No seventh door. Recording is one click inside Edit One File, Browse Samples, Mangler, and Studio.
- **`EditorToolPicker`:** Its items are edit tools with an "unapplied changes" state. Replacing the whole file is a different kind of action and gets its own button.
- **Occupied `SlotCard` buttons:** Replacing an occupied slot goes through the editor's `Replace with recording` button (which shows the replacement warning) or clearing the slot first.

### Editor replacement safety and IDs

When `Replace with recording` is used on an occupied Studio slot:
- A banner at the top of `RecordModal`: applying replaces the file loaded in this slot.
- A checkbox **"Keep current file in Project Pool"**, on by default. When the file is used in another slot it stays in the project anyway, and the checkbox is hidden. On apply, the old `FileRecord` gets `isParked: true` and keeps its full version history.
- The cut always becomes a **new `FileRecord` with a new UUID** and a fresh version history (`Original` = the cut). The slot points to the new `id`. The old file's versions are never overwritten or appended to.
- In `LooseFileEditor` (Edit One File or Browse pool), the same notice with an option to copy the current loose file to the Browse pool first.

### Phones: in-app recording and the system recorder

In-browser recording works on both Android (Chrome) and iPhone/iPad (Safari, and Chrome on iOS). It is not Android-only.

Compared with a recorder app picked through the file input:

| | In-app (`getUserMedia`) | System recorder app, then pick the file |
| :--- | :--- | :--- |
| Quality | Lossless, DSP off where the browser allows it | Usually AAC/m4a, often with gain control and noise suppression |
| Steps | Record, cut, save in one window | Record, save, switch back, pick the file |
| iPhone | Works | The file input opens Files; Voice Memos recordings must be shared to Files first |
| Long takes, screen off | Stops when the tab is hidden or the phone locks | Keeps recording |
| Memory | Capped at 2 min in phone mode | Limited only by storage |

In-app recording is the default on phones. The `<input type="file" accept="audio/*">` inputs in Mangler, Edit One File and Browse stay as they are, for long takes and field recordings. The Record window's help text on phones says: "For takes longer than 2 minutes or with the screen off, use your phone's recorder app and open the file here."

Check on real devices before shipping phone support:
- iPhone: DSP-off constraints honoured; mono or stereo from the built-in mic; playback volume while the mic is open (iOS switches the audio session and can lower output); a USB-C interface shows up as an input.
- Android: the take survives a screen lock with the wake lock held; a USB audio interface shows up as an input.
- Both: a phone call or another app taking the mic mid-take ends the track and lands in the Cut view with what was recorded.

## 4. Saving to User Library, tags, and workspace folders

Before step 7, `saveUserLibraryToDirectory()` in `src/utils/exportUtils.ts` wrote files flat inside `<workFolder>/User_Library/`, matched them by file name, deleted files it didn't expect, and skipped subdirectories (`entry.kind !== 'file'`). Organization inside `My Library` in `SampleBrowser.tsx` relied on `FileRecord.tags`.

### Phase 1: User Library with tags (no storage changes)

- When saving a cut to User Library, show the editable name and `SmartTagInput` pre-filled with the `recorded` tag.
- Inside Studio, update `userLibrary` state and write to `<workFolder>/User_Library/` on the normal library save cycle.
- Outside Studio (Browse mode, Mangler, Edit One File), write to the IndexedDB `user-library` store with `pendingDiskWrite: true` (the path `saveResultsToLibrary` in `src/mangler/save.ts` already uses). Studio writes the file to `<workFolder>/User_Library/` the next time it opens.
- Names are unique across the library (see "Names" above).

### Phase 2: `User_Library/Recordings/` subfolders (separate step, after recording ships; done in step 7)

Save recordings under `<workFolder>/User_Library/Recordings/` (with an optional custom subfolder under `User_Library/`), keeping the `recorded` tag and any custom tags.

This changes how every library file is identified, not only recordings, so it gets its own step branch and click-test. Recording does not depend on it; until it lands, recordings save flat with the `recorded` tag.

Required changes:
- `saveUserLibraryToDirectory()`: resolve nested paths (`Recordings/file.wav`), create subdirectories as needed, and walk subdirectories when pruning instead of skipping them.
- `LibrarySyncModal.tsx`, Smart Scan in `App.tsx`, and `LibraryManager.tsx`: walk `User_Library/` recursively and key files by their path under `User_Library/` instead of by file name.
- Anything else that matches library files by name: find every place before starting, including project files and backups.
- Existing flat files at the root of `User_Library/` stay valid with no migration.

## 5. Implementation steps

One step branch each, click-tested before the next.

1. **Capture engine and window**
   - [x] `src/lib/audio/recorderWorklet.ts` and `src/lib/audio/audioRecorder.ts`: `getUserMedia`, device list after permission, channel mode, DSP-off constraints, peak stream, chunked take, range copy, resample to 48 kHz.
   - [x] `src/components/record/RecordModal.tsx`: target/`onCut` contract, device picker, meter with clip lights, live waveform with 42 s line, Cut view with handles and audition, de-click toggle, unique naming, RAM cap, take safety (close guard, `beforeunload`, track `ended`, wake lock).

   **Done on `feature/record-window`** (`ff77ef0`, `3256f74`, `b155dcb`, `ea6018f`), stacked on `docs/recording-plan`. Not click-tested: the window has no entry point until step 2, so both are click-tested together. Checked in headless Chrome with its fake microphone: record, stop, select, audition, 48 kHz cuts, unique names, the close guard and the length cap. Where it went past or short of the step:
   - [`takePlayer.ts`](../src/lib/audio/takePlayer.ts) plays a range 4 s at a time, each segment starting on the sample, so a long take is never copied whole for audition.
   - There was no `sanitizeName`. The Library Manager's file name sanitizer and the Sample Mangler's "-2, -3" loop moved to [`fileName.ts`](../src/utils/fileName.ts) and recording uses both.
   - The mono modes keep one channel on every device, not only in phone mode.
   - An input the browser already allows opens with the window, for the meter.
   - `ConfirmModal` takes a `layerClass`, so the discard question shows above the window.
   - `formatSeconds` read 119.6 s as 1:60. Fixed; the Sample Mangler's readouts use it too.
2. **Studio: empty slot and Project Pool**
   - [x] `Record` in `BrowserChoiceModal.tsx` and the `FileBrowser.tsx` pool header, with "Assign to next empty slot", Pool and Library targets.

   **Done on `feature/record-studio`** (`c4eb03f`, `669d271`), stacked on step 1's branch, not click-tested yet. Where it went past or short of the step:
   - The pool header's Record is a mic icon: with a label, the header wrapped once the pool had files.
   - Add to Project Pool keeps the window open too. Only Assign to this slot closes it.
   - Project files are named like uploads (capitals, no `.wav`); library files keep the cut's file name. A cut's name is unique against both.
3. **Studio: editor and library**
   - [x] `Replace with recording` in `WaveformEditor.tsx`, with the replacement banner, "Keep current file in Project Pool", and the new `FileRecord` ID.
   - [x] `Record` in `SampleBrowser.tsx` (`My Library`) and `LibraryManager.tsx` (Upload tab), with `recorded` + custom tags.

   **Done on `feature/record-editor-library`** (`38e7f1b`, `43567ba`, `356810c`), stacked on step 2's branch. Steps 1 to 3 click-tested Dec 3: they work as intended. Checked in headless Chrome with its fake microphone: two replacements (Keep on, then cleared), and a cut into the library from each library entry point. Where it went past or short of the step:
   - The button is in the editor's header, as written above, and stays there (see Decisions).
   - `RecordModal` takes a `banner` from the host; [`ReplaceNotice.tsx`](../src/components/record/ReplaceNotice.tsx) is the editor's. With Keep cleared it says the file and its versions leave the project. It also says when the editor has unsaved edits, which are lost.
   - Playback in the editor fades out before the window opens; the browser's and the Library Manager's previews stop.
   - The editor reopens on the new file (`key` on the file's id), so no edit state carries over from the old one.
   - The browser calls `My Library` "Curated Library". Record sits in its banner, where a pack has Copy link.
   - After a click on a checkbox (Monitor, De-click, Keep), R didn't record and Space toggled the box. Fixed for every host.
4. **Standalone modes and Mangler**
   - [x] `Record audio` in `EditorMode.tsx` (opens the cut in `LooseFileEditor` or adds it to the Browse pool), with replacement in `LooseFileEditor`.
   - [x] `Record` in `MangleMode.tsx` (`Sources` station: Add to Sources / Add to Slices; mono RAM in phone mode). No button in `SampleBrowser` `picker` mode.
   - [x] `Record` in `BrowseMode.tsx` (temporary pool, optional User Library save via `pendingDiskWrite`).
   - [ ] Phone checks from "Phones" above, on an iPhone and an Android phone. Not run: no phones at hand. A narrow desktop window looks right.

   **Done on `feature/record-standalone`** (`4db5ae3`, `a6c9fd3`, `5f0eef3`, `a8b5768`), stacked on step 3's branch. Click-tested Dec 3 on desktop: works as intended. Checked in headless Chrome with its fake microphone: each target on each screen, two replacements in each loose editor (Keep on, then cleared), and Escape. The phone checks need real phones. Where it went past or short of the step:
   - Targets use each screen's words: Add to the temporary pool, Add to the source pool, Add to the slice pool.
   - The loose editor's Replace window has one target, Replace this file. Keep is on by default: in Edit One File it puts the old file in the temporary pool, in Browse's editor it moves the old entry to the end of the pool. The cut takes the entry's place, so its slot on the grid. A file already added to the pool from Edit One File stays there.
   - In Edit One File, a slot opened from the card keeps its slot after a replacement, so Send offers it first.
   - [`ReplaceNotice.tsx`](../src/components/record/ReplaceNotice.tsx) takes its words from the host, so Studio and both loose editors share it.
   - Library cuts outside Studio are made unique against the library store as it is when saved, as the Mangler's results are.
   - Browse's Record is a mic icon, as in Studio's pool. Below 1280 px wide the pool's title wraps once Empty pool shows; the buttons stay on one line.
   - Recordings count as the user's own files in the Mangler (`LOCAL_ORIGINS`): the Files filter shows them and their license is open.
   - The Mangler inside Studio has no library target, like its other routes out of the project.
   - Mono RAM needed nothing here: step 1 keeps one channel in the mono modes on every device.
5. **Faster cutting**
   - [x] "Split into parts", at sounds with `detectHits`, or of equal length.
   - [x] "Snap to bars" with a BPM field.
   - [x] Part markers placed by hand (added Dec 3).

   **Done on `feature/record-faster-cutting`** (`ffceebb`, `6a1b506`, `44dabc3`), stacked on `chore/slot-choice-no-synth` (`65f0c88`, the empty slot's choice without Synth), which is stacked on step 4's branch. Tested Dec 3: works as intended. Checked in headless Chrome with its fake microphone, whose test tone beeps every half second: up to 4 parts at sounds gave 4 and up to 16 gave the 9 beeps, a typed 7 gave 7 equal parts, 4 equal parts of 4 bars at 240 BPM were a bar each, 4 parts filled 4 Studio slots in one click, single-cut targets were greyed out with several parts ticked, and every snapped drag at 240 BPM landed on bars. Where it went past or short of the step:
   - Split into hits became Split into parts on Dec 3: single hits are seldom what a Spotykach slot or the library wants, and a take of 85 hits would make 85 files. The count is chosen as in the editor's slicer: 2, 4, 8, 16, or typed up to 64.
   - At sounds, the first part starts at the first sound, so the silence before it is left out. The others start where a sound starts after the longest pauses, the clearest attack first among equal pauses, so a take of phrases splits into phrases. Fewer sounds than asked give fewer parts.
   - Equal parts divide the selection evenly and show their length, in bars with a BPM. Snapped to whole bars, a count that divides them gives parts of whole bars.
   - No sensitivity setting: the count does that job. The detector runs sensitive, with starts at least 100 ms apart.
   - Parts run end to end, so the pause after a phrase stays at the end of its part. Trim it in the editor.
   - Split works on the selection, which is the whole take until you change it, so a part of a take can be split on its own.
   - With parts listed, each target saves the ticked parts, one file each. A target that closes the window (Assign to this slot, Open in the editor, Replace) takes a single part. A failure partway unticks the parts already saved.
   - De-click fades a part at a sound only at its end: its start is on a zero crossing, and a fade-in would soften the attack. Equal parts fade at both ends.
   - The detector gets a mono copy of the selection, handed to its worker without a second copy, so the take is never joined at full size.
   - Studio's Assign to next empty slot remembers the slots it filled while the window is open. Without that, a run of parts saved in one click would all look up the same slot.
   - In the Mangler each part becomes its own source and slice. The Mangler's own hits dialog on a source keeps one source with many slices.
   - Snap to bars fits the length, not the position: the start stays where it is put, and a dragged handle lands whole bars of 4/4 from the other one. The BPM is typed, not detected, and isn't kept between windows.

   **Part markers done on `feature/record-part-markers`** (`6dcf3c2`), stacked on step 5. Tested Dec 3: all works. Checked in headless Chrome with the fake microphone: M twice while playing split the take at both points, a dragged marker kept its part unticked, double-clicks added and removed markers, a part's × joined it to the one before, Custom came back after At sounds, a marker dragged at 240 BPM landed on a bar, and the top strip still moved the selection's start where a marker sat on it. How it works:
   - Custom is a third way to split, next to At sounds and Equal. Any marker edit turns the split Custom, and Custom keeps those markers while the other two are looked at. Splitting the selection again in Custom keeps the markers inside it.
   - Drag a marker to move it, double-click to add or remove one, as in the editor's slicer. M while playing marks the playhead, and with no parts shown it splits the selection there.
   - The first marker can't be removed: it is where the parts begin. Untick a part to leave it out; unticking the last stands in for an end marker.
   - A marker stays at least 20 ms from its neighbours and from the end. With a BPM it lands on bar lines counted from the start of the split.
   - Below the top 16 px a marker is grabbed before the selection's handles. In that strip, where the handles' squares are drawn, the handles win.
   - A marker moved or added by hand is off a zero crossing, so de-click fades its part at both ends.
   - A double-click on the waveform also plays from there, as every click does.
6. **Tab / Desktop Audio**
   - [x] `getDisplayMedia` source on Chromium desktop, with OS hints confirmed against current Chrome release notes.

   **Done on `feature/record-tab-audio`** (`df70f8f`), stacked on the part markers. Tested Dec 3 on Windows: works as intended. Checked in headless Chrome, whose fake picker shares the whole screen with a test tone: the share's audio filled a take, R with no share open asked first and then recorded, Record new take waited for a new share, a share without audio and a cancelled picker gave their messages, a share ended mid-take kept the take, and a window opened on a remembered Tab or screen didn't open the picker. A real tab share can't run headless.

   What Chrome's pages say, read Dec 3, 2026:
   - The [screen sharing controls](https://developer.chrome.com/docs/web-platform/screen-sharing-controls) page confirms `systemAudio` (Chrome 105, default `include`), `selfBrowserSurface` and `surfaceSwitching` (107), and `monitorTypeSurfaces` (119). The [Chrome 141 notes](https://developer.chrome.com/release-notes/141) add `windowAudio`. Neither gives a list by OS.
   - Tab audio on every desktop OS and whole-screen audio on Windows and ChromeOS is long-standing behaviour. A [third-party test](https://blog.addpipe.com/getdisplaymedia-allows-capturing-the-screen-with-system-sounds-on-chrome-on-macos/) (Feb 2026) found whole-screen audio on a Mac from Chrome 141 with macOS 14.2; no Chrome note confirms it, so the tip says "on a Mac only with recent Chrome and macOS", without numbers. Nothing says Linux gets system audio, and the tip says it doesn't.

   How it works:
   - The Source choice shows on Chromium on a computer (`getDisplayMedia` and `navigator.userAgentData`, which only Chromium has), not in phone mode. It is remembered.
   - Choosing Tab or screen opens Chrome's picker at once, from that click. A window opened on it waits for Choose what to share or Record. After a take the share ends, as a microphone closes, and the next take asks again.
   - The video track stops at once; Chrome's sharing bar stays up while the audio runs. A share with no audio track is refused with what to tick, worded for a tab or a screen.
   - This app's tab isn't offered (`selfBrowserSurface: 'exclude'`), so its playback can't end up in a take. Chrome's Share this tab instead is off (`surfaceSwitching: 'exclude'`): with the video track stopped it is untested, and Share something else does the same.
   - `windowAudio` isn't set. Its values differ between Chrome's notes and other references, and a value Chrome doesn't know would make the call throw.
   - No Monitor for a share: the tab or system plays out loud as usual (`suppressLocalAudioPlayback: false`). Channels work as for an input, remembered for shares.
   - Only `ended` (a closed tab, Stop sharing) stops a take from a share. A muted share track records silence, where a muted microphone stops the take.
7. **`User_Library/` subfolders** (independent of recording)
   - [x] Recursive library support (section 4, phase 2) and `User_Library/Recordings/` as the default for recordings.

   **Done on `feature/library-subfolders`** (`385ad85`), from main. Tested Dec 3: all works. Checked in headless Chrome with the browser's private file system (OPFS) as the work folder:
   - files two subfolders deep were read with their folders
   - cuts were saved into `Recordings/`, into `recordings\takes` (which joined `Recordings/takes`) and at the root
   - a file put there mid-session survived the next save
   - a file moved to another folder kept its record
   - the Sample Browser grouped the files by folder
   - the missing list showed a file's path, and Recover wrote the file back there
   - a rename in a subfolder renamed the file in place

   How it works:
   - `FileRecord.folder` holds the path under `User_Library/` (`Recordings/takes`), absent at the root. Files are found on disk by path, compared without case. Names stay unique across the whole library, so two folders never hold one name.
   - The folder save deletes only a file the library had at its previous save and no longer has. It used to delete every file at the root it didn't expect, so the SD backup push, which passes only the files it pushes, wiped the rest of the backup. A file put in `User_Library/` by hand now stays, and the next scan adds it. The first save after a load has nothing to compare with and deletes nothing.
   - A scan matches a record whose path is gone to the one file with its name in another folder, so files moved around in Explorer keep their tags and versions. Two such files mean a copy, and the record shows as missing.
   - The Record window shows a Library folder field when a target saves to the User Library. It defaults to `Recordings`, is remembered, and is empty for the root. `/` or `\` make subfolders, and each part is cleaned like a file name. A folder that matches one the library has, apart from case, takes the library's spelling.
   - A recording saved outside Studio keeps its folder in the browser and is written there when Studio next opens.
   - The workspace backup's `Library/` keeps the folders.
   - Also fixed: a rename in the Library Manager removed the old file while the record still read its audio from it, so the browser's copy of the library failed to save until the next rescan.
8. **Optional extras**
   - [x] Threshold auto-start (wait for audio above `-40 dB`).
   - [ ] Short count-in. Not asked for.

   **Start at sound done on `feature/record-threshold-start`** (`ac775a1`), stacked on step 7. Tested Dec 3: all works. Checked in headless Chrome, with the microphone swapped for a stream the test fed:
   - R waited through silence, and R again went back to Ready with no message
   - a tone at -46 dB didn't start the take, one at -26 dB did
   - the first sound sat about 0.3 s into the take
   - closing the window while waiting asked nothing
   - an input that ended while waiting went back to Ready with the input message
   - the box was remembered

   How it works:
   - The worklet posts its blocks of about 25 ms as always. While waiting, the recorder keeps the last 0.25 s of them in RAM and checks each block's peak: the recorded side in a mono mode, the louder side otherwise. The first block at -40 dB or above starts the take, with the kept blocks in front. So the sound starts 0.25 to 0.275 s into the take.
   - -40 dB is fixed, shown as a line on the meter. An input whose noise sits above it starts at once.
   - The timer, the take limit and the default name start at the sound. The screen stays awake while waiting, as while recording.
   - A muted input keeps waiting. An input that ends goes back to Ready. On a phone, hiding the tab stops the waiting, as it stops a take.

## Decisions (Dec 3, 2026)

- **Workspace folder:** Recordings saved to the library go into `User_Library/Recordings/` (with optional custom subfolders) and are tagged `recorded` plus any user tags. Implemented in step 7.
- **Channel mode:** Default to `Stereo (1+2)` on first use and remember the mode per `deviceId`.
- **42 s guard:** Soft warning only. Applying a longer cut is allowed; the file enters version history and can be trimmed further in the editor's Trim/Fade tool.
- **Editor entry point:** `Replace with recording` is its own button in the editor's header, beside the X, not an item in `EditorToolPicker`. Kept after the click-test.

## Open questions

- **Phones:** In-app recording as the default with the file input kept for long takes (as written above), or file input only on phones?
