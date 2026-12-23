/**
 * Cutting parts out of a file: which parts stay, and where the cue points land.
 * `cutAndMerge` builds the audio from the same layout, so the two can't disagree.
 */

/** Seconds. */
export interface Span { start: number; end: number }

export interface CutLayout {
    /** The parts that stay, in frames of the source, and where each starts in the result. */
    keeps: { start: number; end: number; at: number }[];
    /** Frames that two neighbouring parts overlap by. */
    fade: number;
    /** Length of the result, in frames. */
    frames: number;
}

export function cutLayout(cuts: readonly Span[], frames: number, sampleRate: number, crossfade: number): CutLayout {
    const parts: Span[] = [];
    let cursor = 0;
    for (const cut of [...cuts].sort((a, b) => a.start - b.start)) {
        const start = Math.max(0, Math.round(cut.start * sampleRate));
        if (cursor < start) parts.push({ start: cursor, end: start });
        cursor = Math.max(cursor, Math.min(frames, Math.round(cut.end * sampleRate)));
    }
    if (cursor < frames) parts.push({ start: cursor, end: frames });

    // A part shorter than its fades would start before the part in front of it.
    const room = parts.map((p, i) => Math.floor((p.end - p.start) / (i > 0 && i < parts.length - 1 ? 2 : 1)));
    const fade = parts.length > 1 ? Math.min(Math.round(crossfade * sampleRate), ...room) : 0;

    let at = 0;
    const keeps = parts.map(p => {
        const keep = { ...p, at };
        at += p.end - p.start - fade;
        return keep;
    });
    return { keeps, fade, frames: parts.length ? at + fade : 0 };
}

/**
 * Slice points (seconds) after a cut. A point in a cut goes with it. A point where a
 * cut starts moves to where the audio picks up again, so cutting a whole slice
 * leaves one point, at the start of the next slice. None at 0 or at the end.
 */
export function cutSlicePoints(points: readonly number[], { keeps, fade, frames }: CutLayout, sampleRate: number): number[] {
    const moved = new Set<number>();
    for (const point of points) {
        const frame = Math.round(point * sampleRate);
        keeps.forEach((keep, i) => {
            const next = keeps[i + 1];
            // The part's last frames are under the fade: what is heard there is the next part.
            if (next && frame > keep.end - Math.max(1, fade) && frame <= keep.end && frame > keep.start) moved.add(next.at);
            else if (frame >= keep.start && frame < keep.end) moved.add(keep.at + frame - keep.start);
        });
    }
    return [...moved].filter(f => f > 0 && f < frames).sort((a, b) => a - b).map(f => f / sampleRate);
}

/** Float noise between a marker and the cut made from it. */
const EPS = 1e-6;

/**
 * Adds a slice to the cuts, or takes it out again when it is cut already. Cuts that
 * overlap it are joined with it; cuts that only touch it stay separate.
 */
export function toggleCut(cuts: readonly Span[], slice: Span): Span[] {
    const overlapping = cuts.filter(c => c.start < slice.end - EPS && c.end > slice.start + EPS).sort((a, b) => a.start - b.start);
    const rest = cuts.filter(c => !overlapping.includes(c));
    let reached = slice.start;
    for (const c of overlapping) if (c.start <= reached + EPS) reached = Math.max(reached, c.end);

    const changed = reached >= slice.end - EPS
        ? overlapping.flatMap(c => [{ start: c.start, end: slice.start }, { start: slice.end, end: c.end }]).filter(c => c.end - c.start > EPS)
        : [{ start: Math.min(slice.start, ...overlapping.map(c => c.start)), end: Math.max(slice.end, ...overlapping.map(c => c.end)) }];
    return [...rest, ...changed].sort((a, b) => a.start - b.start);
}

/** Adds spans to the cuts, as Find quiet does. A span joins the cuts it overlaps into one; cuts it only touches stay separate. */
export function addCuts(cuts: readonly Span[], spans: readonly Span[]): Span[] {
    let result = [...cuts];
    for (const span of spans) {
        const overlapping = result.filter(c => c.start < span.end - EPS && c.end > span.start + EPS);
        result = [
            ...result.filter(c => !overlapping.includes(c)),
            { start: Math.min(span.start, ...overlapping.map(c => c.start)), end: Math.max(span.end, ...overlapping.map(c => c.end)) },
        ];
    }
    return result.sort((a, b) => a.start - b.start);
}
