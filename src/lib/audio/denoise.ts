/**
 * Denoise: a spectral gate, after the method of noisereduce (MIT), written fresh.
 *
 * Each frequency of each short frame stays where it is clearly louder than the noise
 * at that frequency, and is turned down where it isn't. The noise at each frequency is
 * learned from parts the user marks (From noise), or from the quietest moments of that
 * frequency over the file (Auto). The output has the same length as the input.
 *
 * Two passes, so the spectra are never kept: the first measures the level of each bin,
 * the second turns the levels into gains and applies them. One Float32Array of
 * frames × BINS holds the levels and then the gains: 16 MB for 42 s at 48 kHz.
 *
 * Checked by scripts/check-denoise.mjs.
 */
import { fft, ifft } from '../../mangler/fft.ts';
import type { Span } from './cuts';

/** Samples per frame: 43 ms at 48 kHz. */
export const FRAME = 2048;
/** Samples from one frame to the next. */
export const HOP = 512;
/** Bins per frame, from 0 Hz to half the sample rate. */
export const BINS = FRAME / 2 + 1;

/** dB the noise is turned down by. */
export const DENOISE_AMOUNT = { min: 0, max: 40, start: 12 };
/** dB above the noise a bin must be to stay. */
export const DENOISE_THRESHOLD = { min: 0, max: 20, start: 8 };
/** From noise needs this much noise, in seconds: about 23 frames at 48 kHz. */
export const MIN_NOISE_SECONDS = 0.25;

/** Auto: each bin's noise is this percentile of its levels over the file. */
const AUTO_PERCENTILE = 0.2;
/**
 * dB added to Auto's percentile, so that on pure noise it matches From noise's mean.
 * For noise the power of a bin is exponentially distributed: its 20th percentile is
 * 4.0 dB under the mean of its dB. Stereo takes the louder of two channels, and there
 * the gap is 2.8 dB. Two channels with the same noise in both count as mono, and noise
 * that is partly shared falls in between.
 */
const AUTO_CORRECTION = { mono: 4.0, stereo: 2.78 };
/**
 * Half-widths of the triangular smoothing of the mask, in bins and in frames: 2 is
 * 5 bins (117 Hz at 48 kHz) and 5 frames (53 ms). Without it, single bins of noise
 * that poke over the threshold flicker on and off, and the rest sounds watery.
 */
export const SMOOTH = { bins: 2, frames: 2 };
/** A frame whose windowed samples have a mean square under this (−110 dB) is digital silence, not noise. */
const SILENT = 1e-11;

export type DenoiseMode = 'auto' | 'noise';

export interface DenoiseSettings {
    mode: DenoiseMode;
    amountDb: number;
    thresholdDb: number;
    /** From noise: the parts with only the noise in them, in seconds. They count together. */
    noise?: readonly Span[];
}

/** Periodic Hann, used both to analyse and to resynthesize. */
const WINDOW = Float64Array.from({ length: FRAME }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / FRAME));
/** The sum of the squared windows over a sample, by its place in the hop: 1.5 everywhere, to float precision. */
const OVERLAP = Float64Array.from({ length: HOP }, (_, r) => {
    let sum = 0;
    for (let j = r; j < FRAME; j += HOP) sum += WINDOW[j] ** 2;
    return sum;
});

/**
 * Frame `t` starts here, in samples of the file. The file is taken as having a frame of
 * zeros before and after it, so the first and last samples are covered by as many
 * frames as the rest. The frames that would be all zeros are left out.
 */
const frameStart = (t: number) => (t + 1) * HOP - FRAME;
const frameCount = (length: number) => (length > 0 ? Math.floor((length - 1) / HOP) + FRAME / HOP : 0);

const db = (power: number) => 10 * Math.log10(power + 1e-30);

