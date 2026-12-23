import { cutLayout, type Span } from './cuts';
import { mixParts, normalizeParts } from './normalizeParts';
import { encodeWAV } from './wavEncoder';
import { PITCH_CROSSFADE, pitchLayout, pitchedParts, renderPitch, type PitchLayout, type PitchPart } from './pitchParts';

export class Processor {
    // No context needed for direct buffer manipulation

    async applyFades(buffer: AudioBuffer, fadeInDuration: number, fadeOutDuration: number): Promise<AudioBuffer> {
        const channels = buffer.numberOfChannels;
        const length = buffer.length;
        const sampleRate = buffer.sampleRate;

        // Clone buffer efficiently
        const newBuffer = new AudioBuffer({ length, numberOfChannels: channels, sampleRate });

        for (let c = 0; c < channels; c++) {
            const data = buffer.getChannelData(c);
            const newData = newBuffer.getChannelData(c);
            newData.set(data);

            // Apply Fade In
            const fadeInSamples = Math.floor(fadeInDuration * sampleRate);
            for (let i = 0; i < fadeInSamples && i < length; i++) {
                newData[i] *= (i / fadeInSamples); // Linear fade
            }

            // Apply Fade Out
            const fadeOutSamples = Math.floor(fadeOutDuration * sampleRate);
            const startFadeOut = length - fadeOutSamples;
            for (let i = 0; i < fadeOutSamples && (startFadeOut + i) < length; i++) {
                const idx = startFadeOut + i;
                if (idx >= 0) {
                    newData[idx] *= (1 - (i / fadeOutSamples));
                }
            }
        }

        return newBuffer;
    }

    // Crossfades the end of the buffer mixed into the start
    // Returns a slightly shorter buffer (original length - crossfadeDuration)
    async applyCrossfadeLoop(buffer: AudioBuffer, crossfadeDuration: number): Promise<AudioBuffer> {
        const sampleRate = buffer.sampleRate;
        const fadeSamples = Math.floor(crossfadeDuration * sampleRate);
        const length = buffer.length;

        if (fadeSamples >= length / 2) return buffer; // Too short to loop

        const newLength = length - fadeSamples;
        const newBuffer = new AudioBuffer({ length: newLength, numberOfChannels: buffer.numberOfChannels, sampleRate });

        for (let c = 0; c < buffer.numberOfChannels; c++) {
            const data = buffer.getChannelData(c);
            const newData = newBuffer.getChannelData(c);

            // Copy the main body (excluding the fade tail)
            newData.set(data.subarray(0, newLength));

            // Mix tail into head
            const tail = data.subarray(newLength, length);

            for (let i = 0; i < fadeSamples; i++) {
                // Linear Crossfade: Head fades IN (0 to 1), Tail fades OUT (1 to 0) ?
                // Actually for a seamless loop, we want the Transition from End -> Start to be smooth.
                // So at the very start of the file, we want it to sound like the end of the file.
                // So we mix the End (Tail) into the Start (Head).
                // Usually: Start[i] = Start[i] * (i / fadeLen) + Tail[i] * (1 - i / fadeLen)
                // At i=0: Start is 0, Tail is 1. (We hear the tail).
                // At i=fadeLen: Start is 1, Tail is 0. (We hear the start).
                // This makes the seam invisible because the Start *becomes* the continuation of the Tail.

                const gainHead = i / fadeSamples;
                const gainTail = 1 - gainHead;

                newData[i] = (newData[i] * gainHead) + (tail[i] * gainTail);
            }
        }

        return newBuffer;
    }

