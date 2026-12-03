import type { Take } from '../../lib/audio/audioRecorder';

/** Frames `[start, end)` of a take. */
export interface FrameRange { start: number; end: number }

/** The shortest selection or view: 20 ms. */
export const minFrames = (take: Take) => Math.max(64, Math.round(take.sampleRate * 0.02));

/** `view` zoomed by `factor` (below 1 zooms in) around `centre`, kept inside `total` frames. */
export function zoomView(view: FrameRange, factor: number, total: number, least: number, centre?: number): FrameRange {
    const length = view.end - view.start;
    const next = Math.min(total, Math.max(least, length * factor));
    const at = centre ?? view.start + length / 2;
    const start = Math.max(0, Math.min(total - next, at - ((at - view.start) / length) * next));
    return { start: Math.round(start), end: Math.round(start + next) };
}

/**
 * `from + n` bars towards `to` (`dir` 1 or -1), `n` the whole number of bars
 * nearest the distance, at least one, and inside `[0, total]`. Null when not
 * even one bar fits.
 */
export const snapToBars = (from: number, to: number, bar: number, total: number): number | null => {
    const dir = to >= from ? 1 : -1;
    const room = dir > 0 ? total - from : from;
    const fits = Math.floor(room / bar + 1e-9);
    if (fits < 1) return null;
    const n = Math.min(fits, Math.max(1, Math.round(Math.abs(to - from) / bar)));
    return Math.round(from + dir * n * bar);
};
