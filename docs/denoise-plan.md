# Denoise plan

Dec 22, 2026 · Jon

## Goal

A Denoise tool in the editor that turns down steady noise (hiss, hum, room tone, the noise of an interface or a tape) and leaves the music as it is. There are two ways to tell it what the noise is:

- **Auto:** it finds the noise itself, from the quietest moments of each frequency over the file.
- **From noise:** you mark one or more parts of the wave where only the noise plays, and it learns the noise from those.

Rules:

- **Our own spectral gate,** in TypeScript, after the method of [noisereduce](https://pypi.org/project/noisereduce) (MIT). No new dependency and nothing to download. Decisions says why not ffmpeg's `afftdn` or a neural model.
- **Like the other tools:** Preview, Apply makes a version, Reset Tool, the unsaved-work warnings, and undo for the marked parts.
- **Time stays put.** The output has the same length as the input, so slice points, tempo and loops need nothing.
- **The work runs in a Web Worker,** so the wave and playback don't stall.

## What exists

| What | Where | For |
|---|---|---|
| Radix-2 FFT, forward only | [src/mangler/fft.ts](../src/mangler/fft.ts) | Gets an inverse (conjugate, forward, conjugate, divide by N). It stays in `src/mangler`, and Denoise imports it from there. |
| A worker and its client | [hits.worker.ts](../src/mangler/hits.worker.ts), [hitsClient.ts](../src/mangler/hitsClient.ts) | The pattern: one worker, started on first use, requests answered in turn, channel data copied and transferred. |
| Parts on the wave | [CutterOverlay.tsx](../src/components/CutterOverlay.tsx) | A third look, `noise`, for the noise parts. Normalize's parts are the second. |
| Undoable tool edits | [toolEdits.ts](../src/utils/toolEdits.ts) | `noiseRegions`, with their names in History. |
| Pure DSP with a node check | [normalizeParts.ts](../src/lib/audio/normalizeParts.ts), [check-normalize.mjs](../scripts/check-normalize.mjs) | The shape for `denoise.ts` and `check-denoise.mjs`. |

## The engine

`src/lib/audio/denoise.ts`: pure functions on `Float32Array` channels, no `AudioBuffer`, so node can check them.

### Analysis and resynthesis

- Short-time Fourier transform: frames of 2048 samples (43 ms at 48 kHz), hop 512, a periodic Hann window for analysis and again for resynthesis. The output is divided by the sum of the squared windows at each sample, so with nothing turned down the output is the input, to float precision.
- One frame of zeros is added before and after the file, so the first and last samples are covered like the rest.
- Stereo: left goes in the real part and right in the imaginary part of one complex FFT. The mask is real and the same for both channels, so it multiplies that combined spectrum directly and the inverse gives both channels back. This halves the work.
- The level of each frequency bin in each frame, in dB, is the louder of the two channels. Mono files have one channel.

### The noise level of each frequency

- **From noise:** each bin's mean level over the frames whose centre is inside a marked part. All marked parts count together. They must add up to at least 0.25 s (about 23 frames).
- **Auto:** each bin's 20th percentile over all frames, plus a fixed correction. The correction makes Auto's level match From noise's on pure noise: 4.0 dB for mono and 2.8 dB for stereo. For noise the power of a bin is exponentially distributed, and its 20th percentile is that far under the mean of its dB (in stereo, of the louder of two channels). On 5 s of white noise step 1's check finds Auto within 0.03 dB of From noise, in mono and in stereo. A stereo file with the same audio in both channels counts as mono.
- Both modes leave out frames of digital silence (under −110 dB), so a sample with silence at its ends still finds its noise. They also leave out the frames at the ends that are partly padding, when the file is longer than a frame.

### The gate

- A bin stays where its level is more than **Threshold** dB above the noise level. Otherwise it is turned down by **Amount** dB.
- The mask (1 where a bin stays, 0 where it's turned down) is smoothed over 5 bins (about 120 Hz) and 5 frames (about 50 ms) before use. Without that, single bins flicker on and off and the rest sounds watery. The weights are triangular.
- Step 1 tried 0 to 4 bins and frames on each side, at Amount 12 dB, on hiss at −40 dBFS with a hit and a chord. Without smoothing the hiss drops 8.9 dB, with 2 on each side (5 × 5) 10.7 dB, and with more at most 11.2 dB. More costs the hit its attack (−1.1 dB at 5 × 5, −1.9 dB at 5 bins × 9 frames) and the chord its level (−0.3 dB at 5 × 5, −0.75 dB at 9 bins × 5 frames). So 5 bins and 5 frames.
- The gain of a bin is `floor + (1 − floor) × mask`, with `floor = 10^(−Amount / 20)`.
- **Hear removed** plays the input minus the output, worked out on the samples, with no second pass.

### Cost

Two passes, because the spectra of 42 s of stereo would take about 64 MB to keep. Pass 1 measures the levels, with one FFT per frame. Pass 2 applies the mask, with one FFT and one inverse per frame. The levels, and then the mask in their place, fill one `Float32Array` of frames × 1025 bins: 16 MB for 42 s.

Measured Dec 22 on Jon's laptop: the FFTs for 42 s (3,942 frames, 11,826 FFTs of 2048) take 0.9 s with the existing FFT. With the mask and the overlap-add, expect 1 to 2 s per Preview.

Step 1's check, on the same laptop in node: the whole run for 42 s of stereo, both passes, takes 0.6 s.

### Defaults

| Setting | Range | Start | Why |
|---|---|---|---|
| Amount | 0 to 40 dB | 12 dB | ffmpeg's `afftdn` default: easy to hear, gentle on music. |
| Threshold | 0 to 20 dB | 8 dB | About noisereduce's 1.5 standard deviations for hiss. The level of noise in one bin varies by about 5.6 dB. |

These are the defaults for now. Step 2's click-test checks them on real samples.

### Known limits

- **A note held through the whole file looks like noise to Auto.** A pad, a drone or a bass under a whole loop never lets its frequencies go quiet, so Auto turns them down. From noise doesn't have this problem, as long as there is a moment with only the noise. Hear removed shows it.
- Noise that changes over the file (traffic, a fan speeding up) is only partly removed. Both modes expect steady noise.
- Reverb tails and soft endings close to the noise level get turned down with it. Lower Threshold or Amount.
- Clicks and crackle aren't steady noise. They are in Later.

## The tool

- `denoise` in the tool menu: group **Tone**, after EQ and Pitch, label **Denoise**, description "Turn down hiss, hum and other steady noise", colour cyan.
- The panel, left to right:
  - Mode: **Auto** or **From noise**.
  - With From noise: what is marked ("2 parts, 1.4 s"), or the hint "Double-click the wave to mark a part where only the noise plays."
  - **Amount** and **Threshold**, double-click to reset.
  - **Preview** and Stop, **Hear removed** (a toggle that plays what the gate takes out), **Hear original** (step 4), **Apply**, **Reset Tool**.
- Apply makes a version named "Denoised (Auto, 12 dB, threshold 8 dB)" or "Denoised (1.4 s of noise, 12 dB, threshold 8 dB)", tagged `denoised`. The tag is added to the `processing` type in `types.ts`, `App.tsx` and the editor's `onSave` props.
- After Apply the tool stays open, like Normalize, for a second pass on the new version. The mode, the sliders and the noise parts stay as they were, so a second From noise pass learns what noise is left in the same parts. Another tool's version clears the noise parts: a Trim or a Cut moves the audio under them.
- Apply can be awaited: the pause before it is in the Apply button, not inside the apply, so Apply & Switch opens the next tool only after the version is saved. Normalize had this race, and it was fixed this way.
- Unsaved work: a setting or a noise part that differs from the last Apply (from the defaults and no parts, before the first Apply) lights the tool's dot, stops Save (`listUnappliedTools`) and asks on a tool switch. Right after Apply the tool is clean, so Save goes through. `applyActiveTool`, `resetToolState` and `handleDiscardChanges` get a `denoise` case.
- The noise parts are in `ToolEdits` as `noiseRegions`, so undo and History cover them ("Add noise part at 1.20 s"). The mode and the sliders are plain state, like the Limiter's. Only the sliders stop undo with "Undo doesn't cover Denoise settings".

## Decisions (Dec 22, 2026)

- **Our own spectral gate.** ffmpeg's `afftdn` is in the bundled core and has both modes, but its noise profile is only 15 bands, it uses a learned profile only on the audio after the part it learned from, and it needs the 32 MB core loaded. The neural denoisers that run in a browser (RNNoise, DeepFilterNet3) are trained on speech and take music out with the noise.
- **No port of Audacity's Noise Reduction.** It is GPL and this repo is WTFPL. noisereduce (MIT) is the model for the method, and the code is written fresh.
- **Auto listens to each frequency's quietest moments,** not to noisereduce's non-stationary mode. That mode compares each frame with a 2 s running average of the same frequency, so any held note looks like noise to it. The quietest moments only fail on notes held through the whole file.
- **One mask for both channels,** so the stereo image stays as it is.
- **The whole file only.** Denoising inside parts, as Normalize does, is in Later.
- **In the Tone group,** not a new Repair group. If Declick or a hum filter join later, they go there too.
- **Stays open after Apply,** like Normalize, so a second pass needs no reopening.
- **Amount 12 dB and Threshold 8 dB** for now, checked at step 2's click-test.

## Steps

One branch each, stacked on the one before. Step 1 starts from the top of the current stack (`docs/denoise-decisions`), which holds the overlay looks from `feat/normalize-parts` that step 3 needs. Each step adds its click-test list to the roadmap, and the changelog entry comes with the release.

1. **The engine** (`feat/denoise-engine`)
   - [x] `fft.ts` gets `ifft`, and `npm run check:mangler` still passes. It stays in `src/mangler/`: see below.
   - [x] `src/lib/audio/denoise.ts`: the transform, the noise level (From noise and Auto), the gate, resynthesis and Hear removed.
   - [x] `denoise.worker.ts` and `denoiseClient.ts` in `src/lib/audio/`, after the hit worker.
   - [x] `scripts/check-denoise.mjs`, run by `npm run check:denoise`:
     - Amount 0: the output is the input within 1e-6, in mono and stereo, and for a file shorter than one frame.
     - White noise at −40 dBFS, with a 1 kHz sine at −12 dBFS from 0.5 s on. From noise on 0 to 0.5 s, Amount 20 dB: the noise before the sine drops by at least 15 dB, and the sine's level changes by less than 0.5 dB.
     - Auto on the same file: the noise drops by at least 12 dB, and the sine by less than 0.5 dB.
     - White noise only: Auto's noise level is within 1 dB of From noise's.
     - A sine in the left channel only: the balance of the channels stays within 0.5 dB.
     - Silence stays silent, the length doesn't change, and nothing comes out as NaN.
     - It prints how long 42 s of stereo takes.
   - No UI yet, so it is click-tested together with step 2.

   **Done on `feat/denoise-engine`** (`516ffb7`), stacked on `docs/denoise-decisions`. Not click-tested: there is no UI until step 2. `check:denoise` and `check:mangler` pass. Where it went past or short of the step:
   - `fft.ts` stays in `src/mangler/`. The Mangler's check holds its engine to imports from inside `src/mangler`, so it can become a package ([mangler-v2-plan.md](sample_mangler/mangler-v2-plan.md), Packaging). Moving the FFT out would break that, so Denoise imports it from the Mangler instead.
   - Hear removed is checked to be the noise within 2 dB of its level, not 1: at Amount 20 dB a tenth of the noise stays, so what is taken out is at best 0.9 dB under it.
   - The stereo checks start their sines at 0.5 s. A sine held through the whole file is Auto's known limit, and the first try turned it down by 20 dB.
   - The balance check is two checks: a sine in the left channel only leaves the right silent and the left at its level, and a sine 6 dB louder on the left stays 6 dB louder.
   - Two errors: "Denoise works on mono and stereo files." for three channels or more, and "No noise to learn from. Mark a part where the noise plays, not silence." when the marked parts are silent.

2. **The tool with Auto** (`feat/denoise-tool`)
   - [x] The menu entry and the panel as above, with Auto only: From noise is hidden until step 3.
   - [x] Preview, Hear removed and Apply through the worker. The buttons show busy while it works.
   - [x] Apply keeps the tool open and can be awaited. Dirty is measured from the last Apply.
   - [x] Dirty, the Save stop, Apply & Switch, Reset Tool and Discard.
   - [x] The `denoised` tag. The README's tool list.
   - Click-test:
     - A hissy recording (an Internet Archive or Citizen DJ sample): with Auto at the defaults the hiss is clearly lower, and the hits keep their attack.
     - Hear removed plays only hiss. With Threshold up, some music comes into it.
     - Amount 0: Preview sounds like the original.
     - A pad held through the whole file: Auto turns it down too (a known limit).
     - 42 s of stereo: Preview is ready within about 2 s, and the editor doesn't freeze meanwhile.
     - Apply: the version's name, the slice markers in place, and undo back to before it.
     - After Apply: Denoise is still open with the same settings, and a second Apply makes a second version from the first.
     - Save right after Apply goes through. Change a setting, then Save: it stops on Denoise.
     - Apply & Switch from Denoise opens the other tool and keeps it open.
     - The defaults on three or four real samples: note any sample where 12 dB or 8 dB is clearly wrong.

   **Done on `feat/denoise-tool`** (`709b254`, `9d70b07`, `639bf23`), stacked on step 1's branch. Not click-tested. Checked in headless Chrome on synthetic hiss with hits and a chord: the menu, the defaults, Preview, Hear removed before and during a preview, a second Apply, the Save stop and its Discard, Apply & Switch to EQ, Ctrl+Z back past an Apply, and Reset Tool. On 42 s of stereo, Preview was ready in 0.95 s and Apply in 0.92 s, and no frame took longer than 67 ms meanwhile. Where it went past or short of the step:
   - A fix that came up on the way (`709b254`): a Preview pressed during playback, in any tool, only stopped playback about half the time. The fade before it cleared the timer that loads the preview. On the Limiter it was 3 of 6 before and 0 of 6 after.
   - Preview reads Stop while the preview on the wave has the settings on screen. After a slider moves it reads Preview again, and the new preview plays on from the same place. Hear removed during a preview switches what plays, also from the same place, without running the worker again.
   - The button that waits for the worker reads Working, with a spinner, and the other buttons are off meanwhile.
   - Discard, on a tool switch or Save's prompt, puts Denoise back at the last Apply. Reset Tool goes to 12 dB and 8 dB and forgets the last Apply, so the tool is clean after it.
   - A slider away from the last Apply stops Ctrl+Z with "Undo doesn't cover Denoise settings. Use Reset Tool.", as EQ and the Limiter do.

3. **From noise** (`feat/denoise-noise-parts`)
   - [x] The `noise` look in `CutterOverlay`, and `noiseRegions` in `ToolEdits` with its name in History.
   - [x] The Mode switch, what is marked, the hint, and Preview and Apply off below 0.25 s of noise, with a hint that says why.
   - [x] The README's line.
   - Click-test:
     - Mark 0.5 s of hiss only on the pad file: the pad keeps its level, and the hiss goes down.
     - Two noise parts count together, and "2 parts, 1.4 s" shows.
     - Under 0.25 s marked: Preview and Apply are off, and the hint says how much is needed.
     - Ctrl+Z takes back a noise part, and History names it.
     - After Apply the noise parts are still there, and a second Apply turns down what noise is left.

   **Done on `feat/denoise-noise-parts`** (`e6f0479`, `f2e0b13`, `7894f26`), stacked on step 2's branch. Not click-tested. `check:undo` passes with three new checks for the noise parts. Checked in headless Chrome on 6 s of a pad with hiss under it and 1 s of hiss alone: the hint, Preview and Apply off with no parts and with 0.2 s, on at 0.5 s, the version "Denoised (0.5 s of noise, 12 dB, threshold 8 dB)", the part still there after Apply, a second Apply, two parts, Ctrl+Z on a part and its name in History, and the parts hidden in Auto. From noise took the hiss down 11.9 dB and the pad, hiss included, 0.51 dB. Auto took the same pad down 12.0 dB. Step 2's browser checks pass again on this branch. Where it went past or short of the step:
   - The pad alone loses 0.23 dB, from the ±2-bin smoothing. The rest of the 0.51 dB is the hiss under it. ±1 bin keeps the pad within 0.05 dB but takes 0.3 dB less noise out, so the smoothing stays as step 1 tuned it.
   - The noise parts show and take double-clicks only in From noise. In Auto they are hidden and kept.
   - Undo or redo of a noise part switches the mode to From noise, so the change is on screen.
   - Reset Tool clears the parts in one step, which undo takes back. Discard puts back the parts of the last Apply.
   - Apply & Switch has no button to turn off, so below 0.25 s Apply stops with "Mark at least 0.25 s of noise first, or pick Auto".
   - The noise parts snap to the slice markers when Snap is on, like the cut parts.
   - History's note named Trim/Fade, EQ, Limiter and Loop as the tools it lists once applied. It now names the Denoise settings too (`f2e0b13`).
   - Fixed after the click-test (`9627bdf`): the noise parts stayed on every version that loaded, so after a Trim or a Cut they marked other audio. Now another tool's version clears them, as it clears Normalize's and Pitch's parts. Undo back to the Denoise version brings them back, and Denoise stays clean.
   - Fixed after the click-test (`11f0cb4`): before the first From noise Apply, Ctrl+Z on a noise part stopped with "Undo doesn't cover Denoise settings". The switch to From noise counted as a setting undo doesn't cover. Only the sliders count now.

4. **Hear original** (`feat/denoise-ab`), asked for after the click-test: a live A/B toggle, to switch between Denoise and the file as it is while the preview plays.
   - [x] `src/lib/audio/abPlayer.ts`: both takes play in step on Web Audio, started on the same context time, and a switch is a 10 ms crossfade between their gains. Loading the other blob into WaveSurfer, as Hear removed does, leaves a gap and restarts the sound.
   - [x] WaveSurfer stays the transport, muted, and draws the preview. Its play, seeking and pause events start, move and stop the A/B player, so the cursor, clicks on the wave and the play button work as before. Any blob loaded into the wave, or a new instance, ends A/B and unmutes it.
   - [x] **Hear original** next to Hear removed: off and disabled until a preview plays, and off again after Stop. A new preview starts with Denoise. Hear removed switches Hear original off, so it plays what is taken out.
   - [x] The README's line.
   - Click-test:
     - Preview, then Hear original on and off while it plays: no gap, no jump, and the hiss comes and goes.
     - A click on the wave with Hear original on: it plays on from there, still the file.
     - Pause, then Play: Hear original stays as it was.
     - Hear removed, then Hear original: from what is taken out to the file.
     - Stop: Hear original is off, and Play plays the file as before.

   **Done on `feat/denoise-ab`** (`d63b8f5`, `f13bdbe`, `c0a1196`), stacked on step 3's branch. Not click-tested. Checked in headless Chrome, with a tap on the page's Web Audio output, on 8 s of steady noise at −30 dBFS with Auto at the defaults. Denoise played at −41.9 dBFS, and the file at −30.0. Six switches half a second apart went the right way each time. The quietest 2.7 ms around them was −42.9 dBFS, the level of Denoise itself, so there was no gap. Also checked: the wave muted during the preview and unmuted after Stop, a click on the wave, Pause and Play, Hear removed, and Play after Stop. Step 2's and step 3's browser checks pass again.
   - Step 5 adds it to EQ, the Limiter and Normalize, whose previews keep the length. The Cutter and the Loop change the length, so A/B there would not line up.

5. **Hear original in EQ, the Limiter and Normalize** (`feat/hear-original-tools`), asked for after step 4.
   - [x] One Hear original for all of them, next to Preview in each and in the Advanced EQ window. It works for the tool whose preview is on the wave, and is off in the others.
   - [x] A preview of another length than the file can't line up with it, so it gets no A/B.
   - [x] Normalize had no Preview. It has one now, made by the same function as Apply. It reads Stop while it matches the level and parts on screen, and Preview again after a change, which plays on from the same place.
   - [x] The README: Hear original has its own line, and Normalize's mentions Preview.
   - Click-test:
     - EQ with a band moved: Preview, then Hear original on and off. No gap, and the EQ comes and goes.
     - The Advanced EQ window: its Hear original does the same.
     - Limiter: Preview, Hear original, then Stop. The preview stops, and Play plays the file.
     - Normalize: Preview and Hear original. A new level: Preview plays it, from the same place.
     - Normalize with a part: Preview, and only the part is louder.
     - A Limiter preview at its defaults, then Denoise: Denoise's Hear original is off.

   **Done on `feat/hear-original-tools`** (`5e8b529`, `6319e65`, `a2e74eb`, `9aabefd`), stacked on step 4's branch. Not click-tested. Checked in headless Chrome with the tap, on 8 s of steady noise at −30 dBFS. EQ with its three bands at −12 dB played at −40.0 dBFS, the Limiter at its defaults at −14.6, and Normalize at −13.6 for 0 dB and −14.6 for −1 dB. In each, four switches went the right way, and the quietest 2.7 ms around them stayed within 1.5 dB of the quieter take, so there was no gap. Normalize with one part near 4 s: −30.0 dBFS before it, −13.7 in it. The Limiter's and Normalize's Stop, EQ's Reset Tool and Normalize's Apply during a preview each end A/B, and Play after them plays unmuted. Step 4's A/B checks, step 2's and step 3's browser checks, the noise parts checks and `check:normalize` pass again. Where it went past the step:
   - A fix that came up on the way (`6319e65`): the Limiter's button read Stop during a preview, but it rendered the preview again and played it from the start.

6. **Hear original in Automation** (`feat/hear-original-automation`), asked for after step 5's click-test.
   - [x] Hear original next to Automation's Preview. Its preview keeps the length, so it lines up.
   - [x] The README's Hear original line names Automation.
   - Click-test:
     - Automation with a point moved: Preview, then Hear original on and off. No gap, and the envelope comes and goes.

   **Done on `feat/hear-original-automation`**, stacked on step 5's branch. Not click-tested. Checked in headless Chrome with the tap, on 8 s of steady noise at −30 dBFS with the whole envelope at −12 dB: the preview played at −42.1 dBFS, four switches went the right way, and the quietest 2.7 ms around them was −43.0 dBFS, so there was no gap.

## Later

- Denoising inside parts only, with Normalize's parts and fades.
- Declick for vinyl and old recordings: ffmpeg's `adeclick`, already in the bundled core.
- A hum filter: notches at 50 or 60 Hz and their harmonics.
- A Voice mode for spoken samples, with DeepFilterNet3 (MIT or Apache-2.0, 48 kHz, has a WebAssembly build). It means a download of several MB.
- Keep a noise profile, to use on other files from the same interface or tape.
- A spectrogram view of what is taken out.
