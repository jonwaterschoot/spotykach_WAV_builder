/**
 * Parts of a file: normalizing them, and mixing a processed copy of the file into them
 * (EQ on parts). The audio round the parts is left as it was.
 */
import type { Span } from './cuts';

/**
 * The parts, in frames, in order. Spans that overlap are joined into one part, with one
 * gain; spans that only touch stay two parts. Clipped to the file.
 */
export function normalizeLayout(spans: readonly Span[], frames: number, sampleRate: number): Span[] {
    const parts: Span[] = [];
    for (const span of [...spans].sort((a, b) => a.start - b.start)) {
        const start = Math.max(0, Math.round(span.start * sampleRate));
        const end = Math.min(frames, Math.round(span.end * sampleRate));
        if (end <= start) continue;
        const last = parts.at(-1);
        if (last && start < last.end) last.end = Math.max(last.end, end);
        else parts.push({ start, end });
    }
    return parts;
}

/** A part in frames, and how much of the effect each of its frames gets, from 0 to 1. */
export interface WeightedPart extends Span {
    weight: (frame: number) => number;
}

/**
 * The parts of `normalizeLayout`, each with the weight of its fades. `fade` is in seconds:
 * the weight rises from 0 over a part's first `fade` and falls back over its last, on a
 * raised cosine, and is 1 between them. A fade longer than half the part is cut to half,
 * so two half-length fades meet in the middle and no frame gets the full weight.
 */
export function partWeights(spans: readonly Span[], frames: number, sampleRate: number, fade: number): WeightedPart[] {
    return normalizeLayout(spans, frames, sampleRate).map(({ start, end }) => {
        const ramp = Math.min(Math.round(fade * sampleRate), Math.floor((end - start) / 2));
        const weight = (i: number) => {
            const edge = Math.min(i - start, end - 1 - i);
            return edge < ramp ? 0.5 - 0.5 * Math.cos(Math.PI * (edge + 0.5) / ramp) : 1;
        };
        return { start, end, weight };
    });
}

/**
 * Scales each part of `channels` in place, so that its peak over all channels is at
 * `targetDb` (dBFS). The gain rises from 1 over a part's fade in and falls back to 1 over
 * its fade out (see `partWeights`). The fade is inside the part, so a boost never takes a
 * peak past the target. A cut does: a peak in its fade comes down less. A silent part
 * stays as it is. Returns each part's full gain, linear, in the order of `normalizeLayout`.
 */
export function normalizeParts(channels: Float32Array[], spans: readonly Span[], sampleRate: number, targetDb: number, fade: number): number[] {
    const target = 10 ** (targetDb / 20);
    return partWeights(spans, channels[0]?.length ?? 0, sampleRate, fade).map(({ start, end, weight }) => {
        let peak = 0;
        for (const data of channels) {
            for (let i = start; i < end; i++) peak = Math.max(peak, Math.abs(data[i]));
        }
        if (peak === 0) return 1;

        const gain = target / peak;
        for (let i = start; i < end; i++) {
            const g = 1 + (gain - 1) * weight(i);
            for (const data of channels) data[i] *= g;
        }
        return gain;
    });
}

/**
 * Mixes `wet`, a processed copy of the whole file, into the parts of `dry`, in place. Inside
 * a part, past its fades, `dry` becomes `wet`; in the fades the two are crossfaded by the
 * weight of `partWeights`; outside the parts `dry` is not touched. `wet` is processed from
 * the whole file, not part by part, so a filter has settled by the time a part starts and
 * doesn't ring at its edge. Channels and lengths beyond the shorter of the two are left out.
 */
export function mixParts(dry: Float32Array[], wet: readonly Float32Array[], spans: readonly Span[], sampleRate: number, fade: number): void {
    const channels = Math.min(dry.length, wet.length);
    const frames = Math.min(dry[0]?.length ?? 0, wet[0]?.length ?? 0);
    for (const { start, end, weight } of partWeights(spans, frames, sampleRate, fade)) {
        for (let i = start; i < end; i++) {
            const w = weight(i);
            for (let c = 0; c < channels; c++) {
                // Exactly the processed file where the weight is full, not a rounding of it.
                dry[c][i] = w === 1 ? wet[c][i] : dry[c][i] + (wet[c][i] - dry[c][i]) * w;
            }
        }
    }
}
