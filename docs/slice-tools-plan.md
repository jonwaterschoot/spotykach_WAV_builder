# Pick slices in Pitch and Denoise, and cutting out the quiet parts

Dec 23, 2026 · Jon

## Goal

Two items from the roadmap, and a third from the answers to them:

- **Pitch on slices:** *Pick slices* in Pitch, and each picked slice gets its own semitones. A slice gets shorter going up and longer going down, as on tape, and the markers move with the audio.
- **Denoise on slices:** *Pick slices* in Denoise, and only the picked slices are cleaned. The audio round them stays as it was.
- **The quiet parts:** find the stretches where only silence or noise plays, and mark them as cuts in the Cutter, to delete them.

## Decided (Dec 23, 2026)

- **Pitch stays varispeed.** The length changes and the markers follow. A shift that keeps the timing goes to the roadmap's Ideas.
- **Each picked slice has its own pitch,** set with the slider while it is selected, as a drawn part is now.
- **Denoise changes only the picked slices.** It learns the noise as it does now.
- **The quiet parts are found to delete them,** not to denoise them.
- **The Pitch joins fade in before each part,** so the hit on its marker stays and no join shortens the file.
- **The Slicer gets Slice at sounds,** from the same function as *Find quiet*.
- **Find quiet is in the Cutter only,** where the cuts are. Not in Denoise.

## What exists

| What | Where | For |
|---|---|---|
| Pitch parts on the wave | [PitchOverlay.tsx](../src/components/PitchOverlay.tsx) | Double-click adds a part, a drag moves it or its edges, and each part has its own semitones. It learns *Pick slices*. |
| The shift | `applyPitchShift` and `applyMultiPitchShift` in [audioProcessor.ts](../src/lib/audio/audioProcessor.ts) | Varispeed in an OfflineAudioContext, part by part, joined with 20 ms crossfades. The joins move to a layout, as the Cutter's did. |
| Cuts and their markers | [cuts.ts](../src/lib/audio/cuts.ts), [check-cuts.mjs](../scripts/check-cuts.mjs) | `cutAndMerge` and `cutSlicePoints` share one layout, so the audio and the markers can't disagree. Pitch gets the same. |
| *Pick slices* | [CutterOverlay.tsx](../src/components/CutterOverlay.tsx) | A click picks a whole slice, in the Cutter, Normalize and EQ. Denoise's picked slices get a fifth look. |
| Parts mixed into the file | `mixParts` in [normalizeParts.ts](../src/lib/audio/normalizeParts.ts) | EQ on parts uses it, and Denoise on slices will. |
| Loop over the parts | [loopPlayer.ts](../src/lib/audio/loopPlayer.ts) | Normalize and EQ. Denoise's picked slices loop the same way. |
| Cuts as tool edits | `cutRegions` in [toolEdits.ts](../src/utils/toolEdits.ts) | The quiet parts become cuts: Preview, the crossfade, Apply, undo and the markers work as for drawn ones. |

## Pitch on slices

- **The panel** gets *Pick slices*, in a sliced file only, as in the Cutter. With it on, a click on a slice adds it as a part at the slider's value and selects it, as a double-click does now. A click on a picked slice selects it, and the slider shows and sets its semitones. Shift+click selects more than one, and the slider sets them all. Delete removes the selected ones.
- **The markers follow,** in the preview and after Apply. A marker after a shifted part moves by what that part gained or lost. A marker inside a shifted part moves with the audio: an octave up, a marker halfway through the part stays halfway, now half as far from the part's start. That answers the roadmap's question about a part with several slices in it.
- **The joins.** Now two parts overlap by 20 ms at each join. Every join takes 20 ms off the file, and the hit at the start of a slice fades in over those 20 ms. Instead each part keeps its own length, and the fade sits in the 20 ms before a part starts: there the part fades in from the audio just before its start, shifted as the part is, and the part before fades out. From the marker on the slice plays at full level, so its hit stays. The file's length changes only by what the pitch changes. A part at the very start of the file has nothing before it, and starts without a fade.
- **Apply** names the version "Pitch (+3 st on 2 parts, −2 st on 1)".
- **Two bugs in Apply, found in the code:**
  - It keeps the markers where they were, so after Apply they sit on other audio. The markers that follow fix it.
  - It tags the version `normalized`, so Normalize then says "Normalization has already been applied". Pitch gets a tag of its own, `pitched`.
