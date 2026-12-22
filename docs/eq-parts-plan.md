# EQ on parts, and Loop over the parts

Dec 22, 2026 · Jon

## Goal

Two things from the click-test notes of the Denoise stack:

- **EQ on parts:** mark one or more parts on the wave, as in Normalize. One EQ setting applies inside all of them, and the audio round them stays as it was.
- **Loop over the parts:** with Loop on, a tool with parts plays only the parts, one after the other, and from the last back to the first. Hear original works meanwhile, so A/B listening needs no trip through the whole file.

Rules:

- **Like Normalize's parts:** double-click to add, drag the edges, Delete removes, *Pick slices*, undo and History, and a fade inside each end so the edges don't click.
- **Time stays put.** EQ on parts keeps the length, so slice points and Hear original need nothing.
- **Loop over the parts is sample-accurate,** on Web Audio, as Loop is now.

## What exists

| What | Where | For |
|---|---|---|
| Parts on the wave | [CutterOverlay.tsx](../src/components/CutterOverlay.tsx) | A fourth look, `eq`, purple like the EQ tool. |
| Undoable tool edits | [toolEdits.ts](../src/utils/toolEdits.ts) | `eqRegions`, named in History ("Add EQ part at 1.20 s"). Cleared when a version loads, like Normalize's parts. |
| A fade inside each end of a part | [normalizeParts.ts](../src/lib/audio/normalizeParts.ts) | Its raised-cosine weight moves to a shared `partWeights`, which the EQ's mix uses too. [check-normalize.mjs](../scripts/check-normalize.mjs) shows Normalize unchanged. |
| The EQ | `applyEQ` and `applyAdvancedEQ` in [audioProcessor.ts](../src/lib/audio/audioProcessor.ts) | They run on the whole file. The mix takes the EQ'd file inside the parts and the file outside them. |
| Sample-accurate loops | [loopPlayer.ts](../src/lib/audio/loopPlayer.ts) | It loops one span of one buffer. It learns a list of spans, and two takes with a crossfade between them, as [abPlayer.ts](../src/lib/audio/abPlayer.ts) has. |
| Hear original | [abPlayer.ts](../src/lib/audio/abPlayer.ts), `armAB` in the editor | During a looped preview the looper plays both takes, and Hear original switches between them there. |

## EQ on parts

