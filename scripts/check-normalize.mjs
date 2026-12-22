#!/usr/bin/env node
/**
 * Checks for parts of a file (src/lib/audio/normalizeParts.ts): normalizing them, their
 * fade weights, and mixing a processed copy into them (EQ on parts).
 *
 *   node scripts/check-normalize.mjs        (or: npm run check:normalize)
 *
 * Needs Node 22.18+ / 23.6+ (type stripping). Exits 1 on any failure.
 */

import { mixParts, normalizeLayout, normalizeParts, partWeights } from '../src/lib/audio/normalizeParts.ts';

let failures = 0;
const check = (ok, label, detail = '') => {
    console.log(`${ok ? '  ok ' : 'FAIL '} ${label}${!ok && detail ? `  (${detail})` : ''}`);
    if (!ok) failures++;
};
const section = title => console.log(`\n${title}`);

const SR = 1000;
const db = amp => 20 * Math.log10(amp);
const near = (a, b, eps = 1e-4) => Math.abs(a - b) < eps;
/** One channel of `seconds` at a constant level, with an optional louder sample at `spike`. */
const tone = (seconds, level, spike) => {
    const data = new Float32Array(seconds * SR).fill(level);
    if (spike) data[Math.round(spike.at * SR)] = spike.level;
    return data;
};
const peakOf = (data, from, to) => {
    let p = 0;
    for (let i = Math.round(from * SR); i < Math.round(to * SR); i++) p = Math.max(p, Math.abs(data[i]));
    return p;
};
const untouched = (data, from, to, level) => {
    for (let i = Math.round(from * SR); i < Math.round(to * SR); i++) if (data[i] !== Math.fround(level)) return false;
    return true;
};

section('One part, no fade');
{
    const data = tone(4, 0.1, { at: 1.5, level: 0.25 });
    const [gain] = normalizeParts([data], [{ start: 1, end: 2 }], SR, -1, 0);
    check(near(db(peakOf(data, 1, 2)), -1), 'the part peaks at -1 dB', db(peakOf(data, 1, 2)).toFixed(3));
    check(near(gain, 10 ** (-1 / 20) / 0.25), 'its gain is the target over its own peak', String(gain));
    check(untouched(data, 0, 1, 0.1) && untouched(data, 2, 4, 0.1), 'before and after it: as it was');
}

section('Several parts, each to the same level');
{
    const data = tone(4, 0.1, { at: 0.5, level: 0.8 });
    data[Math.round(2.5 * SR)] = 0.05 * 3; // A quieter peak in the second part.
    const gains = normalizeParts([data], [{ start: 2, end: 3 }, { start: 0, end: 1 }], SR, -6, 0);
    check(gains.length === 2, 'two parts, two gains', String(gains.length));
    check(near(db(peakOf(data, 0, 1)), -6) && near(db(peakOf(data, 2, 3)), -6), 'both peak at -6 dB',
        `${db(peakOf(data, 0, 1)).toFixed(3)}, ${db(peakOf(data, 2, 3)).toFixed(3)}`);
    check(gains[0] < 1 && gains[1] > 1, 'in the order of the file: the loud one comes down, the quiet one up', gains.join(', '));
    check(untouched(data, 1, 2, 0.1) && untouched(data, 3, 4, 0.1), 'between them: as it was');
}

section('Stereo: one gain from the louder channel');
{
    const left = tone(2, 0.1);
    const right = tone(2, 0.1, { at: 0.5, level: 0.4 });
    normalizeParts([left, right], [{ start: 0, end: 1 }], SR, 0, 0);
    check(near(peakOf(right, 0, 1), 1), 'the louder channel reaches the target', String(peakOf(right, 0, 1)));
    check(near(peakOf(left, 0, 1), 0.25), 'the other keeps its balance with it', String(peakOf(left, 0, 1)));
}

