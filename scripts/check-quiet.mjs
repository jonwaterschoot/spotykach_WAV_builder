#!/usr/bin/env node
/**
 * Checks for finding the quiet parts of a file (src/lib/audio/quiet.ts), as the
 * Cutter's Find quiet and the Slicer's Detect with Sounds use them.
 *
 *   node scripts/check-quiet.mjs        (or: npm run check:quiet)
 *
 * Builds takes of separate hits, with silence or noise between them, and checks
 * where the cuts and the markers land, to the frame where the hits have hard edges.
 *
 * Needs Node 22.18+ / 23.6+ (type stripping). Exits 1 on any failure.
 */

import { addCuts } from '../src/lib/audio/cuts.ts';
import { noiseFloor, quietParts, soundStarts } from '../src/lib/audio/quiet.ts';

let failures = 0;
const check = (ok, label, detail = '') => {
    console.log(`${ok ? '  ok ' : 'FAIL '} ${label}${!ok && detail ? `  (${detail})` : ''}`);
    if (!ok) failures++;
};
const section = title => console.log(`\n${title}`);
const spans = list => list.map(s => `${+s.start.toFixed(5)}-${+s.end.toFixed(5)}`).join(' ') || 'none';
const sameSpans = (a, b, eps) => a.length === b.length && a.every((s, i) => Math.abs(s.start - b[i].start) <= eps && Math.abs(s.end - b[i].end) <= eps);
const near = (a, b, eps) => a.length === b.length && a.every((v, i) => Math.abs(v - b[i]) <= eps);

const SR = 48000;
const FRAME = 1 / SR;

/** Hits of a 1 kHz square wave at `amp`, so every sample of a hit is at its level: [startFrame, endFrame) each. */
function take(seconds, hits, amp = 0.5) {
    const data = new Float32Array(seconds * SR);
    for (const [start, end] of hits) for (let f = start; f < end; f++) data[f] = (Math.floor(f / 24) % 2 ? -amp : amp);
    return data;
}
/** Gaussian noise at `db` dBFS RMS, added in place. Seeded, so the check always sees the same noise. */
function addNoise(data, db, seed = 1) {
    const sigma = 10 ** (db / 20);
    let s = seed;
    const rand = () => ((s = (s * 1664525 + 1013904223) >>> 0) + 0.5) / 2 ** 32;
    for (let f = 0; f < data.length; f++) data[f] += sigma * Math.sqrt(-2 * Math.log(rand())) * Math.cos(2 * Math.PI * rand());
    return data;
}

// Four hits, at odd frames so the edges fall inside the 1 ms steps, with 0.5 s of quiet after the last.
const HITS = [[24011, 38437], [72005, 86410], [120031, 134399], [153617, 168001]];
const [h1, h2, h3, h4] = HITS;
const EXPECTED = [
    { start: 0, end: h1[0] - 480 },
    { start: h1[1] + 2400, end: h2[0] - 480 },
    { start: h2[1] + 2400, end: h3[0] - 480 },
    { start: h3[1] + 2400, end: h4[0] - 480 },
    { start: h4[1] + 2400, end: 4 * SR },
].map(s => ({ start: s.start / SR, end: s.end / SR }));

section('Margins, and quiet at both ends');
{
    const cuts = quietParts([take(4, HITS)], SR, -50, 0.2);
    check(sameSpans(cuts, EXPECTED, 0.5 * FRAME), 'the three gaps and both ends, each cut 10 ms before a hit and 50 ms after one', spans(cuts));
    const wide = quietParts([take(4, HITS)], SR, -50, 0.2, { before: 0.03, after: 0.08 });
    check(Math.abs(wide[1].start - (h1[1] / SR + 0.08)) < FRAME && Math.abs(wide[1].end - (h2[0] / SR - 0.03)) < FRAME, 'wider margins: 30 ms before, 80 ms after', spans(wide));
}

section('Shortest');
{
    // 0.15 s of quiet at the start and between the two hits.
    const close = take(2, [[7200, 24000], [31200, 48000]]);
    const long = quietParts([close], SR, -50, 0.2);
    check(long.length === 1 && Math.abs(long[0].start - (1 + 0.05)) < FRAME, 'under Shortest (0.2 s): the 0.15 s gap and start stay, only the end goes', spans(long));
    const short = quietParts([close], SR, -50, 0.1);
    check(short.length === 3 && Math.abs(short[1].start - 0.55) < FRAME && Math.abs(short[1].end - 0.64) < FRAME, 'Shortest 0.1 s: the start, the gap and the end go', spans(short));
    check(Math.abs(short[0].end - 0.14) < FRAME, 'the 0.15 s at the start is cut up to 10 ms before the first hit', spans(short));
}

section('Stereo, with the sound in one channel only');
{
    const silent = new Float32Array(4 * SR);
    check(sameSpans(quietParts([silent, take(4, HITS)], SR, -50, 0.2), EXPECTED, 0.5 * FRAME), 'the hits in the right channel only');
    check(sameSpans(quietParts([take(4, HITS), silent], SR, -50, 0.2), EXPECTED, 0.5 * FRAME), 'the hits in the left channel only');
    const split = quietParts([take(4, HITS.slice(0, 2)), take(4, HITS.slice(2))], SR, -50, 0.2);
    check(sameSpans(split, EXPECTED, 0.5 * FRAME), 'two hits left, two right: the same cuts', spans(split));
}

