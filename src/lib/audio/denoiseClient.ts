import type { DenoiseSettings } from './denoise.ts';
import type { DenoiseRequest, DenoiseResponse } from './denoise.worker.ts';

/**
 * The page's side of the Denoise worker. One worker, started on first use; requests
 * are answered in turn. The channel data is copied, so the buffer stays usable (the
 * copy is transferred, not copied again).
 */

let worker: Worker | null = null;
let nextId = 1;
const waiting = new Map<number, { resolve: (channels: Float32Array[]) => void; reject: (e: Error) => void }>();

function start(): Worker {
    if (worker) return worker;
    worker = new Worker(new URL('./denoise.worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (event: MessageEvent<DenoiseResponse>) => {
        const msg = event.data;
        const job = waiting.get(msg.id);
        if (!job) return;
        waiting.delete(msg.id);
        if ('error' in msg) job.reject(new Error(msg.error)); else job.resolve(msg.channels);
    };
    worker.onerror = (event) => {
        for (const job of waiting.values()) job.reject(new Error(event.message || 'Denoise stopped. Try again.'));
        waiting.clear();
        worker?.terminate();
        worker = null;
    };
    return worker;
}

/** The buffer's channels with the noise turned down, one Float32Array each. */
export function denoiseBuffer(buffer: AudioBuffer, settings: DenoiseSettings): Promise<Float32Array[]> {
    const channels = Array.from({ length: buffer.numberOfChannels }, (_, c) => buffer.getChannelData(c).slice());
    const id = nextId++;
    // Plain parts: a region from the wave also carries its id and selection.
    const request: DenoiseRequest = {
        id, channels, sampleRate: buffer.sampleRate,
        settings: { ...settings, noise: settings.noise?.map(({ start, end }) => ({ start, end })) },
    };
    return new Promise((resolve, reject) => {
        waiting.set(id, { resolve, reject });
        start().postMessage(request, channels.map(c => c.buffer));
    });
}
