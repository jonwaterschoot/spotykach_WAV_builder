/**
 * The quiet parts of a file, where only silence or noise plays: the Cutter's
 * Find quiet cuts them out, and the Slicer's Detect with Sounds puts a marker
 * where each sound starts after one. Plain JS, so `check:quiet` runs it in Node.
 *
 * The level is the RMS over 10 ms, in 1 ms steps, of the loudest channel, so a
 * sound in one channel only is a sound. Over 10 ms, steady noise varies by about
 * a dB, so Level can go a few dB over the noise floor.
 */

import type { Span } from './cuts';

export interface QuietOptions {
    /** Seconds kept before a sound starts. Default 10 ms. */
    before?: number;
    /** Seconds kept after a sound ends, for its tail. Default 50 ms. */
    after?: number;
}

export const QUIET_BEFORE = 0.01;
export const QUIET_AFTER = 0.05;
/** Find quiet's and Sounds' settings: dBFS and seconds. */
export const QUIET_LEVEL = { start: -50, min: -80, max: -20 };
export const QUIET_SHORTEST = { start: 0.2, min: 0.1, max: 5 };

const STEP = 0.001;
/** Steps in the 10 ms the level is measured over. */
const WINDOW = 10;
const FLOOR_DB = -120;

/** Mean square of each 1 ms step, of the channel loudest in it. */
function stepPower(channels: readonly Float32Array[], sampleRate: number) {
    const size = Math.max(1, Math.round(sampleRate * STEP));
    const frames = channels[0]?.length ?? 0;
    const steps = Math.ceil(frames / size);
    const power = new Float64Array(steps);
    for (let s = 0; s < steps; s++) {
        const from = s * size;
        const to = Math.min(frames, from + size);
        let loudest = 0;
        for (const data of channels) {
            let sum = 0;
            for (let f = from; f < to; f++) sum += data[f] * data[f];
            loudest = Math.max(loudest, sum / (to - from));
        }
        power[s] = loudest;
    }
    return { power, size, frames };
}

/** Mean square over the 10 ms round each step. Shorter at the ends of the file. */
function windowPower(power: Float64Array) {
    const sums = new Float64Array(power.length + 1);
    for (let s = 0; s < power.length; s++) sums[s + 1] = sums[s] + power[s];
    const half = WINDOW >> 1;
    return power.map((_, s) => {
        const from = Math.max(0, s - half);
        const to = Math.min(power.length, s + WINDOW - half);
        return (sums[to] - sums[from]) / (to - from);
    });
}

/** Where sound is, in frames: [start, end) runs, with the quiet between them at least `shortest` long. */
function soundRuns(channels: readonly Float32Array[], sampleRate: number, levelDb: number, shortest: number) {
    const { power, size, frames } = stepPower(channels, sampleRate);
    const level = windowPower(power);
    const threshold = 10 ** (levelDb / 10);
    const loud = (s: number) => level[s] >= threshold;

    // The 10 ms window turns loud up to 5 ms before a sound and stays loud 5 ms after it.
    // The sound starts on the first step that is loud on its own, and on its first sample over the level.
    const amp = 10 ** (levelDb / 20);
    const startOf = (s: number) => {
        let at = s;
        for (let k = s; k < Math.min(power.length, s + WINDOW); k++) if (power[k] >= threshold) { at = k; break; }
        for (let f = at * size; f < Math.min(frames, (at + 1) * size); f++) {
            if (channels.some(data => Math.abs(data[f]) >= amp)) return f;
        }
        return at * size;
    };
    const endOf = (s: number) => {
        let at = s;
        for (let k = s; k > Math.max(-1, s - WINDOW); k--) if (power[k] >= threshold) { at = k; break; }
        for (let f = Math.min(frames, (at + 1) * size) - 1; f >= at * size; f--) {
            if (channels.some(data => Math.abs(data[f]) >= amp)) return f + 1;
        }
        return Math.min(frames, (at + 1) * size);
    };

    const runs: { start: number; end: number }[] = [];
    for (let s = 0; s < level.length;) {
        if (!loud(s)) { s++; continue; }
        let e = s;
        while (e + 1 < level.length && loud(e + 1)) e++;
        runs.push({ start: startOf(s), end: endOf(e) });
        s = e + 1;
    }

    // A gap shorter than Shortest is part of the sound round it.
    const gap = Math.round(shortest * sampleRate);
    const joined: typeof runs = [];
    for (const run of runs) {
        const last = joined[joined.length - 1];
        if (last && run.start - last.end < gap) last.end = Math.max(last.end, run.end);
        else joined.push({ ...run });
    }
    return { runs: joined, frames };
}

/**
 * Spans (seconds) to cut: every stretch under `levelDb` for at least `shortest`
 * seconds, less `before` ahead of the next sound and `after` behind the last one.
 * Quiet at the start and the end of the file is cut to its edge. A file with no
 * sound over the level is one span over all of it.
 */
export function quietParts(
    channels: readonly Float32Array[], sampleRate: number, levelDb: number, shortest: number,
    { before = QUIET_BEFORE, after = QUIET_AFTER }: QuietOptions = {},
): Span[] {
    const { runs, frames } = soundRuns(channels, sampleRate, levelDb, shortest);
    if (!frames) return [];
    if (!runs.length) return [{ start: 0, end: frames / sampleRate }];

    const gap = Math.round(shortest * sampleRate);
    const keepBefore = Math.round(before * sampleRate);
    const keepAfter = Math.round(after * sampleRate);
    const cuts: Span[] = [];
    const add = (start: number, end: number) => { if (end > start) cuts.push({ start: start / sampleRate, end: end / sampleRate }); };

    if (runs[0].start >= gap) add(0, runs[0].start - keepBefore);
    for (let i = 1; i < runs.length; i++) add(runs[i - 1].end + keepAfter, runs[i].start - keepBefore);
    const last = runs[runs.length - 1];
    if (frames - last.end >= gap) add(last.end + keepAfter, frames);
    return cuts;
}

/**
 * Seconds where a sound starts after a quiet part, for the Slicer's markers: not
 * the first sound, as the first slice starts at 0. Over `maxSlices`, the sounds
 * after the shortest quiet parts go first.
 */
export function soundStarts(
    channels: readonly Float32Array[], sampleRate: number, levelDb: number, shortest: number, maxSlices: number,
): number[] {
    const { runs } = soundRuns(channels, sampleRate, levelDb, shortest);
    const starts = runs.slice(1).map((run, i) => ({ frame: run.start, quiet: run.start - runs[i].end }));
    const keep = Math.max(0, Math.round(maxSlices) - 1);
    return (starts.length > keep ? [...starts].sort((a, b) => b.quiet - a.quiet).slice(0, keep) : starts)
        .map(s => s.frame / sampleRate)
        .sort((a, b) => a - b);
}

/** The file's noise floor in dBFS: the level of its quietest 10 %, at most down to −120. */
export function noiseFloor(channels: readonly Float32Array[], sampleRate: number): number {
    const level = windowPower(stepPower(channels, sampleRate).power).sort();
    if (!level.length) return FLOOR_DB;
    const quiet = level[Math.floor(level.length * 0.1)];
    return quiet > 0 ? Math.max(FLOOR_DB, 10 * Math.log10(quiet)) : FLOOR_DB;
}