    // Simple trim
    async trim(buffer: AudioBuffer, start: number, end: number): Promise<AudioBuffer> {
        const sampleRate = buffer.sampleRate;
        // Nearest frame at both ends. Rounding the start down and the end up made a
        // 42.000 s region 2,016,001 frames: one more than the device takes.
        const startSample = Math.round(start * sampleRate);
        let endSample = startSample + Math.round((end - start) * sampleRate);
        // A region dragged to "42 s" lands a hair either side; within half a
        // millisecond it means the device's exact limit (DEVICE_MAX_FRAMES at 48 kHz).
        const deviceFrames = 42 * sampleRate;
        if (Math.abs(endSample - startSample - deviceFrames) <= sampleRate / 2000) endSample = startSample + deviceFrames;

        // Clamp to valid range to prevent off-by-one errors (trailing zeros)
        const safeStart = Math.max(0, Math.min(buffer.length, startSample));
        const safeEnd = Math.max(0, Math.min(buffer.length, endSample));
        const length = safeEnd - safeStart;

        if (length <= 0) return buffer;

        const newBuffer = new AudioBuffer({ length, numberOfChannels: buffer.numberOfChannels, sampleRate });

        for (let c = 0; c < buffer.numberOfChannels; c++) {
            const data = buffer.getChannelData(c).subarray(safeStart, safeEnd);
            newBuffer.getChannelData(c).set(data);
        }

        return newBuffer;
    }
    async normalize(buffer: AudioBuffer, targetDb: number = -1): Promise<AudioBuffer> {
        const offlineCtx = new OfflineAudioContext(buffer.numberOfChannels, buffer.length, buffer.sampleRate);
        const source = offlineCtx.createBufferSource();
        source.buffer = buffer;

        // Calculate peak amplitude
        let maxAmp = 0;
        for (let i = 0; i < buffer.numberOfChannels; i++) {
            const data = buffer.getChannelData(i);
            for (let j = 0; j < data.length; j++) {
                const abs = Math.abs(data[j]);
                if (abs > maxAmp) maxAmp = abs;
            }
        }

        // Calculate gain
        // targetDb = 20 * log10(targetAmp) => targetAmp = 10^(targetDb/20)
        const targetAmp = Math.pow(10, targetDb / 20);

        // If silence, do nothing
        if (maxAmp === 0) return buffer;

        const gainValue = targetAmp / maxAmp;

        // Apply gain
        const gainNode = offlineCtx.createGain();
        gainNode.gain.value = gainValue;

        source.connect(gainNode);
        gainNode.connect(offlineCtx.destination);

        source.start();
        return await offlineCtx.startRendering();
    }

    /** Each part's peak to `targetDb`, with the gain fading in and out over `fade` seconds inside it. See `normalizeParts`. */
    normalizeParts(buffer: AudioBuffer, parts: readonly Span[], targetDb: number, fade: number): AudioBuffer {
        const copy = new AudioBuffer({ length: buffer.length, numberOfChannels: buffer.numberOfChannels, sampleRate: buffer.sampleRate });
        const channels = Array.from({ length: buffer.numberOfChannels }, (_, c) => {
            copy.copyToChannel(buffer.getChannelData(c), c);
            return copy.getChannelData(c);
        });
        normalizeParts(channels, parts, buffer.sampleRate, targetDb, fade);
        return copy;
    }

    /**
     * `file` with `processed`, a processed copy of the whole of it, inside its parts, fading in
     * and out over `fade` seconds inside each end. A new buffer: neither input changes. See `mixParts`.
     */
    mixParts(file: AudioBuffer, processed: AudioBuffer, parts: readonly Span[], fade: number): AudioBuffer {
        const copy = new AudioBuffer({ length: file.length, numberOfChannels: file.numberOfChannels, sampleRate: file.sampleRate });
        const channels = Array.from({ length: file.numberOfChannels }, (_, c) => {
            copy.copyToChannel(file.getChannelData(c), c);
            return copy.getChannelData(c);
        });
        const wet = Array.from({ length: processed.numberOfChannels }, (_, c) => processed.getChannelData(c));
        mixParts(channels, wet, parts, file.sampleRate, fade);
        return copy;
    }

