/**
 * Normalizing parts of a file: each part's peak goes to the same level, and the audio
 * round the parts is left as it was.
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

/**
 * Scales each part of `channels` in place, so that its peak over all channels is at
 * `targetDb` (dBFS). `fade` is in seconds: the gain rises from 1 over a part's first
 * `fade` and falls back to 1 over its last, on a raised cosine, and a fade longer than
 * half the part is cut to half. The fade is inside the part, so a boost never takes a
 * peak past the target. A cut does: a peak in its fade comes down less. A silent part
 * stays as it is. Returns each part's full gain, linear, in the order of `normalizeLayout`.
 */
export function normalizeParts(channels: Float32Array[], spans: readonly Span[], sampleRate: number, targetDb: number, fade: number): number[] {
    const target = 10 ** (targetDb / 20);
    return normalizeLayout(spans, channels[0]?.length ?? 0, sampleRate).map(({ start, end }) => {
        let peak = 0;
        for (const data of channels) {
            for (let i = start; i < end; i++) peak = Math.max(peak, Math.abs(data[i]));
        }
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
}
