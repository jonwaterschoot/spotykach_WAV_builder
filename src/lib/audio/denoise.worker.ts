/// <reference lib="webworker" />
import { denoise, type DenoiseSettings } from './denoise.ts';

/** Denoises one file off the main thread: 42 s of stereo take about a second. */

export interface DenoiseRequest {
    id: number;
    channels: Float32Array[];
    sampleRate: number;
    settings: DenoiseSettings;
}

export type DenoiseResponse = { id: number; channels: Float32Array[] } | { id: number; error: string };

self.onmessage = (event: MessageEvent<DenoiseRequest>) => {
    const { id, channels, sampleRate, settings } = event.data;
    const scope = self as unknown as DedicatedWorkerGlobalScope;
    try {
        const out = denoise(channels, sampleRate, settings);
        const response: DenoiseResponse = { id, channels: out };
        scope.postMessage(response, out.map(c => c.buffer));
    } catch (error) {
        const response: DenoiseResponse = { id, error: error instanceof Error ? error.message : String(error) };
        scope.postMessage(response);
    }
};