    // Apply gain to a specific range with smoothing at boundaries
    async applyGain(buffer: AudioBuffer, start: number, end: number, gainDb: number, smoothingMs: number = 20): Promise<AudioBuffer> {
        // Convert smoothing to samples
        const sampleRate = buffer.sampleRate;
        const smoothSamples = Math.floor((smoothingMs / 1000) * sampleRate);
        const startSample = Math.floor(start * sampleRate);
        const endSample = Math.ceil(end * sampleRate);
        const gainValue = Math.pow(10, gainDb / 20);

        const newBuffer = new AudioBuffer({
            length: buffer.length,
            numberOfChannels: buffer.numberOfChannels,
            sampleRate: buffer.sampleRate
        });

        for (let c = 0; c < buffer.numberOfChannels; c++) {
            const oldData = buffer.getChannelData(c);
            const newData = newBuffer.getChannelData(c);
            newData.set(oldData);

            // Calculate actual range
            const safeStart = Math.max(0, startSample);
            const safeEnd = Math.min(buffer.length, endSample);

            // 1. Full Gain Range
            for (let i = safeStart; i < safeEnd; i++) {
                // Determine gain multiplier for this sample
                let multiplier = gainValue;

                // Apply Ramp UP at Start
                // If we are within the first 'smoothSamples' of the selection
                if (i < safeStart + smoothSamples) {
                    const progress = (i - safeStart) / smoothSamples;
                    // Interpolate from 1.0 (original) to gainValue
                    // Linear ramp for now (could be cosine)
                    multiplier = 1.0 + (gainValue - 1.0) * progress;
                }

                // Apply Ramp DOWN at End
                // If we are within the last 'smoothSamples' of the selection
                if (i > safeEnd - smoothSamples) {
                    const progress = (safeEnd - i) / smoothSamples; // 1 at end start, 0 at very end
                    // Interpolate from 1.0 (original) to gainValue (backwards)
                    multiplier = 1.0 + (gainValue - 1.0) * progress;
                }

                newData[i] *= multiplier;
            }
        }
        return newBuffer;
    }

    // Apply complex volume envelope defined by keyframes
    async applyEnvelope(buffer: AudioBuffer, points: { time: number, value: number }[], smoothing: boolean = true): Promise<AudioBuffer> {
        const sampleRate = buffer.sampleRate;
        const length = buffer.length;
        const channels = buffer.numberOfChannels;

        const newBuffer = new AudioBuffer({ length, numberOfChannels: channels, sampleRate });

        // Sort points by time
        const sortedPoints = [...points].sort((a, b) => a.time - b.time);

        for (let c = 0; c < channels; c++) {
            const originalData = buffer.getChannelData(c);
            const newData = newBuffer.getChannelData(c);

            // If no points, copy original
            if (sortedPoints.length === 0) {
                newData.set(originalData);
                continue;
            }

            // 1. Before first point: Apply constant gain of first point 
            let currentSample = 0;
            const first = sortedPoints[0];
            const firstSample = Math.floor(first.time * sampleRate);
            const firstGain = first.value;

            for (let i = 0; i < firstSample && i < length; i++) {
                newData[i] = originalData[i] * firstGain;
            }
            currentSample = firstSample;

            // 2. Between points
            for (let p = 0; p < sortedPoints.length - 1; p++) {
                const p1 = sortedPoints[p];
                const p2 = sortedPoints[p + 1];

                const startSamp = Math.floor(p1.time * sampleRate);
                const endSamp = Math.floor(p2.time * sampleRate);

                if (endSamp <= startSamp) continue;

                const g1 = p1.value;
                const g2 = p2.value;
                const duration = endSamp - startSamp;

                for (let i = startSamp; i < endSamp && i < length; i++) {
                    const progress = (i - startSamp) / duration;
                    let gain = 0;
                    if (smoothing) {
                        // Cosine interpolation
                        const mu = (1 - Math.cos(progress * Math.PI)) / 2;
                        gain = g1 * (1 - mu) + g2 * mu;
                    } else {
                        // Linear
                        gain = g1 + (g2 - g1) * progress;
                    }
                    newData[i] = originalData[i] * gain;
                }
                currentSample = endSamp;
            }

            // 3. After last point
            const last = sortedPoints[sortedPoints.length - 1];
            const lastGain = last.value;
            for (let i = currentSample; i < length; i++) {
                newData[i] = originalData[i] * lastGain;
            }
        }

        return newBuffer;
    }