- **Overlapping parts:** a double-click can add a part inside another, and the audio they share then plays twice. In the layout a part starts where the one before it ends.
- `applyPitchShiftToRange` is called by nothing, and goes.

## Denoise on slices

- **The panel** gets *Pick slices*, in a sliced file only. With it on, a click picks a slice or takes it out again, as in the Cutter. The picked slices get a new look, CLEAN in Denoise's cyan, so they don't read as noise parts.
- **With picked slices,** Denoise changes only them, mixed in by `mixParts` with a 20 ms fade inside each end, as EQ on parts does. With none, the whole file, as now.
- **The noise is learned as now:** Auto from the whole file, From noise from the noise parts. In From noise both are on the wave: with *Pick slices* on a click picks a slice, and with it off a double-click marks noise.
- **Hear removed** plays what is taken out of the picked slices. **Hear original** works as now, since the length doesn't change.
- **Loop** loops the picked slices, as in Normalize and EQ, also outside a preview. The noise parts don't loop: they are where Denoise listens.
- **Apply** names the version "Denoised (…) on 3 slices". The picked slices stay after Apply, as the noise parts do, for a second pass.
- **Undo** covers the picked slices, named in History as Normalize's parts are.

## The quiet parts

- **In the Cutter,** a *Find quiet* button with two settings: Level (−50 dBFS to start, −80 to −20) and Shortest (0.2 s to start). It adds a cut over every stretch that stays under the level for at least that long. Cuts already there stay, and a found cut that overlaps one joins it.
- **Margins:** a cut ends 10 ms before the next sound starts, and starts 50 ms after the sound before it ends, so hits and tails stay. Quiet at the start and the end of the file is cut too.
- **A noisy take:** the noise has to be under the level. The hint names the file's noise floor, from its quietest 10 %, so Level can go just over it.
- **Then as any cut:** Preview, the crossfade, Apply, and markers that follow. Ctrl+Z takes back a whole *Find quiet* in one step.
- **One function finds them,** `quietParts(channels, sampleRate, levelDb, shortest)` in a new `quiet.ts`, with its own check, so the Slicer can use it too.

## Slice at sounds

- **In the Slicer's Detect row,** a Sounds choice next to the hit levels: a marker where each sound starts after a quiet part, at most Max slices. It replaces the markers, as Detect does now.
- **With Sounds chosen,** Level and Shortest show in the row. They are the same two settings as in the Cutter's *Find quiet*, so a Level set for a noisy take holds in both.
- **The marker sits where the sound starts,** not 10 ms before it as a cut's edge does.
- **Together with the Cutter:** a take of separate hits with gaps between them gets one slice per hit. *Find quiet* then takes out the gaps, and a marker stays at each join, as the Cutter keeps them now.

## Steps

One branch each, stacked on the one before. Each step adds its click-test list to the roadmap, and the changelog entry comes with the release.

1. **The pitch layout** (`feat/pitch-layout`)
   - [x] `pitchLayout` and `pitchSlicePoints` in a new `pitchParts.ts`. `applyMultiPitchShift` builds the audio from the layout.
   - [x] `check:pitch`, run by `npm run check:pitch`:
     - The length is the sum of the parts' new lengths.
     - A marker at a part's start lands on the part's first frame, and one inside a part scales with it.
     - Overlapping parts, a part at 0 and a part at the end.
     - No step at the joins larger than the signal's own, on a sine.
   - [x] The markers follow in the preview and after Apply. The `pitched` tag, and `applyPitchShiftToRange` gone.
   - Click-test:
     - A sliced drum loop, one drawn part over two slices at +12: Preview, and the marker inside it stays on its hit. Apply: the markers sit on their hits.
     - The hit at the start of a shifted part keeps its attack.
     - After a Pitch Apply, Normalize no longer says "Normalization has already been applied".

   **Done on `feat/pitch-layout`** (`848282f`, `34bb72f`), stacked on `docs/slice-tools-plan`. Not click-tested. `check:pitch` passes its 34 checks, and `check:cuts`, `check:normalize`, `check:undo`, `check:denoise` and `check:loop-parts` pass. `tsc -b` is clean, lint has no new errors, and `vite build` passes. Checked in headless Chrome on a 4 s drum loop sliced in 8, a marker every 0.5 s on a hit:
   - A part from 1.0 to 1.5 s at +12: the preview's markers at 0.5, 1.0, 1.25, 1.75, 2.25, 2.75 and 3.25 s of 3.75 s, each on its hit, and the same after Apply. The version is "Pitch Tuning (1 regions)", and Normalize no longer says it ran.
   - At +5 the markers were where the layout puts them, and stayed there when the slider moved during the preview.

   Measured in `check:pitch`:
   - At +12, −12 and +7 every hit on a marker has its first peak at over 95 % of the hit's level before the shift. The resampler rounds an onset off over a frame or two round its marker, at most −45 dB at −12, and nothing sounds 1 ms before it.
   - At the joins on a sine, no step is larger than the 400 Hz sine's own. A steady level stays within 0.0001 through every fade.
   - 60 s of stereo shifts in 0.2 to 0.4 s, in Node.

   Where it went past or short of the step:
   - The shift uses the Mangler's windowed sinc in place of the browser's playbackRate, so it renders in plain JS and the check runs it under Node. It sounds a little different from before, with less aliasing going up. On the click-test list.
   - `applyPitchShift` was left with no caller as well, and went with `applyPitchShiftToRange`.
   - The processing tags are one `ProcessingTag` type, in place of four copies of the list.
   - The preview keeps the markers it was made with, since the slider still moves during a preview.