section('Fades');
{
    const data = tone(4, 0.1);
    const [gain] = normalizeParts([data], [{ start: 1, end: 3 }], SR, -1, 0.2);
    check(near(data[1 * SR], 0.1, 0.001), 'the first frame of the part barely changes', String(data[1 * SR]));
    check(near(data[3 * SR - 1], 0.1, 0.001), 'nor does its last', String(data[3 * SR - 1]));
    check(near(data[2 * SR], 0.1 * gain), 'the middle gets the full gain', String(data[2 * SR]));
    let rising = true;
    for (let i = 1 * SR + 1; i < 1.2 * SR; i++) if (data[i] < data[i - 1]) rising = false;
    check(rising, 'the gain only rises over the fade in');
    check(peakOf(data, 1, 3) <= 0.1 * gain + 1e-6, 'a boost never goes past the target');
    check(untouched(data, 0, 1, 0.1) && untouched(data, 3, 4, 0.1), 'outside the part: as it was');
}
{
    const data = tone(2, 0.1);
    normalizeParts([data], [{ start: 0.5, end: 0.51 }], SR, -1, 1);
    check(data.every(Number.isFinite), 'a fade longer than the part: cut to half of it, no NaN');
    // Two half-length fades meet in the middle, so no frame gets the full gain.
    const target = 10 ** (-1 / 20);
    check(peakOf(data, 0.5, 0.51) <= target && peakOf(data, 0.5, 0.51) > 0.97 * target, 'its middle comes within 3 % of the target',
        String(peakOf(data, 0.5, 0.51)));
}

section('Overlapping, touching and silent parts');
{
    const joined = normalizeLayout([{ start: 1, end: 2 }, { start: 1.5, end: 3 }], 4 * SR, SR);
    check(joined.length === 1 && joined[0].start === SR && joined[0].end === 3 * SR, 'overlapping: joined into one part',
        JSON.stringify(joined));
    const touching = normalizeLayout([{ start: 1, end: 2 }, { start: 2, end: 3 }], 4 * SR, SR);
    check(touching.length === 2, 'touching: two parts', JSON.stringify(touching));
    const clipped = normalizeLayout([{ start: -1, end: 0.5 }, { start: 3.5, end: 9 }, { start: 5, end: 6 }], 4 * SR, SR);
    check(JSON.stringify(clipped) === JSON.stringify([{ start: 0, end: 500 }, { start: 3500, end: 4000 }]),
        'clipped to the file, and a part past its end dropped', JSON.stringify(clipped));

    const data = new Float32Array(2 * SR);
    const gains = normalizeParts([data], [{ start: 0, end: 1 }], SR, -1, 0.01);
    check(gains[0] === 1 && data.every(v => v === 0), 'silent: gain 1, left as it was');
    check(normalizeParts([], [{ start: 0, end: 1 }], SR, -1, 0).length === 0, 'no channels: nothing');
}

section('Normalize after the move to partWeights: the same, sample for sample');
{
    // normalizeParts as it was before partWeights, frozen here.
    const before = (channels, spans, sampleRate, targetDb, fade) => {
        const target = 10 ** (targetDb / 20);
        return normalizeLayout(spans, channels[0]?.length ?? 0, sampleRate).map(({ start, end }) => {
            let peak = 0;
            for (const data of channels) for (let i = start; i < end; i++) peak = Math.max(peak, Math.abs(data[i]));
            if (peak === 0) return 1;
            const gain = target / peak;
            const ramp = Math.min(Math.round(fade * sampleRate), Math.floor((end - start) / 2));
            for (let i = start; i < end; i++) {
                const edge = Math.min(i - start, end - 1 - i);
                const weight = edge < ramp ? 0.5 - 0.5 * Math.cos(Math.PI * (edge + 0.5) / ramp) : 1;
                const g = 1 + (gain - 1) * weight;
                for (const data of channels) data[i] *= g;
            }
            return gain;
        });
    };
    let seed = 3;
    const rnd = () => { seed = (seed * 1103515245 + 12345) >>> 0; return seed / 2 ** 32 * 2 - 1; };
    const spans = [{ start: 0.2, end: 0.9 }, { start: 0.8, end: 1.5 }, { start: 2, end: 2.95 }, { start: 2.97, end: 2.99 }];
    let same = true, gainsSame = true;
    for (const fade of [0, 0.05, 1]) {
        const a = [0, 1].map(() => Float32Array.from({ length: 3 * SR }, () => 0.3 * rnd()));
        const b = a.map(d => d.slice());
        const ga = before(a, spans, SR, -3, fade), gb = normalizeParts(b, spans, SR, -3, fade);
        if (ga.some((g, i) => g !== gb[i])) gainsSame = false;
        for (let c = 0; c < 2; c++) for (let i = 0; i < a[c].length; i++) if (a[c][i] !== b[c][i]) same = false;
    }
    check(same && gainsSame, 'stereo noise, four parts, fades of 0, 50 ms and 1 s: every sample and gain as before');
}