    // 3-Band EQ using BiquadFilters (Low Shelf 300Hz, Mid Peaking 1kHz, High Shelf 4kHz)
    async applyEQ(buffer: AudioBuffer, lowGain: number, midGain: number, highGain: number): Promise<AudioBuffer> {
        // Skip if all bands are at 0 (no change)
        if (lowGain === 0 && midGain === 0 && highGain === 0) return buffer;

        const offlineCtx = new OfflineAudioContext(buffer.numberOfChannels, buffer.length, buffer.sampleRate);
        const source = offlineCtx.createBufferSource();
        source.buffer = buffer;

        // Low Shelf — 300Hz
        const lowShelf = offlineCtx.createBiquadFilter();
        lowShelf.type = 'lowshelf';
        lowShelf.frequency.value = 300;
        lowShelf.gain.value = lowGain;

        // Mid Peaking — 1kHz, Q=1.0
        const midPeak = offlineCtx.createBiquadFilter();
        midPeak.type = 'peaking';
        midPeak.frequency.value = 1000;
        midPeak.Q.value = 1.0;
        midPeak.gain.value = midGain;

        // High Shelf — 4kHz
        const highShelf = offlineCtx.createBiquadFilter();
        highShelf.type = 'highshelf';
        highShelf.frequency.value = 4000;
        highShelf.gain.value = highGain;

        // Chain: source → low → mid → high → destination
        source.connect(lowShelf);
        lowShelf.connect(midPeak);
        midPeak.connect(highShelf);
        highShelf.connect(offlineCtx.destination);

        source.start();
        return await offlineCtx.startRendering();
    }

    // Flexible N-Band EQ using peaking filters (standard for graphic EQs)
    async applyAdvancedEQ(buffer: AudioBuffer, bands: { freq: number, gain: number }[]): Promise<AudioBuffer> {
        if (bands.every(b => b.gain === 0)) return buffer;

        const offlineCtx = new OfflineAudioContext(buffer.numberOfChannels, buffer.length, buffer.sampleRate);
        const source = offlineCtx.createBufferSource();
        source.buffer = buffer;

        let lastNode: AudioNode = source;

        for (const band of bands) {
            if (band.gain === 0) continue;
            const filter = offlineCtx.createBiquadFilter();
            filter.type = 'peaking';
            filter.frequency.value = band.freq;
            filter.Q.value = 1.41; // Typical Q for 1-octave bands
            filter.gain.value = band.gain;
            lastNode.connect(filter);
            lastNode = filter;
        }

        lastNode.connect(offlineCtx.destination);
        source.start();
        return await offlineCtx.startRendering();
    }

    // Limiter using DynamicsCompressorNode with makeup gain
    async applyLimiter(buffer: AudioBuffer, ceiling: number = -0.3, threshold: number = -6): Promise<AudioBuffer> {
        const offlineCtx = new OfflineAudioContext(buffer.numberOfChannels, buffer.length, buffer.sampleRate);
        const source = offlineCtx.createBufferSource();
        source.buffer = buffer;

        // Compressor configured as limiter (high ratio, fast attack)
        const compressor = offlineCtx.createDynamicsCompressor();
        compressor.threshold.value = threshold;
        compressor.knee.value = 0;        // Hard knee for limiting
        compressor.ratio.value = 20;      // Aggressive ratio
        compressor.attack.value = 0.003;  // 3ms attack
        compressor.release.value = 0.05;  // 50ms release

        // Makeup gain to reach ceiling
        const makeupGain = offlineCtx.createGain();
        const makeupDb = ceiling - threshold;
        makeupGain.gain.value = Math.pow(10, makeupDb / 20);

        // Chain: source → compressor → makeup → destination
        source.connect(compressor);
        compressor.connect(makeupGain);
        makeupGain.connect(offlineCtx.destination);

        source.start();
        return await offlineCtx.startRendering();
    }