/** The levels of a file, and then its gains. */
export interface Spectrogram {
    /** Samples per channel. */
    length: number;
    frames: number;
    /** BINS per frame, frame after frame. In dB, the louder of the channels; `gate` turns them into gains. */
    levels: Float32Array;
    /** 1 for a frame of digital silence: Auto and From noise leave it out. */
    silent: Uint8Array;
    /** One channel, or two that are the same. */
    mono: boolean;
}

const sameSamples = (a: Float32Array, b: Float32Array) => {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
    return true;
};

/** The channels to work on: the right one is null for mono, and for a stereo file with the same audio in both. */
function channelPair(channels: readonly Float32Array[]): [Float32Array, Float32Array | null] {
    if (channels.length === 0 || channels.length > 2) throw new Error('Denoise works on mono and stereo files.');
    const [left, right] = channels;
    return [left, right && !sameSamples(left, right) ? right : null];
}

/**
 * One frame, windowed: left in the real part, right in the imaginary part. Both are real,
 * so one complex FFT gives both spectra. Returns the mean square of the windowed samples.
 */
function loadFrame(left: Float32Array, right: Float32Array | null, start: number, re: Float64Array, im: Float64Array): number {
    re.fill(0);
    im.fill(0);
    const from = Math.max(0, -start);
    const to = Math.min(FRAME, left.length - start);
    let energy = 0;
    for (let j = from; j < to; j++) {
        const l = left[start + j] * WINDOW[j];
        re[j] = l;
        energy += l * l;
        if (right) {
            const r = right[start + j] * WINDOW[j];
            im[j] = r;
            energy += r * r;
        }
    }
    return energy / FRAME;
}

/** Pass 1: the level of each bin of each frame. */
export function measure(channels: readonly Float32Array[]): Spectrogram {
    const [left, right] = channelPair(channels);
    const length = left.length;
    const frames = frameCount(length);
    const levels = new Float32Array(frames * BINS);
    const silent = new Uint8Array(frames);
    const re = new Float64Array(FRAME), im = new Float64Array(FRAME);

    for (let t = 0; t < frames; t++) {
        silent[t] = loadFrame(left, right, frameStart(t), re, im) < SILENT ? 1 : 0;
        fft(re, im);
        const row = t * BINS;
        if (!right) {
            for (let k = 0; k < BINS; k++) levels[row + k] = db(re[k] * re[k] + im[k] * im[k]);
            continue;
        }
        for (let k = 0; k < BINS; k++) {
            // Left is (Z[k] + conj Z[N−k]) / 2, right is (Z[k] − conj Z[N−k]) / 2i. Doubled here, so the powers are / 4.
            const j = (FRAME - k) & (FRAME - 1);
            const ar = re[k], ai = im[k], br = re[j], bi = im[j];
            const lr = ar + br, li = ai - bi;
            const rr = ai + bi, ri = br - ar;
            levels[row + k] = db(Math.max(lr * lr + li * li, rr * rr + ri * ri) / 4);
        }
    }
    return { length, frames, levels, silent, mono: !right };
}

/** The frames the noise can be learned from: whole frames inside the file, not silent. A file shorter than a frame uses all it has. */
function noiseFrames(spec: Spectrogram, keep: (t: number) => boolean): number[] {
    const all: number[] = [];
    const whole: number[] = [];
    for (let t = 0; t < spec.frames; t++) {
        if (spec.silent[t] || !keep(t)) continue;
        all.push(t);
        const start = frameStart(t);
        if (start >= 0 && start + FRAME <= spec.length) whole.push(t);
    }
    return whole.length ? whole : all;
}

/** The k-th smallest of `values`, which it reorders (Hoare's selection). */
function select(values: Float32Array, k: number): number {
    let lo = 0, hi = values.length - 1;
    while (lo < hi) {
        const pivot = values[(lo + hi) >> 1];
        let i = lo, j = hi;
        while (i <= j) {
            while (values[i] < pivot) i++;
            while (values[j] > pivot) j--;
            if (i <= j) {
                const v = values[i]; values[i] = values[j]; values[j] = v;
                i++; j--;
            }
        }
        if (k <= j) hi = j;
        else if (k >= i) lo = i;
        else break;
    }
    return values[k];
}