- **The mix:** out = file + (EQ'd file − file) × weight. The weight is 1 inside a part, 0 outside, and rises and falls on a raised cosine over the fade inside each end. The EQ runs on the whole file first, so its filters have settled by the time a part starts: no click and no ringing at an edge.
- **In the fades** the file and the EQ'd file are mixed. Near a band's frequency the EQ shifts the phase, so a fade can thin that band for its length. At Normalize's 20 ms this should not be heard, and step 1's check measures it.
- **The panel** gets Normalize's row: Parts ("Whole file" or "2 parts"), Fade (with parts only, 20 ms to start, double-click resets), *Pick slices* and *Clear parts*. The hint: "Double-click the wave to add a part. None: the whole file."
- The 10-band EQ uses the same parts.
- **EQ ▸ Norm** normalizes the whole file after the EQ, with parts or without.
- **Apply** names the version "EQ (L:+3 M:0 H:-2) on 2 parts" or "Advanced EQ (10 bands) on 2 parts". The bands go back to 0 and the parts to none, as Apply does now.
- **Unsaved work:** parts count, as Normalize's do. Undo covers the parts, not the bands: those stop undo with "Undo doesn't cover EQ settings", as now.

## Loop over the parts

- **In Normalize and EQ,** whose parts are where the change is. Not in Denoise: its noise parts are where it listens, and it changes the whole file. Not in the Cutter or Pitch: their previews change the length.
- **With Loop on and parts on the wave,** the looper plays the parts in time order, then from the last back to the first. Overlapping parts count as one. One part loops on its own.
- **The joins:** each part starts on the sample the one before ends, with a 5 ms fade out and in so the join doesn't click. No pause between parts.
- **During a preview** the looper plays the preview and the file in step, and Hear original crossfades between them, as it does now on the whole file.
- **The cursor** follows the looper, as in Loop now, so it jumps from one part to the next.
- **A click on the wave while looping:** inside a part it plays on from there. Outside, from the start of the next part.
- Without parts, or with Loop off, playback is as it is now.

## Decisions (Dec 22, 2026)

- **The Loop button, not a toggle of its own.** With parts on the wave, Loop loops the parts, as in Trim it loops the selection.
- **Outside a preview too.** With Normalize or EQ open and parts marked, Loop loops the parts of the file itself, so you hear what you marked before you preview.
- **No pause between parts,** so the parts play like one loop.
- **EQ still closes after Apply,** as it does now. Normalize and Denoise stay open for a second pass, and EQ can follow later.

## Steps

One branch each, stacked on the one before. Each step adds its click-test list to the roadmap, and the changelog entry comes with the release.

1. **The mix** (`feat/eq-parts-engine`)
   - [x] `partWeights` in `normalizeParts.ts`, used by `normalizeParts` and by a new `mixParts(dry, wet, spans, sampleRate, fade)`.
   - [x] Checks in `check-normalize.mjs`, run by `npm run check:normalize`:
     - Normalize's output is the same, sample for sample, after the move.
     - Outside the parts the output is the file. Inside, past the fades, it is the EQ'd file.
     - The weight goes from 0 to 1 over the fade with no step.
     - White noise with a +12 dB high shelf on one part: no sample-to-sample step at its edges larger than the noise's own.
     - How much a 20 ms fade thins a band near a peak's frequency, in dB.
   - Click-test: none, there is no UI yet. It is click-tested with step 2.

   **Done on `feat/eq-parts-engine`** (`ab989c2`, `5dc2016`), stacked on `docs/eq-parts-decisions`. Not click-tested: there is no UI until step 2. `check:normalize`, `check:cuts`, `check:undo` and `check:denoise` pass, and `tsc -b` is clean. The check's filters follow the Audio EQ Cookbook, as Web Audio's BiquadFilterNode does. Measured:
   - With 20 ms fades, the edges of a part step no more than the processed signal's own step (1.000 times). With no fade they step 19.4 times as much.
   - A 20 ms fade thins a band by at most 0.46 dB: 700 Hz under a +12 dB peak at 1 kHz, for peaks of +12 and −12 dB and sines from 500 Hz to 2 kHz. The check holds it under 1 dB.

   Where it went past or short of the step:
   - The click check uses a 200 Hz sine under a +12 dB low shelf, not white noise under a high shelf. In white noise each sample steps as far as a click would, so a click doesn't show. A sine is smooth, and the same part with no fade shows that the check does see a click.
   - Two more checks: with a processed copy shorter than the file, a part is mixed only as far as the copy goes, and with no parts the file stays as it was.
2. **EQ on parts** (`feat/eq-parts`)
   - [x] The `eq` look in `CutterOverlay`, and `eqRegions` in `ToolEdits` with its names in History.
   - [x] The panel row, *Pick slices*, Preview and Hear original with parts, Apply's name, and unsaved work.
   - [x] The README's EQ line.
   - Click-test:
     - Two parts on a hissy loop, High at −12 dB: Preview, and only the parts lose their top. Hear original switches it.
     - A band at +12 dB: the edges of the parts don't click.
     - *Pick slices*: a click adds a whole slice as a part.
     - Ctrl+Z takes back a part, and History names it. With a band moved, undo stops as before.
     - Apply: "EQ (…) on 2 parts", the parts gone, and undo back to before it.
     - Parts with all bands at 0: Apply is off, and the 10-band window's Apply says "No EQ changes to apply".
     - The 10-band window with parts.
     - Parts with all bands at 0, then another tool: no question, and the parts are there when EQ opens again.
     - Reset Tool clears the parts, and Ctrl+Z brings them back.

   **Done on `feat/eq-parts`** (`94a00ae`, `18827f9`), stacked on step 1's branch. Not click-tested. `check:undo` passes with four new names, `tsc -b` is clean, lint is unchanged, and `vite build` passes. Checked in headless Chrome on 8 s of steady noise at −30 dBFS: the hint, Whole file, two double-clicks for 2 parts, Ctrl+Z and History's "Add EQ part at 5.75 s", Ctrl+Y, Normalize and back with the parts kept, Ctrl+Z stopped once the bands moved, Preview with Hear original on, Apply's version name, EQ closed and the parts gone, Ctrl+Z back to them, the 10-band window's Apply, and Reset Tool. All three bands at −12 dB on two parts of 0.5 s: −30.0 to −40.0 dBFS in the parts, −30.0 to −30.0 outside, and before the first part every sample was the file's (124,800 of 124,800). The denoise plan's A/B checks for EQ and Normalize and its noise parts checks pass again. Where it went past or short of the step:
   - With all bands at 0, parts alone don't stop a switch to another tool. Apply would have nothing to do, and Apply & Switch would have cleared the parts. They stay for when EQ opens again, and EQ's dot stays lit.
   - Reset Tool clears the parts too, a step undo takes back. *Clear parts* clears only them.
   - The version name has no fade, as the plan wrote it. The commit button's list has it: "on 2 parts, 20 ms fade".
   - A click on the wave in EQ now selects or deselects a part, as in Normalize, and no longer seeks. The ruler above the wave seeks. Step 3's clicks on the wave need the overlay to seek, since it is on top.
   - *Pick slices* was not checked in the browser: the test file has no slices. It is Normalize's code, and it is on the click-test list.
3. **Loop over the parts** (`feat/loop-parts`)
   - [x] `LoopPlayer`: a list of spans, and two takes with Hear original's crossfade.
   - [x] The editor: in Normalize and EQ, Loop gives the looper the parts, and during a preview the preview and the file as its two takes. Clicks on the wave as above.
   - [x] The README's Loop line.
   - Click-test:
     - Normalize with two parts, Loop on, Play: only the parts play, in turn, and round again.
     - During Normalize's preview: the same, and Hear original switches while it loops.
     - A click on the wave between the parts: it plays on from the next part.
     - One part: it loops on its own, with no gap at the wrap.
     - Loop off: the whole file plays again.
     - EQ with parts: the same as Normalize.
     - A part's edge dragged while the parts loop: the loop follows.
     - Loop off, a click on the wave in Normalize or EQ: the cursor goes there. Dragging a part doesn't move it.
     - The Loop tool and Trim still loop their selection as before.

   **Done on `feat/loop-parts`** (`b20f49a`, `123c836`, `d12f948`), stacked on step 2's branch. Not click-tested. The new `check:loop-parts` runs the looper on a fake AudioContext, 33 checks: the layout, where a play or a click starts, the schedule and its join fades, the cursor, Hear original, dragged parts, and the selection loop as it was. The other checks pass, `tsc -b` is clean, and `vite build` passes. Checked in headless Chrome with a tap on the page's audio, on 10 s of noise whose level steps every second, −12 dBFS in the first and 2 dB less in each after, so the level says what plays:
   - Normalize with parts in seconds 2 and 6, Loop, Play: 98.9 % of the time at those two seconds' levels, in turn, seven times. At each join the sound was more than 6 dB down for at most 2.7 ms. The cursor stayed in the parts.
   - A click between the parts went on from the next part, and a click in a part from there.
   - Normalize's preview with Loop on: the looper played the preview's parts, 96.5 % at their normalized level. Hear original switched to the file's parts while it looped, and back.
   - Loop off: the whole file played on past the parts. One part: 100 % at its level, with no dip at the wrap. EQ's parts loop the same way. With Loop off, a click on the wave in EQ moved the cursor. With no tool open, the whole file looped from 9.6 s round to 0 s with no dip.
   - The checks from step 2 and the denoise plan's A/B and noise parts checks pass again.

   Where it went past or short of the step:
   - Touching parts play as one, not only overlapping ones, so there is no join fade in the middle of the sound.
   - A click seeks on a part too, not only between the parts, and with Loop off as well. That answers step 2's note: a click on the wave in Normalize and EQ seeks again. A drag that moves a part or an edge doesn't.
   - A part dragged while the parts loop: what is scheduled, half a second at most, plays out, and the parts after it follow the new ones. One part's loop points move without a restart. Checked in `check:loop-parts`, not in the browser.
   - Loop switched on during a Normalize or EQ preview hands over to the looper, and Loop off hands back to the preview on WaveSurfer, where Hear original goes on.

## Later

- Loop over the parts in other tools that get parts.
- Denoise inside parts, already in [denoise-plan.md](denoise-plan.md) Later.
