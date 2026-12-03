import { useEffect, useRef, useState } from 'react';
import type { Take } from '../../lib/audio/audioRecorder';
import { minFrames, snapToBars, zoomView, type FrameRange } from './frameRange';

interface TakeWaveformProps {
    take: Take | null;
    height: number;
    /**
     * Live: the take as it grows, redrawn every frame, no interaction. The span
     * grows in 30 s steps from one minute.
     */
    live?: boolean;
    /** Cut view: the frames on screen. */
    view?: FrameRange;
    selection?: FrameRange;
    onSelection?: (range: FrameRange) => void;
    /** A handle or a drawn selection was let go. */
    onSelectionEnd?: () => void;
    onView?: (range: FrameRange) => void;
    /** A click without a drag: play from this frame. */
    onSeek?: (frame: number) => void;
    playhead?: () => number | null;
    /** A line this many seconds after the take's start (live) or the selection's start (cut). */
    markSeconds?: number;
    /**
     * One bar, in frames. A dragged handle lands a whole number of bars (at least
     * one) from the other end, and the bar lines show inside the selection.
     */
    barFrames?: number;
    /** Ranges marked under the waveform, such as parts: lit when `on`. */
    marks?: readonly { start: number; end: number; on: boolean }[];
    /**
     * Lines across the waveform, in frames, sorted. With the handlers they can
     * be dragged, double-clicked away, or added by a double-click elsewhere.
     * Below the top strip a marker is grabbed before the selection's handles.
     */
    markers?: readonly number[];
    onMarkerMove?: (index: number, frame: number) => void;
    onMarkerAdd?: (frame: number) => void;
    onMarkerRemove?: (index: number) => void;
}

const COLORS = {
    background: '#0d0d0e',
    centre: '#2a2a2e',
    live: '#F58B44',
    inside: '#2dd4bf',
    outside: '#4b5563',
    selection: 'rgba(71, 113, 249, 0.16)',
    handle: '#4771F9',
    mark: '#ffb900',
    playhead: '#ffffff',
    ruler: '#6b7280',
    bar: 'rgba(255, 255, 255, 0.22)',
    markOn: '#2dd4bf',
    markOff: '#4b5563',
    marker: '#ff4d4d',
};

/** Pixels a handle can be grabbed from, by pointer type. */
const GRAB = { mouse: 8, touch: 18 };
/** A pointer that moves less than this is a click. */
const CLICK_SLOP = 4;
/** The strip at the top where the selection's handles are grabbed before a marker. */
const HANDLE_STRIP = 16;
const RULER_STEPS = [0.01, 0.02, 0.05, 0.1, 0.25, 0.5, 1, 2, 5, 10, 15, 30, 60];

const formatTick = (s: number, step: number) => {
    if (step < 1) return `${s.toFixed(step < 0.1 ? 2 : 1)}`;
    return s >= 60 ? `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}` : `${Math.round(s)}`;
};