section('partWeights');
{
    const [part] = partWeights([{ start: 1, end: 3 }], 4 * SR, SR, 0.2);
    const ramp = 0.2 * SR;
    check(part.start === SR && part.end === 3 * SR, 'the part in frames', `${part.start}-${part.end}`);
    check(part.weight(part.start) < 1e-4 && part.weight(part.end - 1) < 1e-4, 'its first and last frames: next to nothing',
        `${part.weight(part.start)}, ${part.weight(part.end - 1)}`);
    check(part.weight(2 * SR) === 1, 'the middle: the full weight');
    let rising = true, symmetric = true, step = 0;
    for (let i = part.start + 1; i < part.start + ramp; i++) {
        if (part.weight(i) < part.weight(i - 1)) rising = false;
        step = Math.max(step, part.weight(i) - part.weight(i - 1));
    }
    for (let k = 0; k < ramp; k++) if (part.weight(part.start + k) !== part.weight(part.end - 1 - k)) symmetric = false;
    check(rising && symmetric, 'it only rises over the fade in, and the fade out mirrors it');
    check(step <= Math.PI / (2 * ramp) + 1e-12, 'no step: at most a raised cosine\'s steepest', `${step.toExponential(3)} per frame`);
    const [short] = partWeights([{ start: 0.5, end: 0.51 }], SR, SR, 1);
    check(short.weight(short.start + 5) < 1 && short.weight(short.start + 5) > 0.97, 'a fade longer than half the part: cut to half',
        String(short.weight(short.start + 5)));
    check(partWeights([], SR, SR, 0.1).length === 0, 'no parts: none');
}

section('mixParts');
{
    const dry = [tone(4, 0.1), tone(4, -0.2)];
    const wet = [tone(4, 0.5), tone(4, 0.7)];
    const file = dry.map(d => d.slice());
    mixParts(dry, wet, [{ start: 1, end: 2 }, { start: 2.5, end: 3 }], SR, 0.1);
    const equal = (a, b, from, to) => { for (let i = Math.round(from * SR); i < Math.round(to * SR); i++) if (a[i] !== b[i]) return false; return true; };
    check(dry.every((d, c) => equal(d, file[c], 0, 1) && equal(d, file[c], 2, 2.5) && equal(d, file[c], 3, 4)), 'outside the parts: the file, sample for sample');
    check(dry.every((d, c) => equal(d, wet[c], 1.1, 1.9) && equal(d, wet[c], 2.6, 2.9)), 'inside, past the fades: the processed copy, sample for sample');
    let between = true;
    for (let c = 0; c < 2; c++) for (let i = SR; i < 1.1 * SR; i++) {
        const lo = Math.min(file[c][i], wet[c][i]), hi = Math.max(file[c][i], wet[c][i]);
        if (dry[c][i] < lo - 1e-7 || dry[c][i] > hi + 1e-7) between = false;
    }
    check(between, 'in a fade: between the two');
    const none = [tone(1, 0.1)];
    mixParts(none, [tone(1, 0.9)], [], SR, 0.1);
    check(none[0].every(v => v === Math.fround(0.1)), 'no parts: the file as it was');
    const longer = [tone(2, 0.1)];
    mixParts(longer, [tone(1, 0.9)], [{ start: 0.5, end: 1.5 }], SR, 0);
    check(longer[0][Math.round(0.7 * SR)] === Math.fround(0.9) && longer[0][Math.round(1.2 * SR)] === Math.fround(0.1),
        'a processed copy shorter than the file: only as far as it goes');
}

// The EQ's filters, after the Audio EQ Cookbook as Web Audio's BiquadFilterNode has them.
const biquad = (type, f0, gainDb, q, sr) => {
    const A = 10 ** (gainDb / 40), w0 = 2 * Math.PI * f0 / sr, cos = Math.cos(w0), sin = Math.sin(w0);
    if (type === 'peaking') {
        const alpha = sin / (2 * q);
        return [1 + alpha * A, -2 * cos, 1 - alpha * A, 1 + alpha / A, -2 * cos, 1 - alpha / A];
    }
    const alpha = sin / 2 * Math.SQRT2, s = 2 * Math.sqrt(A) * alpha;
    return type === 'lowshelf'
        ? [A * ((A + 1) - (A - 1) * cos + s), 2 * A * ((A - 1) - (A + 1) * cos), A * ((A + 1) - (A - 1) * cos - s),
            (A + 1) + (A - 1) * cos + s, -2 * ((A - 1) + (A + 1) * cos), (A + 1) + (A - 1) * cos - s]
        : [A * ((A + 1) + (A - 1) * cos + s), -2 * A * ((A - 1) + (A + 1) * cos), A * ((A + 1) + (A - 1) * cos - s),
            (A + 1) - (A - 1) * cos + s, 2 * ((A - 1) - (A + 1) * cos), (A + 1) - (A - 1) * cos - s];
};
const filter = (data, [b0, b1, b2, a0, a1, a2]) => {
    const out = new Float32Array(data.length);
    let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
    for (let i = 0; i < data.length; i++) {
        const y = (b0 * data[i] + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2) / a0;
        x2 = x1; x1 = data[i]; y2 = y1; y1 = y;
        out[i] = y;
    }
    return out;
};
const HZ = 48000;
const sine = (seconds, f, amp) => Float32Array.from({ length: Math.round(seconds * HZ) }, (_, i) => amp * Math.sin(2 * Math.PI * f * i / HZ));
const maxStep = (data, from, to) => {
    let m = 0;
    for (let i = Math.max(1, Math.round(from * HZ)); i < Math.round(to * HZ); i++) m = Math.max(m, Math.abs(data[i] - data[i - 1]));
    return m;
};