/**
 * The noise level of each bin, in dB. From noise: the mean over the frames whose centre
 * is inside a marked part. Auto: the 20th percentile over the file, corrected to match.
 * Without a frame to learn from, -Infinity: nothing is turned down.
 */
export function noiseLevel(spec: Spectrogram, sampleRate: number, settings: Pick<DenoiseSettings, 'mode' | 'noise'>): Float32Array {
    const noise = new Float32Array(BINS).fill(-Infinity);
    const { levels } = spec;

    if (settings.mode === 'noise') {
        const parts = (settings.noise ?? []).map(p => ({ start: p.start * sampleRate, end: p.end * sampleRate }));
        const frames = noiseFrames(spec, t => {
            const centre = frameStart(t) + FRAME / 2;
            return parts.some(p => centre >= p.start && centre < p.end);
        });
        if (!frames.length) throw new Error('No noise to learn from. Mark a part where the noise plays, not silence.');
        noise.fill(0);
        for (const t of frames) {
            for (let k = 0; k < BINS; k++) noise[k] += levels[t * BINS + k];
        }
        for (let k = 0; k < BINS; k++) noise[k] /= frames.length;
        return noise;
    }

    const frames = noiseFrames(spec, () => true);
    if (!frames.length) return noise;
    const column = new Float32Array(frames.length);
    const at = Math.min(frames.length - 1, Math.floor(AUTO_PERCENTILE * frames.length));
    const correction = spec.mono ? AUTO_CORRECTION.mono : AUTO_CORRECTION.stereo;
    for (let k = 0; k < BINS; k++) {
        for (let i = 0; i < frames.length; i++) column[i] = levels[frames[i] * BINS + k];
        noise[k] = select(column, at) + correction;
    }
    return noise;
}

/** Triangular weights for a half-width: 1, 2, …, r + 1, …, 2, 1. */
const triangle = (radius: number) => Float32Array.from({ length: 2 * radius + 1 }, (_, i) => radius + 1 - Math.abs(i - radius));

/** Smooths each frame over its bins, in place. Near the ends the weights that fall outside are left out. */
function smoothBins(values: Float32Array, frames: number, radius: number) {
    if (radius <= 0) return;
    const weights = triangle(radius);
    const row = new Float32Array(BINS);
    for (let t = 0; t < frames; t++) {
        const base = t * BINS;
        row.set(values.subarray(base, base + BINS));
        for (let k = 0; k < BINS; k++) {
            let sum = 0, total = 0;
            for (let d = -radius; d <= radius; d++) {
                const b = k + d;
                if (b < 0 || b >= BINS) continue;
                sum += weights[d + radius] * row[b];
                total += weights[d + radius];
            }
            values[base + k] = sum / total;
        }
    }
}

/** Smooths each bin over its frames, in place. The frames before the one being written are kept in a ring. */
function smoothFrames(values: Float32Array, frames: number, radius: number) {
    if (radius <= 0) return;
    const weights = triangle(radius);
    const ring = Array.from({ length: radius + 1 }, () => new Float32Array(BINS));
    const out = new Float32Array(BINS);
    for (let t = 0; t < frames; t++) {
        const base = t * BINS;
        ring[t % (radius + 1)].set(values.subarray(base, base + BINS));
        out.fill(0);
        let total = 0;
        for (let d = -radius; d <= radius; d++) {
            const f = t + d;
            if (f < 0 || f >= frames) continue;
            const w = weights[d + radius];
            total += w;
            if (d <= 0) {
                const src = ring[f % (radius + 1)];
                for (let k = 0; k < BINS; k++) out[k] += w * src[k];
            } else {
                const from = f * BINS;
                for (let k = 0; k < BINS; k++) out[k] += w * values[from + k];
            }
        }
        for (let k = 0; k < BINS; k++) values[base + k] = out[k] / total;
    }
}

