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
| Radix-2 FFT, forward only | [src/mangler/fft.ts](../src/mangler/fft.ts) | Moves to `src/lib/audio/fft.ts` and gets an inverse (conjugate, forward, conjugate, divide by N). The Mangler's hit detector imports it from there. |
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
- **Auto:** each bin's 20th percentile over all frames, plus a fixed correction. The correction makes Auto's level match From noise's on pure noise. Step 1's check sets it, for mono and stereo.

### The gate

- A bin stays where its level is more than **Threshold** dB above the noise level. Otherwise it is turned down by **Amount** dB.
- The mask (1 where a bin stays, 0 where it's turned down) is smoothed over 5 bins (about 120 Hz) and 5 frames (about 50 ms) before use. Without that, single bins flicker on and off and the rest sounds watery. Step 1 tunes the two sizes on test material and writes the values here.
- The gain of a bin is `floor + (1 − floor) × mask`, with `floor = 10^(−Amount / 20)`.
- **Hear removed** plays the input minus the output, worked out on the samples, with no second pass.

### Cost

Two passes, because the spectra of 42 s of stereo would take about 64 MB to keep. Pass 1 measures the levels, with one FFT per frame. Pass 2 applies the mask, with one FFT and one inverse per frame. The levels, and then the mask in their place, fill one `Float32Array` of frames × 1025 bins: 16 MB for 42 s.

Measured Dec 22 on Jon's laptop: the FFTs for 42 s (3,942 frames, 11,826 FFTs of 2048) take 0.9 s with the existing FFT. With the mask and the overlap-add, expect 1 to 2 s per Preview. Step 1 measures the whole run and writes it here.

### Defaults

| Setting | Range | Start | Why |
|---|---|---|---|
| Amount | 0 to 40 dB | 12 dB | ffmpeg's `afftdn` default: easy to hear, gentle on music. |
| Threshold | 0 to 20 dB | 8 dB | About noisereduce's 1.5 standard deviations for hiss. The level of noise in one bin varies by about 5.6 dB. |

### Known limits

- **A note held through the whole file looks like noise to Auto.** A pad, a drone or a bass under a whole loop never lets its frequencies go quiet, so Auto turns them down. From noise doesn't have this problem, as long as there is a moment with only the noise. Hear removed shows it.
- Noise that changes over the file (traffic, a fan speeding up) is only partly removed. Both modes expect steady noise.
- Reverb tails and soft endings close to the noise level get turned down with it. Lower Threshold or Amount.
- Clicks and crackle aren't steady noise. They are in Later.

## The tool

- `denoise` in the tool menu: group **Tone**, label **Denoise**, description "Turn down hiss, hum and other steady noise", colour cyan.
- The panel, left to right:
  - Mode: **Auto** or **From noise**.
  - With From noise: what is marked ("2 parts, 1.4 s"), or the hint "Double-click the wave to mark a part where only the noise plays."
  - **Amount** and **Threshold**, double-click to reset.
  - **Preview** and Stop, **Hear removed** (a toggle that plays what the gate takes out), **Apply**, **Reset Tool**.
- Apply makes a version named "Denoised (Auto, 12 dB, threshold 8 dB)" or "Denoised (1.4 s of noise, 12 dB, threshold 8 dB)", tagged `denoised`. The tag is added to the `processing` type in `types.ts`, `App.tsx` and the editor's `onSave` props. The tool closes, like the Limiter.
- Unsaved work: settings off their defaults, or noise parts on the wave, light the tool's dot, stop Save (`listUnappliedTools`) and ask on a tool switch. `applyActiveTool`, `resetToolState` and `handleDiscardChanges` get a `denoise` case.
- The noise parts are in `ToolEdits` as `noiseRegions`, so undo and History cover them ("Add noise part at 1.20 s"). The mode and the sliders are plain state, like the Limiter's.

## Decisions (Dec 22, 2026)

- **Our own spectral gate.** ffmpeg's `afftdn` is in the bundled core and has both modes, but its noise profile is only 15 bands, it uses a learned profile only on the audio after the part it learned from, and it needs the 32 MB core loaded. The neural denoisers that run in a browser (RNNoise, DeepFilterNet3) are trained on speech and take music out with the noise.
- **No port of Audacity's Noise Reduction.** It is GPL and this repo is WTFPL. noisereduce (MIT) is the model for the method, and the code is written fresh.
- **Auto listens to each frequency's quietest moments,** not to noisereduce's non-stationary mode. That mode compares each frame with a 2 s running average of the same frequency, so any held note looks like noise to it. The quietest moments only fail on notes held through the whole file.
- **One mask for both channels,** so the stereo image stays as it is.
- **The whole file only.** Denoising inside parts, as Normalize does, is in Later.

## Open questions

- **Group:** Tone, or a new Repair group in the tool menu, for Denoise now and Declick or a hum filter later?
- **After Apply:** should Denoise stay open for a second pass, as Normalize now does?
- **Defaults:** keep 12 dB and 8 dB, or change them after the first click-test on real samples?

## Steps

One branch each, stacked on the one before. Step 1 starts from `feat/limiter-normalize`, as step 3 needs the overlay looks from `feat/normalize-parts`. Each step adds its click-test list to the roadmap, and the changelog entry comes with the release.

1. **The engine** (`feat/denoise-engine`)
   - [ ] `fft.ts` moves to `src/lib/audio/` and gets `ifft`. `hits.ts` imports it from there, and `npm run check:mangler` still passes.
   - [ ] `src/lib/audio/denoise.ts`: the transform, the noise level (From noise and Auto), the gate, resynthesis and Hear removed.
   - [ ] `denoise.worker.ts` and `denoiseClient.ts` in `src/lib/audio/`, after the hit worker.
   - [ ] `scripts/check-denoise.mjs`, run by `npm run check:denoise`:
     - Amount 0: the output is the input within 1e-6, in mono and stereo, and for a file shorter than one frame.
     - White noise at −40 dBFS, with a 1 kHz sine at −12 dBFS from 0.5 s on. From noise on 0 to 0.5 s, Amount 20 dB: the noise before the sine drops by at least 15 dB, and the sine's level changes by less than 0.5 dB.
     - Auto on the same file: the noise drops by at least 12 dB, and the sine by less than 0.5 dB.
     - White noise only: Auto's noise level is within 1 dB of From noise's.
     - A sine in the left channel only: the balance of the channels stays within 0.5 dB.
     - Silence stays silent, the length doesn't change, and nothing comes out as NaN.
     - It prints how long 42 s of stereo takes.
   - No UI yet, so it is click-tested together with step 2.

2. **The tool with Auto** (`feat/denoise-tool`)
   - [ ] The menu entry and the panel as above, with Auto only: From noise is hidden until step 3.
   - [ ] Preview, Hear removed and Apply through the worker. The buttons show busy while it works.
   - [ ] Dirty, the Save stop, Apply & Switch, Reset Tool and Discard.
   - [ ] The `denoised` tag. The README's tool list.
   - Click-test:
     - A hissy recording (an Internet Archive or Citizen DJ sample): with Auto at the defaults the hiss is clearly lower, and the hits keep their attack.
     - Hear removed plays only hiss. With Threshold up, some music comes into it.
     - Amount 0: Preview sounds like the original.
     - A pad held through the whole file: Auto turns it down too (a known limit).
     - 42 s of stereo: Preview is ready within about 2 s, and the editor doesn't freeze meanwhile.
     - Apply: the version's name, the slice markers in place, and undo back to before it.
     - Settings changed, then Save: it stops on Denoise. Apply & Switch from Denoise.

3. **From noise** (`feat/denoise-noise-parts`)
   - [ ] The `noise` look in `CutterOverlay`, and `noiseRegions` in `ToolEdits` with its name in History.
   - [ ] The Mode switch, what is marked, the hint, and Preview and Apply off below 0.25 s of noise, with a hint that says why.
   - [ ] The README's line.
   - Click-test:
     - Mark 0.5 s of hiss only on the pad file: the pad keeps its level, and the hiss goes down.
     - Two noise parts count together, and "2 parts, 1.4 s" shows.
     - Under 0.25 s marked: Preview and Apply are off, and the hint says how much is needed.
     - Ctrl+Z takes back a noise part, and History names it.

## Later

- Denoising inside parts only, with Normalize's parts and fades.
- Declick for vinyl and old recordings: ffmpeg's `adeclick`, already in the bundled core.
- A hum filter: notches at 50 or 60 Hz and their harmonics.
- A Voice mode for spoken samples, with DeepFilterNet3 (MIT or Apache-2.0, 48 kHz, has a WebAssembly build). It means a download of several MB.
- Keep a noise profile, to use on other files from the same interface or tape.
- A spectrogram view of what is taken out.
