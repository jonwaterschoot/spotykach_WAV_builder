#!/usr/bin/env node
/**
 * Checks for shifting the pitch of parts of a file (src/lib/audio/pitchParts.ts).
 *
 *   node scripts/check-pitch.mjs        (or: npm run check:pitch)
 *
 * The layout: lengths, where the slice points land, overlapping parts and the fades.
 * The audio, rendered as audioProcessor.applyMultiPitchShift renders it: the file
 * outside the parts, the pitch inside them, the hits on the markers, and the joins.
 *
 * Needs Node 22.18+ / 23.6+ (type stripping). Exits 1 on any failure.
 */

import { pitchLayout, pitchName, pitchSlicePoints, pitchedParts, renderPitch } from '../src/lib/audio/pitchParts.ts';

let failures = 0;
const check = (ok, label, detail = '') => {
    console.log(`${ok ? '  ok ' : 'FAIL '} ${label}${!ok && detail ? `  (${detail})` : ''}`);
    if (!ok) failures++;
};
const section = title => console.log(`\n${title}`);
const near = (a, b, eps = 1e-9) => a.length === b.length && a.every((v, i) => Math.abs(v - b[i]) < eps);
const list = a => a.map(v => +v.toFixed(4)).join(', ');

const SR = 48000;
const FRAMES = 4 * SR;
const FADE = 0.02;
const points = [1, 1.5, 2, 3];

/** Segments that tile the source in order and the result end to end. */
const tiles = ({ segments, frames }, sourceFrames) =>
    segments.every((s, i) => s.start === (i ? segments[i - 1].end : 0) && s.at === (i ? segments[i - 1].at + segments[i - 1].length : 0))
    && segments.at(-1).end === sourceFrames && segments.at(-1).at + segments.at(-1).length === frames;

section('Lengths and markers');
{
    const up = pitchLayout([{ start: 1, end: 2, semitones: 12 }], FRAMES, SR, FADE);
    check(up.frames === 3.5 * SR, 'an octave up on 1 s of 4 s: 3.5 s', String(up.frames / SR));
    check(near(pitchSlicePoints(points, up, SR), [1, 1.25, 1.5, 2.5]), 'the markers move with the audio, the one inside to the middle of the part', list(pitchSlicePoints(points, up, SR)));
    check(tiles(up, FRAMES), 'the segments cover the file once, end to end');
    check(up.segments.map(s => s.fade).join() === '0,960,960', 'a 20 ms fade before each join, none at the start', up.segments.map(s => s.fade).join());

    const down = pitchLayout([{ start: 1, end: 2, semitones: -12 }], FRAMES, SR, FADE);
    check(down.frames === 5 * SR, 'an octave down: 5 s', String(down.frames / SR));
    check(near(pitchSlicePoints(points, down, SR), [1, 2, 3, 4]), 'markers an octave down', list(pitchSlicePoints(points, down, SR)));

    const fifth = pitchLayout([{ start: 1, end: 2, semitones: 7 }], FRAMES, SR, FADE);
    check(fifth.frames === 3 * SR + Math.round(SR / Math.pow(2, 7 / 12)), 'a fifth up: the part is 1 / 1.498 as long', String(fifth.frames));

    const none = pitchLayout([{ start: 1, end: 2, semitones: 0 }], FRAMES, SR, FADE);
    check(none.segments.length === 1 && none.frames === FRAMES, 'a part at 0 semitones changes nothing');
    check(near(pitchSlicePoints(points, none, SR), points), 'and the markers stay');
}

section('Parts at the ends, neighbours and overlaps');
{
    const first = pitchLayout([{ start: 0, end: 1, semitones: 12 }], FRAMES, SR, FADE);
    check(near(pitchSlicePoints(points, first, SR), [0.5, 1, 1.5, 2.5]), 'a part at 0: everything after moves 0.5 s earlier', list(pitchSlicePoints(points, first, SR)));
    check(first.segments[0].fade === 0, 'a part at 0 starts without a fade');

    const last = pitchLayout([{ start: 3, end: 4, semitones: 12 }], FRAMES, SR, FADE);
    check(near(pitchSlicePoints(points, last, SR), points) && last.frames === 3.5 * SR, 'a part at the end: the markers before it stay, the file is 3.5 s');

    const pair = pitchLayout([{ start: 1, end: 2, semitones: 12 }, { start: 2, end: 3, semitones: -12 }], FRAMES, SR, FADE);
    check(pair.segments.length === 4 && near(pitchSlicePoints(points, pair, SR), [1, 1.25, 1.5, 3.5]), 'two parts side by side, each its own pitch', list(pitchSlicePoints(points, pair, SR)));
    check(pair.segments[2].fade === 960, 'a fade between them too');

    const overlap = pitchLayout([{ start: 1, end: 2, semitones: 12 }, { start: 1.5, end: 2.5, semitones: -12 }], FRAMES, SR, FADE);
    check(tiles(overlap, FRAMES), 'overlapping parts: the second starts where the first ends, so no audio plays twice');
    check(overlap.frames === (1 + 0.5 + 1 + 1.5) * SR, 'overlapping parts: 4 s', String(overlap.frames / SR));

    const inside = pitchLayout([{ start: 1, end: 2, semitones: 12 }, { start: 1.2, end: 1.8, semitones: 5 }], FRAMES, SR, FADE);
    check(inside.segments.length === 3, 'a part inside another is left out');

    const gap = pitchLayout([{ start: 1, end: 2, semitones: 12 }, { start: 2.005, end: 3, semitones: 12 }], FRAMES, SR, FADE);
    check(gap.segments[3].fade === 240, 'a 5 ms gap between two parts: the fade after it is 5 ms', String(gap.segments[3].fade));

    const ids = pitchedParts(pitchLayout([{ id: 'a', start: 1, end: 2, semitones: 12 }], FRAMES, SR, FADE), SR);
    check(ids.length === 1 && ids[0].id === 'a' && near([ids[0].start, ids[0].end], [1, 1.5]), 'the preview shows the part at 1 to 1.5 s', JSON.stringify(ids));
}