/**
 * Turns the levels into gains, in place. A bin stays where it is more than `thresholdDb`
 * over the noise, and is turned down by `amountDb` elsewhere. The mask (1 stays, 0 down)
 * is smoothed before use, and a bin's gain is floor + (1 − floor) × mask.
 */
export function gate(spec: Spectrogram, noise: Float32Array, amountDb: number, thresholdDb: number, smooth = SMOOTH): void {
    const { frames, levels } = spec;
    for (let t = 0; t < frames; t++) {
        const base = t * BINS;
        for (let k = 0; k < BINS; k++) levels[base + k] = levels[base + k] > noise[k] + thresholdDb ? 1 : 0;
    }
    smoothBins(levels, frames, smooth.bins);
    smoothFrames(levels, frames, smooth.frames);
    const floor = 10 ** (-amountDb / 20);
    for (let i = 0; i < levels.length; i++) levels[i] = floor + (1 - floor) * levels[i];
}

/**
 * Pass 2: each frame's spectrum times its gains, back to samples, overlapped and added,
 * and divided by the sum of the squared windows. With all gains at 1 the output is the
 * input. The gains are real and the same for both channels, so they multiply the
 * combined spectrum directly and the inverse gives both channels back.
 */
export function resynthesize(channels: readonly Float32Array[], spec: Spectrogram): Float32Array[] {
    const [left, right] = channelPair(channels);
    const { length, frames, levels: gains } = spec;
    const outLeft = new Float32Array(length);
    const outRight = right ? new Float32Array(length) : null;
    const re = new Float64Array(FRAME), im = new Float64Array(FRAME);

    for (let t = 0; t < frames; t++) {
        const start = frameStart(t);
        loadFrame(left, right, start, re, im);
        fft(re, im);
        const row = t * BINS;
        for (let k = 0; k < FRAME; k++) {
            const g = gains[row + (k < BINS ? k : FRAME - k)];
            re[k] *= g;
            im[k] *= g;
        }
        ifft(re, im);
        const from = Math.max(0, -start);
        const to = Math.min(FRAME, length - start);
        for (let j = from; j < to; j++) {
            outLeft[start + j] += re[j] * WINDOW[j];
            if (outRight) outRight[start + j] += im[j] * WINDOW[j];
        }
    }
    for (let i = 0; i < length; i++) {
        const overlap = OVERLAP[i % HOP];
        outLeft[i] /= overlap;
        if (outRight) outRight[i] /= overlap;
    }
    if (channels.length === 1) return [outLeft];
    return [outLeft, outRight ?? outLeft.slice()];
}

/** The channels with the noise turned down. Throws when From noise has nothing to learn from. */
export function denoise(channels: readonly Float32Array[], sampleRate: number, settings: DenoiseSettings): Float32Array[] {
    const spec = measure(channels);
    gate(spec, noiseLevel(spec, sampleRate, settings), settings.amountDb, settings.thresholdDb);
    return resynthesize(channels, spec);
}

/** Hear removed: what the gate took out, the input minus the output. */
export function removedPart(input: readonly Float32Array[], output: readonly Float32Array[]): Float32Array[] {
    return input.map((channel, c) => {
        const out = new Float32Array(channel.length);
        const kept = output[c];
        for (let i = 0; i < channel.length; i++) out[i] = channel[i] - kept[i];
        return out;
    });
}

/** Seconds the parts cover inside a file of `duration` seconds, overlaps counted once. */
export function markedSeconds(parts: readonly Span[], duration: number): number {
    let total = 0, reached = 0;
    for (const p of [...parts].sort((a, b) => a.start - b.start)) {
        const start = Math.max(p.start, reached, 0);
        const end = Math.min(p.end, duration);
        if (end > start) total += end - start;
        reached = Math.max(reached, end);
    }
    return total;
}
