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

## Open questions

Each has a recommendation. Answer in the plan or in chat, and the answers move to a Decisions section.

1. **The Loop button, or a toggle of its own?** Recommended: the Loop button. With parts on the wave, Loop loops the parts, as in Trim it loops the selection. A separate *Parts only* toggle could also play the parts once, in turn, with Loop off.
2. **Outside a preview too?** Recommended: yes. With Normalize or EQ open and parts marked, Loop loops the parts of the file itself, so you hear what you marked before you preview.
3. **A pause between parts?** Recommended: none, so the parts play like one loop. A short gap would mark where one part ends.
4. **EQ stays open after Apply?** It closes now, and Normalize and Denoise stay open for a second pass. Recommended: leave EQ as it is for now.

## Steps

One branch each, stacked on the one before. Each step adds its click-test list to the roadmap, and the changelog entry comes with the release.

1. **The mix** (`feat/eq-parts-engine`)
   - [ ] `partWeights` in `normalizeParts.ts`, used by `normalizeParts` and by a new `mixParts(dry, wet, spans, sampleRate, fade)`.
   - [ ] Checks in `check-normalize.mjs`, run by `npm run check:normalize`:
     - Normalize's output is the same, sample for sample, after the move.
     - Outside the parts the output is the file. Inside, past the fades, it is the EQ'd file.
     - The weight goes from 0 to 1 over the fade with no step.
     - White noise with a +12 dB high shelf on one part: no sample-to-sample step at its edges larger than the noise's own.
     - How much a 20 ms fade thins a band near a peak's frequency, in dB.
   - Click-test: none, there is no UI yet. It is click-tested with step 2.
2. **EQ on parts** (`feat/eq-parts`)
   - [ ] The `eq` look in `CutterOverlay`, and `eqRegions` in `ToolEdits` with its names in History.
   - [ ] The panel row, *Pick slices*, Preview and Hear original with parts, Apply's name, and unsaved work.
   - [ ] The README's EQ line.
   - Click-test:
     - Two parts on a hissy loop, High at −12 dB: Preview, and only the parts lose their top. Hear original switches it.
     - A band at +12 dB: the edges of the parts don't click.
     - *Pick slices*: a click adds a whole slice as a part.
     - Ctrl+Z takes back a part, and History names it.
     - Apply: "EQ (…) on 2 parts", the parts gone, and undo back to before it.
     - Parts with all bands at 0: Apply says there is nothing to apply.
     - The 10-band window with parts.
3. **Loop over the parts** (`feat/loop-parts`)
   - [ ] `LoopPlayer`: a list of spans, and two takes with Hear original's crossfade.
   - [ ] The editor: in Normalize and EQ, Loop gives the looper the parts, and during a preview the preview and the file as its two takes. Clicks on the wave as above.
   - [ ] The README's Loop line.
   - Click-test:
     - Normalize with two parts, Loop on, Play: only the parts play, in turn, and round again.
     - During Normalize's preview: the same, and Hear original switches while it loops.
     - A click on the wave between the parts: it plays on from the next part.
     - One part: it loops on its own, with no gap at the wrap.
     - Loop off: the whole file plays again.
     - EQ with parts: the same as Normalize.

## Later

- Loop over the parts in other tools that get parts.
- Denoise inside parts, already in [denoise-plan.md](denoise-plan.md) Later.
