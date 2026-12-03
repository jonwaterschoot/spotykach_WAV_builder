import type { Hit, HitOptions } from '../../mangler/hits';
import type { FrameRange } from './frameRange';

/** A part of a split selection, in take frames. */
export interface TakePart extends FrameRange {
    /** Starts where a sound starts, on a zero crossing: de-click leaves the start alone. */
    atSound: boolean;
}

export type PartMode = 'sound' | 'equal';

export const PART_COUNTS = [2, 4, 8, 16] as const;
export const MAX_PARTS = 64;

/**
 * The hit detector's settings for finding where parts can start. Sensitive, so
 * there are starts to choose from. No two closer than 100 ms, and a sound may
 * ring for as long as it does, so the pause after it is measured where it has
 * died away.
 */
export const PART_HIT_OPTIONS: HitOptions = { sensitivity: 0.6, minGapMs: 100, maxHitMs: 600_000 };

/** `count` parts of the same length, fewer when they would be shorter than `least` frames. */
export function equalParts(range: FrameRange, count: number, least: number): TakePart[] {
    const n = Math.max(1, Math.min(count, Math.floor((range.end - range.start) / least)));
    const length = (range.end - range.start) / n;
    return Array.from({ length: n }, (_, i) => ({
        start: Math.round(range.start + i * length),
        end: i === n - 1 ? range.end : Math.round(range.start + (i + 1) * length),
        atSound: false,
    }));
}

/**
 * Up to `count` parts from the hits found in `range` (hit frames count from
 * `range.start`). The first part starts at the first sound, so the silence
 * before it is left out. The others start at the hits that come after the
 * longest pauses, the clearest attacks among equal pauses: where a phrase or
 * a new sound begins, not every drum hit. Each part runs to the next, the
 * last to the end of the range.
 */
export function partsAtSound(hits: readonly Hit[], range: FrameRange, count: number, sampleRate: number): TakePart[] {
    if (hits.length === 0) return [];
    const pauseSeconds = (i: number) => Math.max(0, hits[i].start - hits[i - 1].end) / sampleRate;
    // A pause of a second or more counts nine times the attack; none counts once.
    const score = (i: number) => hits[i].strength * (1 + 8 * Math.min(1, pauseSeconds(i)));
    const later = hits.map((_, i) => i).slice(1);
    const chosen = later.length > count - 1
        ? later.sort((a, b) => score(b) - score(a)).slice(0, count - 1).sort((a, b) => a - b)
        : later;
    const starts = [hits[0].start, ...chosen.map(i => hits[i].start)];
    return starts.map((start, i) => ({
        start: range.start + start,
        end: i + 1 < starts.length ? range.start + starts[i + 1] : range.end,
        atSound: true,
    }));
}
