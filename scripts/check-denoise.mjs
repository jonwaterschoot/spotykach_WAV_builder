#!/usr/bin/env node
/**
 * Checks for Denoise (src/lib/audio/denoise.ts).
 *
 *   node scripts/check-denoise.mjs        (or: npm run check:denoise)
 *
 * Synthetic signals only, nothing to download. Needs Node 22.18+ / 23.6+ (type
 * stripping). Exits 1 on any failure.
 */

import { BINS, denoise, gate, markedSeconds, measure, noiseLevel, removedPart, resynthesize } from '../src/lib/audio/denoise.ts';
import { ifft, fft } from '../src/mangler/fft.ts';

let failures = 0;
const check = (ok, label, detail = '') => {
    console.log(`${ok ? '  ok ' : 'FAIL '} ${label}${detail ? `  (${detail})` : ''}`);
    if (!ok) failures++;
};
const section = title => console.log(`\n${title}`);

const SR = 48000;
const db = x => 20 * Math.log10(x);

/** Seeded Gaussian noise (mulberry32 and Box-Muller), at an RMS of `levelDb` dBFS. */
const noise = (seconds, levelDb, seed = 1) => {
    let s = seed >>> 0;
    const next = () => {
        s = (s + 0x6D2B79F5) >>> 0;
        let t = s;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const sigma = 10 ** (levelDb / 20);
    return Float32Array.from({ length: Math.round(seconds * SR) }, () =>
        sigma * Math.sqrt(-2 * Math.log(1 - next())) * Math.cos(2 * Math.PI * next()));
};
/** A sine with a peak of `levelDb` dBFS, from `from` seconds on. */
const sine = (seconds, hz, levelDb, from = 0) => {
    const amp = 10 ** (levelDb / 20);
    return Float32Array.from({ length: Math.round(seconds * SR) }, (_, i) => (i >= from * SR ? amp * Math.sin(2 * Math.PI * hz * i / SR) : 0));
};
const mix = (...signals) => Float32Array.from(signals[0], (_, i) => signals.reduce((sum, s) => sum + s[i], 0));
const rms = (data, from, to) => {
    let sum = 0;
    const a = Math.round(from * SR), b = Math.round(to * SR);
    for (let i = a; i < b; i++) sum += data[i] * data[i];
    return Math.sqrt(sum / (b - a));
};
const worstDiff = (a, b) => a.reduce((worst, v, i) => Math.max(worst, Math.abs(v - b[i])), 0);
const finite = channels => channels.every(c => c.every(Number.isFinite));

const AUTO = { mode: 'auto', amountDb: 20, thresholdDb: 8 };
const FROM_NOISE = { mode: 'noise', amountDb: 20, thresholdDb: 8, noise: [{ start: 0, end: 0.5 }] };

section('The inverse FFT');
{
    const n = 64, re = new Float64Array(n), im = new Float64Array(n);
    const x = Array.from({ length: n }, (_, i) => Math.sin(i * 0.7) + 0.3 * Math.cos(i * 2.1));
    const y = Array.from({ length: n }, (_, i) => Math.cos(i * 1.3));
    x.forEach((v, i) => { re[i] = v; im[i] = y[i]; });
    fft(re, im);
    ifft(re, im);
    check(x.every((v, i) => Math.abs(v - re[i]) < 1e-12 && Math.abs(y[i] - im[i]) < 1e-12), 'ifft(fft(x)) is x');
}

section('Amount 0: the output is the input');
{
    const signal = mix(noise(1, -20, 2), sine(1, 440, -6));
    const [mono] = denoise([signal], SR, { ...AUTO, amountDb: 0 });
    check(mono.length === signal.length && worstDiff(mono, signal) < 1e-6, 'mono, within 1e-6', worstDiff(mono, signal).toExponential(1));

    const left = noise(1.01, -20, 3), right = sine(1.01, 1000, -3);
    const [l, r] = denoise([left, right], SR, { ...AUTO, amountDb: 0 });
    const worst = Math.max(worstDiff(l, left), worstDiff(r, right));
    check(worst < 1e-6, 'stereo, within 1e-6', worst.toExponential(1));

    const short = noise(1000 / SR, -10, 4);
    const [s] = denoise([short, short.map(v => -v)], SR, { ...AUTO, amountDb: 0 });
    check(s.length === 1000 && worstDiff(s, short) < 1e-6, 'a file shorter than one frame, within 1e-6', worstDiff(s, short).toExponential(1));
}

// White noise at −40 dBFS, a 1 kHz sine at −12 dBFS from 0.5 s on.
const hiss = noise(1.5, -40, 5);
const tone = sine(1.5, 1000, -12, 0.5);
const noisy = mix(hiss, tone);
const noiseDrop = out => db(rms(noisy, 0.05, 0.45) / rms(out, 0.05, 0.45));
const toneChange = out => db(rms(out, 0.75, 1.45) / rms(noisy, 0.75, 1.45));

section('From noise, on 0 to 0.5 s, Amount 20 dB');
{
    const [out] = denoise([noisy], SR, FROM_NOISE);
    check(noiseDrop(out) >= 15, 'the noise before the sine drops by 15 dB or more', `${noiseDrop(out).toFixed(1)} dB`);
    check(Math.abs(toneChange(out)) < 0.5, 'the sine changes by less than 0.5 dB', `${toneChange(out).toFixed(3)} dB`);
    check(out.length === noisy.length, 'the length stays');

    let threw = '';
    try { denoise([new Float32Array(SR)], SR, FROM_NOISE); } catch (e) { threw = e.message; }
    check(threw.startsWith('No noise to learn from'), 'marked silence: an error that says so', threw);
}

section('Auto, Amount 20 dB');
{
    const [out] = denoise([noisy], SR, AUTO);
    check(noiseDrop(out) >= 12, 'the noise drops by 12 dB or more', `${noiseDrop(out).toFixed(1)} dB`);
    check(Math.abs(toneChange(out)) < 0.5, 'the sine changes by less than 0.5 dB', `${toneChange(out).toFixed(3)} dB`);

    const [removed] = removedPart([noisy], [out]);
    check(db(rms(removed, 0.75, 1.45) / rms(noisy, 0.75, 1.45)) < -20, 'Hear removed: next to nothing of the sine',
        `${db(rms(removed, 0.75, 1.45)).toFixed(1)} dBFS against ${db(rms(noisy, 0.75, 1.45)).toFixed(1)}`);
    // At 20 dB a tenth of the noise stays, so what is taken out is at best 0.9 dB under it.
    check(Math.abs(db(rms(removed, 0.05, 0.45) / rms(hiss, 0.05, 0.45))) < 2, 'Hear removed: the noise, within 2 dB of its level',
        `${db(rms(removed, 0.05, 0.45) / rms(hiss, 0.05, 0.45)).toFixed(2)} dB`);
}

section('White noise only: Auto\'s noise level against From noise\'s');
for (const stereo of [false, true]) {
    const channels = stereo ? [noise(5, -40, 6), noise(5, -40, 7)] : [noise(5, -40, 6)];
    const spec = measure(channels);
    const auto = noiseLevel(spec, SR, { mode: 'auto' });
    const marked = noiseLevel(spec, SR, { mode: 'noise', noise: [{ start: 0, end: 5 }] });
    let sum = 0;
    for (let k = 1; k < BINS - 1; k++) sum += auto[k] - marked[k];
    const gap = sum / (BINS - 2);
    check(Math.abs(gap) < 1, `${stereo ? 'stereo' : 'mono'}: within 1 dB`, `Auto ${gap >= 0 ? '+' : ''}${gap.toFixed(2)} dB`);
}
{
    const same = noise(5, -40, 8);
    const spec = measure([same, same]);
    check(spec.mono, 'stereo with the same audio in both channels counts as mono');
    const auto = noiseLevel(spec, SR, { mode: 'auto' });
    const marked = noiseLevel(spec, SR, { mode: 'noise', noise: [{ start: 0, end: 5 }] });
    let sum = 0;
    for (let k = 1; k < BINS - 1; k++) sum += auto[k] - marked[k];
    check(Math.abs(sum / (BINS - 2)) < 1, 'and its Auto level is within 1 dB too', `${(sum / (BINS - 2)).toFixed(2)} dB`);
}

section('Stereo');
{
    // The sines start at 0.5 s: a note held through the whole file looks like noise to Auto.
    const left = mix(sine(1.5, 1000, -12, 0.5), noise(1.5, -40, 9));
    const right = new Float32Array(left.length);
    const [l, r] = denoise([left, right], SR, AUTO);
    check(r.every(v => Math.abs(v) < 1e-6), 'a sine in the left channel only: the right stays silent', `peak ${db(r.reduce((m, v) => Math.max(m, Math.abs(v)), 0)).toFixed(0)} dBFS`);
    const change = db(rms(l, 0.75, 1.45) / rms(left, 0.75, 1.45));
    check(Math.abs(change) < 0.5, 'and the left keeps its level', `${change.toFixed(3)} dB`);

    const a = mix(sine(1.5, 1000, -12, 0.5), noise(1.5, -40, 10));
    const b = mix(sine(1.5, 1000, -18, 0.5), noise(1.5, -40, 11));
    const [oa, ob] = denoise([a, b], SR, AUTO);
    const before = db(rms(a, 0.75, 1.45) / rms(b, 0.75, 1.45));
    const after = db(rms(oa, 0.75, 1.45) / rms(ob, 0.75, 1.45));
    check(Math.abs(after - before) < 0.5, 'a sine 6 dB louder on the left: the balance stays within 0.5 dB', `${before.toFixed(2)} → ${after.toFixed(2)} dB`);

    const same = mix(sine(1, 300, -12, 0.5), noise(1, -40, 12));
    const [x, y] = denoise([same, same], SR, AUTO);
    check(x !== y && worstDiff(x, y) === 0, 'the same audio in both: two channels out, still the same');
}

section('Silence, length, NaN');
{
    const silence = [new Float32Array(SR), new Float32Array(SR)];
    for (const settings of [AUTO, { ...AUTO, amountDb: 40, thresholdDb: 0 }]) {
        const out = denoise(silence, SR, settings);
        check(out.every(c => c.length === SR && c.every(v => v === 0)), `silence stays silent (Amount ${settings.amountDb}, Threshold ${settings.thresholdDb})`);
    }
    const odd = noise(0.7777, -30, 13);
    const out = denoise([odd, noise(0.7777, -30, 14)], SR, { ...AUTO, amountDb: 40, thresholdDb: 20 });
    check(out.length === 2 && out.every(c => c.length === odd.length), 'an odd length stays', `${odd.length} samples`);
    check(finite(out), 'nothing comes out as NaN');
    check(denoise([new Float32Array(0)], SR, AUTO)[0].length === 0, 'an empty file: empty');
    const spec = measure([odd]);
    gate(spec, noiseLevel(spec, SR, { mode: 'auto' }), 12, 8);
    check(spec.levels.every(g => g >= 10 ** (-12 / 20) - 1e-6 && g <= 1 + 1e-6), 'the gains stay between the floor and 1');
    check(finite(resynthesize([odd], spec)), 'and give no NaN');

    let threw = '';
    try { denoise([odd, odd, odd], SR, AUTO); } catch (e) { threw = e.message; }
    check(threw === 'Denoise works on mono and stereo files.', 'three channels: an error that says so');
}

section('Marked seconds');
{
    check(Math.abs(markedSeconds([{ start: 1, end: 2 }, { start: 1.5, end: 2.4 }, { start: 3, end: 3.5 }], 10) - 1.9) < 1e-9, 'overlapping parts count once');
    check(Math.abs(markedSeconds([{ start: -1, end: 0.5 }, { start: 9.5, end: 12 }], 10) - 1) < 1e-9, 'clipped to the file');
}

section('Speed');
{
    const left = mix(noise(42, -40, 15), sine(42, 220, -12, 2));
    const right = mix(noise(42, -40, 16), sine(42, 330, -12, 2));
    const t0 = performance.now();
    const out = denoise([left, right], SR, { ...AUTO, amountDb: 12 });
    const ms = performance.now() - t0;
    console.log(`  42 s of stereo at 48 kHz, Auto: ${(ms / 1000).toFixed(2)} s`);
    check(finite(out), 'and no NaN in it');
}

console.log(failures ? `\n${failures} failed` : '\nAll passed');
process.exit(failures ? 1 : 0);
