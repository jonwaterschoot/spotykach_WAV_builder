import type { Hit, HitOptions } from '../../mangler/hits';
import type { FrameRange } from './frameRange';

/** A part of a split selection, in take frames. */
export interface TakePart extends FrameRange {
    /** Starts where a sound starts, on a zero crossing: de-click leaves the start alone. */
    atSound: boolean;
}

/** A part's marker: the parts run from one to the next, the last to the end of the split range. */
export type PartStart = Omit<TakePart, 'end'>;

/** `custom`: markers placed or moved by hand. */
export type PartMode = 'sound' | 'equal' | 'custom';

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

export const partsFrom = (starts: readonly PartStart[], range: FrameRange): TakePart[] =>
    starts.map((s, i) => ({ start: s.start, atSound: s.atSound, end: starts[i + 1]?.start ?? range.end }));

const startsOf = (parts: readonly PartStart[]): PartStart[] => parts.map(p => ({ start: p.start, atSound: p.atSound }));

/**
 * Marker `index` moved towards `to`, kept between its neighbours with parts of
 * at least `least` frames; the first marker not before the range. Once moved,
 * a marker is off its sound's zero crossing, and de-click fades its start.
 */
export function moveMarker(parts: readonly TakePart[], index: number, to: number, range: FrameRange, least: number): PartStart[] {
    const lo = index === 0 ? range.start : parts[index - 1].start + least;
    const hi = (parts[index + 1]?.start ?? range.end) - least;
    const at = Math.round(Math.max(lo, Math.min(hi, to)));
    return parts.map((p, i) => (i === index
        ? { start: at, atSound: p.atSound && at === p.start }
        : { start: p.start, atSound: p.atSound }));
}

/** A marker added at `at`, or null where it can't go: outside the range, or closer than `least` to another. */
export function addMarker(parts: readonly PartStart[], at: number, range: FrameRange, least: number): PartStart[] | null {
    const frame = Math.round(at);
    if (parts.length >= MAX_PARTS || frame < range.start || frame > range.end - least) return null;
    if (parts.some(p => Math.abs(p.start - frame) < least)) return null;
    return [...startsOf(parts), { start: frame, atSound: false }].sort((a, b) => a.start - b.start);
}

/** Marker `index` removed, joining its part to the one before. The first marker stays: it is where the parts begin. */
export const removeMarker = (parts: readonly PartStart[], index: number): PartStart[] =>
    startsOf(parts.filter((_, i) => i !== index || index === 0));

/** The markers inside a new range, or one at its start when none are. */
export function markersIn(parts: readonly PartStart[], range: FrameRange, least: number): PartStart[] {
    const inside = startsOf(parts.filter(p => p.start >= range.start && p.start <= range.end - least));
    return inside.length ? inside : [{ start: range.start, atSound: false }];
}