2. **Pick slices in Pitch** (`feat/pitch-slices`)
   - [x] *Pick slices* in the panel and in `PitchOverlay`, Shift+click, and the slider on all selected parts.
   - [x] Apply's name, and the README's Pitch line.
   - Click-test:
     - Three slices picked at +5, then one of them set to −3: Preview plays each at its own pitch.
     - Shift+click two parts and move the slider: both change.
     - Ctrl+Z takes back a pick, and History names it.

   **Done on `feat/pitch-slices`** (`67e52e0`), stacked on step 1's branch. Not click-tested. `check:pitch` passes its 36 checks, two of them for the version name, and the other checks pass. `tsc -b` is clean, lint on `PitchOverlay.tsx` went from 3 problems to 1, an old `hasDragged` warning, and `vite build` passes. Checked in headless Chrome on the drum loop sliced in 8:
   - *Pick slices* on took the starting part away, and off with no parts brought it back.
   - Four slices picked at +5, and Delete took the selected one out. A click on a part selected it, and the slider set it to −3. Shift+click selected two, and the slider set both to +7.
   - History named each pick "Add pitch +5 at 0.50 s", then "Change pitch -3 at 1.50 s" and "Change the pitch parts: 3" for the two together. Ctrl+Z and Ctrl+Shift+Z took the last change back and forth.
   - Preview and Apply put the markers where the layout does, and the version is "Pitch (+7 st on 2 parts, -3 st on 1)".
   - *Pick slices* in Normalize and the Cutter still adds a part with a click.

   Where it went past or short of the step:
   - A click on a picked slice selects it and doesn't take it out, as it does in the Cutter, Normalize and EQ: the slider needs a selected part. Delete or the part's bin takes it out. On the click-test list.
   - A click on a slice that a part covers in part adds only the stretch that is free, so parts don't overlap.
   - The part's bin works while picking, as Delete does.
3. **Denoise on slices** (`feat/denoise-slices`)
   - [x] The `clean` look, `denoiseRegions` in `ToolEdits` with its names in History, and the panel's *Pick slices*.
   - [x] `mixParts` in Preview, Hear removed and Apply. Loop over the picked slices. Apply's name.
   - [x] The README's Denoise line.
   - Click-test:
     - A hissy loop, two slices picked: Preview, and the hiss goes only in them. Hear original switches it.
     - Hear removed plays only the picked slices' noise.
     - From noise with picked slices and noise parts on the wave: both work, and Loop loops the picked slices.
     - Apply: "Denoised (…) on 2 slices", and the picked slices are there for a second pass.

   **Done on `feat/denoise-slices`** (`1877bcb`), stacked on step 2's branch. Not click-tested. `check:undo` passes with two new names, the other checks pass, `tsc -b` is clean, lint has the same problems as before, and `vite build` passes. Checked in headless Chrome on 4 s of steady noise at −30 dBFS, sliced in 8, with slices 3 and 6 picked:
   - Preview: −42.0 dB in slices 3 and 6, 12 dB down as Amount says, and every other slice the file sample for sample.
   - Hear removed: silence outside the picked slices, −32.5 dB inside them.
   - Loop: 14 readings of the cursor, all inside slices 3 and 6, in turn.
   - History named the picks "Add Denoise slice at 1.00 s". Apply made "Denoised (Auto, 12 dB, threshold 8 dB) on 2 slices", the slices stayed, and the file was up to date.
   - From noise with *Pick slices* off: a double-click marked a noise part. With it on, a click picked slice 8, and the noise part stayed on the wave.

   Where it went past or short of the step:
   - The button counts the picked slices, "Pick slices: 2", and Apply says "Apply to 2 slices".
   - `CutterOverlay` got a `shown` prop, so Denoise draws its noise parts and picked slices together, and only the one in use takes clicks.
   - Denoise's preview starts through the looper when Loop is on, as Normalize's and EQ's do.
   - The fade is Normalize's 20 ms, with no slider of its own.
   - Hear original wasn't checked in the browser. It switches between the preview and the file, as before.