export const TakeWaveform = ({
    take, height, live, view, selection, onSelection, onSelectionEnd, onView, onSeek, playhead, markSeconds, barFrames, marks,
    markers, onMarkerMove, onMarkerAdd, onMarkerRemove,
}: TakeWaveformProps) => {
    const box = useRef<HTMLDivElement>(null);
    const base = useRef<HTMLCanvasElement>(null);
    const overlay = useRef<HTMLCanvasElement>(null);
    const [width, setWidth] = useState(0);
    const drag = useRef<null | { kind: 'start' } | { kind: 'end' } | { kind: 'new'; anchor: number; x: number; moved: boolean }
        | { kind: 'marker'; index: number; x: number; moved: boolean }>(null);

    useEffect(() => {
        const el = box.current;
        if (!el) return;
        const observer = new ResizeObserver(() => setWidth(el.clientWidth));
        observer.observe(el);
        setWidth(el.clientWidth);
        return () => observer.disconnect();
    }, []);

    const rate = take?.sampleRate ?? 48000;
    // At least a minute, then 30 s steps that keep 10 s free at the right.
    const liveSpan = () => Math.max(60, Math.ceil(((take?.duration ?? 0) + 10) / 30) * 30) * rate;
    const shown = (): FrameRange => (live || !view ? { start: 0, end: liveSpan() } : view);

    const drawBase = () => {
        const canvas = base.current;
        if (!canvas || !width) return;
        const dpr = window.devicePixelRatio || 1;
        const w = Math.floor(width * dpr);
        const h = Math.floor(height * dpr);
        if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
        const g = canvas.getContext('2d');
        if (!g) return;
        const range = shown();
        const per = (range.end - range.start) / w;
        const xOf = (frame: number) => (frame - range.start) / per;

        g.fillStyle = COLORS.background;
        g.fillRect(0, 0, w, h);

        const sel = !live && selection ? { x0: xOf(selection.start), x1: xOf(selection.end) } : null;
        if (sel) {
            g.fillStyle = COLORS.selection;
            g.fillRect(sel.x0, 0, sel.x1 - sel.x0, h);
        }

        // Ruler: about one label per 80 px.
        const step = RULER_STEPS.find(s => (s * rate) / per >= 80 * dpr) ?? 120;
        g.fillStyle = COLORS.ruler;
        g.font = `${10 * dpr}px sans-serif`;
        g.textBaseline = 'top';
        for (let t = Math.ceil(range.start / rate / step) * step; t * rate < range.end; t += step) {
            const x = Math.round(xOf(t * rate));
            g.fillRect(x, 0, 1, 4 * dpr);
            g.fillText(formatTick(t, step), x + 3 * dpr, 1 * dpr);
        }

        const mid = h / 2;
        g.fillStyle = COLORS.centre;
        g.fillRect(0, Math.floor(mid), w, Math.max(1, dpr));

        if (take && take.length) {
            const { min, max } = take.peaks(range.start, range.end, w);
            const scale = mid * 0.9;
            const paint = (color: string, from: number, to: number) => {
                g.fillStyle = color;
                for (let x = Math.max(0, Math.floor(from)); x < Math.min(w, Math.ceil(to)); x++) {
                    if (min[x] === 0 && max[x] === 0) continue;
                    const top = mid - max[x] * scale;
                    g.fillRect(x, top, 1, Math.max(1, (max[x] - min[x]) * scale));
                }
            };
            if (sel) {
                paint(COLORS.outside, 0, w);
                paint(COLORS.inside, sel.x0, sel.x1);
            } else {
                paint(COLORS.live, 0, w);
            }
        }

        if (sel && selection && barFrames) {
            g.fillStyle = COLORS.bar;
            for (let f = selection.start + barFrames; f < selection.end - 1; f += barFrames) {
                g.fillRect(Math.round(xOf(f)), 0, Math.max(1, dpr), h);
            }
        }

        if (!live && marks?.length) {
            const strip = 5 * dpr;
            for (const m of marks) {
                const x0 = xOf(m.start), x1 = xOf(m.end);
                if (x1 < 0 || x0 > w) continue;
                g.fillStyle = m.on ? COLORS.markOn : COLORS.markOff;
                g.fillRect(x0, h - strip, Math.max(1, x1 - x0 - dpr), strip);
            }
        }

        if (!live && markers?.length) {
            const strip = marks?.length ? 5 * dpr : 0;
            g.fillStyle = COLORS.marker;
            for (const m of markers) {
                const x = Math.round(xOf(m));
                if (x < -6 * dpr || x > w + 6 * dpr) continue;
                g.fillRect(x, 0, Math.max(1, dpr), h - strip);
                g.beginPath();
                g.moveTo(x - 5 * dpr, h - strip);
                g.lineTo(x + 5 * dpr, h - strip);
                g.lineTo(x, h - strip - 7 * dpr);
                g.fill();
            }
        }

        if (markSeconds !== undefined) {
            const from = sel && selection ? selection.start : 0;
            const x = xOf(from + markSeconds * rate);
            if (x >= 0 && x <= w) {
                g.fillStyle = COLORS.mark;
                for (let y = 0; y < h; y += 6 * dpr) g.fillRect(Math.round(x), y, Math.max(1, dpr), 3 * dpr);
                g.textBaseline = 'bottom';
                g.fillText(`${markSeconds} s`, x + 3 * dpr, h - 2 * dpr);
            }
        }

        if (sel) {
            g.fillStyle = COLORS.handle;
            for (const x of [sel.x0, sel.x1]) {
                g.fillRect(Math.round(x) - dpr, 0, 2 * dpr, h);
                g.fillRect(Math.round(x) - 5 * dpr, 0, 10 * dpr, 10 * dpr);
            }
        }
    };

    // The live view redraws every frame: the take grows without a render.
    useEffect(() => {
        if (live) {
            let frame = 0;
            const loop = () => { drawBase(); frame = requestAnimationFrame(loop); };
            frame = requestAnimationFrame(loop);
            return () => cancelAnimationFrame(frame);
        }
        drawBase();
    });

    useEffect(() => {
        if (!playhead) return;
        let frame = 0;
        const loop = () => {
            const canvas = overlay.current;
            const g = canvas?.getContext('2d');
            if (canvas && g && width) {
                const dpr = window.devicePixelRatio || 1;
                const w = Math.floor(width * dpr);
                const h = Math.floor(height * dpr);
                if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
                g.clearRect(0, 0, w, h);
                const at = playhead();
                const range = shown();
                if (at !== null && at >= range.start && at <= range.end) {
                    g.fillStyle = COLORS.playhead;
                    g.fillRect(Math.round(((at - range.start) / (range.end - range.start)) * w), 0, Math.max(1, dpr), h);
                }
            }
            frame = requestAnimationFrame(loop);
        };
        frame = requestAnimationFrame(loop);
        return () => cancelAnimationFrame(frame);
    });

    // Zoom with Ctrl or Cmd and the wheel; scroll sideways with Shift or a trackpad.
    // Not React's onWheel: that listener is passive and can't stop the page zooming.
    useEffect(() => {
        const el = overlay.current;
        if (!el || live || !take || !view || !onView) return;
        const onWheel = (e: WheelEvent) => {
            const length = view.end - view.start;
            if (e.ctrlKey || e.metaKey) {
                e.preventDefault();
                const centre = view.start + (e.offsetX / el.clientWidth) * length;
                onView(zoomView(view, e.deltaY > 0 ? 1.25 : 0.8, take.length, minFrames(take), centre));
            } else if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
                e.preventDefault();
                const delta = ((e.shiftKey ? e.deltaY : e.deltaX) / el.clientWidth) * length;
                const start = Math.max(0, Math.min(take.length - length, view.start + delta));
                onView({ start: Math.round(start), end: Math.round(start + length) });
            }
        };
        el.addEventListener('wheel', onWheel, { passive: false });
        return () => el.removeEventListener('wheel', onWheel);
    }, [live, take, view, onView]);

    const interactive = !live && take && view && selection && onSelection;

    const frameAt = (clientX: number) => {
        const rect = overlay.current!.getBoundingClientRect();
        const x = Math.max(0, Math.min(rect.width, clientX - rect.left));
        return Math.round(view!.start + (x / rect.width) * (view!.end - view!.start));
    };

    const handleNear = (clientX: number, pointerType: string): 'start' | 'end' | null => {
        const rect = overlay.current!.getBoundingClientRect();
        const x = clientX - rect.left;
        const toX = (f: number) => ((f - view!.start) / (view!.end - view!.start)) * rect.width;
        const grab = pointerType === 'touch' ? GRAB.touch : GRAB.mouse;
        const ds = Math.abs(x - toX(selection!.start));
        const de = Math.abs(x - toX(selection!.end));
        if (ds <= grab && ds <= de) return 'start';
        if (de <= grab) return 'end';
        return null;
    };

    /** The marker under the pointer, nearest first; none in the selection handles' strip. */
    const markerNear = (clientX: number, clientY: number, pointerType: string): number | null => {
        if (!markers?.length) return null;
        const rect = overlay.current!.getBoundingClientRect();
        if (clientY - rect.top < HANDLE_STRIP) return null;
        const x = clientX - rect.left;
        const grab = pointerType === 'touch' ? GRAB.touch : GRAB.mouse;
        let best: number | null = null, bestDistance = grab;
        markers.forEach((m, i) => {
            const d = Math.abs(x - ((m - view!.start) / (view!.end - view!.start)) * rect.width);
            if (d <= bestDistance) { best = i; bestDistance = d; }
        });
        return best;
    };

    const onPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
        if (!interactive || e.button > 0) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        const marker = onMarkerMove ? markerNear(e.clientX, e.clientY, e.pointerType) : null;
        if (marker !== null) {
            drag.current = { kind: 'marker', index: marker, x: e.clientX, moved: false };
            return;
        }
        const handle = handleNear(e.clientX, e.pointerType);
        drag.current = handle === 'start' ? { kind: 'start' } : handle === 'end' ? { kind: 'end' }
            : { kind: 'new', anchor: frameAt(e.clientX), x: e.clientX, moved: false };
    };

    const onDoubleClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
        if (!interactive) return;
        const marker = markerNear(e.clientX, e.clientY, 'mouse');
        if (marker !== null) onMarkerRemove?.(marker);
        else onMarkerAdd?.(frameAt(e.clientX));
    };

    const onPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
        if (!interactive) return;
        const d = drag.current;
        if (!d) {
            const near = (onMarkerMove && markerNear(e.clientX, e.clientY, e.pointerType) !== null) || handleNear(e.clientX, e.pointerType);
            e.currentTarget.style.cursor = near ? 'ew-resize' : 'crosshair';
            return;
        }
        const at = frameAt(e.clientX);
        if (d.kind === 'marker') {
            if (!d.moved && Math.abs(e.clientX - d.x) < CLICK_SLOP) return;
            d.moved = true;
            onMarkerMove?.(d.index, at);
            return;
        }
        const least = minFrames(take);
        // With a bar length, the dragged end lands whole bars from the fixed one.
        const snap = (fixed: number, to: number) => (barFrames ? snapToBars(fixed, to, barFrames, take.length) : null);
        if (d.kind === 'start') {
            const start = snap(selection.end, Math.min(at, selection.end - 1)) ?? Math.max(0, Math.min(at, selection.end - least));
            onSelection({ start, end: selection.end });
        } else if (d.kind === 'end') {
            const end = snap(selection.start, Math.max(at, selection.start + 1)) ?? Math.min(take.length, Math.max(at, selection.start + least));
            onSelection({ start: selection.start, end });
        } else {
            if (!d.moved && Math.abs(e.clientX - d.x) < CLICK_SLOP) return;
            d.moved = true;
            const snapped = snap(d.anchor, at);
            if (snapped !== null) {
                onSelection({ start: Math.min(d.anchor, snapped), end: Math.max(d.anchor, snapped) });
                return;
            }
            const start = Math.min(d.anchor, at);
            onSelection({ start, end: Math.max(start + least, Math.max(d.anchor, at)) });
        }
    };

    const onPointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
        const d = drag.current;
        drag.current = null;
        if (!interactive || !d || d.kind === 'marker') return;
        if (d.kind === 'new' && !d.moved) onSeek?.(frameAt(e.clientX));
        else onSelectionEnd?.();
    };

    return (
        <div ref={box} className="relative w-full overflow-hidden rounded-lg border border-gray-800" style={{ height }}>
            <canvas ref={base} className="absolute inset-0 h-full w-full" />
            <canvas
                ref={overlay}
                className={`absolute inset-0 h-full w-full ${interactive ? 'touch-none' : ''}`}
                onPointerDown={onPointerDown}
                onPointerMove={onPointerMove}
                onPointerUp={onPointerUp}
                onPointerCancel={() => { drag.current = null; }}
                onDoubleClick={onDoubleClick}
                // A double-click would select the text around the window.
                onMouseDown={e => { if (e.detail > 1) e.preventDefault(); }}
            />
        </div>
    );
};

