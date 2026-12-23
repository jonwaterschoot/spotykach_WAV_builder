/**
 * Shifting the pitch of parts of a file, as on tape: a part played twice as fast is an
 * octave up and half as long. Which source frames go where in the result, where the
 * slice points land, and the audio, all from one layout, so they can't disagree.
 *
 * At each join the next segment fades in over the frames before its start, from the
 * source audio just before it, shifted as the segment is, while the segment before fades
 * out. From its first frame on a segment plays at full level, so a hit on a marker keeps
 * its attack, and the joins take nothing off the length.
 */

import { resampleSinc, type Stereo } from '../../mangler/dsp.ts';

/** Seconds. Parts at 0 semitones are left as they are. */
export interface PitchPart { id?: string; start: number; end: number; semitones: number }

export interface PitchSegment {
    /** Source frames. */
    start: number;
    end: number;
    semitones: number;
    /** Playback speed: 2 an octave up, 1 not shifted. */
    ratio: number;
    /** The part's id. None between the parts. */
    id?: string;
    /** Where it starts in the result, and its length there, in frames. */
    at: number;
    length: number;
    /** Frames before `at` over which it fades in, while the segment before fades out. */
    fade: number;
}

export interface PitchLayout {
    segments: PitchSegment[];
    /** Length of the result, in frames. */
    frames: number;
}

export const pitchRatio = (semitones: number) => Math.pow(2, semitones / 12);

/** Seconds of fade before each join. */
export const PITCH_CROSSFADE = 0.02;

/** `crossfade` in seconds. A part that starts inside the one before it starts where that one ends. */
export function pitchLayout(parts: readonly PitchPart[], frames: number, sampleRate: number, crossfade: number): PitchLayout {
    const toFrame = (t: number) => Math.max(0, Math.min(frames, Math.round(t * sampleRate)));
    const shifted = parts
        .filter(p => p.semitones !== 0)
        .map(p => ({ id: p.id, semitones: p.semitones, start: toFrame(p.start), end: toFrame(p.end) }))
        .sort((a, b) => a.start - b.start);

    const spans: Omit<PitchSegment, 'at' | 'length' | 'fade'>[] = [];
    let cursor = 0;
    for (const p of shifted) {
        const start = Math.max(cursor, p.start);
        if (p.end <= start) continue;
        if (cursor < start) spans.push({ start: cursor, end: start, semitones: 0, ratio: 1 });
        spans.push({ id: p.id, start, end: p.end, semitones: p.semitones, ratio: pitchRatio(p.semitones) });
        cursor = p.end;
    }
    if (cursor < frames) spans.push({ start: cursor, end: frames, semitones: 0, ratio: 1 });

    const wanted = Math.max(0, Math.round(crossfade * sampleRate));
    const segments: PitchSegment[] = [];
    let at = 0;
    for (const span of spans) {
        const length = span.ratio === 1 ? span.end - span.start : Math.max(1, Math.round((span.end - span.start) / span.ratio));
        const before = segments[segments.length - 1];
        // The fade reads the source before the start at the segment's own speed, and lies over the last frames of the one before.
        const fade = before ? Math.min(wanted, before.length, Math.floor(span.start / span.ratio)) : 0;
        segments.push({ ...span, at, length, fade });
        at += length;
    }
    return { segments, frames: at };
}

/** Where a source frame plays in the result. A frame on a segment's start lands on its first frame. */
export function pitchedFrame(frame: number, { segments, frames }: PitchLayout): number {
    for (const s of segments) {
        if (frame >= s.start && frame < s.end) return Math.min(frames, s.at + Math.round((frame - s.start) / s.ratio));
    }
    return frames;
}

/** Slice points (seconds) after the shift. They move with the audio they mark. None at 0 or at the end. */
export function pitchSlicePoints(points: readonly number[], layout: PitchLayout, sampleRate: number): number[] {
    const moved = new Set(points.map(p => pitchedFrame(Math.round(p * sampleRate), layout)));
    return [...moved].filter(f => f > 0 && f < layout.frames).sort((a, b) => a - b).map(f => f / sampleRate);
}

/** The shifted parts where they are in the result, in seconds. */
export function pitchedParts({ segments }: PitchLayout, sampleRate: number) {
    return segments.filter(s => s.id !== undefined)
        .map(s => ({ id: s.id as string, start: s.at / sampleRate, end: (s.at + s.length) / sampleRate, semitones: s.semitones }));
}

/** A version's name: "Pitch (+3 st on 2 parts, -2 st on 1)", each shift in the order it first comes in the file. */
export function pitchName(parts: readonly PitchPart[]): string {
    const counts = new Map<number, number>();
    for (const p of [...parts].sort((a, b) => a.start - b.start)) {
        if (p.semitones !== 0) counts.set(p.semitones, (counts.get(p.semitones) ?? 0) + 1);
    }
    const shifts = [...counts].map(([st, n], i) => `${st > 0 ? '+' : ''}${st} st on ${n}${i ? '' : n === 1 ? ' part' : ' parts'}`);
    return `Pitch (${shifts.join(', ')})`;
}

/** Frames past a shifted segment's ends the resampler reads, so its kernel sees the audio round it and not an edge. */
const PAD = 64;

/**
 * The result of `layout` on `channels` (one per channel, all as long as the layout's source).
 * Shifting is by windowed sinc, as the Mangler's.
 */
export function renderPitch(channels: readonly Float32Array[], layout: PitchLayout): Float32Array[] {
    const out = channels.map(() => new Float32Array(layout.frames));
    const total = channels[0]?.length ?? 0;
    for (let c = 0; c < channels.length; c += 2) {
        const pair: Stereo = [channels[c], channels[c + 1] ?? channels[c]];
        for (const seg of layout.segments) {
            const from = seg.at - seg.fade;
            const frames = seg.fade + seg.length;
            let rendered: Stereo;
            let skip: number;
            if (seg.ratio === 1) {
                const s = seg.start - seg.fade;
                rendered = [pair[0].subarray(s, s + frames), pair[1].subarray(s, s + frames)];
                skip = 0;
            } else {
                const lead = Math.ceil(seg.fade * seg.ratio) + Math.ceil(PAD * seg.ratio);
                const s = Math.max(0, seg.start - lead);
                const e = Math.min(total, seg.end + Math.ceil(PAD * seg.ratio));
                // Rendered frame k plays source frame s + k·ratio, so the segment's start is at (start − s) / ratio.
                const startAt = Math.round((seg.start - s) / seg.ratio);
                skip = startAt - seg.fade;
                rendered = resampleSinc([pair[0].subarray(s, e), pair[1].subarray(s, e)], seg.ratio, startAt + seg.length);
            }
            for (let ch = 0; ch < 2 && c + ch < channels.length; ch++) {
                const src = rendered[ch], dst = out[c + ch];
                const n = Math.min(frames, src.length - skip);
                for (let k = 0; k < n; k++) {
                    const i = from + k;
                    if (k < seg.fade) {
                        // Raised cosine: the two gains add up to 1 at every frame.
                        const w = 0.5 - 0.5 * Math.cos(Math.PI * (k + 0.5) / seg.fade);
                        dst[i] = dst[i] * (1 - w) + src[skip + k] * w;
                    } else {
                        dst[i] = src[skip + k];
                    }
                }
            }
        }
    }
    return out;
}