section('EQ on a part: no click at its edges');
{
    // 200 Hz under a +12 dB low shelf: louder and shifted in phase, so a hard switch jumps.
    const dry = sine(3, 200, 0.2);
    const wet = filter(dry, biquad('lowshelf', 300, 12, 0, HZ));
    const part = [{ start: 1.0003, end: 2.0007 }];
    const own = maxStep(wet, 1.3, 1.7);
    const faded = [dry.slice()];
    mixParts(faded, [wet], part, HZ, 0.02);
    const edges = Math.max(maxStep(faded[0], 0.97, 1.05), maxStep(faded[0], 1.95, 2.03));
    check(edges <= own * 1.02, 'with a 20 ms fade: no step at the edges past the louder signal\'s own',
        `${edges.toFixed(5)} against ${own.toFixed(5)}`);
    const hard = [dry.slice()];
    mixParts(hard, [wet], part, HZ, 0);
    const jump = Math.max(maxStep(hard[0], 0.97, 1.05), maxStep(hard[0], 1.95, 2.03));
    check(jump > own * 3, 'without a fade the same edges jump, so the check would see a click', `${(jump / own).toFixed(1)} times its own`);
    console.log(`     with the fade ${(edges / own).toFixed(3)} times the signal's own step, without it ${(jump / own).toFixed(1)} times`);
}

section('EQ on a part: how much a 20 ms fade thins a band');
{
    // Near a peak's frequency the EQ shifts the phase, and in a fade the file and the EQ'd file
    // partly cancel. The level in the fade against a straight line from the one to the other.
    const envelope = (data, f, i) => {
        const period = HZ / f, n = Math.round(Math.round(4 * period) / 2) * 2;
        let re = 0, im = 0;
        for (let k = i - n / 2; k < i + n / 2; k++) { re += data[k] * Math.cos(2 * Math.PI * f * k / HZ); im -= data[k] * Math.sin(2 * Math.PI * f * k / HZ); }
        return 2 * Math.hypot(re, im) / n;
    };
    let worst = 0, where = '';
    for (const gainDb of [12, -12]) {
        for (const f of [500, 700, 1000, 1400, 2000]) {
            const dry = sine(3, f, 0.2);
            const wet = filter(dry, biquad('peaking', 1000, gainDb, 1, HZ));
            const out = [dry.slice()];
            mixParts(out, [wet], [{ start: 1, end: 2 }], HZ, 0.02);
            const [p] = partWeights([{ start: 1, end: 2 }], dry.length, HZ, 0.02);
            const a = envelope(dry, f, Math.round(0.5 * HZ)), b = envelope(wet, f, Math.round(1.5 * HZ));
            for (let i = HZ + 100; i < HZ + 0.02 * HZ - 100; i += 20) {
                const w = p.weight(i);
                const ratio = 20 * Math.log10(envelope(out[0], f, i) / ((1 - w) * a + w * b));
                if (ratio < worst) { worst = ratio; where = `${f} Hz, ${gainDb > 0 ? '+' : ''}${gainDb} dB at 1 kHz`; }
            }
        }
    }
    console.log(`     the most a fade thins: ${worst.toFixed(2)} dB, at ${where}`);
    check(worst > -1, 'under 1 dB, for a peak of ±12 dB and a sine from 500 Hz to 2 kHz', `${worst.toFixed(2)} dB`);
}

console.log(failures ? `\n${failures} failed` : '\nAll passed');
process.exit(failures ? 1 : 0);
