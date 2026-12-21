#!/usr/bin/env node
/**
 * Checks for cutting parts out of a sliced file (src/lib/audio/cuts.ts).
 *
 *   node scripts/check-cuts.mjs        (or: npm run check:cuts)
 *
 * Renders each cut the way audioProcessor.cutAndMerge does, from a source whose
 * samples are their own frame number, and checks that every slice point still sits
 * on the frame it marked.
 *
 * Needs Node 22.18+ / 23.6+ (type stripping). Exits 1 on any failure.
 */

import { cutLayout, cutSlicePoints, toggleCut } from '../src/lib/audio/cuts.ts';

let failures = 0;
const check = (ok, label, detail = '') => {
    console.log(`${ok ? '  ok ' : 'FAIL '} ${label}${!ok && detail ? `  (${detail})` : ''}`);
    if (!ok) failures++;
};
const section = title => console.log(`\n${title}`);
const same = (a, b) => a.length === b.length && a.every((v, i) => Math.abs(v - b[i]) < 1e-9);
const spans = list => list.map(s => `${+s.start.toFixed(4)}-${+s.end.toFixed(4)}`).join(' ');

const SR = 48000;
const SECONDS = 4;
const FRAMES = SECONDS * SR;
const points = [1, 2, 3];

/** The source frame that fades in or plays at each frame of the result. */
const sourceAt = ({ keeps }, frame) => {
    const keep = keeps.findLast(k => frame >= k.at);
    return keep.start + frame - keep.at;
};

section('Cutting a slice leaves one point, on the start of the next slice');
for (const fade of [0, 0.002, 0.01, 0.1]) {
    const layout = cutLayout([{ start: 1, end: 2 }], FRAMES, SR, fade);
    const left = cutSlicePoints(points, layout, SR);
    check(left.length === 2, `crossfade ${fade * 1000} ms: 3 points become 2`, left.join(', '));
    check(same(left.map(p => sourceAt(layout, Math.round(p * SR)) / SR), [2, 3]), `crossfade ${fade * 1000} ms: they still mark 2 s and 3 s of the source`,
        left.map(p => sourceAt(layout, Math.round(p * SR))).join(', '));
    check(layout.frames === FRAMES - SR - Math.round(fade * SR), `crossfade ${fade * 1000} ms: length`, String(layout.frames));
}

section('First, last and neighbouring slices');
{
    const first = cutLayout([{ start: 0, end: 1 }], FRAMES, SR, 0.01);
    check(same(cutSlicePoints(points, first, SR), [1, 2]), 'first slice: its end marker is the new start, so it goes', cutSlicePoints(points, first, SR).join(', '));
    check(first.frames === 3 * SR && first.fade === 0, 'first slice: no crossfade, nothing to fade with');
    const last = cutLayout([{ start: 3, end: 4 }], FRAMES, SR, 0.01);
    check(same(cutSlicePoints(points, last, SR), [1, 2]), 'last slice: its start marker is the new end, so it goes', cutSlicePoints(points, last, SR).join(', '));
    const two = cutLayout([{ start: 1, end: 2 }, { start: 2, end: 3 }], FRAMES, SR, 0.01);
    check(same(cutSlicePoints(points, two, SR), [1 - 0.01]), 'two neighbours: one point left, at the seam', cutSlicePoints(points, two, SR).join(', '));
    const all = cutLayout([{ start: 0, end: 4 }], FRAMES, SR, 0.01);
    check(all.keeps.length === 0 && all.frames === 0, 'everything cut: nothing left');
}

section('Cuts that are not on a marker');
{
    const layout = cutLayout([{ start: 1.4, end: 1.6 }, { start: 2.5, end: 2.6 }], FRAMES, SR, 0.01);
    const left = cutSlicePoints(points, layout, SR);
    check(same(left.map(p => sourceAt(layout, Math.round(p * SR)) / SR), [1, 2, 3]), 'inside slices: every point keeps its place in the audio', left.join(', '));
    const inside = cutLayout([{ start: 1.5, end: 2.5 }], FRAMES, SR, 0.01);
    check(same(cutSlicePoints(points, inside, SR).map(p => sourceAt(inside, Math.round(p * SR)) / SR), [1, 3]), 'over a marker: that marker goes');
    const head = cutLayout([{ start: 1, end: 1.5 }], FRAMES, SR, 0.01);
    check(same(cutSlicePoints(points, head, SR).map(p => sourceAt(head, Math.round(p * SR)) / SR), [1.5, 2, 3]), 'the start of a slice: its marker moves to what is left of it');
}

section('A part shorter than the crossfade');
{
    const layout = cutLayout([{ start: 1, end: 2 }, { start: 2.004, end: 3 }], FRAMES, SR, 0.01);
    check(layout.fade === 96, 'the crossfade shrinks to half of the 4 ms part', String(layout.fade));
    check(layout.keeps.every((k, i) => i === 0 || k.at >= layout.keeps[i - 1].at), 'the parts stay in order');
    check(layout.keeps.at(-1).at + layout.keeps.at(-1).end - layout.keeps.at(-1).start === layout.frames, 'the last part ends the file');
}

section('Picking slices as cuts');
{
    const one = toggleCut([], { start: 1, end: 2 });
    check(spans(one) === '1-2', 'a click cuts the slice', spans(one));
    check(spans(toggleCut(one, { start: 1, end: 2 })) === '', 'a second click keeps it');
    const both = toggleCut(one, { start: 2, end: 3 });
    check(spans(both) === '1-2 2-3', 'a neighbour stays its own cut', spans(both));
    const drawn = toggleCut([{ start: 0.5, end: 1.5 }], { start: 1, end: 2 });
    check(spans(drawn) === '0.5-2', 'a drawn cut that overlaps the slice joins it', spans(drawn));
    const kept = toggleCut(drawn, { start: 1, end: 2 });
    check(spans(kept) === '0.5-1', 'keeping the slice again leaves the rest of the drawn cut', spans(kept));
    const middle = toggleCut([{ start: 0, end: 4 }], { start: 1, end: 2 });
    check(spans(middle) === '0-1 2-4', 'keeping a slice out of a longer cut', spans(middle));
}

console.log(failures ? `\n${failures} FAILED` : '\nAll passed.');
process.exit(failures ? 1 : 0);