section('The audio');
{
    const sine = (hz, amp) => Float32Array.from({ length: FRAMES }, (_, i) => amp * Math.sin(2 * Math.PI * hz * i / SR));
    const src = sine(200, 0.5);
    const layout = pitchLayout([{ start: 1, end: 2, semitones: 12 }], FRAMES, SR, FADE);
    const [out] = renderPitch([src], layout);
    const [, part, after] = layout.segments;

    check(out.length === layout.frames, 'the result is as long as the layout');
    let same = true;
    for (let i = 0; i < part.at - part.fade; i++) if (out[i] !== src[i]) { same = false; break; }
    check(same, 'before the first fade: the file, sample for sample');
    same = true;
    for (let k = 0; k < after.length; k++) if (out[after.at + k] !== src[after.start + k]) { same = false; break; }
    check(same, 'from the marker after the part on: the file, sample for sample');

    let crossings = 0;
    const a = part.at + 0.05 * SR, b = part.at + 0.45 * SR;
    for (let i = a; i < b; i++) if ((out[i] < 0) !== (out[i + 1] < 0)) crossings++;
    check(Math.abs(crossings - 320) <= 2, 'inside the part 200 Hz plays at 400 Hz', `${crossings} zero crossings in 0.4 s, 320 expected`);

    const steps = (from, to) => { let m = 0; for (let i = from; i < to; i++) m = Math.max(m, Math.abs(out[i + 1] - out[i])); return m; };
    const own = 0.5 * 2 * Math.sin(2 * Math.PI * 400 / SR / 2);
    for (const seg of [part, after]) {
        const step = steps(seg.at - seg.fade - 10, seg.at + 10);
        check(step <= own * 1.05, `no click at the join at ${(seg.at / SR).toFixed(2)} s`, `${step.toFixed(4)} against the 400 Hz sine's own ${own.toFixed(4)}`);
    }

    const dc = new Float32Array(FRAMES).fill(0.5);
    const [flat] = renderPitch([dc], pitchLayout([{ start: 1, end: 2, semitones: 12 }, { start: 2, end: 3, semitones: -5 }], FRAMES, SR, FADE));
    check(flat.every(v => Math.abs(v - 0.5) < 1e-4), 'a steady level stays steady through every fade: the two gains add up to 1');

    const stereo = renderPitch([src, sine(300, 0.25)], layout);
    check(stereo.length === 2 && stereo[0].every((v, i) => v === out[i]), 'stereo: each channel shifted as a mono file is');
    check(renderPitch([src], pitchLayout([], FRAMES, SR, FADE))[0].every((v, i) => v === src[i]), 'no parts: the file as it was');
}

section('The hits on the markers');
{
    // A 500 Hz burst that dies in 40 ms on every marker, silence between.
    const src = new Float32Array(FRAMES);
    for (const p of points) {
        for (let k = 0; k < 0.04 * SR; k++) src[Math.round(p * SR) + k] = Math.sin(2 * Math.PI * 500 * k / SR) * Math.exp(-k / (0.008 * SR));
    }
    const firstPeak = (sig, at) => { let m = 0; for (let k = 0; k < 0.002 * SR; k++) m = Math.max(m, Math.abs(sig[at + k])); return m; };
    const before = firstPeak(src, Math.round(3 * SR));

    for (const semitones of [12, -12, 7]) {
        const layout = pitchLayout([{ start: 1, end: 2, semitones }], FRAMES, SR, FADE);
        const [out] = renderPitch([src], layout);
        const moved = pitchSlicePoints(points, layout, SR);
        const peaks = moved.map(p => firstPeak(out, Math.round(p * SR)));
        // Shifted, the burst's first peak comes 1 / ratio as soon, so a 2 ms look finds it either way.
        check(peaks.every(p => p > before * 0.95), `${semitones > 0 ? '+' : ''}${semitones} st: every hit is on its marker at full level`,
            peaks.map(p => p.toFixed(3)).join(', ') + ` against ${before.toFixed(3)}`);
        // The resampler rounds an onset off over a few frames round the marker: under −40 dB, and gone 1 ms before it.
        const quiet = out.subarray(Math.round(moved[0] * SR) - 960, Math.round(moved[0] * SR) - 48);
        check(quiet.every(v => Math.abs(v) < 1e-4), `${semitones > 0 ? '+' : ''}${semitones} st: nothing of the hit on the part's start sounds 1 ms before its marker`);
    }
}

section('The version name');
{
    const part = (start, semitones) => ({ start, end: start + 0.5, semitones });
    const name = pitchName([part(2, -2), part(0, 3), part(1, 3), part(3, 0)]);
    check(name === 'Pitch (+3 st on 2 parts, -2 st on 1)', 'each shift with its count, in the order it first comes', name);
    check(pitchName([part(0, 12)]) === 'Pitch (+12 st on 1 part)', 'one part', pitchName([part(0, 12)]));
}

console.log(failures ? `\n${failures} FAILED` : '\nAll passed.');
process.exit(failures ? 1 : 0);