    // Hard Limiter / Clipper (cuts off everything above threshold without makeup gain)
    async applyHardLimiter(buffer: AudioBuffer, thresholdDb: number): Promise<AudioBuffer> {
        const sampleRate = buffer.sampleRate;
        const length = buffer.length;
        const channels = buffer.numberOfChannels;
        const thresholdAmp = Math.pow(10, thresholdDb / 20);

        const newBuffer = new AudioBuffer({ length, numberOfChannels: channels, sampleRate });

        for (let c = 0; c < channels; c++) {
            const oldData = buffer.getChannelData(c);
            const newData = newBuffer.getChannelData(c);

            for (let i = 0; i < length; i++) {
                const sample = oldData[i];
                if (sample > thresholdAmp) {
                    newData[i] = thresholdAmp;
                } else if (sample < -thresholdAmp) {
                    newData[i] = -thresholdAmp;
                } else {
                    newData[i] = sample;
                }
            }
        }

        return newBuffer;
    }

    // Cut regions from buffer and merge remaining pieces with crossfade
    async cutAndMerge(
        buffer: AudioBuffer,
        regionsToRemove: { start: number; end: number }[],
        crossfade: number = 0.01 // seconds
    ): Promise<AudioBuffer> {
        if (regionsToRemove.length === 0) return buffer;

        const sr = buffer.sampleRate;
        const channels = buffer.numberOfChannels;

        // Sort regions by start time and validate no overlaps
        const sorted = [...regionsToRemove].sort((a, b) => a.start - b.start);
        for (let i = 1; i < sorted.length; i++) {
            if (sorted[i].start < sorted[i - 1].end) {
                throw new Error('Cut regions must not overlap');
            }
        }

        const { keeps, fade, frames } = cutLayout(regionsToRemove, buffer.length, sr, crossfade);
        if (keeps.length === 0) {
            throw new Error('Cannot remove all audio');
        }

        // Create output buffer
        const ctx = new OfflineAudioContext(channels, frames, sr);
        const outBuffer = ctx.createBuffer(channels, frames, sr);

        // Copy the parts; under a crossfade the two sides add up.
        for (let ch = 0; ch < channels; ch++) {
            const inputData = buffer.getChannelData(ch);
            const outputData = outBuffer.getChannelData(ch);
            keeps.forEach((keep, si) => {
                const length = keep.end - keep.start;
                for (let i = 0; i < length; i++) {
                    let sample = inputData[keep.start + i];
                    if (si < keeps.length - 1 && i >= length - fade) sample *= 1 - (i - (length - fade)) / fade;
                    if (si > 0 && i < fade) sample *= i / fade;
                    outputData[keep.at + i] += sample;
                }
            });
        }

        return outBuffer;
    }

    async resample(buffer: AudioBuffer, targetSampleRate: number): Promise<AudioBuffer> {
        if (buffer.sampleRate === targetSampleRate) {
            return buffer;
        }

        const offlineCtx = new OfflineAudioContext(buffer.numberOfChannels, Math.ceil(buffer.duration * targetSampleRate), targetSampleRate);
        const source = offlineCtx.createBufferSource();
        source.buffer = buffer;
        source.connect(offlineCtx.destination);
        source.start(0);

        return await offlineCtx.startRendering();
    }

    freqToNote(freq: number): string {
        if (freq <= 0) return "";
        const notes = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
        const halfStepsFromA4 = Math.round(12 * Math.log2(freq / 440));
        const midiNumber = halfStepsFromA4 + 69;
        const noteIndex = midiNumber % 12;
        const octave = Math.floor(midiNumber / 12) - 1;
        return notes[noteIndex] + octave;
    }