section('A tail that fades out');
{
    // A 440 Hz hit at 0.5 s, falling 20 dB every 0.115 s (τ = 50 ms), then quiet to 3 s.
    const data = new Float32Array(3 * SR);
    for (let f = 0.5 * SR; f < 1.5 * SR; f++) {
        const t = f / SR - 0.5;
        data[f] = 0.8 * Math.exp(-t / 0.05) * Math.cos(2 * Math.PI * 440 * t);
    }
    const cuts = quietParts([data], SR, -50, 0.2);
    // Under −50 dBFS: its RMS at 0.5 + 0.259 s, its peaks at 0.5 + 0.277 s.
    const tail = cuts[1]?.start ?? 0;
    check(cuts.length === 2 && tail >= 0.759 + 0.05 - 0.002 && tail <= 0.777 + 0.05 + 0.002, 'the cut starts 50 ms after the tail goes under the level', `${tail.toFixed(4)} s`);
    const softer = quietParts([data], SR, -40, 0.2)[1]?.start ?? 0;
    check(softer < tail - 0.03, 'a higher Level ends the tail earlier', `${softer.toFixed(4)} s`);
}

section('A noisy take');
{
    const noisy = addNoise(take(4, HITS), -60);
    const floor = noiseFloor([noisy], SR);
    check(Math.abs(floor - -60) < 1.5, 'the noise floor of noise at −60 dBFS', `${floor.toFixed(2)} dBFS`);
    const over = quietParts([noisy], SR, Math.round(floor) + 3, 0.2);
    check(sameSpans(over, EXPECTED, SR / 1000 * FRAME), 'Level 3 dB over the floor: the same cuts, to the millisecond', spans(over));
    const under = quietParts([noisy], SR, Math.round(floor) - 3, 0.2);
    check(under.length === 0, 'Level under the floor: no cuts', spans(under));
    const clean = noiseFloor([take(4, HITS)], SR);
    check(clean === -120, 'digital silence between the hits: the floor reads −120 dBFS', String(clean));
}

section('Nothing to find');
{
    const silent = quietParts([new Float32Array(4 * SR)], SR, -50, 0.2);
    check(silent.length === 1 && silent[0].start === 0 && silent[0].end === 4, 'a silent file is one quiet part', spans(silent));
    check(quietParts([new Float32Array(0)], SR, -50, 0.2).length === 0, 'an empty file has none');
    const loud = addNoise(new Float32Array(2 * SR), -20);
    check(quietParts([loud], SR, -50, 0.2).length === 0, 'noise at −20 dBFS throughout has none');
}

section('Where Sounds puts the markers');
{
    const starts = soundStarts([take(4, HITS)], SR, -50, 0.2, 32);
    check(near(starts, [h2[0], h3[0], h4[0]].map(f => f / SR), 1e-9), 'on the first frame of each hit after a quiet part, none on the first', starts.join(', '));
    const three = soundStarts([take(4, HITS)], SR, -50, 0.2, 3);
    check(near(three, [h2[0], h3[0]].map(f => f / SR), 1e-9), 'Max 3 slices: the hit after the shortest gap goes', three.join(', '));
    const close = soundStarts([take(2, [[7200, 24000], [31200, 48000]])], SR, -50, 0.2, 32);
    check(close.length === 0, 'two hits 0.15 s apart are one sound', close.join(', '));
    const noisy = soundStarts([addNoise(take(4, HITS), -60)], SR, -57, 0.2, 32);
    check(near(noisy, [h2[0], h3[0], h4[0]].map(f => f / SR), 0.001) && noisy.every((t, i) => t <= [h2, h3, h4][i][0] / SR), 'in noise: within 1 ms before each hit, never after', noisy.join(', '));
}

section('Found parts join the cuts there');
{
    const found = EXPECTED;
    const joined = addCuts([
        { start: 1.0, end: 1.2 },            // inside the second found part
        { start: 3.6, end: 4.0 },            // inside the last
        { start: found[0].end, end: 0.6 },   // touches the first
        { start: 2.0, end: 2.1 },            // over the third hit, no found part near it
    ], found);
    check(joined.length === 6, 'six cuts: the five found and the one over a hit', spans(joined));
    check(joined.some(c => c.start === found[1].start && c.end === found[1].end) && joined.some(c => c.start === found[4].start && c.end === 4), 'a drawn cut inside a found part joins it');
    check(joined.filter(c => c.start === found[0].end || c.end === found[0].end).length === 2, 'a drawn cut touching a found part stays apart');
    check(sameSpans(addCuts(found, found), found, 0), 'finding again changes nothing');
    const across = addCuts([{ start: 0.6, end: 1.45 }], [found[1]]);
    check(across.length === 1 && across[0].start === 0.6 && across[0].end === found[1].end, 'an overlap joins into one cut over both', spans(across));
}

section('Speed');
{
    const minutes = 5;
    const left = addNoise(new Float32Array(minutes * 60 * SR), -60, 3);
    const right = addNoise(new Float32Array(minutes * 60 * SR), -60, 4);
    for (let hit = 0; hit < minutes * 60; hit += 2) for (let f = hit * SR; f < (hit + 0.5) * SR; f++) left[f] += Math.floor(f / 24) % 2 ? -0.5 : 0.5;
    const t0 = performance.now();
    const cuts = quietParts([left, right], SR, -55, 0.2);
    const ms = performance.now() - t0;
    check(cuts.length === minutes * 30 && ms < 2000, `${minutes} min of stereo: ${cuts.length} quiet parts in ${ms.toFixed(0)} ms`);
}

console.log(failures ? `\n${failures} failed` : '\nAll checks passed');
process.exit(failures ? 1 : 0);
