# Sample Mangler v2 — plan

Oct 14, 2026 · Jon · follows `sample-mangler-plan.md` (Phases 0–7, done)

## Summary

The mangler grows from "random snippets into one file" into a small sampling workstation: chop sources into clean hits, keep slices in a pool, shape them with AD envelopes, lay them out on a tempo grid or in a 4-pattern step sequencer, and add synthesized drums and FM sounds. It also has to work on a phone.

- **One settings panel, two hosts (done).** The editor's Mangle tool had its own, shorter list of sliders. Both now use `src/mangler/ui/SettingsPanel.tsx`, so every setting exists in both and new ones land in both.
- **No npm package yet.** The engine is already one module (`src/mangler/`) that both hosts import. The copy was in the UI, and that is fixed. A package pays off only when a second app uses the engine (see Packaging).
- **Layout before features.** Six new features won't fit a column of sliders. First a workspace with stations (Sources, Mangle, Slices, Sequencer, Synth) and a results tray, which on a phone shows one station at a time.
- **Slices are the backbone.** Chopping, the tempo grid, the sequencer and the synth all produce or use slices. The slice pool comes before the sequencer and the synth.
- **A phone mode through less memory, not lower quality.** Mono sources, 16-bit storage, fewer variations, and results kept as recipes instead of 16 MB WAVs. Output stays 48 kHz.

## 1. Settings parity (done Oct 14)

| Setting | Full Mangler | Editor tool, before | Editor tool, now |
| --- | --- | --- | --- |
| Fill by length / count | yes | length only | yes |
| Output length, snippet length, crossfade | yes | yes | yes |
| Bias | yes | no | yes |
| Hard cuts, start on, one hit, reverse | yes | yes | yes |
| Loudness target, spread, max boost | yes | no | yes |
| Skip silence + threshold, limiter | yes | no | yes |
| Repitch, scale, confidence, detune, resampling | yes | Suggest only, fixed | yes |
| Cue points | yes | always on | yes |
| Loop | yes | yes | yes |
| Source mix, max per source | yes | — | hidden (one source) |
| Variations | generate bar | — | hidden (one take) |

How it works now:

- `SettingsPanel` takes `settings`, `onChange(patch)`, and `hide` (fields a host leaves out). Groups (Shape, Loudness, Pitch, File) fold, and a folded group shows a one-line summary (`42 s · 150 ms–2 s · rev 25%`). The fold state is remembered per host (`mangler_groups`, `editor_mangle_groups`).
- The editor flows the groups into as many 17 rem columns as fit (CSS columns, so a short group leaves no gap under it), with Loudness and Pitch folded at first. Rows wrap instead of overflowing: in a narrow column a number field goes under its label, and a segmented control under its name (fixed Oct 14, after the number fields ran out of their columns at some widths). Hints go to the editor's help line (`onHint`); the full Mangler uses tooltips.
- The editor keeps its length per file: it starts at the file's own length and isn't stored with the other settings. Its stored settings (`editor_mangle_settings`) are now the full set; old stored subsets read fine, since `sanitizeSettings` fills in the rest.
- The ranges in both hosts now have drag-to-change number fields (the editor had them, the full Mangler didn't).

## 2. Packaging

**Question:** should the mangler be a linked package instead of a copy?

**Answer:** there is no copy of the engine. `src/mangler/` (rng, plan, dsp, render, worker, settings, recipe) is imported by both hosts. Its only dependency outside the folder is `src/lib/audio/pitch.ts`. The glue (`batch.ts` for WAV encoding, `save.ts`, `license.ts`) depends on the app, as it should. The duplication was the two settings UIs, now one.

An npm package (an npm workspace, `packages/mangler-core`) would add a build step, versioning and a second `package.json`, for one consumer. It becomes worth it when:

- a second app uses the engine (a standalone phone PWA, a plugin, a CLI that batch-mangles folders), or
- the engine goes to the Spotykach repo or the transfer package (not planned: see the "PRs minimal" rule).

**To keep that door open at no cost now:**

- [ ] Move `pitch.ts` (or the YIN part) into `src/mangler/`, so the engine folder has no imports from outside it. The editor's pitch overlay imports it from there.
- [ ] Keep React, IndexedDB and `AudioBuffer` out of the engine files. A check script (like `check:mangler`) fails on an import from outside the folder.
- [ ] New engines (chop, AD, grid, sequencer render, synth) follow the same rule: pure functions on `Float32Array`, run in the worker.

## 3. Layout

The full Mangler is three columns (sources, settings, results), desktop only. The editor tool is a row under the waveform. With chopping, a slice pool, a grid, a sequencer and a synth, both need to change.

### Stations

**Station menu at the top.** Like the editor's tool menu (`EditorToolPicker`): a bar at the top names the open station and opens a grouped menu of all of them. The main stations (Mangle, Slices, Sequence) stay visible as buttons when there is room; the rest live in the menu. On a narrow screen the bar shows only the open station and the menu. A dot marks a station with unsaved work, as in the editor.

The full Mangler becomes a workspace with five stations and a results tray (drawn here as a side rail; in practice the top bar described above):

```
┌──────────┬───────────────────────────────────────────────┐
│ Sources  │  station controls      │  station canvas       │
│ Mangle   │  (folding groups with  │  (waveforms, results, │
│ Slices   │   summaries, basic     │   slice grid, step    │
│ Sequence │   first, "More" for    │   grid, synth scope)  │
│ Synth    │   the rest)            │                       │
├──────────┴───────────────────────────────────────────────┤
│ Results tray: kept results · play · save · to slices     │
└──────────────────────────────────────────────────────────┘
```

| Station | Controls | Canvas |
| --- | --- | --- |
| Sources | Picker, local files, include switches | Source waveform with parts and detected hits |
| Mangle | `SettingsPanel` + generate | Results, as now |
| Slices | Filter, tags, AD defaults | The slice pool as a grid of tiles (tap to play) |
| Sequence | Tempo, swing, pattern chain | 16-step grid, one row per track, A/B/C/D |
| Synth | Generator type, parameter ranges, dice | Waveform of the last few renders, "to slices" |

- **Folding groups everywhere.** The `SettingsPanel` pattern (header, summary when folded, remembered state) is the one control layout for every station. Each group shows its main controls; the rest sit behind "More".
- **The results tray** is shared by all stations: a mangled file, a sequenced loop and a synth hit all end up there and save the same way.
- **The editor tool** keeps its row layout but gets the stations that make sense on one file (Mangle, Chop, later AD and Synth for an empty slot) as a second-level menu inside the Mangler tool, built the same way as the station bar.

### Phone

- One station at a time, with the stations as a bottom bar and the results tray as a sheet that slides up.
- Controls full width, groups folded by default. Slider thumbs 24 px, rows at least 40 px high.
- **Compact controls (done Oct 14, desktop too).** Not slider *or* number, but both with less room: a single slider puts label, track and value on one row when the row is at least 20 rem wide (a container query), and gives the track its own row when narrower, so it never gets too short to use. A range keeps its two number fields above the track, since the track shows where the range sits. Groups are spaced tighter. `SettingsPanel` sets this through `density` (`compact` by default; `normal` is the old layout).
- The snippet table becomes a list of cards (number, source, length, play, menu). Drag to reorder with a handle, through `mobile-drag-drop`, which the app already uses.
- Waveforms: pinch to zoom, tap to play, long press for the menu.
- The hub door loses `desktopOnly` once this works.

## 4. Phone mode (memory)

Today's budget, from the first plan: 384 KB per second of decoded stereo float, 10 minutes of sources is about 230 MB, and 12 results are another 190 MB. A phone tab gets far less.

| Measure | Saves | Cost |
| --- | --- | --- |
| Decode sources to mono on a phone | ½ of source memory | Stereo sources lose width (the output is still stereo) |
| Keep decoded sources as Int16, convert to float per snippet in the worker | ½ again | A conversion per snippet, small |
| Pool cap: 2 min on a phone, 10 on desktop | Bounds the worst case | A warning when exceeded |
| Variations: 1–4 on a phone (default 2), rendered one at a time | Peak worker memory | Fewer takes per click |
| Results kept as recipe + peaks; render the audio when played or saved | 16 MB per result | A short wait on play (the render is fast and deterministic) |
| Synth: render one hit at a time, short lengths (max 4 s per hit), no oversampling on a phone | CPU and peak memory | Slightly more aliasing on bright FM sounds |
| Store result audio as 16-bit PCM when it has to be kept (edited results) | ½ | Slightly lower resolution, inaudible here |

- **Not a lower sample rate.** Rendering at 24 kHz would move zero crossings, onsets and cue points, so a recipe made on the phone would not render the same on desktop. Output stays 48 kHz.
- **Not a lossy format for working audio.** Opus or AAC through `AudioEncoder` saves the most space but needs a decode for every play and doesn't exist in every phone browser. Worth it only for storing sources, later.
- **Detection:** phone mode when `navigator.deviceMemory` is 4 or less, or on a coarse pointer with a narrow screen; a switch in the header overrides it. The same mode is useful on a weak laptop.
- Recipes as the stored form help desktop too: the results pool shrinks from gigabytes to kilobytes.

## 5. New features

### 5.1 Chop and transient detection v2

Today: `detectOnsets` in `dsp.ts` (energy-based), used for "snippet start: transient", "one hit per snippet" and re-cueing.

- **Detector:** spectral flux on a short FFT (1024 / hop 256) with an adaptive threshold (moving median + k). Three bands (low, mid, high), so a kick under a hi-hat isn't missed. Each onset is moved back to the energy minimum or zero crossing just before it, so the attack stays whole.
- **Hit end:** where the envelope falls a set amount (−30 dB by default) below the hit's peak, or the next onset, whichever is first. Hold time so short tails aren't cut.
- **Strip silence:** everything between a hit's end and the next onset is dropped. Leading silence of the source too.
- **Chop:** a source becomes a list of hits, shown on the source waveform (the parts modal gets a "Hits" layer). Each hit can be kept, merged with the next, or dropped, then sent to the slice pool. Settings: sensitivity, min gap, end threshold, max hit length.
- **Hit class:** low / mid / high from the spectral centroid, and "pitched" when YIN is confident. Used to sort slices and to fill a drum kit in the sequencer.
- The mangler keeps using the same detector, so "one hit per snippet" gets better too.

### 5.2 AD envelopes

- Per snippet: attack (0–500 ms) and decay (10 ms – ∞, ∞ meaning no decay), and a curve (linear, exponential). Applied after the gain, before the join.
- In the settings: AD ranges like the other ranges, so the dice pick per snippet. Off by default, so old recipes render the same.
- In the snippet list and on a slice: an editable AD per item, drawn over its waveform.
- `SnippetInfo` gets `attackMs` and `decayMs`; missing fields mean "none", so stored recipes stay valid.

### 5.3 Slice pool

- A new IndexedDB store, `mangle-slices`. A slice from a source is a reference (source id, region, reverse, shift, gain, AD), not audio, so it costs bytes. A synth slice stores its generator settings and seed, and so is also tiny.
- Slices come from: chopping a source, a result's snippet ("to slices", one or all), and the synth.
- The Slices station: a grid of tiles with a mini waveform, tap to play, tags, class (low/mid/high), filter and search, select many.
- **Out of the pool:** a "kit file", the selected slices one after another with a cue at each, which is exactly what Spotykach's slice mode plays. Or into the sequencer.
- Licences follow the slice: a slice from an ND source carries that level, as results do now.

### 5.4 Tempo grid

- Settings: tempo (40–240 BPM), grid (1/4, 1/8, 1/16, triplets), and length in bars, as long as it fits 42 s.
- Snippet length becomes a range of grid steps instead of milliseconds. A snippet's cue sits exactly on a grid line; its crossfade lies before the line, not across it.
- The file length is exact to the frame: `round(bars × beats × 60 / bpm × 48000)`. With "Loop the file", the tail folds into the head, so the length doesn't change and the loop is seamless.
- Two ways to fit a snippet to its steps: **Cut** (the default: take exactly that many frames from the source) and **Tape** (resample it to fit, which changes the pitch). A time-stretch that keeps pitch is out of scope, as in the first plan.
- Snap the cut to a transient (5.1), so a grid cut starts on a hit.
- **For the user only.** Spotykach reads no tempo, neither from `config.txt` nor from the WAV (confirmed Oct 14). The grid makes files that loop cleanly at a known tempo when played as a plain loop; nothing about the tempo is written into the file. The tempo and bar count go into the recipe and the file name (`mangle_120bpm_4bars_…`).

### 5.5 Step sequencer (A/B/C/D)

- 4 patterns (A–D) of 16 steps, and a chain (e.g. `A A B A`, up to 16 entries).
- Tracks: 4 to start, 8 at most. Each track plays slices from the pool: one slice for the track, or a different one per step (slice lock). Per step: on/off, velocity, and later probability and ratchet.
- Per track: volume, pitch (semitones), AD (5.2), reverse, mute and solo.
- Tempo and swing are shared with the tempo grid (5.4).
- **Playback:** Web Audio with a look-ahead scheduler, so it can be heard while editing. Sources are decoded into the slice cache once.
- **Render:** the same pattern rendered offline in the worker, to the exact length of the chain. Out as a result, with cues at each step that has a hit, each bar, or each pattern (a choice). The result goes to the tray and is saved like any other.
- Stored per sequence in IndexedDB; a sequence references slices, so deleting a slice in use asks first.
- **Browser only (decided Oct 14).** The sequencer is a tool inside the session, not something Spotykach plays. Its only way to the hardware is a rendered result. If it proves useful, a sequence could later be exported and imported as JSON or text.

### 5.6 Synth

Seeded generators, like the mangler: each parameter is a range and the dice pick inside it, so "Generate 8" gives eight different kicks, and any one can be made again from its seed.

| Generator | Built from | Main ranges |
| --- | --- | --- |
| Kick | Sine with a pitch envelope, click, drive | Start / end pitch, pitch decay, amp decay, click, drive |
| Snare | Tone + filtered noise | Tone pitch, noise colour, snap, decay |
| Hat / cymbal | Six detuned squares or noise, band-passed | Metal, brightness, decay (closed / open) |
| Clap | Noise bursts with spacing, reverb tail | Bursts, spread, tail |
| Tom / perc | Modal resonator (a few tuned modes) | Pitch, material, decay |
| FM | 2 or 4 operators, ratios, indices, envelopes | Ratios (harmonic / free), index, feedback, envelope shapes |
| Noise texture | Filtered noise with a moving filter | Colour, sweep, length |

- Rendered in the worker at 48 kHz, as pure array math (like the rest of the engine).
- Each render goes to the slice pool or the source pool (so it can be mangled), or straight to the tray.
- A synth slice stores generator + settings + seed, not audio.
- **Phone cost.** Kicks, snares and hats are cheap (a few oscillators and a filter per sample). FM with 4 operators and feedback, and the modal resonator, cost more; on a phone they render one at a time with a progress bar and no oversampling. Start with the cheap generators and measure before adding the heavy ones.

## Order

Each phase is usable on its own.

**Phase 1 — Parity (done)**

- [x] `SettingsPanel` shared by both hosts, folding groups with summaries
- [x] Editor tool: every setting except source mix, max per source and variations
- [x] Rows wrap instead of overflowing; editor groups flow in columns
- [x] Compact density: one row per slider where it fits, ranges keep fields + track

**Phase 2 — Workspace and phone mode**

- [x] Engine folder self-contained: `pitch.ts` moved to `src/mangler/`; `check:mangler` fails on an engine import from outside the folder (glue: `batch.ts`, `save.ts`, `license.ts`)
- [x] Station bar: moved to Phase 4 and done there (Mangle | Slices in the top bar). The results tray is still the Mangle station's results column
- [x] ~~Results as recipe + peaks~~ Changed (Oct 14): results and pack downloads are stored, then their blob is swapped for the copy read back from IndexedDB, which the browser keeps on disk. Same memory saving, without re-decoding every source to play a result, and it keeps working when a source has left the pool
- [x] Phone mode (`ui/phoneMode.ts`): mono decoding, a 1 min decode cache, pool warning at 2 min, at most 4 variations. On by itself at ≤ 4 GB or a narrow touch screen; the header's phone button overrides it
- [ ] Int16 sources: later, if phones still run out. It needs the engine to read Int16, which touches every cut
- [x] Phone layout: below `lg`, one column at a time (Sources, Settings, Results) from a bottom bar; Generate jumps to Results; result cards wrap their buttons
- [x] Hub door: `desktopOnly` dropped, "Works on a phone"

**Added Oct 14 — Rests and soft parts** (Loudness group)

- [x] *Rests*: a chance (0–50 %) that a snippet is silence of its own length. Its cue point stays, so on the hardware it is an empty slice
- [x] *Soft parts*: a chance (0–100 %) that a snippet is turned down, by an amount picked between *Softer by* min and max (1–40 dB, default 6–18)
- [x] Their own dice per position (`deriveSeed(seed, 0x50f7, index)`): turning them on changes no other pick, and at 0 % a render is bit-identical to before. Stored on the snippet (`rest`, `softDb`), so edits keep them. The list shows "rest" or the gain with the soft part in blue
- [x] In both hosts, through `SettingsPanel`; checks in `check:mangler`

**Phase 3 — Chop**

- [x] `hits.ts` (with a small radix-2 FFT in `fft.ts`): spectral flux in three bands, each scaled to its own loud end; a moving-median threshold; and a real rise (some band ≥ 8 dB over the 15 ms before, within 20 dB of the loudest band), so noise jitter and the click of a sound being cut off are not hits. Each hit is checked in the samples (louder after than before), moved back to its attack on a zero crossing, ends where it has fallen 30 dB (or at the next hit), and is classed low / mid / high by its centroid. Runs in its own worker (`hits.worker.ts`, `hitsClient.ts`): about 0.6 s per two minutes of audio
- [x] Checks in `check:mangler`: 12 of 12 hits on time (±4 ms), kicks low and hats high, quiet kicks under loud hats found, none in steady noise, a held tone or silence, the FFT against a plain DFT
- [x] The parts modal is now *Parts and hits*: *Find hits* (gentle / normal / aggressive, tails to −20 / −30 / −45 dB), a coloured lane under the wave (click to hear a hit), a list to play, merge or drop hits, then *Use as parts* (snippets only from the hits, never the silence) or *Make a kit*
- [x] *Make a kit*: a new result (kept) with every hit once, in order, a cue at each, made with all snippets fixed, so the snippet list can reorder, drop or repitch them. Named `kit_<source>`
- [x] *One hit per snippet* uses the new detector and also ends a snippet where its hit has died away, so no silent tail comes along. Re-cue at hits uses it too. A `detector` setting keeps the old one for results made before (`recipeSettings` reads a missing one as `energy`)
- [ ] Later: hits stored on the source, so dropping and merging survive closing the modal (comes naturally with the slice pool)
- [ ] Later: Chop in the editor's Mangle tool

**Phase 4 — Slices and AD**

- [x] `mangle-slices` store (DB version 7). A slice (`slices.ts`) is a region of a pool source plus reverse, shift, gain and envelope, and a 48-point outline for its tile; no audio. `renderSlice` makes its sound, and a kit renders each slice the same way (checked: a kit equals its slices one after another, to 1e-12)
- [x] Station bar in the header: *Mangle* (sources, settings, results) and *Slices* (with a count). Icons only below `sm`. Remembered (`mangler_station`)
- [x] Slices station (`ui/SlicePool.tsx`): tiles with play, class colour and outline; filter by class (low, mid, high, other), search by name or source; click, Shift, Ctrl/Cmd and Ctrl+A to select, Space to play, Delete to remove. A slice whose source has left the pool shows "source gone" and can't play
- [x] To slices: from the hits modal (every hit, with its class) and from a result's snippet list (the selected snippets, as they sound there; rests skipped)
- [x] Kit file out of selected slices, in the order shown, from any number of sources. *Make a kit* in the hits modal goes through the same `makeKit`
- [x] AD in the engine (`applyEnvelope`: attack from silence, exp to −60 dB or linear to 0 over the decay), its own dice (`deriveSeed(seed, 0xad, index)`), off by default. *Envelope* group in `SettingsPanel` (both hosts), an *A / D* column in the snippet list, carried onto slices
- [ ] Later: edit AD (and shift, direction, gain) per snippet in the list and per slice on its tile

**Phase 5 — Tempo grid**

- [x] *Tempo grid* group (both hosts): tempo 40–240 bpm, step 1/4 · 1/8 · 1/16 · 1/8T · 1/16T, bars (as many as fit 42 s), snippet length in steps (1–32), Cut / Tape. On the grid the Shape group's fill, length, snippet length and crossfade make way for a note
- [x] Exact length: `round(bars × 240 / bpm × 48000)` frames; grid line k at `round(k × bar / steps per bar)`, each rounded on its own so nothing drifts. Every snippet runs line to line in whole steps; a short one (one hit, a short source) is padded with silence, a long one cut on the line. No crossfades: cuts on the line with the 2 ms declick, so every cue is exactly on a line. *Loop the file* keeps the length
- [x] The planner still draws seven numbers per snippet: the length draw is over the step range (± half a step), its nearest whole step count is the snippet's, and the leftover is how far *Tape* speeds it up or slows it down (about ±7 st). Grid off: renders unchanged
- [x] Names on the grid: `mangle_120bpm_4bars_<date>_<seed>`. Nothing about the tempo is written into the WAV
- [x] Checks: exact length at 123 bpm, cues on lines, whole steps, Tape against Cut, loop, a reordered edit

**Phase 6 — Sequencer**

- [x] `sequence.ts`: patterns A–D of 16 sixteenths (one bar each), a chain of up to 16 (as many bars as fit 42 s), up to 8 tracks. Per step: on, velocity (100 / 66 / 33), a slice of its own (slice lock). Per track: slice, volume, shift, mute, solo. Tempo and swing (odd sixteenths late by up to half a step). Every step on its own rounded line, so the chain is exact
- [x] *Sequence* station (third in the top bar): transport, tempo, swing, the pattern being edited, the chain (click a pattern to cycle it), tracks of 16 steps with the playhead; right-click or long-press a step for velocity and slice lock; add tracks, clear a pattern, copy it to another. Edits go through updaters, so quick clicks build on each other. Saved in `localStorage` (`mangler_sequence`)
- [x] Live playback (`ui/useSequencePlayer.ts`): a look-ahead scheduler on the audio clock; it reads the sequence every step, so edits, tempo and swing are heard straight away. Each sound is rendered once (the slice as it is now plus the track's shift) and kept
- [x] Render: the chain mixed exactly, tails past the end folded into the start (*Loop tails*) or cut, a −1 dBFS limiter, cues at hits, per beat or per bar. A result marked *sequence* (named `seq_<bpm>bpm_<bars>bars_<chain>`): playable, croppable, re-cueable, savable and usable as a source; each hit is kept as a snippet entry, so licences follow the slices used
- [x] Checks: hits follow the chain, slice lock, velocity, mute and solo, swing on odd steps only, exact length, folded tails, cues
- [ ] Later: export and import a sequence as JSON or text

**Phase 7 — Synth**

- [x] `synth.ts`: kick (pitch sweep, click, drive), snare (tone + filtered noise + snap), hat (808 square cluster or noise, band- and high-pass), clap (hands with jitter and a tail), perc (five modes from harmonic to membrane, with a strike), FM (two operators with feedback, a decaying index, a ratio that may snap to halves) and noise (a sweeping resonant low-pass). Every parameter a range; one seeded pick per parameter, in order, so a seed gives the same take. Peak to −1 dBFS, at most 4 s, mono. 1–5 ms per take; a phone renders them one at a time, at most 4 per click
- [x] *Synth* station (fourth in the top bar): generator, its ranges (compact), number of takes, Generate; takes as tiles with play. Per take, or all: *Slice* (a switched-off source of its own plus a slice of it, classed by generator), *Source* (switched on, to mangle), *Result* (a result marked *synth*, for the save routes). Ranges per generator remembered (`mangler_synth`)
- [x] Empty slot → Synth: the slot choice in Studio has *Synth* next to *Sample Mangler*; it opens the mangler on the Synth station, and each take gets an *into <slot>* button. Removed Dec 3, 2026: one synth hit for a slot isn't worth its own choice there. *Sample Mangler* from an empty slot still gives takes the *into <slot>* button.
- [x] Checks: every generator deterministic per seed, at −1 dBFS, values in range; the hit detector reads a synth kick as low and a hat as high (the centroid is now power-weighted, so a click no longer makes a kick read as mid)
- [ ] Later: tune the generators by ear; more of them (cowbell, rim, bass drop)

**Added Oct 14 — Round two** (after the first look at all phases)

- [x] Integration: results and slices *To sources*; a slice editor next to the pool; kits say where they land and light up there
- [x] Sequencer steps: drag up or down for velocity (fill height) or pitch (±24 st, shown on the step), picked with *Drag: Velocity / Pitch*; pitch in the step menu too
- [x] Pool filters: name or origin, and kind (files, packs, project, synth, made here); the pool's checkbox, bin and dice act on what is shown
- [x] Dice (`randomize.ts`, rolls within usable bounds, checked): every settings group, *Surprise* next to the presets (both hosts), the source pool, a slice pick for kits, the sequencer (track slice, track steps after the slice's class, the pattern, the chain), the synth's ranges, and a random pick per category in the sample browser
- [x] Mangler projects (`project.ts`): *Project* menu with Save, Save as, Open and Start fresh. The source pool, results, slices, sequence, synth ranges and settings together, in `Mangler/<name>/` on the workspace (the folder Studio uses: `mangler.json` plus `sources/` and `results/`), or one `.mangler.zip` where folders can't be written. A zip round trip is checked byte for byte
- [x] Spotykach link (MIDI, `ui/useMidiLink.ts`), from what the firmware does (`core.midi.cpp`, `core.ui.cpp`): *Lead* sends clock (24 ppqn, on the unswung grid) and Start / Stop; *Follow* takes the tempo, Start, Stop and Continue from an incoming clock, every sixth tick a sixteenth; a track routed to *SK A* or *SK B* sends its steps as notes on that deck's channel (60 + pitch, velocity), even without a slice. Tested against a fake Web MIDI port; not yet on hardware
- [x] *Send to Spotykach* over USB on result cards (standalone only, with the USB setting on): tape and slot (occupied ones marked), `toSlotFile` then `writeSlot`; the device goes back to MIDI when the dialog closes. Not yet tested on hardware
- [ ] Later: sequence export as JSON or text; sending a whole kit to six slots at once

**Added Oct 14 — Track kinds, CCs, scale**

- [x] Fixed: right-click on a step showed nothing. The menu was in the page but a page-wide rule makes body's children `position: relative`, so it flowed below the screen; it now renders in a portal with an inline `position: fixed`
- [x] Track kinds: *Slice* (as before), *Cue* (a result or a pool file with cue points; each step's note picks a cue, C1 the first, and doesn't repitch), *CC* (one of the Spotykach's CCs from its manual's table, to deck A or B)
- [x] CC tracks: *Steps* (a value per step, dragged; a toggle CC sends 127, a momentary one 127 and then 0 before an off step) or *LFO* (sine, triangle, saw, square, random; a cycle of 2 steps to 4 bars; min–max; phase; drawn as a curve), sent four times a step over the Link
- [x] Scale: a root and scale for the sequence; a slice track's *Scale* switch snaps its step pitches to it, in playback and MIDI alike, and dragging a pitch moves through scale notes
- [x] Step menu per kind: on/off, velocity, pitch (with the note it plays), slice lock; the cue (number, note, time, play); the CC value
- [x] Dice per kind: random cues for cue tracks, values for CC steps, a new LFO; the pattern dice rolls every track that has something to play
- [x] Two-line track headers; steps line up across kinds
- [x] Checks: cue notes to segments, scale lock, CC values, toggles and momentary release, LFO range and shape, a deck-only step's note
- [x] Polyphony (Shape group, off the grid): a snippet keeps ringing while the next ones start, so a long one merges with several short ones. *Overlap* (a range, per snippet, on dice of its own) says how far into a snippet the next one starts; *Max layers* (2–6) caps how many sound at once. The layers are summed with equal-power fades (the crossfade range), and the −1 dBFS limiter catches the sum. Off: renders unchanged. Stored on the snippet (`advance`), so edits keep it
- [x] Removing sources (one, the switched-on ones) also removes the slices cut from them and lets the sequencer go of them (track slices, step locks, cue tracks on those files); discarded results free the cue tracks that played them. Results made from removed sources stay
- [x] The Spotykach's card, both ways: results into slots (one, or every kept one into consecutive slots), slots back into the source pool with their cue points and INAM name. Over USB or on the SD card in a reader (Studio's SD folder, asked once if Studio has none), one dialog for both. Standalone only
- [x] The results' own bar moved from the foot to the top: count, the *Kept* menu (library, Browse pool, new project, send to the card, into the source pool; *Add to project* in Studio), *Clear unkept*, storage
- [x] Guided tour brought up to date and kept to the basics: add sounds, roll the settings, generate, keep, the Kept menu, the other stations. Each step points at its dice (roll first, open the details for control). The tour switches to Mangle and to the right phone pane per step, and a hidden target centres the card
**Added Oct 15 — Pool, cards, editor**

- [x] Pool filters are toggles: kinds (several at once) and tags (typed text kept with Enter, each on or off, removable). Generate, the pool's dice, its checkbox and bin act only on what the filter shows; the footer counts switched-on sources the filter hides
- [x] A star per pool source: keeps the file as it is (48 kHz WAV, its own cue points, up to 42 s) as a starred result of kind *pool file*; a source that is a kept result (put in the pool, or starred) shows its star filled, and a click unkeeps
- [x] Result cards: scissors open the hits dialog on the result itself (hits found on open, no parts); *To slices* and *Make a kit* put the result in the pool, switched off, as the slices' source. *Export* menu: user library, Browse pool, new Studio project, Spotykach card; the Kept menu offers the same for every starred result
- [x] The editor opened from the mangler has no Mangler tool (and no *Edit in Mangler* in the slicer)
- [x] Pool icon: waves (Browse pool, the phone's Sources tab)
- [x] Merge in a result's snippet list (as in the hits list): a snippet joined to the one before it gets no cue point, so the two play as one slice; per row (with the next) or for neighbouring selected rows, and split again the same way. The audio stays bit-identical; stored on the snippet (`joined`)
- [x] Presets as styles: eight new ones for what came since (Drum hits, Beat grid, Broken beat, Tape chops, Cloud, Drone, Sparse, Melodic). Picking one sets its settings and keeps it as the style; the dice next to it then roll everything, with the style's own settings put back near their values (lengths ×/÷1.5, chances ±0.1, switches kept). *All* rolls ignoring the style; a group's dice stays near the style too
- [x] A lock per settings group: the dice (all, style, the group's own) and presets leave a locked group as it is. Style and locks are remembered
- Note: on the Spotykach a note only retriggers a deck at a pitch (firmware: `_on_midi_note_on`), so cue tracks play their segments here; over the Link they send their cue's note

**Added Oct 16 — Timeline, chance, automation**

- [x] Step menu: the note name next to the pitch field has a fixed width, so the field stays put while dragging (C4 → C#4)
- [x] Chance per step (5–100 %, absent: always): drawn afresh each time round, live, in the render and over MIDI alike (one draw per step, only for steps that have one). In the step menu (100 / 75 / 50 / 25 and a field), as a *Drag* mode, and on the lane. A step with a chance is fainter and has a corner mark. A momentary CC step that loses its draw lets go at once
- [x] Pattern controls together at the top: A–D, Roll, Clear, Copy to. Clear and copy take CC automation along
- [x] CC tracks get a third mode, *Auto*: automation drawn per pattern (points at quarter steps, 0–127, lines or *Smooth* S-curves, held before the first point and after the last). It belongs to the pattern, like its steps, so it moves with the pattern's blocks. Sent at the pattern's start, then only when the value moves (up to four a step). Value CCs only, like the LFO. Dice: 2–5 new points
- [x] Timeline (`ui/SequenceTimeline.tsx`) under the grid: the chain as one block per bar, scrolling sideways. Drag a block by its handle to move it (Alt: copy), click it to edit its pattern above, cycle its letter, remove it; add, roll and drop bars from its header (the chain row at the top is gone)
- [x] Timeline views, as in a DAW's clip editor: *Steps* (every track, mini cells that click and drag like the grid's; LFO and automation tracks show their curve), *Notes* (the active track as a piano roll: a slice track's pitches, out-of-scale rows dark with Scale on; a cue track's cues), *Automation* (the active CC track, a lane per block: double-click adds a point or removes one, drag moves, Alt for free time, box select, Delete and the arrow keys). The active track is the last one touched
- [x] Under Steps and Notes, a lollipop lane for the active track: velocity (a CC step's value), pitch (a cue track's cue) or chance; drag across it to draw
- [x] Phone (under 768 px): *Pattern* / *Timeline* switch, one at a time. Tablets and up: the timeline stays docked at the bottom (at most 45 % of the height, foldable)
- [x] Checks: chance (no draw without one, about half at 50 %, under the roll plays), automation (held, line, S-curve, messages only when moving, nothing for a pattern without points)
- [ ] Later: a playhead-follow option for the timeline; drawing automation across several blocks in one stroke

**Added Oct 16 — Undo, connected automation, timeline size, other MIDI devices**

- [x] Undo and redo for the sequencer (`ui/useUndoable.ts`): buttons next to Play, Ctrl+Z and Ctrl+Shift+Z / Ctrl+Y (not while typing in a field). Every edit in the station is a step, a dice roll too; changes within 400 ms merge (a drag is one step). A clock's tempo and letting go of removed slices don't count; opening a project or starting fresh clears the history. In memory, 100 steps
- [x] *Connect* for automation: one curve over the whole chain, from a block's last point to the next block's first and from the end round to the start, instead of holding within each pattern. It still lives per pattern, so it follows the blocks when they move. Sent at the chain's start, then when it moves
- [x] Timeline size: drag its top edge (tablet and up; double-click for the default); the steps rows, the piano roll, the lane and the automation grow with it. Zoom the step width (6–32 px) with the magnifiers or Ctrl + wheel. Both remembered (`mangler_timeline_size`)
- [x] Dropdowns: dark lists with light text everywhere (`index.css`); a select's own colour no longer carries into its options
- [x] Other MIDI devices: a track's *SK* menu lists every other output (once MIDI is connected) under *Other MIDI devices*, with its own channel (1–16). Notes go there as for a deck; a CC track takes any CC number (0–127, a plain value: LFO and automation work). The Link panel can send the clock and Start / Stop to chosen other devices too. A track keeps the device's name, so it finds it again; one not connected is marked so
- [x] Checks: connected automation (through a pattern without points, round the loop, following the chain), a step and a CC to another device (its port and channel, no deck, CC as a value)
- [ ] Later: the undo history in the editor's style for the other stations; names for a device's CCs

**Added Oct 16 — Piano roll scales**

- [x] Step menu wide enough for the chance row (20rem, never wider than the screen)
- [x] Notes view: a piano down the side (white and black keys, every key named when the rows are tall enough, C in bold); click a key to hear the track at that pitch (a cue track: its cue). Grid rows shaded as the keys; note blocks show their name when there is room
- [x] Scale mode in the Notes view: *Free* shows every row, those outside the scale hatched (a note on one gets a red edge); *Lock* folds the rows to the scale's notes only (each key keeps its name and colour) and moves the notes outside it to the nearest scale note (`lockToScale`, also behind the track's *Scale* button). Locked, playback snaps as before
- [x] A scale per track: the Notes view's root and scale pickers change the sequence's scale (*All tracks*) or the track's own (*This track*, `SeqTrack.scale`, which wins over the sequence's in playback, MIDI notes, dragging and the step menu)
- [x] Checks: a track's own scale wins; locking moves out-of-scale pitches and leaves the rest

**Added Oct 16 — AD for slices, two ways**

Slices already had an AD of their own in the slice pool (`SliceSpec.envelope`: it changes how the slice plays, everywhere). Two more:

- [x] *Edit the audio:* a slice opens in the editor as it sounds (region, shift, direction, gain, envelope rendered), from the slice pool (*Open in the editor*) or a slice track (pencil, or *Edit the slice* in its AD popover). Every save there (an applied tool, or *Replace the slice*) puts the edited sound in the source pool, switched off and marked as that slice's (`forSlice`), and the slice becomes all of it with those settings baked in (reset to none). The next save replaces that sound when nothing else plays it; deleting the slice takes it along. The original source stays as it is; licences carry over from it
- [x] *Playback only:* an AD per sequencer track (`SeqTrack.env`: attack, decay, exp or linear), for slice and cue tracks, from the track's *AD* button (a popover with the shape, the values, *Hear it*). Applied on top of the sound's own envelope when it is rendered to play: live (the player keys its buffers on it), in the sequence render, in auditions and on the piano keys. The slice isn't touched; the same slice on two tracks can have two envelopes
- [x] Checks: a track's envelope goes with its hits and its sounds; the same slice with and without one makes two sounds. Tried in the browser: the editor opens on the slice as it plays, a save repoints the slice, a second save replaces the first edited sound
- [ ] Later: an envelope per step (a step lock, as for the slice)

**Added Oct 16 — Loop a pattern, more patterns**

- [x] *Loop* in the pattern group: plays the pattern being edited over and over instead of the chain, and follows it when another pattern is picked. A playback setting, not part of the sequence or its undo; switching in or out keeps the place in the bar. The playhead shows on the pattern's picked bar in the timeline (or its first). *Render* still renders the chain
- [x] More patterns: up to 16 (A–P), added with *+* (empty, and edited) and taken off the end with *−* (cleared; not while the chain plays it). `Sequence.patternCount` says how many are in use (absent: 4). Every track keeps steps for all 16, so any pattern reads safely; sequences and projects saved with A–D get empty E–P on load, and the count covers at least what the chain plays
- [x] With more than four patterns, *Copy to* and a bar's pattern in the timeline become dropdowns (with four, the buttons and the click-to-cycle stay)
- [x] Checks: an A–D track filled to A–P (a malformed one refused), the patterns in use, a fifth pattern playing in the chain
- Not checked in the browser: the loop's live playback (the headless browser has no audio); adding patterns, the loop button and the dropdowns were

**Added Oct 16 — Phone layout pass** (after trying the live site on a OnePlus 10 Pro)

- [x] Fixed: the bottom bar (Sources, Settings, Results) was below the screen on a phone. The page was `h-screen` (100vh), which a phone browser measures without its address bar; now `100dvh`, as Browse already had
- [x] Generate (or Stop) sits in the bottom bar, so it is there on every pane, not only Results; it still jumps to Results. The Results header loses its own Generate below `lg` and becomes two short rows: *Variations* is a drag field instead of a slider
- [x] Source pool: sorted newest first by default, with *Newest / Oldest / A–Z* next to the filter (remembered, `mangler_pool_sort`). Only the list: Generate still takes the sources in the order they were added, so a seed renders the same whatever the list shows
- [x] Sequencer header regrouped. Always in view: play, undo, the patterns and their loop, and on a phone *More / Less* in the same corner, open or folded (it used to land mid-header once open). The rest comes in groups, a row each on a phone: pattern tools (+ −, Roll, Clear, Copy to), tempo / volume / swing, Drag and Scale, then Presets, Link, cues, loop tails and Render (which says how many bars). From `md` they flow in one row as before
- [x] Volume and swing (sequencer) and Takes (synth) are drag fields like the tempo, no sliders
- [x] Scrolling over the steps on a phone: a swipe that starts on a step scrolls instead of changing it. A finger holds a step still for a moment (200 ms; it shows its value and ticks) before a drag sets it; a tap still switches it, a long press still opens its menu. The same in the timeline's mini cells. The tracks list contains its overscroll, so a swipe down at the top doesn't reload the page
- [x] Drag fields (`ScrubNumber`, everywhere) let a vertical swipe scroll on a touch screen; a finger scrubs sideways. A mouse is unchanged
- [x] Checked in headless Chrome at 412 px with touch: the bar stays on screen, a quick swipe on a step scrolls 230 px and changes nothing, hold-and-drag sets the velocity without scrolling, a tap toggles
- [ ] Later: try the hold time on a real phone (200 ms); a slice tile and a result card's waveform may want the same treatment

**Added Oct 16 — The editor on a phone, first pass** (the mangler's slice and result editing opens it)

The editor is one component (`WaveformEditor`) with two mounts: Studio (`App.tsx`) and `LooseFileEditor` (`EditorMode.tsx`), which the `#/editor` route, Mangle, Browse and Submit all open. So every change is for a phone only, and desktop stays as it was:

- [x] A `phone` variant in `index.css`: narrower than 768 px *or* lower than 500 px (a phone on its side). Every editor change is behind it (`phone:` classes, `isPhoneWidth()` for the one piece of state), nothing else changes
- [x] Edge to edge, no rounded box; the header is one line (name, saved state, History, ✕), without the tape icon and the note
- [x] History is a drawer over the editor, folded at first, opened from the header (with the number of versions), closed by a tap beside it. On anything wider it is the column it was, open at first
- [x] Less padding round the tools and the wave; the tool menu as wide as the screen; the view bar on one line (no hover-only shortcuts list, short zoom sliders, *Fit view* and *Fit trim* as icons)
- [x] Transport: smaller buttons, wrapping onto a second row in portrait. Close is the header's ✕ there. The same sizes for the hosts' own buttons (Download, Add to pool; Studio's Save unique and Save copy)
- [x] Checked: desktop pixel for pixel against before at 1400, 1024 and 800 px wide, with and without a tool open (the only difference is the clock in the History entry); phone portrait (412 × 860) and landscape (860 × 412) with Trim, EQ, Slicer, Automation, Pitch, the tool menu and the History drawer
- [x] Second pass, touch on the wave: see below
- [x] A lower wave by default on a short screen: 160 px below 500 px high. Only a height you set is remembered, so the default follows the screen
- [ ] Studio stays desktop-only for now; it gets the same layout in a narrow window, as it shares the component

**Added Oct 16 — Touch on the wave** (after a test of the editor on a phone: "very usable, so this is the right method")

What the test found, and why. Most of it was one cause: the overlays (Pitch, Slicer, Cutter, Automation, the ruler) dragged with `mousedown` and a window `mousemove`, and a touch screen sends no `mousemove` while a finger drags. A tap worked (it showed Pitch's light bar), a drag did nothing. The trim grips used pointer events but sat in the wave's scroll area, where the browser took the drag as a scroll.

- [x] One finger for the tools, two for the view (`utils/touchGestures.ts`, `useTwoFingerGesture`). The wave's scroll area is `touch-none`. A second finger starts the gesture: spread sideways to zoom in time around the point between the fingers, up and down for amplitude (as Ctrl and Shift+scroll); move both to pan, and up or down scrolls the editor (so in landscape the wave and its grips can be reached). The hook listens in the capture phase: once two fingers are down, nothing in the wave sees their moves, so a pinch that starts on a trim grip leaves the trim alone
- [x] The same on the mangler's result waves; a pinch on a compact card opens it zoomed, as the wheel does
- [x] A double tap reaches the wave as a `dblclick` (phone browsers don't send one reliably), so the existing double-click actions work: an automation point, a pitch region, a slice marker
- [x] Pitch, Slicer, Cutter, Automation and the ruler drag with pointer events. A mouse behaves as before
- [x] Automation by touch: double tap adds a point, hold a point (250 ms, a short buzz where the phone has one) then drag to move it, a tap selects it, a swipe that misses changes nothing. Segments the same. The mouse keeps its box select
- [x] Bigger grab areas on a touch screen (`pointer: coarse`), same look with a mouse: trim grips 28 × 40 px with the trim's edge drawn up the wave, fade corners 36 px, loop crossfade handles 40 px, slice markers 32 px, cut edges 32 px, automation points 44 px, ruler markers
- [x] Advanced EQ and the keyboard map: a sheet along the bottom on a phone (a window elsewhere). Their ✕ didn't respond to touch because it sat in the window's drag handle, which swallowed the tap; buttons no longer start a drag. Both close when the tool changes, and on a phone when the tool menu opens (the sheet covered its lower half). The EQ's bands drag with a finger; the keyboard's keys shrink to fit
- [x] Tool rows: the dividers between groups are hidden on a phone and the button groups wrap, so EQ and Pitch no longer push a lone divider onto a line and leave a gap
- [x] The slicer's "not implemented on Spotykach yet" banner is a small strip on a phone; it covered most of the wave
- [x] Checked in headless Chrome with real touch input (CDP touch events) at 412 × 860, 360 × 740 and 860 × 412: pinch both ways, two-finger pan, trim grips and move bar, a pinch from a grip, the advanced EQ (fits, band drag, ✕, reopen, closes on a tool switch), Pitch edges and double tap, Automation double tap / quick swipe / hold-and-drag, a slice marker drag, the keyboard map (fits, ✕). Result cards: pinch opens and zooms, amplitude, pan, two fingers up scroll the list
- [ ] On a real phone: the hold time (250 ms) and how pinching feels on a long file (each step redraws the wave)

## Decided Oct 14

- **Tempo:** Spotykach reads none, from `config.txt` or the file. The tempo grid is a convenience for plain loops (5.4).
- **Sequencer:** lives only in the browser session; out to the hardware as a rendered result, or live over the MIDI link (clock and notes). A JSON or text format may come later (5.5).
- **Storage:** the workspace folder holds mangler projects next to Studio's projects; the browser's own storage stays the working copy.
- **Phone:** the full tool with smaller limits and compact controls (section 3, Phone), not a separate lite tool.
- **Synth:** fine as a start; watch its CPU and memory on a phone (5.6).
- **Tools menu:** a station bar at the top like the editor's tool menu, main stations always shown (section 3).
- **Synth for an empty slot:** yes. The empty-slot choice gets a Synth option that opens the Synth station for that slot; the hit goes straight into the slot (Phase 7). Reversed Dec 3, 2026: the option is gone, the Synth station is one click inside *Sample Mangler*.
- **Compact controls:** everywhere, both hosts (done, see Phone).