    // Pitch Detection using Autocorrelation (simplified)
    async detectPitch(buffer: AudioBuffer, startSec: number, endSec: number): Promise<{ frequency: number; confidence: number }> {
        const sr = buffer.sampleRate;
        const start = Math.floor(startSec * sr);
        const end = Math.ceil(endSec * sr);
        const data = buffer.getChannelData(0).subarray(start, end);

        if (data.length < 1024) return { frequency: 0, confidence: 0 };

        // Auto-correlation
        const size = Math.min(data.length, 2048);
        const rms = Math.sqrt(data.reduce((acc, val) => acc + val * val, 0) / data.length);
        if (rms < 0.01) return { frequency: 0, confidence: 0 }; // Too quiet

        let bestOffset = -1;
        let bestCorrelation = 0;

        for (let offset = Math.floor(sr / 1000); offset < Math.floor(sr / 50); offset++) {
            let correlation = 0;
            for (let i = 0; i < size - offset; i++) {
                correlation += Math.abs(data[i] - data[i + offset]);
            }
            correlation = 1 - (correlation / (size - offset));
            if (correlation > bestCorrelation) {
                bestCorrelation = correlation;
                bestOffset = offset;
            }
        }

        if (bestOffset === -1) return { frequency: 0, confidence: 0 };
        return { frequency: sr / bestOffset, confidence: bestCorrelation };
    }

    /**
     * Shifts each part's pitch as on tape: up is shorter, down is longer. The layout says
     * where every source frame went, for the slice points (`pitchSlicePoints`).
     * `previewRegions`: the shifted parts where they are in the result.
     */
    async applyMultiPitchShift(
        buffer: AudioBuffer,
        regions: readonly PitchPart[],
        crossfade: number = PITCH_CROSSFADE
    ): Promise<{ buffer: AudioBuffer; layout: PitchLayout; previewRegions: ReturnType<typeof pitchedParts> }> {
        const layout = pitchLayout(regions, buffer.length, buffer.sampleRate, crossfade);
        if (layout.segments.every(s => s.ratio === 1)) return { buffer, layout, previewRegions: [] };
        const channels = renderPitch(Array.from({ length: buffer.numberOfChannels }, (_, c) => buffer.getChannelData(c)), layout);
        const out = new AudioBuffer({ numberOfChannels: buffer.numberOfChannels, length: Math.max(1, layout.frames), sampleRate: buffer.sampleRate });
        channels.forEach((data, c) => out.getChannelData(c).set(data));
        return { buffer: out, layout, previewRegions: pitchedParts(layout, buffer.sampleRate) };
    }

    // Robust export method: Enforces 48kHz and encodes
    async toWav(buffer: AudioBuffer, metadata?: any): Promise<Blob> {
        let processed = buffer;
        if (processed.sampleRate !== 48000) {
            processed = await this.resample(processed, 48000);
        }
        return encodeWAV(processed, metadata);
    }

    async splitToChannels(buffer: AudioBuffer): Promise<{ left: AudioBuffer, right: AudioBuffer | null }> {
        const sr = buffer.sampleRate;
        const leftData = buffer.getChannelData(0);
        const leftBuffer = new AudioBuffer({ length: buffer.length, numberOfChannels: 1, sampleRate: sr });
        leftBuffer.copyToChannel(leftData, 0);

        let rightBuffer: AudioBuffer | null = null;
        if (buffer.numberOfChannels > 1) {
            const rightData = buffer.getChannelData(1);
            rightBuffer = new AudioBuffer({ length: buffer.length, numberOfChannels: 1, sampleRate: sr });
            rightBuffer.copyToChannel(rightData, 0);
        }

        return { left: leftBuffer, right: rightBuffer };
    }
}

export const audioProcessor = new Processor();