4. **Find quiet and Slice at sounds** (`feat/find-quiet`)
   - [x] `quietParts` in `quiet.ts`, and `check:quiet`: the margins, Shortest, quiet at both ends, stereo with sound in one channel only, and where Slice at sounds puts its markers.
   - [x] *Find quiet* in the Cutter, its two settings and the noise floor in the hint.
   - [x] Sounds in the Slicer's Detect row, with the same two settings.
   - [x] The README's Cutter and Slicer lines.
   - Click-test:
     - A take of four hits with silence between them: *Find quiet* marks the three gaps and both ends. Apply: the hits play one after the other.
     - A noisy take: Level just over the noise floor finds the gaps, and under it finds none.
     - Ctrl+Z takes back the whole Find.
     - The same take in the Slicer, Detect with Sounds: four slices, each marker on a hit. Then *Find quiet* and Apply in the Cutter: four slices, one marker at each join.
     - Level changed in the Cutter shows the same in the Slicer.

   **Done on `feat/find-quiet`** (`81eb81a`), stacked on step 3's branch. Not click-tested. `check:quiet` has 27 checks and passes, the other checks pass, `tsc -b` is clean, lint has the same problems as before, and `vite build` passes. Checked in headless Chrome on two 4 s takes of four decaying tones at 0.5, 1.5, 2.5 and 3.2 s, one with silence between them and one with white noise at −60 dBFS:
   - Find quiet on the silent take: five cuts, 0–0.49, 0.854–1.49, 1.854–2.49, 2.852–3.19 and 3.554–4 s, "Found 5 quiet parts, 2.55 s". The floor read "silent". A second Find changed nothing, and Ctrl+Z and Ctrl+Y took back and put back all five in one step. Preview and Apply: 1.4 s, "Cut (5 regions, -2.5s)".
   - The noisy take: the floor read −60 dBFS. Level −50 and −57 found the same gaps, with longer tails kept at −57. Level −65 found none, and the toast said so.
   - Level set to −45 in the Cutter read −45 in the Slicer.
   - Detect with Sounds: markers at 1.50, 2.50 and 3.20 s, "Detected 4 slices". After Save to file, Find quiet and Apply: markers at 0.364, 0.718 and 1.07 s, on the hits, 10 ms after each join.
   - 5 minutes of stereo with noise: 150 quiet parts in 24 ms, in Node.

   Where it went past or short of the step:
   - A crossfade longer than 10 ms widens the margin before each sound to the crossfade, and one longer than 50 ms the margin after, so no hit fades in.
   - Detect's list reads "Hits: Auto", "Hits: Gentle" and so on, then "Sounds", under "Detect:" in place of "Detect hits:".
   - Shortest goes from 0.1 to 5 s. Under 0.1 s the margins leave nothing to cut between two sounds.
   - The floor is the quietest 10 % of the file. Once the gaps are cut, that is the tails: the cut take read −52 dBFS. A take with little quiet in it reads high.
   - A sound is where the level over 10 ms is over Level. A click shorter than that counts only when it lifts the 10 ms over Level.
   - Level and Shortest aren't kept between sessions, as Detect's settings aren't.
   - Sounds puts no marker on the first sound, as the first slice starts at 0.

## Later

- **A shift that keeps the timing,** next to varispeed, so a shifted slice keeps its length. Candidates: Signalsmith Stretch (MIT, with a WebAssembly build) and SoundTouch (LGPL). In the roadmap's Ideas.
- **Find noise in From noise:** the same function marks the noise parts for Denoise to learn from.
