import type React from 'react';
import { useEffect, useRef, useState, useCallback, useMemo, useSyncExternalStore } from 'react';
import WaveSurfer from 'wavesurfer.js';
import RegionsPlugin from 'wavesurfer.js/dist/plugins/regions.esm.js';
import { Play, Pause, RotateCcw, Undo2, Redo2, Check, ZoomIn, ZoomOut, ArrowLeftRight, Scissors, Save, Repeat, BarChart2, Eye, Flag, Lock, Unlock, Magnet, Download, Copy, Trash2, X, XCircle, Activity, PlusCircle, Sliders, RefreshCw, Maximize2, Minimize2, Music, ChevronUp, ChevronDown, ChevronLeft, ChevronRight, Keyboard, Dices, Mic, Sparkles, VolumeX, History as HistoryIcon } from 'lucide-react';
import { Rnd } from 'react-rnd';
import { audioProcessor } from '../lib/audio/audioProcessor';
import { encodeWAV } from '../lib/audio/wavEncoder';
import { addCuts, cutLayout, cutSlicePoints, type Span } from '../lib/audio/cuts';
import { noiseFloor, quietParts, soundStarts, QUIET_AFTER, QUIET_BEFORE, QUIET_LEVEL, QUIET_SHORTEST } from '../lib/audio/quiet';
import { pitchName, pitchSlicePoints } from '../lib/audio/pitchParts';
import { mixParts } from '../lib/audio/normalizeParts';
import { DENOISE_AMOUNT, DENOISE_THRESHOLD, markedSeconds, MIN_NOISE_SECONDS, removedPart, type DenoiseMode, type DenoiseSettings } from '../lib/audio/denoise';
import { denoiseBuffer } from '../lib/audio/denoiseClient';
import { arrived, newHistory, newTrail, stepsBack, stepsForward, type Step } from '../utils/history';
import { changedEdit, describeEdit, editsInFile, EDIT_TOOL, isEditStep, NONE, type ToolEditKey, type ToolEdits } from '../utils/toolEdits';
import { useUndoable } from '../utils/useUndoable';
import { useGesture, useUndoKeys } from '../utils/useUndoKeys';
import { LoopPlayer } from '../lib/audio/loopPlayer';
import { ABPlayer } from '../lib/audio/abPlayer';
import { barSeconds, beatSeconds, bpmFromLength, bpmFromName, estimateTempo, fitTempoToLength, gridMarkers, LOOP_BPM_MAX, LOOP_BPM_MIN, loopWithPreRoll, SYNC_FADES, tidyBpm } from '../lib/audio/loopTempo';
import { detectHits } from '../mangler/hits';
import { v4 as uuidv4 } from 'uuid';
import { useAudioPlayer } from '../contexts/AudioPlayerContext';
import { TapeIcon } from './TapeIcon';
import { ConfirmModal } from './ConfirmModal';
import { UndoList } from './UndoList';
import { AutomationOverlay } from './AutomationOverlay';
import type { AutomationPoint } from './AutomationOverlay';
import { PlayheadRuler } from './PlayheadRuler';
import CutterOverlay, { type CutRegion } from './CutterOverlay';
import SlicerOverlay, { type CueView } from './SlicerOverlay';
import PitchOverlay from './PitchOverlay';
import type { PitchRegion } from './PitchOverlay';
import { DbScale } from './DbScale';
import { readWavMetadata } from '../utils/importUtils';
import { LimiterOverlay } from './LimiterOverlay';
import { KeyboardSlicerModal } from './KeyboardSlicerModal';
import { CUE_LEVELS, transientCues, type CueLevel } from '../mangler/recue';
import { EditorManglePanel } from '../mangler/ui/EditorManglePanel';
import { EditorToolPicker } from './EditorToolPicker';
import { ScrubNumber } from './ScrubNumber';
import { isCoarsePointer, useTwoFingerGesture } from '../utils/touchGestures';

// Fade Overlay Component
interface FadeOverlayProps {
    width: number;
    height: number;
    fadeIn: number;
    fadeOut: number;
    duration: number;
    region: { start: number, end: number };
    onFadeChange?: (type: 'in' | 'out', duration: number) => void;
    active?: boolean;
    onRegionChange?: (start: number, end: number) => void;
}

const FadeOverlay = ({ width, height, fadeIn, fadeOut, duration, region, active = true, onFadeChange, onRegionChange }: FadeOverlayProps) => {
    // Hooks first: `duration` is 0 until the audio loads, so guarding above these
    // would change the hook count on the render where it arrives, and throw.
    const [dragging, setDragging] = useState<'in' | 'out' | 'move' | 'resize-start' | 'resize-end' | null>(null);
    const [dragStart, setDragStart] = useState<{ x: number, regionStart: number, regionEnd: number } | null>(null);
    // Ref for the SVG to calculate drag positions
    const svgRef = useRef<SVGSVGElement>(null);

    if (duration <= 0) return null;

    const pxPerSec = width / duration;

    const regionStartPx = region.start * pxPerSec;
    const regionEndPx = region.end * pxPerSec;
    const regionWidthPx = regionEndPx - regionStartPx;
    const regionDuration = region.end - region.start;

    // A fingertip needs room: wider grips, a taller bar, bigger fade corners.
    const coarse = isCoarsePointer();
    const grip = coarse ? 28 : 10;
    const bar = coarse ? 40 : 24;
    const corner = coarse ? 36 : 24;

    const fadeInEndPx = regionStartPx + (fadeIn * pxPerSec);
    const fadeOutStartPx = regionEndPx - (fadeOut * pxPerSec);

    // 42s Limit Calculation
    const limitDuration = 42;
    const limitStartPx = regionStartPx + (limitDuration * pxPerSec);
    const isOverLimit = regionDuration > limitDuration;

    const handlePointerDown = (type: 'in' | 'out' | 'move' | 'resize-start' | 'resize-end', e: React.PointerEvent) => {
        if (!active) return;
        e.preventDefault();
        e.stopPropagation();
        setDragging(type);
        setDragStart({ x: e.clientX, regionStart: region.start, regionEnd: region.end });
        (e.target as Element).setPointerCapture(e.pointerId);
    };

    const handlePointerMove = (e: React.PointerEvent) => {
        if (!dragging || !svgRef.current || !dragStart) return;
        e.preventDefault();

        const rect = svgRef.current.getBoundingClientRect();

        if (dragging === 'move') {
            if (!onRegionChange) return;
            const dxPx = e.clientX - dragStart.x;
            const dxSec = dxPx / pxPerSec;

            let newStart = dragStart.regionStart + dxSec;
            let newEnd = dragStart.regionEnd + dxSec;

            // Clamp to Duration
            if (newStart < 0) {
                newStart = 0;
                newEnd = 0 + (dragStart.regionEnd - dragStart.regionStart);
            }
            if (newEnd > duration) {
                newEnd = duration;
                newStart = duration - (dragStart.regionEnd - dragStart.regionStart);
            }

            onRegionChange(newStart, newEnd);
        } else if (dragging === 'resize-start') {
            if (!onRegionChange) return;
            const dxPx = e.clientX - dragStart.x;
            const dxSec = dxPx / pxPerSec;

            let newStart = dragStart.regionStart + dxSec;
            // Clamp
            if (newStart < 0) newStart = 0;
            if (newStart >= dragStart.regionEnd - 0.1) newStart = dragStart.regionEnd - 0.1; // Min duration

            onRegionChange(newStart, dragStart.regionEnd);

        } else if (dragging === 'resize-end') {
            if (!onRegionChange) return;
            const dxPx = e.clientX - dragStart.x;
            const dxSec = dxPx / pxPerSec;

            let newEnd = dragStart.regionEnd + dxSec;
            // Clamp
            if (newEnd > duration) newEnd = duration;
            if (newEnd <= dragStart.regionStart + 0.1) newEnd = dragStart.regionStart + 0.1; // Min duration

            onRegionChange(dragStart.regionStart, newEnd);

        } else {
            if (!onFadeChange) return;
            const relativeX = e.clientX - rect.left;
            const timeAtCursor = (relativeX / rect.width) * duration;

            if (dragging === 'in') {
                let newFadeIn = timeAtCursor - region.start;
                if (newFadeIn < 0) newFadeIn = 0;
                if (newFadeIn > (region.end - region.start)) newFadeIn = (region.end - region.start);
                onFadeChange('in', newFadeIn);
            } else {
                let newFadeOut = region.end - timeAtCursor;
                if (newFadeOut < 0) newFadeOut = 0;
                if (newFadeOut > (region.end - region.start)) newFadeOut = (region.end - region.start);
                onFadeChange('out', newFadeOut);
            }
        }
    };

    const handlePointerUp = (e: React.PointerEvent) => {
        setDragging(null);
        setDragStart(null);
        (e.target as Element).releasePointerCapture(e.pointerId);
    };

    return (
        <svg
            ref={svgRef}
            className="absolute top-0 left-0 fade-overlay fade-overlay-svg-container"
            style={{
                width: '100%',
                height: '100%',
                pointerEvents: 'none', // Base is none, but children can have auto
                zIndex: 999,
                position: 'absolute',
                top: 0,
                left: 0
            }}
            viewBox={`0 0 ${width} ${height}`}
            preserveAspectRatio="none"
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerLeave={handlePointerUp} // Safety
        >
            <defs>
                <style>
                    {`
                        .fade-overlay { mix-blend-mode: normal; }
                        .fade-handle { pointer-events: auto; cursor: col-resize; }
                        .fade-handle:hover line { stroke: white; }
                        .fade-handle:hover polygon { fill: white; }

                        /* Bottom Move Bar */
                        .move-bar { pointer-events: auto; cursor: grab; fill: rgba(0,0,0,0.4); stroke: rgba(255,255,255,0.2); transition: fill 0.2s; }
                        .move-bar:hover { fill: rgba(255,255,255,0.1); stroke: rgba(255,255,255,0.5); }
                        .move-bar:active { cursor: grabbing; fill: rgba(255,255,255,0.2); }
                        
                        .resize-handle { pointer-events: auto; cursor: col-resize; transition: opacity 0.2s; }
                        .resize-handle:hover rect { opacity: 1; }
                        .resize-handle:active rect { fill: #ffb900; }

                        /* Corner Fade Creator Handles */
                        .corner-handle { pointer-events: auto; cursor: col-resize; fill: rgba(255,255,255,0.5); transition: fill 0.2s; }
                        .corner-handle:hover { fill: rgba(255,255,255,1); }
                        
                        rect.handle-hit-area { fill: transparent; pointer-events: auto; cursor: col-resize; }
                        rect.handle-hit-area:hover + polygon { fill: white; }
                        
                        /* Danger Zone Pattern */
                        .danger-pattern { fill: url(#dangerStripe); opacity: 0.3; pointer-events: none; }
                    `}
                </style>
                <pattern id="dangerStripe" width="10" height="10" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
                    <line x1="0" y1="0" x2="0" y2="10" stroke="#f00f13" strokeWidth="2" />
                </pattern>
            </defs>

            {/* Danger Zone Overlay (Over 42s) */}
            {isOverLimit && (
                <rect
                    x={limitStartPx}
                    y={0}
                    width={regionEndPx - limitStartPx}
                    height={height}
                    fill="rgba(240, 15, 19, 0.1)"
                    className="danger-zone"
                />
            )}
            {isOverLimit && (
                <rect
                    x={limitStartPx}
                    y={0}
                    width={regionEndPx - limitStartPx}
                    height={height}
                    fill="url(#dangerStripe)"
                    opacity={0.2}
                    style={{ pointerEvents: 'none' }}
                />
            )}


            {/* Bottom Drag Bar for Moving Entire Region */}
            <g className="move-group">
                {/* Center Move Bar */}
                <rect
                    x={regionStartPx + grip}
                    y={height - bar}
                    width={Math.max(0, regionWidthPx - 2 * grip)}
                    height={bar}
                    className="move-bar"
                    onPointerDown={(e) => handlePointerDown('move', e)}
                />

                {/* Left Resize Handle */}
                <g className="resize-handle" onPointerDown={(e) => handlePointerDown('resize-start', e)}>
                    {/* On a touch screen the edge itself shows, so the grip reads as the trim's start */}
                    {coarse && <line x1={regionStartPx + 1} y1={0} x2={regionStartPx + 1} y2={height - bar} stroke="#fff" strokeWidth="2" opacity={0.6} pointerEvents="none" />}
                    <rect
                        x={regionStartPx}
                        y={height - bar}
                        width={grip}
                        height={bar}
                        fill="#fff"
                        opacity={0.8}
                        rx="2"
                    />
                    {/* Grip Lines */}
                    <line x1={regionStartPx + grip * 0.3} y1={height - bar + 4} x2={regionStartPx + grip * 0.3} y2={height - 4} stroke="black" strokeWidth="1" opacity={0.5} />
                    <line x1={regionStartPx + grip * 0.6} y1={height - bar + 4} x2={regionStartPx + grip * 0.6} y2={height - 4} stroke="black" strokeWidth="1" opacity={0.5} />
                </g>

                {/* Right Resize Handle */}
                <g className="resize-handle" onPointerDown={(e) => handlePointerDown('resize-end', e)}>
                    {coarse && <line x1={regionEndPx - 1} y1={0} x2={regionEndPx - 1} y2={height - bar} stroke="#fff" strokeWidth="2" opacity={0.6} pointerEvents="none" />}
                    <rect
                        x={regionEndPx - grip}
                        y={height - bar}
                        width={grip}
                        height={bar}
                        fill="#fff"
                        opacity={0.8}
                        rx="2"
                    />
                    {/* Grip Lines */}
                    <line x1={regionEndPx - grip * 0.7} y1={height - bar + 4} x2={regionEndPx - grip * 0.7} y2={height - 4} stroke="black" strokeWidth="1" opacity={0.5} />
                    <line x1={regionEndPx - grip * 0.4} y1={height - bar + 4} x2={regionEndPx - grip * 0.4} y2={height - 4} stroke="black" strokeWidth="1" opacity={0.5} />
                </g>

                {/* Duration Text */}
                <text
                    x={regionStartPx + regionWidthPx / 2}
                    y={height - 8}
                    textAnchor="middle"
                    fill={isOverLimit ? "#f00f13" : "white"}
                    fontSize="10"
                    fontWeight="bold"
                    pointerEvents="none"
                    style={{ textShadow: '0 1px 2px black' }}
                >
                    {regionDuration.toFixed(2)}s {isOverLimit ? '(!)' : ''}
                </text>
            </g>

            {/* Fade In S-Curve */}
            {fadeIn > 0 && (
                <>
                    <path
                        d={`M ${regionStartPx},${height} C ${regionStartPx + (fadeInEndPx - regionStartPx) / 2},${height} ${fadeInEndPx - (fadeInEndPx - regionStartPx) / 2},0 ${fadeInEndPx},0 L ${regionStartPx},0 Z`}
                        fill="rgba(255, 185, 0, 0.3)"
                    />
                    <path
                        d={`M ${regionStartPx},${height} C ${regionStartPx + (fadeInEndPx - regionStartPx) / 2},${height} ${fadeInEndPx - (fadeInEndPx - regionStartPx) / 2},0 ${fadeInEndPx},0`}
                        fill="none" stroke="rgba(255, 255, 255, 0.9)" strokeWidth="2"
                    />
                    {/* Active Fade In Handle (Dotted Line) */}
                    <g className="fade-handle" onPointerDown={(e) => handlePointerDown('in', e)}>
                        <line x1={fadeInEndPx} y1={0} x2={fadeInEndPx} y2={height} stroke="rgba(255,255,255,0.5)" strokeWidth="1" strokeDasharray="4 4" />
                        <polygon
                            points={`${fadeInEndPx},0 ${fadeInEndPx - 12},0 ${fadeInEndPx},16`}
                            fill="rgba(255,255,255,0.8)"
                        />
                        {/* Invisible Hit Area Wider */}
                        <rect x={fadeInEndPx - 16} y={0} width={32} height={height} className="handle-hit-area" />
                    </g>
                </>
            )}

            {/* Corner Fade Creator (Start) - Always visible at curve start (top), allows pulling out a fade */}
            <g className="corner-handle" onPointerDown={(e) => handlePointerDown('in', e)}>
                <polygon points={`${regionStartPx},0 ${regionStartPx + corner},0 ${regionStartPx},${corner}`} />
                <rect x={regionStartPx} y={0} width={corner} height={corner} fill="transparent" style={{ pointerEvents: 'auto', cursor: 'ew-resize' }} />
            </g>


            {/* Fade Out S-Curve & Gradient */}
            {fadeOut > 0 && (
                <>
                    <path
                        d={`M ${fadeOutStartPx},0 C ${fadeOutStartPx + (regionEndPx - fadeOutStartPx) / 2},0 ${regionEndPx - (regionEndPx - fadeOutStartPx) / 2},${height} ${regionEndPx},${height} L ${regionEndPx},0 Z`}
                        fill="rgba(255, 185, 0, 0.2)"
                    />
                    <path
                        d={`M ${fadeOutStartPx},0 C ${fadeOutStartPx + (regionEndPx - fadeOutStartPx) / 2},0 ${regionEndPx - (regionEndPx - fadeOutStartPx) / 2},${height} ${regionEndPx},${height}`}
                        fill="none"
                        stroke="rgba(255, 255, 255, 0.8)"
                        strokeWidth="2"
                    />
                    {/* Active Fade Out Handle */}
                    <g className="fade-handle" onPointerDown={(e) => handlePointerDown('out', e)}>
                        {/* Dotted Line */}
                        <line
                            x1={fadeOutStartPx} y1={0}
                            x2={fadeOutStartPx} y2={height}
                            stroke="rgba(255,255,255,0.5)"
                            strokeWidth="1"
                            strokeDasharray="4 4"
                        />
                        {/* Triangle Handle at Top (Flipped) */}
                        <polygon
                            points={`${fadeOutStartPx},0 ${fadeOutStartPx + 12},0 ${fadeOutStartPx},16`}
                            fill="rgba(255,255,255,0.8)"
                        />
                        {/* Invisible Hit Area Wider */}
                        <rect x={fadeOutStartPx - 16} y={0} width={32} height={height} fill="transparent" />
                    </g>
                </>
            )}

            {/* Corner Fade Creator (End) - Top Right Corner */}
            <g className="corner-handle" onPointerDown={(e) => handlePointerDown('out', e)}>
                <polygon points={`${regionEndPx},0 ${regionEndPx - corner},0 ${regionEndPx},${corner}`} />
                <rect x={regionEndPx - corner} y={0} width={corner} height={corner} fill="transparent" style={{ pointerEvents: 'auto', cursor: 'ew-resize' }} />
            </g>

        </svg>
    );
};

// Loop Crossfade Overlay Component
interface LoopOverlayProps {
    width: number;
    height: number;
    duration: number;
    region: { start: number, end: number };
    crossfade: number;
    onCrossfadeChange: (val: number) => void;
    active?: boolean;
    isPreview?: boolean;
}

/*
 * Beat and bar lines over `[from, to)`: what the loop will hold at `bpm`. Bars are
 * numbered; beats are drawn only when they are far enough apart to read. The line
 * at `to` is the loop's end, where it wraps back to `from`.
 */
const BeatGrid = ({ from, to, bpm, pxPerSec, height }: { from: number, to: number, bpm: number, pxPerSec: number, height: number }) => {
    const beat = 60 / bpm;
    const showBeats = beat * pxPerSec >= 8;
    const lines: React.ReactNode[] = [];
    for (let k = 0; from + k * beat < to - 1e-6 && k < 4096; k++) {
        const x = (from + k * beat) * pxPerSec;
        const isBar = k % 4 === 0;
        if (!isBar && !showBeats) continue;
        lines.push(
            <g key={k}>
                <line x1={x} y1={0} x2={x} y2={height} stroke={isBar ? 'rgba(255,255,255,0.45)' : 'rgba(255,255,255,0.15)'} strokeWidth={isBar ? 1.5 : 1} />
                {isBar && <text x={x + 3} y={height - 6} fill="rgba(255,255,255,0.6)" fontSize="9" fontWeight="bold">{k / 4 + 1}</text>}
            </g>
        );
    }
    const endX = to * pxPerSec;
    return (
        <g style={{ pointerEvents: 'none' }}>
            {lines}
            <line x1={endX} y1={0} x2={endX} y2={height} stroke="#22c55e" strokeWidth="2" strokeDasharray="3 3" />
            <text x={endX - 4} y={height - 6} fill="#22c55e" fontSize="9" fontWeight="bold" textAnchor="end">LOOP END</text>
        </g>
    );
};

/*
 * BPM Sync on the wave: the beat grid over the loop, and the fade into the
 * downbeat — its zone at the loop's end and, before the start, the audio it
 * blends in. In preview the wave is the rendered loop itself, from 0.
 */
const SyncLoopOverlay = ({ width, height, duration, region, bpm, fade, isPreview }: {
    width: number, height: number, duration: number, region: { start: number, end: number },
    bpm: number | null, fade: number, isPreview: boolean,
}) => {
    if (duration <= 0) return null;
    const pps = width / duration;
    const from = isPreview ? 0 : region.start;
    const to = isPreview ? duration : region.end;
    const fadePx = fade * pps;
    return (
        <svg className="absolute top-0 left-0 pointer-events-none" style={{ width: '100%', height: '100%', zIndex: 999 }}
            viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none">
            <defs>
                <linearGradient id="syncFadeGradient" x1="0%" y1="0%" x2="100%" y2="0%">
                    <stop offset="0%" stopColor="#00A3FF" stopOpacity="0" />
                    <stop offset="100%" stopColor="#00A3FF" stopOpacity="0.35" />
                </linearGradient>
            </defs>
            {fade > 0 && (
                <>
                    <rect x={to * pps - fadePx} y={0} width={fadePx} height={height} fill="url(#syncFadeGradient)" />
                    <text x={to * pps - fadePx - 4} y={14} fill="#00A3FF" fontSize="9" fontWeight="bold" textAnchor="end">FADE INTO 1</text>
                    {!isPreview && (
                        <rect x={from * pps - fadePx} y={1} width={fadePx} height={height - 2} fill="rgba(0,163,255,0.08)"
                            stroke="#00A3FF" strokeWidth="1" strokeDasharray="3 3" />
                    )}
                </>
            )}
            {bpm
                ? <BeatGrid from={from} to={to} bpm={bpm} pxPerSec={pps} height={height} />
                : <line x1={to * pps} y1={0} x2={to * pps} y2={height} stroke="#22c55e" strokeWidth="2" strokeDasharray="3 3" />}
        </svg>
    );
};

const LoopOverlay = ({ width, height, duration, region, crossfade, onCrossfadeChange, active = true, isPreview = false }: LoopOverlayProps) => {
    // Hooks first: both the guard below and the isPreview branch return early, and
    // `duration`, `active` and `isPreview` all change while this stays mounted.
    const [dragging, setDragging] = useState<boolean>(false);
    const [dragStart, setDragStart] = useState<{ x: number, initialXf: number } | null>(null);
    const svgRef = useRef<SVGSVGElement>(null);

    if (duration <= 0 || !active) return null;

    const pxPerSec = width / duration;
    
    // In Preview Mode, we just show a highlight at the beginning where the crossfade happened
    if (isPreview) {
        const xfPx = crossfade * pxPerSec;
        return (
            <svg
                className="absolute top-0 left-0 pointer-events-none"
                style={{ width: '100%', height: '100%', zIndex: 999 }}
                viewBox={`0 0 ${width} ${height}`}
                preserveAspectRatio="none"
            >
                {/* Crossfade Region Highlight */}
                <rect x={0} y={0} width={xfPx} height={height} fill="rgba(0, 163, 255, 0.2)" />
                <line x1={xfPx} y1={0} x2={xfPx} y2={height} stroke="#00A3FF" strokeWidth="1" strokeDasharray="4 2" />
                <text x={xfPx + 5} y={15} fill="#00A3FF" fontSize="9" fontWeight="bold" className="uppercase tracking-tighter">Loop Seam</text>
                <text x={xfPx + 5} y={25} fill="#00A3FF" fontSize="8" className="opacity-60 uppercase tracking-tighter">Transition Join</text>

                {/* End Point Indicator */}
                <line x1={width - 1} y1={0} x2={width - 1} y2={height} stroke="#00A3FF" strokeWidth="2" strokeDasharray="2 2" />
                <rect x={width - 40} y={height - 25} width={40} height={15} rx={2} fill="rgba(0, 163, 255, 0.8)" />
                <text x={width - 36} y={height - 14} fill="white" fontSize="9" fontWeight="bold" className="uppercase tracking-tighter">End 🔁</text>
            </svg>
        );
    }

    const regionStartPx = region.start * pxPerSec;
    const regionEndPx = region.end * pxPerSec;
    const xfPx = crossfade * pxPerSec;
    /** The handles' grab width: a fingertip's on a touch screen. */
    const hit = isCoarsePointer() ? 40 : 20;

    const handlePointerDown = (e: React.PointerEvent) => {
        if (!active) return;
        e.preventDefault();
        e.stopPropagation();
        setDragging(true);
        setDragStart({ x: e.clientX, initialXf: crossfade });
        (e.target as Element).setPointerCapture(e.pointerId);
    };

    const handlePointerMove = (e: React.PointerEvent) => {
        if (!dragging || !dragStart || !svgRef.current) return;
        e.preventDefault();

        // Simpler: just calculate the new xf based on current cursor position relative to region boundaries.
        const rect = svgRef.current.getBoundingClientRect();
        const cursorX = e.clientX - rect.left;
        const cursorTime = (cursorX / width) * duration;

        let newXf = crossfade;
        const distFromStart = Math.abs(cursorTime - region.start);
        const distFromEnd = Math.abs(cursorTime - region.end);

        if (distFromStart < distFromEnd) {
            newXf = cursorTime - region.start;
        } else {
            newXf = region.end - cursorTime;
        }

        // Clamp
        const maxCf = Math.min(10, (region.end - region.start) / 2);
        newXf = Math.max(0, Math.min(maxCf, newXf));
        
        onCrossfadeChange(Math.round(newXf * 100) / 100);
    };

    const handlePointerUp = (e: React.PointerEvent) => {
        setDragging(false);
        setDragStart(null);
        (e.target as Element).releasePointerCapture(e.pointerId);
    };

    return (
        <svg
            ref={svgRef}
            className="absolute top-0 left-0 loop-overlay-svg-container"
            style={{
                width: '100%',
                height: '100%',
                pointerEvents: 'none',
                zIndex: 999,
                position: 'absolute',
                top: 0,
                left: 0
            }}
            viewBox={`0 0 ${width} ${height}`}
            preserveAspectRatio="none"
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerLeave={handlePointerUp}
        >
            <defs>
                <linearGradient id="loopGradientStart" x1="0%" y1="0%" x2="100%" y2="0%">
                    <stop offset="0%" stopColor="#00A3FF" stopOpacity="0.4" />
                    <stop offset="100%" stopColor="#00A3FF" stopOpacity="0" />
                </linearGradient>
                <linearGradient id="loopGradientEnd" x1="100%" y1="0%" x2="0%" y2="0%">
                    <stop offset="0%" stopColor="#00A3FF" stopOpacity="0.4" />
                    <stop offset="100%" stopColor="#00A3FF" stopOpacity="0" />
                </linearGradient>
            </defs>

            {/* Start Zone */}
            <rect
                x={regionStartPx}
                y={0}
                width={xfPx}
                height={height}
                fill="url(#loopGradientStart)"
                style={{ pointerEvents: 'none' }}
            />
            <path
                d={`M ${regionStartPx},${height} C ${regionStartPx + xfPx / 2},${height} ${regionStartPx + xfPx / 2},0 ${regionStartPx + xfPx},0`}
                fill="none"
                stroke="#00A3FF"
                strokeWidth="2"
                strokeDasharray="4 2"
                opacity="0.6"
            />

            {/* End Zone */}
            <rect
                x={regionEndPx - xfPx}
                y={0}
                width={xfPx}
                height={height}
                fill="url(#loopGradientEnd)"
                style={{ pointerEvents: 'none' }}
            />
            <path
                d={`M ${regionEndPx - xfPx},0 C ${regionEndPx - xfPx / 2},0 ${regionEndPx - xfPx / 2},${height} ${regionEndPx},${height}`}
                fill="none"
                stroke="#00A3FF"
                strokeWidth="2"
                strokeDasharray="4 2"
                opacity="0.6"
            />

            {/* Start Handle */}
            <g style={{ cursor: 'col-resize', pointerEvents: 'auto' }} onPointerDown={handlePointerDown}>
                <line x1={regionStartPx + xfPx} y1={0} x2={regionStartPx + xfPx} y2={height} stroke="#00A3FF" strokeWidth="2" />
                <rect x={regionStartPx + xfPx - hit / 2} y={0} width={hit} height={height} fill="transparent" />
                <circle cx={regionStartPx + xfPx} cy={height / 2} r={hit > 20 ? 8 : 4} fill="#00A3FF" />
            </g>

            {/* End Handle */}
            <g style={{ cursor: 'col-resize', pointerEvents: 'auto' }} onPointerDown={handlePointerDown}>
                <line x1={regionEndPx - xfPx} y1={0} x2={regionEndPx - xfPx} y2={height} stroke="#00A3FF" strokeWidth="2" />
                <rect x={regionEndPx - xfPx - hit / 2} y={0} width={hit} height={height} fill="transparent" />
                <circle cx={regionEndPx - xfPx} cy={height / 2} r={hit > 20 ? 8 : 4} fill="#00A3FF" />
            </g>

            {/* Label */}
            <text
                x={regionStartPx + xfPx + 5}
                y={20}
                fill="#00A3FF"
                fontSize="10"
                fontWeight="bold"
                style={{ textShadow: '0 1px 2px black' }}
            >
                {crossfade.toFixed(2)}s X-Fade
            </text>
        </svg>
    );
};

/**
 * A tool's floating panel: a window dragged by its `drag-handle`, or on a phone a
 * sheet along the bottom of the screen. Buttons never start a drag; on a touch
 * screen the drag would swallow their click (the ✕ in a panel's header).
 */
const FloatingPanel = ({ phone, width, height, position, onMove, zIndex, children }: {
    phone: boolean;
    width: number;
    height: number;
    position: { x: number; y: number };
    onMove: (pos: { x: number; y: number }) => void;
    zIndex: string;
    children: React.ReactNode;
}) => phone ? (
    <div className={`fixed inset-x-0 bottom-0 ${zIndex} max-h-[90dvh] flex flex-col [&>*]:rounded-b-none [&>*]:border-x-0 [&>*]:border-b-0 pb-[env(safe-area-inset-bottom)] bg-[#1a1a1a]`}>
        {children}
    </div>
) : (
    <Rnd
        size={{ width, height }}
        position={position}
        onDragStop={(_, d) => onMove({ x: d.x, y: d.y })}
        minWidth={width - 50}
        minHeight={height - 50}
        enableResizing={false}
        dragHandleClassName="drag-handle"
        cancel="button"
        className={zIndex}
        bounds="window"
    >
        {children}
    </Rnd>
);

/** Level and Shortest, for Find quiet in the Cutter and Detect with Sounds in the Slicer. */
const QuietSettings = ({ level, shortest, onLevel, onShortest, setHelpText }: {
    level: number, shortest: number, onLevel: (v: number) => void, onShortest: (v: number) => void, setHelpText: (text: string) => void,
}) => (
    <>
        <div className="text-[9px] uppercase font-bold text-gray-600 ml-1">Level</div>
        <ScrubNumber value={level} min={QUIET_LEVEL.min} max={QUIET_LEVEL.max} unit="dB" width="w-16" ariaLabel="Quiet level, dBFS"
            onChange={onLevel} onHover={(on) => setHelpText(on ? "Quieter than this is quiet. Set it a few dB over the noise floor" : "")} />
        <div className="text-[9px] uppercase font-bold text-gray-600 ml-1">Shortest</div>
        <ScrubNumber value={shortest} min={QUIET_SHORTEST.min} max={QUIET_SHORTEST.max} step={0.05} unit="s" width="w-16" ariaLabel="Shortest quiet part, seconds"
            onChange={onShortest} onHover={(on) => setHelpText(on ? "Shortest quiet part that counts, in seconds" : "")} />
    </>
);

// Custom BPM Input Component
const BpmInput = ({ value, onChange }: { value: number | null, onChange: (val: number | null) => void }) => {
    const [isDragging, setIsDragging] = useState(false);
    const startY = useRef(0);
    const startVal = useRef(0);

    const handleMouseDown = (e: React.MouseEvent) => {
        // Only start dragging if not strictly clicking the input to type (optional refinement)
        // For now, allow drag from anywhere in the component
        if (e.button !== 0) return;
        setIsDragging(true);
        startY.current = e.clientY;
        startVal.current = value ?? 120;
    };

    useEffect(() => {
        if (!isDragging) return;
        const handleMouseMove = (e: MouseEvent) => {
            const deltaY = startY.current - e.clientY;
            const newVal = Math.max(1, startVal.current + Math.floor(deltaY / 2)); // Dynamic sensing
            onChange(newVal);
        };
        const handleMouseUp = () => setIsDragging(false);
        window.addEventListener('mousemove', handleMouseMove);
        window.addEventListener('mouseup', handleMouseUp);
        return () => {
            window.removeEventListener('mousemove', handleMouseMove);
            window.removeEventListener('mouseup', handleMouseUp);
        };
    }, [isDragging, onChange]);

    return (
        <div
            className={`flex items-center gap-1.5 bg-black/40 border border-gray-800 px-2 py-1 rounded transition-all select-none
                ${isDragging ? 'border-synthux-turquoise/60 ring-1 ring-synthux-turquoise/20' : 'hover:border-gray-700'}
            `}
            onMouseDown={handleMouseDown}
            style={{ cursor: isDragging ? 'ns-resize' : 'default' }}
        >
            <div className="flex flex-col gap-0.5">
                <div className="text-[9px] uppercase font-black text-gray-500 leading-none">BPM</div>
                <input
                    type="text"
                    value={value ?? ''}
                    placeholder="---"
                    className="bg-transparent text-synthux-turquoise text-xs font-black w-10 text-center focus:outline-none pointer-events-auto"
                    onChange={(e) => {
                        const val = e.target.value.replace(/[^0-9.]/g, '');
                        onChange(val === '' ? null : parseFloat(val));
                    }}
                    onFocus={(e) => {
                        if (value === null) onChange(120);
                        setTimeout(() => e.target.select(), 10);
                    }}
                    onKeyDown={(e) => {
                        if (['ArrowUp', 'ArrowRight'].includes(e.key)) {
                            e.preventDefault();
                            onChange((value ?? 120) + 1);
                        } else if (['ArrowDown', 'ArrowLeft'].includes(e.key)) {
                            e.preventDefault();
                            onChange(Math.max(1, (value ?? 120) - 1));
                        }
                    }}
                />
            </div>
            <div className="flex flex-col -gap-0.5 opacity-30 hover:opacity-100 transition-opacity">
                <button onMouseDown={(e) => e.stopPropagation()} onClick={() => onChange((value ?? 120) + 1)} className="hover:text-synthux-turquoise"><ChevronUp size={12} /></button>
                <button onMouseDown={(e) => e.stopPropagation()} onClick={() => onChange(Math.max(1, (value ?? 120) - 1))} className="hover:text-synthux-turquoise"><ChevronDown size={12} /></button>
            </div>
        </div>
    );
};

import type { AudioVersion, ProcessingTag, TapeColor, WavMetadata } from '../types';

export interface EditorSlot {
    /** The grid slot this file sits in. Absent when the editor is opened on a loose file. */
    id?: number;
    name: string;
    blob: Blob;
    fileId?: string; // Add this if needed, or stick to Slot
}

/**
 * Wording for the commit button, its tooltip and its no-op toast.
 *
 * The defaults describe assigning to a tape, which is Studio's framing. Editor mode
 * has no tape and no grid, so it passes its own — the alternative was a `standalone`
 * boolean, which would put the mode's vocabulary inside the component.
 */
export interface CommitLabels {
    /** Button text when there is nothing to bake. */
    clean: string;
    /** Button text when edits are pending. */
    dirty: string;
    /** Tooltip while edits are pending. */
    hint: string;
    /** Toast shown when committing with nothing dirty. */
    cleanToast: string;
}

/** The tool names as the selector spells them, for the messages that name one. */
const TOOL_LABELS: Record<string, string> = {
    trim: 'Trim/Fade',
    automation: 'Automation',
    loop: 'Loop',
    eq: 'EQ',
    pitch: 'Pitch',
    denoise: 'Denoise',
    limiter: 'Limiter',
    normalize: 'Normalize',
    cutter: 'Cutter',
    slicer: 'Slicer / Cue',
    stereo: 'Stereo',
    mangle: 'Mangler',
};

/** The selection a newly loaded file gets: all of it, or the middle 42 s (the card's limit) of a longer one. */
const defaultSelection = (duration: number) =>
    duration > 42 ? { start: duration / 2 - 21, end: duration / 2 + 21 } : { start: 0, end: duration };

export const TAPE_COMMIT_LABELS: CommitLabels = {
    clean: 'ASSIGNED',
    dirty: 'ASSIGN TO TAPE',
    hint: 'Bake changes and assign to tape',
    cleanToast: 'Assigned to Tape',
};

const WAVE_HEIGHT_KEY = 'waveformEditor.waveHeight';
const CUE_VIEW_KEY = 'waveformEditor.cueView';

/** Automation as the tool opens: no change in volume. */
const flatAutomation = (duration: number): AutomationPoint[] => [
    { id: 'start', time: 0, value: 1, selected: false },
    { id: 'end', time: duration, value: 1, selected: false },
];
/** Seconds. Short, so the next slice keeps its attack; enough to avoid a click. */
const SLICE_CUT_CROSSFADE = 0.002;
/** Seconds the effect on a part fades in and out over, inside each end, in Normalize and EQ. Enough to avoid a click. */
const PART_FADE = 0.02;
const partCount = (n: number) => `${n} part${n === 1 ? '' : 's'}`;
/**
 * Slices the Slicer makes at most, the one from the start included. MIDI CC 20 (Position)
 * picks a slice with a value from 0 to 127. The device reads up to 255 cue points from a
 * file, so a file with more still plays, but CC 20 can't pick them all.
 */
const MAX_SLICES = 128;
/** The part Pitch opens with, so it has something to shift. */
const PITCH_SEED = 'pitch-init';
/** dBFS the Limiter normalizes to after limiting, when its Normalize is on. */
const LIMITER_NORMALIZE_DB = -1;
/** Denoise's settings with the noise parts and the picked slices as they are on the wave. */
type DenoiseState = DenoiseSettings & { noise: CutRegion[]; slices: CutRegion[] };
/** Denoise as it opens. Until the first Apply, its dirty state is measured from here. */
const DENOISE_START: DenoiseState = { mode: 'auto', amountDb: DENOISE_AMOUNT.start, thresholdDb: DENOISE_THRESHOLD.start, noise: NONE, slices: NONE };
const spansKey = (parts: readonly Span[]) => [...parts].sort((a, b) => a.start - b.start).map(p => [p.start, p.end]);
/** Two Denoise settings with the same key give the same audio from the worker. The noise parts count in From noise only. */
const denoiseKey = (s: DenoiseSettings) => JSON.stringify([s.mode, s.amountDb, s.thresholdDb, s.mode === 'noise' ? spansKey(s.noise ?? []) : []]);
/** Two Denoise states with the same key give the same result on the wave: the worker's, and the slices it goes into. */
const denoiseStateKey = (s: DenoiseState) => JSON.stringify([denoiseKey(s), spansKey(s.slices)]);
/**
 * Denoise's result: with slices picked, the denoised file inside them, faded in and out over
 * PART_FADE inside each end, and the file round them. With none, the denoised file.
 */
const denoisedOnSlices = (source: AudioBuffer, kept: Float32Array[], slices: readonly Span[]) => {
    if (!slices.length) return kept;
    const mixed = Array.from({ length: source.numberOfChannels }, (_, c) => source.getChannelData(c).slice());
    mixParts(mixed, kept, slices, source.sampleRate, PART_FADE);
    return mixed;
};
const sliceCount = (n: number) => `${n} slice${n === 1 ? '' : 's'}`;
/** For the version's name and the Save prompt: "Auto, 12 dB, threshold 8 dB", or "1.4 s of noise, …". */
const denoiseSummary = (s: DenoiseSettings, duration: number) =>
    `${s.mode === 'noise' ? `${markedSeconds(s.noise ?? [], duration).toFixed(1)} s of noise` : 'Auto'}, ${s.amountDb} dB, threshold ${s.thresholdDb} dB`;
/** An AudioBuffer of the given channels. */
const bufferOf = (channels: readonly Float32Array[], sampleRate: number) => {
    const buffer = new AudioBuffer({ length: channels[0].length, numberOfChannels: channels.length, sampleRate });
    channels.forEach((data, c) => buffer.getChannelData(c).set(data));
    return buffer;
};
/** What the view bar's Cues button does next. */
const CUE_VIEWS: Record<CueView, { next: CueView; title: string }> = {
    full: { next: 'small', title: 'Cue points: lines. Click for small marks' },
    small: { next: 'off', title: 'Cue points: small marks. Click to hide' },
    off: { next: 'full', title: 'Cue points: hidden. Click to show' },
};
const WAVE_HEIGHT_DEFAULT = 256;
/** A phone on its side: a lower wave, so it fits under the tools with its trim grips in view. */
const defaultWaveHeight = () =>
    typeof window !== 'undefined' && window.matchMedia?.('(max-height: 500px)').matches ? 160 : WAVE_HEIGHT_DEFAULT;
const WAVE_HEIGHT_MIN = 128;
const WAVE_HEIGHT_MAX = 1000;
/** The `phone` variant (index.css): narrow or short, where History is a drawer. */
const PHONE_QUERY = '(max-width: 767.98px), (max-height: 500px)';
const isPhoneWidth = () => typeof window !== 'undefined' && !!window.matchMedia?.(PHONE_QUERY).matches;
const subscribePhone = (cb: () => void) => {
    const mq = typeof window !== 'undefined' ? window.matchMedia?.(PHONE_QUERY) : undefined;
    mq?.addEventListener('change', cb);
    return () => mq?.removeEventListener('change', cb);
};
/** `isPhoneWidth`, kept current as the window turns or resizes. */
const usePhoneWidth = () => useSyncExternalStore(subscribePhone, isPhoneWidth, () => false);
const clampWaveHeight = (h: number) => Math.round(Math.min(WAVE_HEIGHT_MAX, Math.max(WAVE_HEIGHT_MIN, h)));
const V_ZOOM_MIN = 0.5;
const V_ZOOM_MAX = 15;

interface WaveformEditorProps {
    slot: EditorSlot;
    versions: AudioVersion[];
    activeVersionId: string;
    onClose: () => void;
    onSave: (blob: Blob, duration: number, description: string, isDirty: boolean, processing?: ProcessingTag[]) => void;
    /** Absent without a project: there is no unused pool to copy into. */
    onSaveAsCopy?: (blob: Blob, duration: number, createdId: string) => void;
    onDeleteVersion?: (versionId: string) => void;
    /** Makes this version the file's current one. `quiet`: the editor shows its own message (undo). */
    onAssignVersion?: (versionId: string, quiet?: boolean) => void;
    onMoveVersionToPool?: (versionId: string) => void;
    tapeColor?: TapeColor;
    isDuplicate?: boolean;
    onSaveUnique?: (blob: Blob, duration: number, processing: ('normalized' | 'trimmed' | 'looped')[], createdId: string) => void;
    metadata?: WavMetadata;
    onRenameFile?: (fileId: string, newName: string) => void;
    onDirtyStateChange?: (isDirty: boolean) => void;
    showToast: (message: string, type?: 'success' | 'error' | 'warning') => void;
    commitLabels?: CommitLabels;
    /**
     * How loud the commit button is once there is nothing left to bake.
     *
     * `primary` (the default) is Studio's: committing is the point of opening the
     * editor, so the settled state stays a filled green button. `quiet` is for a
     * surface where the commit is a step rather than the destination — the loose
     * editor, whose real exits sit in `transportActions` and should out-rank a
     * button that now only says "there is nothing to do".
     */
    commitCleanTone?: 'primary' | 'quiet';
    /**
     * Host-supplied buttons in the transport bar — the surface's own exits.
     *
     * Given a function, it is called with `commitClean`: false while edits are still
     * pending, which is exactly when an exit like "download" would write the *stale*
     * version and must not present itself as the obvious next click.
     */
    transportActions?: React.ReactNode | ((state: { commitClean: boolean }) => React.ReactNode);
    /** Opens the full Sample Mangler, over the whole project. Absent: the Mangler tool has no "with other sounds" link. */
    onOpenFullMangler?: () => void;
    /** Something (the Mangler) is open over the editor: its keyboard shortcuts stand down. */
    isCovered?: boolean;
    /** Opened from the Sample Mangler itself: no Mangler tool in here, it would be the mangler inside the mangler. */
    noMangler?: boolean;
    /** Opens the Record window to put a new file in this slot. Playback fades out first. Absent: no button. */
    onReplaceWithRecording?: () => void;
    /** Closes the editor and opens the cleanup of the whole project. */
    onCleanUpProject?: () => void;
}

export const WaveformEditor = ({ slot, versions, activeVersionId, tapeColor, onClose, onSave: saveVersion, onSaveAsCopy, onDeleteVersion, onAssignVersion, onMoveVersionToPool, isDuplicate, onSaveUnique, metadata, onRenameFile, onDirtyStateChange, showToast, commitLabels = TAPE_COMMIT_LABELS, commitCleanTone = 'primary', transportActions, onOpenFullMangler, isCovered = false, noMangler = false, onReplaceWithRecording, onCleanUpProject }: WaveformEditorProps) => {
    const isCoveredRef = useRef(isCovered);
    useEffect(() => { isCoveredRef.current = isCovered; }, [isCovered]);

    const containerRef = useRef<HTMLDivElement>(null);
    const scrollContainerRef = useRef<HTMLDivElement>(null);
    const wavesurfer = useRef<WaveSurfer | null>(null);
    const regions = useRef<any>(null);
    const [isPlaying, setIsPlaying] = useState(false);
    const [zoom, setZoom] = useState(10);
    const [vZoom, setVZoom] = useState(1); // Vertical Zoom (Visual Gain)
    // How tall the wave is drawn. Dragging its bottom edge (or Alt+scroll) grows
    // it, and the modal grows with it; the choice is remembered per browser.
    const [waveHeight, setWaveHeight] = useState(() => {
        try {
            const saved = Number(localStorage.getItem(WAVE_HEIGHT_KEY));
            if (saved) return clampWaveHeight(saved);
        } catch { /* storage blocked: use the default */ }
        return defaultWaveHeight();
    });
    const waveHeightRef = useRef(waveHeight);
    /** Remember a height once it is set, not the default (which depends on the screen). */
    const waveHeightSet = useRef(false);
    const [fadeIn, setFadeIn] = useState(0);
    const [fadeOut, setFadeOut] = useState(0);
    const [isLooping, setIsLooping] = useState(false);
    const [loopCrossfade, setLoopCrossfade] = useState(0.2); // Default 0.2s
    const [loopFitTo42, setLoopFitTo42] = useState(false);
    const [hasLoopInteracted, setHasLoopInteracted] = useState(false);
    /** The Loop tool's tempo, and where it came from (shown next to it). */
    const [loopBpm, setLoopBpm] = useState<number | null>(null);
    const [loopBpmSource, setLoopBpmSource] = useState('');
    /** Bars the loop is locked to: the selection follows the BPM and crossfade. Null: free. */
    const [loopBarCount, setLoopBarCount] = useState<number | null>(null);
    /** Slice markers written on Apply: the file's own, or one per bar or beat. */
    const [loopMarkers, setLoopMarkers] = useState<'keep' | 'bars' | 'beats'>('keep');
    /*
     * Free: any selection, the crossfade folds its tail over its head (the file
     * comes out shorter by the fade). BPM Sync: the selection is the loop, whole
     * bars, and the fade — off unless asked for — stays inside it (loopWithPreRoll).
     * Kept for the session, not reset by Apply.
     */
    const [loopMode, setLoopMode] = useState<'free' | 'bpm'>('free');
    /** BPM Sync's fade into the downbeat, in notes per beat (4 = a 1/16); 0 is off. */
    const [syncFadePerBeat, setSyncFadePerBeat] = useState(0);

    const [isProcessing, setIsProcessing] = useState(false);
    const [helpText, setHelpText] = useState("");
    const [showDbScale, setShowDbScale] = useState(true);
    const [viewportWidth, setViewportWidth] = useState(0);

    // Dirty State & Version Management
    const [showUnsavedWarning, setShowUnsavedWarning] = useState(false);
    const [pendingVersion, setPendingVersion] = useState<AudioVersion | null>(null);

    // Preview Player for History
    const [previewAudio] = useState(new Audio());
    const [previewingVersionId, setPreviewingVersionId] = useState<string | null>(null);

    const [currentBlob, setCurrentBlob] = useState<Blob | null>(slot.blob);
    // Track which version is currently loaded in the editor (visual highlight)
    const [loadedVersionId, setLoadedVersionId] = useState<string>(activeVersionId);

    const [originalBuffer, setOriginalBuffer] = useState<AudioBuffer | null>(null);

    // Global Player Integration
    const { stop: stopGlobalPlayer } = useAudioPlayer();

    const [editorDuration, setEditorDuration] = useState(0);
    const [currentTime, setCurrentTime] = useState(0); // Added for Ruler
    const [minZoom, setMinZoom] = useState(0.1); // Default low value until loaded
    const [regionState, setRegionState] = useState<{ start: number, end: number }>({ start: 0, end: 0 });
    const rafRef = useRef<number | null>(null);

    /*
     * The selection, in the loaded file's own time — and the fact that the waveform
     * currently shows something else.
     *
     * Every preview calls `loadBlob` with a *processed* copy, and WaveSurfer emits
     * 'ready' on each load, so the handler below used to clear the regions and hang a
     * fresh full-width one across the preview's duration. Everything that computed
     * from `regions.current` afterwards — save, apply loop, save copy, save unique —
     * was then measuring the preview instead of the file: applying a loop after
     * auditioning it trimmed a second time. The region lives here now, and
     * `getEditRegion()` is the only thing anyone reads.
     */
    const editRegionRef = useRef<{ start: number, end: number } | null>(null);
    const isPreviewLoadedRef = useRef(false);

    // Imperative on purpose: 'ready' can fire before a state update has committed, so
    // the preview flag cannot be derived from the isPreviewing* states.
    const setPreviewLoaded = (loaded: boolean) => { isPreviewLoadedRef.current = loaded; };

    /*
     * The two ways a blob reaches the waveform. Going through these rather than
     * calling `loadBlob` directly is what keeps `isPreviewLoadedRef` honest — and it
     * is set *before* the load, because 'ready' can fire before React has committed
     * anything.
     */
    /*
     * Hear original: during a preview, the preview and the file play in step on Web Audio
     * while WaveSurfer, muted, stays the transport. A switch is a crossfade, with no gap.
     */
    const abRef = useRef<ABPlayer | null>(null);
    const abArmedRef = useRef(false);
    /** The tool whose preview is on the A/B player: its Hear original works. */
    const [abTool, setAbTool] = useState<ToolId>(null);
    const [hearOriginal, setHearOriginal] = useState(false);
    const hearOriginalRef = useRef(false);
    hearOriginalRef.current = hearOriginal;
    /** The preview and the file on the A/B player, and whose preview it is: Loop over the parts plays them too. */
    const abTakesRef = useRef<{ tool: ToolId; takes: AudioBuffer[] } | null>(null);
    /** Back to WaveSurfer's own sound. Any blob loaded into it, or the instance replaced, ends A/B. */
    const disarmAB = () => {
        abRef.current?.stop(0);
        abTakesRef.current = null;
        setAbTool(null);
        setHearOriginal(false);
        if (!abArmedRef.current) return;
        abArmedRef.current = false;
        wavesurfer.current?.setMuted(false);
    };
    /**
     * Puts `tool`'s preview on the A/B player, the file beside it, heard from the preview.
     * Call it once the preview's blob is on the wave, before play. A preview of another
     * length can't line up with the file: it gets no A/B.
     */
    const armAB = (preview: AudioBuffer, tool: ToolId) => {
        const source = originalBufferRef.current;
        const ws = wavesurfer.current;
        if (!source || !ws || Math.abs(preview.duration - source.duration) > 0.01) return;
        (abRef.current ??= new ABPlayer()).load([preview, source]);
        abTakesRef.current = { tool, takes: [preview, source] };
        abArmedRef.current = true;
        ws.setMuted(true);
        setAbTool(tool);
        setHearOriginal(false);
    };
    /** Hear original on or off: a crossfade at once, from the same moment, on whichever player plays. */
    const toggleHearOriginal = () => {
        const on = !hearOriginal;
        setHearOriginal(on);
        abRef.current?.hear(on ? 1 : 0);
        looperRef.current?.hear(on ? 1 : 0);
    };

    const loadPreviewBlob = async (blob: Blob) => {
        if (!wavesurfer.current) return;
        stopLooperForLoad();
        disarmAB();
        setPreviewLoaded(true);
        await wavesurfer.current.loadBlob(blob);
    };

    const loadSourceBlob = async (blob: Blob) => {
        if (!wavesurfer.current) return;
        stopLooperForLoad();
        disarmAB();
        setPreviewLoaded(false);
        await wavesurfer.current.loadBlob(blob);
    };

    /*
     * Looped playback runs on Web Audio, not through WaveSurfer: see LoopPlayer for
     * why. WaveSurfer still draws, and its cursor follows `looper().position()`.
     */
    const looperRef = useRef<LoopPlayer | null>(null);
    const looper = () => (looperRef.current ??= new LoopPlayer());
    /** The rendered crossfade while the loop tool previews it; null otherwise. */
    const previewLoopBufferRef = useRef<AudioBuffer | null>(null);
    const originalBufferRef = useRef<AudioBuffer | null>(null);
    originalBufferRef.current = originalBuffer;

    /** Whatever is under the wave is about to change: the loop playing it can't go on. */
    const stopLooperForLoad = () => {
        previewLoopBufferRef.current = null;
        if (looperRef.current?.isPlaying) {
            looperRef.current.stop();
            setIsPlaying(false);
        }
    };

    const getEditRegion = (): { start: number, end: number } => {
        const whole = { start: 0, end: originalBuffer?.duration || 0 };
        if (isPreviewLoadedRef.current) return editRegionRef.current || whole;
        const list = regions.current?.getRegions?.();
        const r = list?.find((reg: { id?: string, start: number, end: number }) => reg.id === 'trim-region') || list?.[0];
        if (r) return { start: r.start, end: r.end };
        return editRegionRef.current || whole;
    };

    // Normalization & Processing State
    const [hasNormalized, setHasNormalized] = useState(false);
    const [normalizationLevel, setNormalizationLevel] = useState<number>(-1);
    const [hasTrimmed, setHasTrimmed] = useState(false);

    // Unsaved edits of the Slicer, Cutter, Automation, Pitch, Normalize, EQ and Denoise, with their undo
    const edits = useUndoable<ToolEdits>(() => ({
        slicePoints: NONE, tempo: null, cutRegions: NONE, cutCrossfade: 0.01, automationPoints: NONE, smooth: false, pitchRegions: NONE,
        normalizeRegions: NONE, normalizeFade: PART_FADE, eqRegions: NONE, eqFade: PART_FADE, noiseRegions: NONE, denoiseRegions: NONE,
    }), { isStep: isEditStep });
    const { slicePoints, tempo, cutRegions, cutCrossfade, automationPoints, smooth, pitchRegions, normalizeRegions, normalizeFade, eqRegions, eqFade, noiseRegions, denoiseRegions } = edits.value;
    const gesture = useGesture();
    /** The user's change to a tool: a step to undo. Everything one drag or click changes is one step. */
    const editTool = <K extends ToolEditKey>(key: K, value: ToolEdits[K] | ((now: ToolEdits[K]) => ToolEdits[K])) =>
        edits.edit(e => {
            const next = typeof value === 'function' ? value(e[key]) : value;
            return next === e[key] ? e : { ...e, [key]: next };
        }, gesture.current);
    /** A change the user did not make: a tool's starting point, a reset after Apply, a detected note. Undo skips it. */
    const setTool = <K extends ToolEditKey>(key: K, value: ToolEdits[K] | ((now: ToolEdits[K]) => ToolEdits[K])) =>
        edits.rewrite((e, now) => {
            if (e[key] !== now[key]) return e;
            const next = typeof value === 'function' ? value(now[key]) : value;
            return next === e[key] ? e : { ...e, [key]: next };
        });
    /** The versions undo and redo can go to, once there are no edits left to step through. */
    const [trail, setTrail] = useState(() => newTrail<ToolEdits>(activeVersionId));
    if (trail.now.id !== activeVersionId) setTrail(t => arrived(t, activeVersionId));
    /** Every save goes through here, so undo can bring back the edits as they were before it. */
    const onSave = (blob: Blob, duration: number, description: string, isDirty: boolean, processing?: Parameters<typeof saveVersion>[4], sameLook = false) => {
        if (isDirty) setTrail(t => ({ ...t, saving: { id: loadedVersionId, history: edits.history, sameLook } }));
        saveVersion(blob, duration, description, isDirty, processing);
    };

    // EQ State
    const [eqLow, setEqLow] = useState(0);
    const [eqMid, setEqMid] = useState(0);
    const [eqHigh, setEqHigh] = useState(0);
    const [isAdvancedEQ, setIsAdvancedEQ] = useState(false);
    const [advancedEQBands, setAdvancedEQBands] = useState<number[]>(new Array(10).fill(0));
    const [showAdvancedEQModal, setShowAdvancedEQModal] = useState(false);
    const [advancedEQPos, setAdvancedEQPos] = useState({ x: 20, y: 100 });
    const [draggingSliderIdx, setDraggingSliderIdx] = useState<number | null>(null);
    const [eqNormalize, setEqNormalize] = useState(false);
    const [automationNormalize, setAutomationNormalize] = useState(false);
    const ADVANCED_EQ_FREQS = [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];
    const [isPreviewingEQ, setIsPreviewingEQ] = useState(false);

    const [limiterCeiling, setLimiterCeiling] = useState(-0.3);
    const [limiterThreshold, setLimiterThreshold] = useState(-6);
    const [limiterMode, setLimiterMode] = useState<'compressor' | 'peak'>('compressor');
    /** Normalize after limiting. Auto's makeup gain takes the peaks far past its ceiling. */
    const [limiterNormalize, setLimiterNormalize] = useState(true);
    const [isPreviewingLimiter, setIsPreviewingLimiter] = useState(false);
    /** The key of the level and parts the Normalize preview on the wave was made with. Null: no preview. */
    const [normalizePreviewKey, setNormalizePreviewKey] = useState<string | null>(null);

    // Denoise State: plain state, like the Limiter's, which undo doesn't cover. The noise parts are in `edits`.
    const [denoiseMode, setDenoiseMode] = useState<DenoiseMode>(DENOISE_START.mode);
    const [denoiseAmount, setDenoiseAmount] = useState(DENOISE_START.amountDb);
    const [denoiseThreshold, setDenoiseThreshold] = useState(DENOISE_START.thresholdDb);
    /** Preview plays what the gate takes out, instead of what it keeps. */
    const [denoiseHearRemoved, setDenoiseHearRemoved] = useState(false);
    /** The key of the settings the preview on the wave was made with. Null: no Denoise preview. */
    const [denoisePreviewKey, setDenoisePreviewKey] = useState<string | null>(null);
    /** The button waiting for the worker. */
    const [denoiseBusy, setDenoiseBusy] = useState<'preview' | 'apply' | null>(null);
    /**
     * The settings of the last Apply: the tool is dirty when it differs from them.
     * The ref is for `resetToolState`, which runs right after an Apply, before the state
     * has caught up. Null: nothing applied yet, so dirty means away from the defaults.
     */
    const [denoiseApplied, setDenoiseApplied] = useState<DenoiseState | null>(null);
    const denoiseAppliedRef = useRef<DenoiseState | null>(null);
    /** The last result, so Hear removed and Apply don't run the worker again for the same file and settings. */
    const denoiseResultRef = useRef<{ key: string; source: AudioBuffer; channels: Float32Array[] } | null>(null);
    const denoiseNow: DenoiseState = { mode: denoiseMode, amountDb: denoiseAmount, thresholdDb: denoiseThreshold, noise: noiseRegions, slices: denoiseRegions };
    const isPreviewingDenoise = denoisePreviewKey !== null;
    const noiseSeconds = markedSeconds(noiseRegions, originalBuffer?.duration ?? 0);
    /** From noise, with too little marked to learn from: Preview and Apply wait. */
    const denoiseNeedsNoise = denoiseMode === 'noise' && noiseSeconds < MIN_NOISE_SECONDS;
    /** Denoise's settings, noise parts and picked slices back to the last Apply, or to the defaults and none before one. */
    const revertDenoise = (change: typeof setTool) => {
        const base = denoiseAppliedRef.current ?? DENOISE_START;
        setDenoiseMode(base.mode);
        setDenoiseAmount(base.amountDb);
        setDenoiseThreshold(base.thresholdDb);
        change('noiseRegions', base.noise);
        change('denoiseRegions', base.slices);
    };
    /** The version Denoise's Apply made: it keeps the noise parts and picked slices. Every other version loads without them. */
    const noiseVersionRef = useRef<string | null>(null);
    /** Set by Denoise's Apply until its version loads: the version it was made from. */
    const denoiseSavingFromRef = useRef<string | null>(null);
    /**
     * A version loaded with these noise parts and picked slices. They count as applied, so Denoise
     * isn't dirty for them: none after another tool's version, or the ones undo and redo bring back.
     */
    const settleDenoise = ({ noiseRegions: noise, denoiseRegions: slices }: Pick<ToolEdits, 'noiseRegions' | 'denoiseRegions'>) => {
        const base = denoiseAppliedRef.current;
        const same = (a: CutRegion[], b: CutRegion[]) => a === b || (!a.length && !b.length);
        if (!base || (same(base.noise, noise) && same(base.slices, slices))) return;
        const next = { ...base, noise, slices };
        denoiseAppliedRef.current = next;
        setDenoiseApplied(next);
    };

    // Cutter State
    /** Cutter: a click on a slice cuts it, instead of drawing cuts by hand. */
    const [pickSlices, setPickSlices] = useState(false);
    const [isPreviewingCut, setIsPreviewingCut] = useState(false);

    // Pitch State
    const [pitchSemitones, setPitchSemitones] = useState(0);
    const [detectedPitch, setDetectedPitch] = useState<number | null>(null);
    /** The parts and markers of the Pitch preview on the wave, as they are in it. The slider can move on meanwhile. */
    const [pitchPreview, setPitchPreview] = useState<{ regions: PitchRegion[]; slicePoints: number[] } | null>(null);
    const [previewDuration, setPreviewDuration] = useState<number | null>(null);
    const lastSelectedPitchId = useRef<string | null>(null);
    const prevPitchRegionsRef = useRef<PitchRegion[]>([]);
    const [initialSlicePoints, setInitialSlicePoints] = useState<number[]>([]);
    const [initialTempo, setInitialTempo] = useState<number | null>(null);
    const [activeSliceIdx, setActiveSliceIdx] = useState<number>(0);
    const [isSlicerLocked, setIsSlicerLocked] = useState(false);
    /** Cue points on the wave while the Slicer is closed. Remembered per browser. */
    const [cueView, setCueView] = useState<CueView>(() => {
        try {
            const saved = localStorage.getItem(CUE_VIEW_KEY);
            if (saved && saved in CUE_VIEWS) return saved as CueView;
        } catch { /* storage blocked: use the default */ }
        return 'full';
    });
    const cycleCueView = () => {
        const { next } = CUE_VIEWS[cueView];
        setCueView(next);
        try { localStorage.setItem(CUE_VIEW_KEY, next); } catch { /* not critical */ }
    };
    const [snapToSlices, setSnapToSlices] = useState(false);
    const [customSliceCount, setCustomSliceCount] = useState<number>(32);
    const [detectLevel, setDetectLevel] = useState<CueLevel | 'sounds'>('auto');
    const [detectMaxSlices, setDetectMaxSlices] = useState<number>(32);
    // Find quiet in the Cutter and Detect with Sounds in the Slicer share these.
    const [quietLevel, setQuietLevel] = useState(QUIET_LEVEL.start);
    const [quietShortest, setQuietShortest] = useState(QUIET_SHORTEST.start);
    const [keyboardLayout, setKeyboardLayout] = useState<'QWERTY' | 'AZERTY'>('QWERTY');
    const [showKeyboardMapModal, setShowKeyboardMapModal] = useState(false);
    const [hoveredMarkerIdx, setHoveredMarkerIdx] = useState<number | null>(null);
    const [triggeredSliceIdx, setTriggeredSliceIdx] = useState<number | null>(null);
    const [keyboardSlicerPos, setKeyboardSlicerPos] = useState({ x: 100, y: 100 });
    const triggeredSliceTimeout = useRef<NodeJS.Timeout | null>(null);

    // Active Tool (for toolbar UI — only one expanded at a time)
    type ToolId = 'trim' | 'automation' | 'loop' | 'eq' | 'limiter' | 'normalize' | 'cutter' | 'slicer' | 'pitch' | 'denoise' | 'stereo' | 'mangle' | null;
    const [activeTool, setActiveTool] = useState<ToolId>(null);
    // A tool that closes takes its buttons with it, and the one under the mouse (its X, an Apply
    // that closes the tool) never gets its mouseleave: without this its hint stays in the status line.
    useEffect(() => { setHelpText(''); }, [activeTool]);
    const [pendingTool, setPendingTool] = useState<ToolId | undefined>(undefined);
    const [isHistoryExpanded, setIsHistoryExpanded] = useState(() => !isPhoneWidth());
    const isPhone = usePhoneWidth();
    // The floating panels belong to their tool: switching tools closes them.
    useEffect(() => {
        if (activeTool !== 'eq') setShowAdvancedEQModal(false);
        if (activeTool !== 'slicer') setShowKeyboardMapModal(false);
    }, [activeTool]);
    const [stereoSplitView, setStereoSplitView] = useState(false);
    const [internalMetadata, setInternalMetadata] = useState<WavMetadata | null>(metadata || null);
    const [hasTrimInteracted, setHasTrimInteracted] = useState(false);

    // Individual Tool Dirty States
    // NOTE: Loop uses an instant-apply pattern (click Apply → new version created), and so does
    // Normalize on the whole file. Neither has unapplied state of its own; Normalize's parts do.
    const isTrimDirty = hasTrimInteracted && (fadeIn > 0 || fadeOut > 0 || regionState.start > 0.01 || regionState.end < ((originalBuffer?.duration || 0) - 0.01));
    const isAutomationDirty = automationPoints.length > 0 && (
        automationPoints.length !== 2 
        || automationPoints[0].value !== 1 
        || automationPoints[1].value !== 1
        || automationPoints[0].time !== 0
        || Math.abs(automationPoints[1].time - (originalBuffer?.duration || 0)) > 0.01
    );
    /** EQ's bands: the part of EQ that undo doesn't cover, and what Apply needs. */
    const isEqSettingsDirty = eqLow !== 0 || eqMid !== 0 || eqHigh !== 0 || (isAdvancedEQ && advancedEQBands.some(v => v !== 0));
    const isEqDirty = isEqSettingsDirty || eqRegions.length > 0;
    const isLimiterDirty = limiterThreshold !== -6 || limiterCeiling !== -0.3;
    const isPitchDirty = pitchRegions.some(r => r.semitones !== 0);
    const isCutterDirty = cutRegions.length > 0;
    const isNormalizeDirty = normalizeRegions.length > 0;
    const denoiseBase = denoiseApplied ?? DENOISE_START;
    const isDenoiseDirty = denoiseStateKey(denoiseNow) !== denoiseStateKey(denoiseBase);
    /**
     * A slider moved: the part of Denoise that undo doesn't cover. Not the mode: From noise is
     * where the noise parts are marked, and undo of a part switches to it anyway.
     */
    const isDenoiseSettingsDirty = denoiseAmount !== denoiseBase.amountDb || denoiseThreshold !== denoiseBase.thresholdDb;
    const isSlicerDirty = slicePoints.length !== (initialSlicePoints?.length || 0) || slicePoints.some((p, i) => Math.abs(p - (initialSlicePoints?.[i] || 0)) > 0.001) || tempo !== initialTempo;

    // Calculated Dirty State
    /** A Mangler take playing in the waveform, not applied yet. */
    /** `cues` in seconds, drawn on the wave while the take is loaded. */
    const [mangleTake, setMangleTake] = useState<{ blob: Blob; duration: number; description: string; cues: number[] } | null>(null);
    /** Slice markers on their way from the Slicer to the Mangler. */
    const [mangleImport, setMangleImport] = useState<{ points: number[]; key: number } | null>(null);
    /** A stretch of the wave to mark, seconds: the snippet hovered in the Mangler's list. */
    const [waveHighlight, setWaveHighlight] = useState<[number, number] | null>(null);
    const isMangleDirty = mangleTake !== null;
    const isLoopDirty = hasLoopInteracted && (loopCrossfade !== 0.2 || loopFitTo42 || hasTrimInteracted || loopBarCount !== null || loopMarkers !== 'keep' || syncFadePerBeat !== 0);
    // Calculated Dirty State
    const isDirty = useMemo(() => {
        if (!originalBuffer) return false;
        return isTrimDirty || isAutomationDirty || isEqDirty || isLimiterDirty || isPitchDirty || isCutterDirty || isNormalizeDirty || isDenoiseDirty || isSlicerDirty || isLoopDirty || isMangleDirty;
    }, [isTrimDirty, isAutomationDirty, isEqDirty, isLimiterDirty, isPitchDirty, isCutterDirty, isNormalizeDirty, isDenoiseDirty, isSlicerDirty, isLoopDirty, isMangleDirty, originalBuffer]);

    // Report Dirty State to Parent — use a ref so that the effect only fires when isDirty changes,
    // regardless of whether the parent provides a new function reference on each render.
    const onDirtyStateChangeRef = useRef(onDirtyStateChange);
    useEffect(() => { onDirtyStateChangeRef.current = onDirtyStateChange; }, [onDirtyStateChange]);
    useEffect(() => {
        onDirtyStateChangeRef.current?.(isDirty);
    }, [isDirty]);


    // Sync individual show states with activeTool
    const toggleTool = (tool: ToolId) => {
        const next = activeTool === tool ? null : tool;

        // Check if the CURRENT tool is dirty
        let currentToolIsDirty = false;
        if (activeTool === 'trim') currentToolIsDirty = isTrimDirty;
        else if (activeTool === 'automation') currentToolIsDirty = isAutomationDirty;
        // Parts with every band at 0 have nothing to apply. They stay for when EQ opens again.
        else if (activeTool === 'eq') currentToolIsDirty = isEqSettingsDirty;
        else if (activeTool === 'limiter') currentToolIsDirty = isLimiterDirty;
        else if (activeTool === 'pitch') currentToolIsDirty = isPitchDirty;
        else if (activeTool === 'cutter') currentToolIsDirty = isCutterDirty;
        else if (activeTool === 'normalize') currentToolIsDirty = isNormalizeDirty;
        else if (activeTool === 'denoise') currentToolIsDirty = isDenoiseDirty;
        else if (activeTool === 'slicer') currentToolIsDirty = isSlicerDirty;
        else if (activeTool === 'loop') currentToolIsDirty = isLoopDirty;
        else if (activeTool === 'mangle') currentToolIsDirty = isMangleDirty;

        if (currentToolIsDirty && activeTool !== null) {
            setPendingTool(next);
            return;
        }
        executeToolSwitch(next);
    };

    /**
     * What a tool needs to start from: Automation a flat line, Pitch a region in the middle 15%.
     * Not while Pitch picks slices: a click on a slice makes the part, and a starting part would cover slices.
     */
    const seedTool = (tool: ToolId) => {
        const duration = originalBuffer?.duration;
        if (!duration) return;
        if (tool === 'automation') setTool('automationPoints', points => (points.length ? points : flatAutomation(duration)));
        if (tool === 'pitch' && !(pickSlices && slicePoints.length > 0)) setTool('pitchRegions', list => (list.length ? list
            : [{ id: PITCH_SEED, start: duration * 0.425, end: duration * 0.575, semitones: 0, selected: true }]));
    };

    /** Pick slices in Pitch. Turned on, it takes away the starting part while it is untouched. */
    const togglePitchPickSlices = () => {
        const on = !pickSlices;
        setPickSlices(on);
        if (on) setTool('pitchRegions', list => list.filter(r => !(r.id === PITCH_SEED && r.semitones === 0)));
    };

    const executeToolSwitch = (next: ToolId) => {
        setActiveTool(next);
        seedTool(next);
        if (next === 'trim') setHasTrimInteracted(true);
        if (next === 'loop') setHasLoopInteracted(true);

        // Auto-play loop when entering loop tool
        if (next === 'loop') {
            setIsLooping(true);
            // A tempo to start from: the file's own, else one in its name.
            if (loopBpm === null) {
                const fromFile = (internalMetadata || metadata)?.tempo;
                const fromName = bpmFromName(slot.name);
                if (fromFile) { setLoopBpm(fromFile); setLoopBpmSource('file'); }
                else if (fromName) { setLoopBpm(fromName); setLoopBpmSource('name'); }
            }
            // Apply loop to region if trim tool was active
            if (regions.current) {
                const list = regions.current.getRegions();
                const trimRegion = list.find((r: any) => r.id === 'trim-region');
                if (trimRegion) trimRegion.setOptions({ loop: true });
            }
        } else if (activeTool === 'loop') {
            // Turning off loop tool: stop, rather than hand the loop over to the transport.
            if (looperRef.current?.isPlaying) {
                looperRef.current.stop();
                setIsPlaying(false);
            }
            setIsLooping(false);
            if (wavesurfer.current) {
                wavesurfer.current.pause();
                wavesurfer.current.setVolume(1.0); // Reset volume to prevent stuck mutes
            }
            if (regions.current) {
                const list = regions.current.getRegions();
                const trimRegion = list.find((r: any) => r.id === 'trim-region');
                if (trimRegion) trimRegion.setOptions({ loop: false });
            }
        }
    };

    /*
     * Nothing is being auditioned any more. Every tool that previews loads a processed
     * copy under the wave and raises its own flag; if the flag survives the edit that
     * ends the preview, the tool re-opens still claiming to be in preview — which is
     * what the EQ walk saw after "Apply & Switch".
     */
    const clearPreviewFlags = () => {
        setIsPreviewing(false);
        setIsPreviewingEQ(false);
        setIsPreviewingLimiter(false);
        setDenoisePreviewKey(null);
        setNormalizePreviewKey(null);
        setIsPreviewingCut(false);
        setIsPreviewingLoop(false);
        setPitchPreview(null);
        setPreviewDuration(null);
        setPreviewLoaded(false);
        previewLoopBufferRef.current = null;
        setMangleTake(null);
    };

    /*
     * Put one tool's controls back to their defaults. Called after an apply: the
     * settings have become audio, so leaving them on screen would both re-offer work
     * that is already done and keep the tool's dot lit in the selector. With
     * `editTool` for `change`, it is the user's own reset, which undo takes back.
     */
    const resetToolState = (tool: ToolId, change: typeof setTool = setTool) => {
        switch (tool) {
            case 'trim':
                setFadeIn(0);
                setFadeOut(0);
                setHasTrimInteracted(false);
                break;
            case 'automation':
                change('automationPoints', NONE);
                break;
            case 'eq':
                setEqLow(0); setEqMid(0); setEqHigh(0);
                setAdvancedEQBands(new Array(10).fill(0));
                change('eqRegions', NONE);
                break;
            case 'limiter':
                setLimiterThreshold(-6);
                setLimiterCeiling(-0.3);
                break;
            case 'pitch':
                setPitchSemitones(0);
                setDetectedPitch(null);
                change('pitchRegions', NONE);
                break;
            case 'cutter':
                change('cutRegions', NONE);
                break;
            case 'normalize':
                change('normalizeRegions', NONE);
                break;
            case 'denoise':
                // Back to the last Apply, which is where an Apply has just left it.
                revertDenoise(change);
                break;
            case 'loop':
                // The trim is inside the loop now, so the trim flag goes with it.
                setLoopCrossfade(0.2);
                setLoopFitTo42(false);
                setLoopBarCount(null);
                setLoopMarkers('keep');
                setSyncFadePerBeat(0);
                setHasLoopInteracted(false);
                setHasTrimInteracted(false);
                break;
            default:
                break;
        }
        clearPreviewFlags();
    };

    const handleDiscardChanges = async () => {
        setFadeIn(0);
        setFadeOut(0);
        setHasTrimInteracted(false);
        if (originalBuffer) {
            setRegionState({ start: 0, end: originalBuffer.duration });
        }
        editTool('automationPoints', NONE);
        setEqLow(0);
        setEqMid(0);
        setEqHigh(0);
        setAdvancedEQBands(new Array(10).fill(0));
        editTool('eqRegions', NONE);
        setLimiterThreshold(-6);
        setLimiterCeiling(-0.3);
        setNormalizationLevel(-1); // Reset normalize tool state
        editTool('normalizeRegions', NONE);
        revertDenoise(editTool);
        editTool('cutRegions', NONE);
        setLoopCrossfade(0.2);
        setLoopFitTo42(false);
        setLoopBarCount(null);
        setLoopMarkers('keep');
        setSyncFadePerBeat(0);
        setHasLoopInteracted(false);
        editTool('pitchRegions', NONE);
        setPitchSemitones(0);
        editTool('slicePoints', initialSlicePoints);
        editTool('tempo', initialTempo);

        setIsPreviewing(false);
        setIsPreviewingEQ(false);
        setIsPreviewingLimiter(false);
        setDenoisePreviewKey(null);
        setNormalizePreviewKey(null);
        setIsPreviewingCut(false);
        setIsPreviewingLoop(false);
        setMangleTake(null);

        if (currentBlob && wavesurfer.current) {
            setIsPlaying(false);
            await loadSourceBlob(currentBlob);
        }

        if (pendingTool !== undefined) {
            executeToolSwitch(pendingTool);
        }
        setPendingTool(undefined);
    };


    // Playhead Seeking State
    // const [seekHover, setSeekHover] = useState<{ x: number, time: number } | null>(null);

    // Legacy Volume Selection (Removed)
    // const [selectedRegionId, setSelectedRegionId] = useState<string | null>(null);
    // const [volumeGain, setVolumeGain] = useState(0); 

    // UI States

    const [selectedVersionIds, setSelectedVersionIds] = useState<Set<string>>(new Set());
    const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
    const [historyTab, setHistoryTab] = useState<'versions' | 'actions'>('versions');
    const [showCleanVersions, setShowCleanVersions] = useState(false);
    const [keepOriginal, setKeepOriginal] = useState(true);
    /** `versions[0]` is the original (utils/versionHistory.ts). */
    const versionsToClean = (withOriginal: boolean) => versions.filter((v, i) => v.id !== activeVersionId && !(withOriginal && i === 0));
    const [showMoveConfirm, setShowMoveConfirm] = useState(false);
    // "Save copy to pool" with an unapplied trim/fade: the copy can carry it or not,
    // and the file on screen is not touched either way.
    const [showPoolCopyPrompt, setShowPoolCopyPrompt] = useState(false);
    /** Settings the commit button can't save, listed when it was pressed. Null: no prompt. */
    type UnappliedTool = { tool: Exclude<ToolId, null>; detail: string };
    const [unappliedPrompt, setUnappliedPrompt] = useState<UnappliedTool[] | null>(null);
    const [isPreviewing, setIsPreviewing] = useState(false);
    const [isPreviewingLoop, setIsPreviewingLoop] = useState(false);

    const isMounted = useRef(false);
    /** The version being loaded or on screen, for the async steps of loading one. */
    const currentBlobRef = useRef<Blob | null>(null);
    const initTimeout = useRef<NodeJS.Timeout | null>(null);
    const playbackStartTimeRef = useRef(0);
    const isPausingRef = useRef(false);
    const pauseTimeRef = useRef(0);
    const pauseTimeoutRef = useRef<NodeJS.Timeout | null>(null);
    const [isPausing, setIsPausing] = useState(false);

    /*
     * The transport flags are cleared here and nowhere else.
     *
     * `isPlaying` used to be reset only by WaveSurfer's 'pause' event, and that
     * event does not arrive on the two paths that matter: a teardown (the handler
     * sits behind `isMounted`, which the cleanup clears first) and a `pause()` on an
     * instance that is already paused (both backends return before emitting). So the
     * reload that follows an apply came up with `isPlaying` stuck true — the button
     * read PAUSE, and pressing it only re-ran the fade-out on an idle instance, which
     * emitted nothing. The editor could not be played again for the rest of the
     * session. Anything that destroys or replaces the instance calls this.
     */
    const resetTransportState = useCallback(() => {
        looperRef.current?.stop(0);
        // A new instance isn't muted: A/B ends with the old one.
        abRef.current?.stop(0);
        abArmedRef.current = false;
        setAbTool(null);
        setHearOriginal(false);
        if (pauseTimeoutRef.current) {
            clearTimeout(pauseTimeoutRef.current);
            pauseTimeoutRef.current = null;
        }
        isPausingRef.current = false;
        setIsPausing(false);
        setIsPlaying(false);
    }, []);

    // Mark dirty on changes (deprecated logic, isDirty is now dynamic)
    const handleDirtyChange = () => {
        // Obsolete
    };

    // Rename state
    const [isRenaming, setIsRenaming] = useState(false);
    const [renameValue, setRenameValue] = useState("");

    const handleRenameSubmit = () => {
        if (renameValue.trim() && renameValue !== slot.name && onRenameFile && slot.fileId) {
            onRenameFile(slot.fileId, renameValue.trim());
        }
        setIsRenaming(false);
    };

    const handleRenameKeyDown = (e: React.KeyboardEvent) => {
        if (e.key === 'Enter') handleRenameSubmit();
        if (e.key === 'Escape') setIsRenaming(false);
    };
    // Re-initialize when currentBlob changes (e.g. loading a version)
    useEffect(() => {
        isMounted.current = true;
        currentBlobRef.current = currentBlob;
        // The tools wait for the new audio: an edit made now would be an edit of the old one.
        setOriginalBuffer(null);
        // Whatever was being auditioned, this blob is not it.
        clearPreviewFlags();

        if (initTimeout.current) clearTimeout(initTimeout.current);
        initTimeout.current = setTimeout(() => {
            initEditor();
        }, 100);

        return () => {
            isMounted.current = false;
            if (initTimeout.current) clearTimeout(initTimeout.current);
            if (wavesurfer.current) {
                try { wavesurfer.current.destroy(); } catch (e) { console.warn(e); }
                wavesurfer.current = null;
            }
            resetTransportState();
            if (previewAudio) {
                try { 
                    previewAudio.pause(); 
                    previewAudio.src = ""; 
                } catch (e) { console.warn("Cleanup previewAudio fail", e); }
            }
        };
    }, [currentBlob]); // Depend on currentBlob, not slot.blob directly

    // What was done to the version on screen
    useEffect(() => {
        const currentVersion = versions.find(v => v.id === loadedVersionId);
        if (currentVersion?.processing) {
            setHasNormalized(currentVersion.processing.includes('normalized'));
            setHasTrimmed(currentVersion.processing.includes('trimmed'));
        } else {
            setHasNormalized(false);
            setHasTrimmed(false);
        }
    }, [loadedVersionId, versions]);

    // The tools start over with each version. Not when another one is only deleted or added.
    useEffect(() => {
        setFadeIn(0);
        setFadeOut(0);
        setPitchPreview(null);
        setIsPreviewing(false);
        setPreviewDuration(null);
        // New audio: its tempo is found again (from its tempo tag or name) on the next visit.
        setLoopBpm(null);
        setLoopBpmSource('');
        setLoopBarCount(null);
        setHasTrimInteracted(false);
    }, [currentBlob, loadedVersionId]);

    // If slot.blob changes from parent (e.g. external update?), sync it.
    useEffect(() => {
        if (slot.blob !== currentBlob) {
            setCurrentBlob(slot.blob);
        }
    }, [slot.blob]);

    // Sync Active Version from Parent
    useEffect(() => {
        if (activeVersionId !== loadedVersionId) {
            setLoadedVersionId(activeVersionId);
        }
    }, [activeVersionId]);

    // Robust Trim Region Visibility Sync
    useEffect(() => {
        if (regions.current) {
            const list = regions.current.getRegions();
            const r = list.find((reg: any) => reg.id === 'trim-region');
            if (r) {
                if (activeTool === 'trim') {
                    r.setOptions({
                        color: 'rgba(255, 255, 255, 0.1)',
                        resize: true,
                        drag: true,
                        loop: isLooping // Restore region loop if tool active
                    });
                } else {
                    r.setOptions({
                        color: 'transparent',
                        resize: false,
                        drag: false,
                        loop: false // Disable region loop when switching tools
                    });
                }
            }
        }
    }, [activeTool, editorDuration, isLooping]);

    /*
     * `regionState` is the selection on screen; WaveSurfer's region is what apply,
     * save and the looper read. Several setters (Reset Tool, Discard, the fade
     * handles) only touched the first, so after a reset the overlay showed the
     * whole file while the old trim was still the one that got cut and looped.
     * Every change to `regionState` now reaches the region.
     */
    useEffect(() => {
        const { start, end } = regionState;
        if (!(end > start)) return;
        // Under a preview the wave is a processed copy: keep the selection for when
        // it comes back (the 'ready' handler re-hangs it), but leave the region alone.
        editRegionRef.current = { start, end };
        if (isPreviewLoadedRef.current) return;
        const r = regions.current?.getRegions?.().find((reg: { id?: string }) => reg.id === 'trim-region');
        if (r && (Math.abs(r.start - start) > 1e-6 || Math.abs(r.end - end) > 1e-6)) r.setOptions({ start, end });
    }, [regionState]);

    useEffect(() => {
        // zoom() throws while a blob is loading (nothing decoded yet). The 'ready'
        // handler fits the zoom once it has loaded, so skipping here loses nothing.
        if (wavesurfer.current?.getDecodedData()) {
            wavesurfer.current.zoom(zoom);
        }
    }, [zoom]);

    useEffect(() => {
        if (wavesurfer.current) {
            wavesurfer.current.setOptions({ barHeight: vZoom });
        }
    }, [vZoom]);

    useEffect(() => {
        waveHeightRef.current = waveHeight;
        if (wavesurfer.current) {
            wavesurfer.current.setOptions({ height: waveHeight });
        }
        if (!waveHeightSet.current) { waveHeightSet.current = true; return; }
        try { localStorage.setItem(WAVE_HEIGHT_KEY, String(waveHeight)); } catch { /* not critical */ }
    }, [waveHeight]);

    useEffect(() => {
        if (wavesurfer.current) {
            const isStereo = (originalBuffer?.numberOfChannels || 0) > 1;
            const inStereoTool = activeTool === 'stereo';

            if (inStereoTool && isStereo) {
                const options = [
                    { waveColor: 'rgba(0, 163, 255, 0.5)', progressColor: '#00A3FF', overlay: !stereoSplitView }, // L - Blue
                    { waveColor: 'rgba(255, 185, 0, 0.5)', progressColor: '#FFB900', overlay: !stereoSplitView }  // R - Yellow
                ];
                wavesurfer.current.setOptions({ splitChannels: options as any });
            } else {
                wavesurfer.current.setOptions({
                    splitChannels: false as any,
                    waveColor: 'rgba(255, 185, 0, 0.5)',
                    progressColor: '#FFDF9B'
                });
            }
        }
    }, [activeTool, stereoSplitView, originalBuffer]);


    // Handle container resize to update minZoom and potentially adjust current zoom
    useEffect(() => {
        if (!scrollContainerRef.current) return;

        const observer = new ResizeObserver((entries) => {
            const entry = entries[0];
            if (entry && editorDuration > 0) {
                const newWidth = entry.contentRect.width;
                const newFitZoom = (newWidth - 16) / editorDuration;

                setMinZoom(newFitZoom);
                setViewportWidth(newWidth);

                // If we were at "Fit View" (using old minZoom), sync with the new one
                setZoom(prevZoom => {
                    // Check if current zoom is within 5% of previous minZoom to assume it was "fitted"
                    const wasFitted = Math.abs(prevZoom - minZoom) < (minZoom * 0.05);
                    if (wasFitted || prevZoom < newFitZoom) {
                        return newFitZoom;
                    }
                    return prevZoom;
                });
            }
        });

        observer.observe(scrollContainerRef.current);
        return () => observer.disconnect();
    }, [editorDuration, minZoom]);

    // Refs for state accessible in event listeners
    const isLoopingRef = useRef(false);
    const activeToolRef = useRef<ToolId>(activeTool);
    const wavesurferRef = useRef<WaveSurfer | null>(null);
    const regionsRef = useRef<any>(null); // Keep track of regions plugin

    // Update refs when state changes
    useEffect(() => {
        isLoopingRef.current = isLooping;
    }, [isLooping]);

    useEffect(() => {
        activeToolRef.current = activeTool;
    }, [activeTool]);

    // Slices and tempo from the file, when a version is loaded. After an undo, the edits as they were.
    useEffect(() => {
        // Markers are the cuts between slices: the file's cue at 0 is the start, not a marker.
        const metaSlices = ((internalMetadata || metadata)?.slicePoints || []).filter(p => p > 0);
        const metaTempo = (internalMetadata || metadata)?.tempo || null;

        setInitialSlicePoints(metaSlices);
        setInitialTempo(metaTempo);
        // This runs for the old version too, before the new one is loaded: the parts wait for it.
        const savingFrom = denoiseSavingFromRef.current;
        if (savingFrom !== null && loadedVersionId !== savingFrom) {
            noiseVersionRef.current = loadedVersionId;
            denoiseSavingFromRef.current = null;
        }
        const keepNoise = denoiseSavingFromRef.current !== null || noiseVersionRef.current === loadedVersionId;
        if (trail.restore?.id === loadedVersionId) {
            edits.restore(trail.restore.history);
            settleDenoise(trail.restore.history.present);
        } else {
            edits.reset(e => editsInFile(e, metaSlices, metaTempo, keepNoise));
            if (!keepNoise) settleDenoise({ noiseRegions: NONE, denoiseRegions: NONE });
        }
    }, [activeVersionId, loadedVersionId, currentBlob, internalMetadata, metadata?.slicePoints, metadata?.tempo]);

    const initEditor = async () => {
        if (!containerRef.current || !currentBlob || !isMounted.current) return;

        // Extract metadata from blob if possible
        if (currentBlob instanceof File || currentBlob instanceof Blob) {
            const file = currentBlob instanceof File ? currentBlob : new File([currentBlob], 'temp.wav', { type: 'audio/wav' });
            const meta = await readWavMetadata(file);
            if (currentBlobRef.current !== currentBlob) return;
            // Null too: a file without tags falls back to the project's, not to the version before it.
            setInternalMetadata(meta);
        }

        // Cleanup old
        if (wavesurfer.current) {
            wavesurfer.current.destroy();
            wavesurfer.current = null;
        }
        // Unconditional: the instance about to be built is not playing, whatever the
        // last one was doing when it went away. This used to sit inside the branch
        // above, so it was skipped exactly when it mattered — the effect cleanup has
        // already nulled the ref by the time this runs.
        resetTransportState();

        // A new blob is new audio: the previous selection means nothing against it.
        // (A preview round-trip does not come through here, which is what lets the
        // 'ready' handler tell the two cases apart.)
        editRegionRef.current = null;
        setPreviewLoaded(false);

        try {
            const blobUrl = URL.createObjectURL(currentBlob);

            const ws = WaveSurfer.create({
                container: containerRef.current,
                waveColor: 'rgba(255, 185, 0, 0.5)', // More transparent yellow
                progressColor: '#FFDF9B',
                url: blobUrl,
                height: waveHeightRef.current,
                minPxPerSec: zoom,
                interact: true,
                dragToSeek: true, // Allow seeking on drag, disable region creation via dragging
                autoScroll: false,
                hideScrollbar: true,
                barHeight: vZoom,
                splitChannels: (activeTool === 'stereo' && (originalBuffer?.numberOfChannels || 0) > 1) ? [
                    { waveColor: 'rgba(0, 163, 255, 0.5)', progressColor: '#00A3FF', overlay: !stereoSplitView },
                    { waveColor: 'rgba(255, 185, 0, 0.5)', progressColor: '#FFB900', overlay: !stereoSplitView }
                ] as any : false,
            });


            wavesurfer.current = ws;
            wavesurferRef.current = ws;

            ws.on('error', (err: any) => {
                if (!isMounted.current) return;
                if (typeof err === 'string' && err.includes('not initialized')) return;
                console.error("WaveSurfer Error:", err);
            });

            ws.on('timeupdate', (time) => {
                if (isMounted.current) setCurrentTime(time);
            });

            // A redraw (a zoom, a resize) moves WaveSurfer's own scroll to keep its cursor in
            // place on screen. The overlays scroll with our container, which keeps the mouse
            // point or the middle in place instead, and syncs WaveSurfer only on its own scroll
            // events. Without this the wave slides out from under the markers and slices.
            ws.on('redrawcomplete', () => handleEditorScroll());

            // Disable dragSelection to prevent manual region creation
            const wsRegions = ws.registerPlugin(RegionsPlugin.create());
            regions.current = wsRegions;
            regionsRef.current = wsRegions;

            ws.on('ready', () => {
                if (!isMounted.current) return;
                const duration = ws.getDuration();
                setEditorDuration(duration);

                // Auto-Fit Initial Zoom
                if (scrollContainerRef.current) {
                    const width = scrollContainerRef.current.clientWidth;
                    const fitZoom = (width - 16) / duration;
                    setMinZoom(fitZoom);
                    setZoom(fitZoom);
                    ws.zoom(fitZoom);
                }

                // A preview is loaded: this wave is a processed copy and its duration
                // is not the file's. Show no region rather than a wrong one, and leave
                // the selection and `regionState` exactly as the user left them.
                if (isPreviewLoadedRef.current) {
                    wsRegions.clearRegions();
                    return;
                }

                let { start: rStart, end: rEnd } = defaultSelection(duration);

                // Coming back from a preview, the file has not changed — re-hang the
                // selection the user made. `editRegionRef` is nulled by initEditor, so
                // a genuinely new blob still gets the default region above.
                const saved = editRegionRef.current;
                if (saved && saved.end <= duration + 0.01 && saved.end > saved.start) {
                    rStart = Math.max(0, saved.start);
                    rEnd = Math.min(saved.end, duration);
                }

                // Clear any existing regions before adding default
                wsRegions.clearRegions();

                // Add Trim Region
                wsRegions.addRegion({
                    id: 'trim-region',
                    start: rStart,
                    end: rEnd,
                    color: 'rgba(255, 255, 255, 0.1)',
                    drag: false,
                    resize: true // Keep resize enabled for the main trim tool
                });
                setRegionState({ start: rStart, end: rEnd });
                editRegionRef.current = { start: rStart, end: rEnd };
            });


            // --- ROBUST REGION LOGIC ---
            // Sync State
            wsRegions.on('region-update', (r: any) => {
                if (r.id === 'trim-region') {
                    setRegionState({ start: r.start, end: r.end });
                    editRegionRef.current = { start: r.start, end: r.end };
                }
            });

            wsRegions.on('region-updated', (r: any) => {
                if (r.id === 'trim-region') {
                    setRegionState({ start: r.start, end: r.end });
                    editRegionRef.current = { start: r.start, end: r.end };
                    setHasTrimInteracted(true);
                    if (isMounted.current) handleDirtyChange();
                } else {
                    // Volume Selection Deprecated
                    // Automation handled via overlay
                }
            });

            // Clear selection on background click (handled by interaction handler below or WaveSurfer default?)
            // WaveSurfer default interaction handles seek.
            // We need to listen to 'interaction' to clear volume selection if strictly outside.
            // Implementation: If we start a new region drag, 'region-created' fires.
            ws.on('interaction', () => {
                // If we just clicked (not dragged), we might want to clear selection?
                // Actually, dragging creates a region. Clicking moves playhead.
                // If we click elsewhere, we should probably deselect volume region?
                // Let's rely on manual "Cancel" or creating a new one for now to be safe.
                // But user said: "just clicking in the waveform changes the playhead position."
                // So we should probably clear selection if they click away.
            });

            wsRegions.on('region-created', (r: any) => {
                if (r.id !== 'trim-region') {
                    // Deprecated: Remove immediately if created by mistake
                    r.remove();
                }
            });


            // GAPLESS LOOPING: Trigger immediately when leaving the region
            wsRegions.on('region-out', (r: any) => {
                // Only force loop to region start if TRIM TOOL is active
                // The looper moves the cursor with setTime, which fires this too: leave it be.
                if (looperRef.current?.isPlaying) return;
                if (r.id === 'trim-region' && isLoopingRef.current && isMounted.current && activeToolRef.current === 'trim') {
                    // Force seek to start and play range for gapless loop
                    ws.play(r.start, r.end);
                }
            });



            ws.on('play', () => {
                if (isMounted.current) {
                    playbackStartTimeRef.current = performance.now();
                    setIsPlaying(true);
                }
                if (abArmedRef.current) void abRef.current?.play(ws.getCurrentTime());
            });
            // A click on the wave or a loop's wrap while A/B plays: both takes go on from there.
            ws.on('seeking', (time) => {
                if (abArmedRef.current && abRef.current?.isPlaying) void abRef.current.play(time);
            });
            ws.on('pause', () => {
                abRef.current?.stop();
                if (!isMounted.current) return;
                // WaveSurfer handing the transport to the looper (loop switched on
                // mid-play): the media 'pause' lands after the looper has started.
                if (looperRef.current?.isPlaying) return;
                setIsPlaying(false);
            });
            // FINISH HANDLER: Check if we need to loop (Edge case where region ends at file end)
            ws.on('finish', () => {
                if (isLoopingRef.current && isMounted.current) {
                    // If TRIM tool is active, loop the region
                    if (activeToolRef.current === 'trim' && regionsRef.current) {
                        const list = regionsRef.current.getRegions();
                        const trimRegion = list.find((r: any) => r.id === 'trim-region');

                        if (trimRegion) {
                            ws.play(trimRegion.start, trimRegion.end);
                            return;
                        }
                    }
                    // Otherwise (or fallback), loop full file
                    ws.play(0);
                } else if (isMounted.current) {
                    setIsPlaying(false);
                }
            });

            // Load Buffer
            const arrayBuffer = await currentBlob.arrayBuffer();
            if (!isMounted.current) return;
            const ctx = new AudioContext();
            const decoded = await ctx.decodeAudioData(arrayBuffer);
            ctx.close();
            // A long file can still be decoding when another version is loaded.
            if (currentBlobRef.current === currentBlob) setOriginalBuffer(decoded);

        } catch (e) {
            console.error(e);
            if (isMounted.current) showToast("Init Failed: " + e, 'error');
        }
    };

    // Global Player Integration & Fade Volume Logic
    useEffect(() => {
        stopGlobalPlayer();
        return () => {
            if (rafRef.current) cancelAnimationFrame(rafRef.current);
            looperRef.current?.dispose();
            looperRef.current = null;
            abRef.current?.dispose();
            abRef.current = null;
        };
    }, []);

    const updateVolume = () => {
        if (!wavesurfer.current) {
            // No instance left to fade. Drop the flags rather than leave the ramp
            // half-run — this is the frame on which the stuck PAUSE used to be born.
            if (isPausingRef.current) resetTransportState();
            return;
        }

        // Looping: the audio runs on Web Audio, so bring the cursor to it.
        const loop = looperRef.current;
        if (loop?.isPlaying) wavesurfer.current.setTime(loop.position());

        const currentTime = wavesurfer.current.getCurrentTime();
        // Fades are relative to region start
        const relativeTime = currentTime - regionState.start;
        const regionDuration = regionState.end - regionState.start;

        let volume = 1;

        // Apply Fade In (Sine Ease)
        if (relativeTime < 0 || relativeTime > regionDuration) {
            volume = 1;
        } else {
            if (fadeIn > 0 && relativeTime < fadeIn) {
                const t = relativeTime / fadeIn;
                volume = 0.5 * (1 - Math.cos(t * Math.PI));
            }
            else if (fadeOut > 0 && relativeTime > (regionDuration - fadeOut)) {
                const timeLeft = regionDuration - relativeTime;
                const t = timeLeft / fadeOut;
                volume = 0.5 * (1 - Math.cos(t * Math.PI));
            }
        }

        if (loop?.isPlaying) {
            // The looper ramps its own starts and stops; only the fades come from here.
            loop.setVolume(volume);
            if (isPlaying) rafRef.current = requestAnimationFrame(updateVolume);
            return;
        }

        // Micro-Fade In (15ms) to prevent clicks
        const timeSinceStart = (performance.now() - playbackStartTimeRef.current) / 1000;
        if (timeSinceStart < 0.015) {
            volume *= (timeSinceStart / 0.015);
        }

        // Micro-Fade Out (10ms) to prevent pops on pause
        if (isPausingRef.current) {
            const timeSincePause = (performance.now() - pauseTimeRef.current) / 1000;
            const fadeDuration = 0.010; // 10ms
            const progress = Math.max(0, 1 - (timeSincePause / fadeDuration));
            volume *= progress;

            if (progress <= 0) {
                wavesurfer.current.pause();
                isPausingRef.current = false;
                setIsPausing(false);
                // The timer stays: it is `triggerSafePause`'s callback, the load the pause
                // was for. Cleared here, a Preview pressed during playback only stopped it,
                // whenever a frame fell between the fade's end and the timer.
                return;
            }
        }

        wavesurfer.current.setVolume(volume);

        if (isPlaying || isPausingRef.current) {
            rafRef.current = requestAnimationFrame(updateVolume);
        }
    };

    // Watch playback state to start/stop volume loop
    useEffect(() => {
        if (isPlaying || isPausing) {
            updateVolume();
        } else {
            if (rafRef.current) cancelAnimationFrame(rafRef.current);
        }
        return () => {
            if (rafRef.current) cancelAnimationFrame(rafRef.current);
        };
    }, [isPlaying, isPausing, fadeIn, fadeOut]);



    /** Normalize's or EQ's parts, or Denoise's picked slices, while that tool is open: Loop plays only them. */
    const loopParts: Span[] = (activeTool === 'normalize' ? normalizeRegions : activeTool === 'eq' ? eqRegions : activeTool === 'denoise' ? denoiseRegions : NONE)
        .map(r => ({ start: r.start, end: r.end }));
    const loopPartsRef = useRef(loopParts);
    loopPartsRef.current = loopParts;
    const loopPartsKey = JSON.stringify(loopParts);

    /*
     * What a looped play would loop: the rendered crossfade while the loop tool
     * previews it, Normalize's or EQ's parts (during its preview, the preview and the
     * file, for Hear original), the selection in the trim and loop tools, the whole
     * file otherwise. Null when another tool's preview is under the wave — that audio
     * only exists as WaveSurfer's blob, so it loops the old way.
     */
    const loopSource = (): { takes: AudioBuffer[], spans: Span[], parts: boolean } | null => {
        const preview = previewLoopBufferRef.current;
        if (preview) return { takes: [preview], spans: [{ start: 0, end: preview.duration }], parts: false };
        const buffer = originalBufferRef.current;
        if (!buffer) return null;
        const tool = activeToolRef.current;
        const parts = loopPartsRef.current;
        if (parts.length) {
            if (!isPreviewLoadedRef.current) return { takes: [buffer], spans: parts, parts: true };
            const ab = abTakesRef.current;
            return ab && ab.tool === tool ? { takes: ab.takes, spans: parts, parts: true } : null;
        }
        if (isPreviewLoadedRef.current) return null;
        if (tool === 'trim' || tool === 'loop') return { takes: [buffer], spans: [getEditRegion()], parts: false };
        return { takes: [buffer], spans: [{ start: 0, end: buffer.duration }], parts: false };
    };

    /** Starts looped playback at `from`. False when there is nothing it can loop. */
    const startLooper = (from: number): boolean => {
        const src = loopSource();
        if (!src) return false;
        if (wavesurfer.current?.isPlaying()) wavesurfer.current.pause();
        isPausingRef.current = false;
        setIsPausing(false);
        if (src.parts) {
            // From outside the parts it starts at the next one.
            void looper().playParts(src.takes, src.spans, from, hearOriginalRef.current ? 1 : 0);
        } else {
            // Play from outside the selection starts at the selection, as it always has.
            // (A click on the wave while looping goes through seekEditor and plays in.)
            const { start, end } = src.spans[0];
            void looper().play(src.takes[0], start, end, from >= start && from < end ? from : start);
        }
        setIsPlaying(true);
        return true;
    };

    /** A Normalize, EQ or Denoise preview just loaded: with Loop on and parts on the wave, the looper plays them, else WaveSurfer plays. */
    const playPreview = () => {
        const ws = wavesurfer.current;
        if (!ws) return;
        if (isLoopingRef.current && startLooper(ws.getCurrentTime())) return;
        void ws.play();
    };

    // Anything that stops the transport stops the looper.
    useEffect(() => {
        if (!isPlaying) looperRef.current?.stop();
    }, [isPlaying]);

    // Dragging the selection or a part, or switching tools, moves the loop while it plays.
    useEffect(() => {
        const loop = looperRef.current;
        if (!loop?.isPlaying) return;
        const src = loopSource();
        if (!src) {
            loop.stop();
            setIsPlaying(false);
        } else if (src.parts) {
            if (loop.playsParts) loop.setParts(src.spans);
            else void loop.playParts(src.takes, src.spans, loop.position(), hearOriginalRef.current ? 1 : 0);
        } else if (loop.playsParts) {
            void loop.play(src.takes[0], src.spans[0].start, src.spans[0].end, loop.position());
        } else {
            loop.setLoop(src.spans[0].start, src.spans[0].end);
        }
        // loopSource reads refs only; these three are what move the loop.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [regionState, activeTool, loopPartsKey]);

    // The loop button mid-play: hand the transport over without stopping the sound.
    useEffect(() => {
        const ws = wavesurfer.current;
        if (!ws) return;
        const loop = looperRef.current;
        if (isLooping) {
            if (ws.isPlaying() && !isPausingRef.current) startLooper(ws.getCurrentTime());
        } else if (loop?.isPlaying) {
            const at = loop.position();
            loop.stop();
            ws.setTime(at);
            const r = activeToolRef.current === 'trim' ? getEditRegion() : null;
            void ws.play(at, r && at < r.end ? r.end : undefined);
        }
        // Runs on the button only; the helpers read refs.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [isLooping]);

    // Auto-Loop Switch Logic
    useEffect(() => {
        if (activeTool === 'loop' && !isLooping) {
            setIsLooping(true);
            if (regions.current) {
                const list = regions.current.getRegions();
                if (list.length > 0) {
                    list[0].setOptions({ loop: true, drag: true, resize: !loopFitTo42 });
                }
            }
        }
    }, [activeTool, loopFitTo42]);

    // Enforce 42s Fit Logic
    useEffect(() => {
        if (!loopFitTo42 || !originalBuffer || !regions.current) return;

        const list = regions.current.getRegions();
        const trimRegion = list.find((r: any) => r.id === 'trim-region');
        if (!trimRegion) return;

        // Target length = 42 + xfade
        const targetLen = 42 + loopCrossfade;
        const currentLen = trimRegion.end - trimRegion.start;

        if (Math.abs(currentLen - targetLen) > 0.001) {
            let newEnd = trimRegion.start + targetLen;
            let newStart = trimRegion.start;

            if (newEnd > originalBuffer.duration) {
                newEnd = originalBuffer.duration;
                newStart = Math.max(0, newEnd - targetLen);
            }

            trimRegion.setOptions({ start: newStart, end: newEnd, resize: false, drag: true });
            setRegionState({ start: newStart, end: newEnd });
        }
    }, [loopFitTo42, loopCrossfade, originalBuffer]);

    // ----- Loop tool: tempo -----

    /** Puts the selection at [start, start + length), kept inside the file. */
    const placeSelection = (start: number, length: number) => {
        const dur = originalBuffer?.duration ?? 0;
        if (!dur) return;
        const len = Math.min(length, dur);
        let s = Math.max(0, start), e = s + len;
        if (e > dur) { e = dur; s = Math.max(0, e - len); }
        setRegionState({ start: s, end: e });
        setHasTrimInteracted(true);
    };

    /*
     * BPM Sync with bars locked: the selection is exactly N bars at the BPM, and
     * follows it when the BPM changes. (The fade lives inside it, so it adds nothing.)
     */
    useEffect(() => {
        if (activeTool !== 'loop' || loopMode !== 'bpm' || !loopBarCount || !loopBpm || !originalBuffer) return;
        const music = loopBarCount * barSeconds(loopBpm);
        if (music > originalBuffer.duration + 1e-6) { setLoopBarCount(null); return; }
        const { start, end } = getEditRegion();
        if (Math.abs(end - start - music) < 1e-6) return;
        placeSelection(start, music);
        // getEditRegion/placeSelection read the selection at the time; these are the inputs.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [activeTool, loopMode, loopBarCount, loopBpm, originalBuffer]);

    /** The bar counts offered, and whether `n` fits the file and the device's 42 s. */
    const LOOP_BAR_CHOICES = [1, 2, 4, 8, 16];
    const barsFit = (n: number) => !!loopBpm && n * barSeconds(loopBpm) <= Math.min(42, originalBuffer?.duration ?? 0) + 1e-6;

    const handleLoopMode = async (mode: 'free' | 'bpm') => {
        if (mode === loopMode) return;
        if (isPreviewingLoop && currentBlob) {
            await loadSourceBlob(currentBlob);
            setIsPreviewingLoop(false);
        }
        setLoopMode(mode);
        setHasLoopInteracted(true);
        if (mode === 'bpm') {
            setLoopFitTo42(false);
            setSyncFadePerBeat(0); // off unless asked for
            // Lock to the bar count nearest the selection, if there is a tempo to count in.
            if (loopBpm) {
                const { start, end } = getEditRegion();
                const bars = (end - start) / barSeconds(loopBpm);
                const pick = LOOP_BAR_CHOICES.filter(barsFit)
                    .reduce<number | null>((a, n) => (a === null || Math.abs(Math.log2(n / bars)) < Math.abs(Math.log2(a / bars)) ? n : a), null);
                setLoopBarCount(pick);
            }
        } else {
            setLoopBarCount(null);
        }
    };

    const setLoopTempo = (bpm: number | null, source: string) => {
        setLoopBpm(bpm === null ? null : Math.min(LOOP_BPM_MAX, Math.max(LOOP_BPM_MIN, bpm)));
        setLoopBpmSource(source);
        setHasLoopInteracted(true);
    };

    /** Tempo from the audio: the selection, or the whole file when the selection is under 2 s. */
    const handleDetectTempo = () => {
        const buf = originalBuffer;
        if (!buf) return;
        const { start, end } = getEditRegion();
        const sr = buf.sampleRate;
        const channels = Array.from({ length: Math.min(2, buf.numberOfChannels) }, (_, c) => buf.getChannelData(c));
        let from = Math.round(start * sr), to = Math.round(end * sr);
        if ((to - from) / sr < 2) { from = 0; to = buf.length; }
        const est = estimateTempo(channels, sr, from, to);
        if (!est) { showToast('Too short to find a tempo', 'error'); return; }
        // Loops are cut to the bar: if this one is within a hair of whole bars, take that tempo.
        const len = (to - from) / sr;
        const fit = fitTempoToLength(est.bpm, len);
        const bpm = tidyBpm(fit ? fit.bpm : est.bpm);
        const sure = est.confidence >= 0.2;
        setLoopTempo(bpm, sure ? 'detected' : 'guess');
        // The selection was whole bars: lock to them (only when it was the selection analysed).
        if (fit && sure && to - from === Math.round(end * sr) - Math.round(start * sr)) setLoopBarCount(fit.bars);
        showToast(sure
            ? `Tempo ${bpm} BPM${fit ? ` (${fit.bars} bars)` : ''}. Half or double? Use ÷2 / ×2.`
            : `No clear beat: ${bpm} BPM is a guess`, sure ? 'success' : 'warning');
    };

    /** "My selection is a loop": the tempo that makes it whole bars, near the current BPM. */
    const handleTempoFromSelection = () => {
        const { start, end } = getEditRegion();
        const r = bpmFromLength(end - start, loopBpm);
        if (!r) { showToast('Selection too short or long for a tempo', 'error'); return; }
        setLoopTempo(Math.round(r.bpm * 100) / 100, 'selection');
        setLoopBarCount(Number.isInteger(r.bars) ? r.bars : null);
        if (Number.isInteger(r.bars)) setLoopFitTo42(false);
    };

    const handleLoopBars = (bars: number) => {
        setLoopFitTo42(false);
        setLoopBarCount(loopBarCount === bars ? null : bars);
        setHasLoopInteracted(true);
    };

    /** Moves the whole selection by one beat, to find the downbeat. */
    const handleNudgeBeat = (dir: -1 | 1) => {
        if (!loopBpm) return;
        const { start, end } = getEditRegion();
        placeSelection(start + dir * beatSeconds(loopBpm), end - start);
    };

    /** Moves the selection so it starts on the nearest clear hit (within half a beat). */
    const handleSnapToHit = () => {
        const buf = originalBuffer;
        if (!buf) return;
        const { start, end } = getEditRegion();
        const sr = buf.sampleRate;
        const reach = loopBpm ? beatSeconds(loopBpm) / 2 : 0.25;
        const left = buf.getChannelData(0);
        const right = buf.numberOfChannels > 1 ? buf.getChannelData(1) : left;
        // Analyse a little wider than the reach, so a hit right at its edge still has a run-up.
        const hits = detectHits([left, right], sr, {
            from: Math.max(0, Math.round((start - reach - 0.1) * sr)),
            to: Math.min(buf.length, Math.round((start + reach + 0.1) * sr)),
            sensitivity: 0.6,
        }).filter(h => Math.abs(h.start / sr - start) <= reach);
        if (!hits.length) { showToast('No hit near the start', 'warning'); return; }
        const strongest = Math.max(...hits.map(h => h.strength));
        const best = hits
            .filter(h => h.strength >= 0.4 * strongest)
            .reduce((a, b) => (Math.abs(b.start / sr - start) < Math.abs(a.start / sr - start) ? b : a));
        placeSelection(best.start / sr, end - start);
    };


    // Keyboard shortcuts
    useEffect(() => {
        const handleKeyDown = (e: KeyboardEvent) => {
            if (isCoveredRef.current) return;
            if (e.code === 'Space') {
                e.preventDefault();
                handlePlayPause();
            }
        };
        // Use capture to ensure we get it even if focus is wonky, 
        // OR rely on global window bubble.
        window.addEventListener('keydown', handleKeyDown);
        return () => window.removeEventListener('keydown', handleKeyDown);
    }, [isPlaying, isLooping]); // Depend on state for handlePlayPause closure

    // Zoom Handlers
    // Zoom Handlers
    const setZoomCentered = (newZoom: number, targetPx?: number) => {
        if (!scrollContainerRef.current || !wavesurfer.current) return;

        const clampedZoom = Math.max(newZoom, minZoom);
        const oldZoom = zoom;
        const scrollContainer = scrollContainerRef.current;
        const viewportWidth = scrollContainer.clientWidth;

        // Determine the point we want to keep fixed in the viewport
        // targetPx is the absolute pixel position across the whole contentWidth
        let fixedAbsPx: number;
        if (targetPx !== undefined) {
            fixedAbsPx = targetPx;
        } else {
            // Default: center of the current viewport
            fixedAbsPx = scrollContainer.scrollLeft + (viewportWidth / 2);
            // If playhead is visible, maybe center on playhead instead?
            // Actually, centering on viewport is more standard for slider zoom.
            const playheadPx = wavesurfer.current.getCurrentTime() * oldZoom;
            const isPlayheadVisible = playheadPx >= scrollContainer.scrollLeft && playheadPx <= (scrollContainer.scrollLeft + viewportWidth);
            if (isPlayheadVisible) {
                fixedAbsPx = playheadPx;
            }
        }

        // Calculate where that fixed point is relative to the viewport left edge
        const viewportRelativeOffset = fixedAbsPx - scrollContainer.scrollLeft;

        // Apply new zoom
        setZoom(clampedZoom);

        // Calculate new absolute pixel position for the same time point
        const timeAtFixedPoint = fixedAbsPx / oldZoom;
        const newAbsPx = timeAtFixedPoint * clampedZoom;

        // Adjust scroll to keep the relative offset the same
        const newScrollLeft = newAbsPx - viewportRelativeOffset;

        requestAnimationFrame(() => {
            if (scrollContainerRef.current) {
                scrollContainerRef.current.scrollLeft = Math.max(0, newScrollLeft);
            }
        });
    };

    const handleZoomIn = () => setZoomCentered(Math.min(zoom * 1.25, 500));
    const handleZoomOut = () => setZoomCentered(Math.max(zoom * 0.8, minZoom));

    const handleFitView = () => {
        if (!scrollContainerRef.current || !editorDuration) return;
        const width = scrollContainerRef.current.clientWidth;
        // Fit all: zoom = width / editorDuration
        const fitZoom = (width - 16) / editorDuration; // -16 for px-2 padding
        setMinZoom(fitZoom);
        setZoom(fitZoom);
        // Scroll to 0
        if (scrollContainerRef.current) scrollContainerRef.current.scrollLeft = 0;
    };

    const handleFitTrim = () => {
        if (!scrollContainerRef.current || !editorDuration) return;
        const width = scrollContainerRef.current.clientWidth;
        const regionDuration = regionState.end - regionState.start;
        if (regionDuration <= 0) return;

        // Add margin (90% usable width = 5% margin aside)
        // This ensures the region is comfortably visible
        const safeWidth = (width - 16) * 0.9;
        const newZoom = safeWidth / regionDuration;

        const finalZoom = Math.max(newZoom, minZoom);
        setZoom(finalZoom);

        // Scroll to center of region
        setTimeout(() => {
            if (scrollContainerRef.current) {
                const paddingOffset = 16; // px-4 = 16px
                const midpointTime = regionState.start + (regionDuration / 2);
                const midpointPx = (midpointTime * finalZoom) + paddingOffset;
                const targetScroll = midpointPx - (width / 2);
                scrollContainerRef.current.scrollLeft = Math.max(0, targetScroll);
            }
        }, 0);
    };

    const triggerSafePause = useCallback((callback?: () => void) => {
        if (pauseTimeoutRef.current) {
            clearTimeout(pauseTimeoutRef.current);
            pauseTimeoutRef.current = null;
        }

        if (looperRef.current?.isPlaying) {
            looperRef.current.stop();
            setIsPlaying(false);
            pauseTimeoutRef.current = setTimeout(() => {
                pauseTimeoutRef.current = null;
                if (callback) callback();
            }, 20); // the looper's 10 ms fade + buffer
            return;
        }

        if (!wavesurfer.current) {
            if (callback) callback();
            return;
        }

        if (wavesurfer.current.isPlaying()) {
            if (isPausingRef.current) return;
            setIsPausing(true);
            isPausingRef.current = true;
            pauseTimeRef.current = performance.now();

            pauseTimeoutRef.current = setTimeout(() => {
                pauseTimeoutRef.current = null;
                if (callback) callback();
            }, 20); // 10ms fade + 10ms buffer
        } else {
            if (callback) callback();
        }
    }, []);

    /*
     * Modifier + scroll over the wave:
     *   Ctrl  → horizontal zoom, anchored at the pointer
     *   Alt   → wave height (vertical zoom)
     *   Shift → amplitude (dB) zoom
     * Browsers turn Shift+wheel into a horizontal scroll (deltaX), so read
     * whichever axis moved.
     */
    const handleWheel = (e: WheelEvent) => {
        if (!e.ctrlKey && !e.altKey && !e.shiftKey) return;
        const raw = e.deltaY || e.deltaX;
        if (!raw) return;
        e.preventDefault();
        const dir = -Math.sign(raw);
        const factor = 1.1;

        if (e.ctrlKey) {
            let newZoom = zoom;
            if (dir > 0) newZoom = Math.min(zoom * factor, 1200); // Increased max zoom
            else newZoom = Math.max(zoom / factor, minZoom);

            if (scrollContainerRef.current) {
                const rect = scrollContainerRef.current.getBoundingClientRect();
                const mouseIdx = e.clientX - rect.left;
                const absolutePx = scrollContainerRef.current.scrollLeft + mouseIdx;
                setZoomCentered(newZoom, absolutePx);
            } else {
                setZoomCentered(newZoom);
            }
        } else if (e.altKey) {
            setWaveHeight(h => clampWaveHeight(dir > 0 ? h * factor : h / factor));
        } else {
            setVZoom(v => {
                const next = dir > 0 ? v * factor : v / factor;
                return Math.round(Math.min(V_ZOOM_MAX, Math.max(V_ZOOM_MIN, next)) * 100) / 100;
            });
        }
    };
    // The listener is bound once; it calls whatever handleWheel is current.
    const handleWheelRef = useRef(handleWheel);
    handleWheelRef.current = handleWheel;
    useEffect(() => {
        const el = scrollContainerRef.current;
        if (!el) return;
        const onWheel = (e: WheelEvent) => handleWheelRef.current(e);
        el.addEventListener('wheel', onWheel, { passive: false });
        return () => el.removeEventListener('wheel', onWheel);
    }, []);

    /*
     * Two fingers on the wave do what Ctrl and Shift+scroll do for a mouse:
     * spread them sideways to zoom in time around the point between them, up and
     * down for amplitude; move them together to pan (up and down scrolls the editor).
     */
    const pinchStart = useRef<{ zoom: number; vZoom: number; fraction: number } | null>(null);
    useTwoFingerGesture(scrollContainerRef, {
        onStart: ({ midX }) => {
            const el = scrollContainerRef.current;
            if (!el) return;
            const local = midX - el.getBoundingClientRect().left;
            const width = Math.max(viewportWidth, editorDuration * zoom);
            pinchStart.current = { zoom, vZoom, fraction: (el.scrollLeft + local) / width };
        },
        onMove: ({ scaleX, scaleY, midX }) => {
            const start = pinchStart.current, el = scrollContainerRef.current;
            if (!start || !el) return;
            const nextZoom = Math.min(1200, Math.max(minZoom, start.zoom * scaleX));
            setZoom(nextZoom);
            setVZoom(Math.round(Math.min(V_ZOOM_MAX, Math.max(V_ZOOM_MIN, start.vZoom * scaleY)) * 100) / 100);
            // Keep the spot that was between the fingers under them, once the new width is laid out.
            const width = Math.max(viewportWidth, editorDuration * nextZoom);
            const local = midX - el.getBoundingClientRect().left;
            requestAnimationFrame(() => { el.scrollLeft = Math.max(0, start.fraction * width - local); });
        },
        onEnd: () => { pinchStart.current = null; },
    });

    // Drag the wave's bottom edge to make it taller or shorter.
    const handleWaveResizeStart = (e: React.PointerEvent) => {
        e.preventDefault();
        const startY = e.clientY;
        const startH = waveHeight;
        const onMove = (ev: PointerEvent) => setWaveHeight(clampWaveHeight(startH + ev.clientY - startY));
        const onUp = () => {
            window.removeEventListener('pointermove', onMove);
            window.removeEventListener('pointerup', onUp);
            document.body.style.cursor = '';
        };
        document.body.style.cursor = 'ns-resize';
        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
    };

    const handlePlayPause = async () => {
        if (!wavesurfer.current) return;

        if (looperRef.current?.isPlaying) {
            looperRef.current.stop();
            setIsPlaying(false);
            return;
        }

        // Ask the instance, don't trust the flag. If the two disagree the flag is the
        // wrong one, and a stale `true` must not be allowed to swallow the click.
        const reallyPlaying = wavesurfer.current.isPlaying();
        if (reallyPlaying !== isPlaying) setIsPlaying(reallyPlaying);

        if (reallyPlaying) {
            if (isPausingRef.current) return;
            setIsPausing(true);
            isPausingRef.current = true;
            pauseTimeRef.current = performance.now();
        } else {
            // Cancel any pending pause
            if (pauseTimeoutRef.current) {
                clearTimeout(pauseTimeoutRef.current);
                pauseTimeoutRef.current = null;
            }
            setIsPausing(false);
            isPausingRef.current = false;
            const regionList = regions.current?.getRegions();
            const trimRegion = regionList?.find((r: any) => r.id === 'trim-region');

            if (previewingVersionId) {
                previewAudio.pause();
                setPreviewingVersionId(null);
            }

            // Looping: sample-accurate on Web Audio, from where the cursor is.
            if (isLoopingRef.current && startLooper(wavesurfer.current.getCurrentTime())) return;

            // Only bind playback to trim region if the TRIM TOOL is active
            if (activeTool === 'trim' && trimRegion) {
                const currentTime = wavesurfer.current.getCurrentTime();
                const tolerance = 0.05;

                if (currentTime >= trimRegion.end - tolerance) {
                    wavesurfer.current.play(trimRegion.start, trimRegion.end);
                }
                else if (currentTime >= trimRegion.start && currentTime < trimRegion.end) {
                    wavesurfer.current.play(currentTime, trimRegion.end);
                }
                else {
                    wavesurfer.current.play(trimRegion.start, trimRegion.end);
                }
            } else {
                // Regular playback (full file)
                wavesurfer.current.play();
            }
        }
    };

    // Automation Handlers
    const handleApplyAutomation = async () => {
        if (!originalBuffer || automationPoints.length === 0) return;
        setIsProcessing(true);
        try {
            let processed = await audioProcessor.applyEnvelope(originalBuffer, automationPoints, smooth);

            if (automationNormalize) {
                processed = await audioProcessor.normalize(processed);
            }

            const meta = { ...(metadata || {}), slicePoints, tempo: tempo || undefined, id: metadata?.id || slot.fileId || uuidv4(), processing: ['normalized'] };
            const newBlob = encodeWAV(processed, meta);
            onSave(newBlob, processed.duration, "Automation Applied", true, ['normalized']);

            setTool('automationPoints', NONE);

            // NEW: Close tool and reset preview state
            setActiveTool(null);
            setIsPreviewing(false);
            if (wavesurfer.current && isPlaying) {
                wavesurfer.current.pause();
                setIsPlaying(false);
            }

            showToast("Automation Applied & Tool Reset", "success");
        } catch (e) {
            console.error(e);
            showToast("Failed to apply automation", "error");
        } finally {
            setIsProcessing(false);
        }
    };

    const handleResetAutomation = async () => {
        if (originalBuffer) editTool('automationPoints', flatAutomation(originalBuffer.duration));

        if (isPreviewing && currentBlob && wavesurfer.current) {
            setIsPlaying(false);
            setIsPreviewing(false);
            await loadSourceBlob(currentBlob);
        }
        handleDirtyChange();
        showToast("Automation Reset", "success");
    };

    // EQ Handlers
    /**
     * The file through the EQ: inside its parts, or the whole of it. Then, with Norm on, the
     * whole file normalized. The preview and Apply both go through here.
     */
    const eqBuffer = async (source: AudioBuffer) => {
        const processed = isAdvancedEQ
            ? await audioProcessor.applyAdvancedEQ(source, ADVANCED_EQ_FREQS.map((f, i) => ({ freq: f, gain: advancedEQBands[i] })))
            : await audioProcessor.applyEQ(source, eqLow, eqMid, eqHigh);
        const parts = eqRegions.map(r => ({ start: r.start, end: r.end }));
        const mixed = parts.length ? audioProcessor.mixParts(source, processed, parts, eqFade) : processed;
        return eqNormalize ? audioProcessor.normalize(mixed) : mixed;
    };

    const handlePreviewEQ = async () => {
        if (!originalBuffer || !wavesurfer.current) return;
        try {
            setIsProcessing(true);
            const processed = await eqBuffer(originalBuffer);

            const meta = { ...(metadata || {}), slicePoints, tempo: tempo || undefined, id: metadata?.id || slot.fileId || uuidv4() };
            const newBlob = await audioProcessor.toWav(processed, meta);
            triggerSafePause(async () => {
                if (wavesurfer.current) {
                    if (previewingVersionId) {
                        previewAudio.pause();
                        setPreviewingVersionId(null);
                    }
                    await loadPreviewBlob(newBlob);
                    armAB(processed, 'eq');
                    playPreview();
                }
            });
            setIsPreviewingEQ(true);
            showToast("Previewing EQ...", "success");
        } catch (e) {
            console.error(e);
            showToast("Failed to preview EQ", "error");
        } finally {
            setIsProcessing(false);
        }
    };

    const handleApplyEQ = async () => {
        if (!originalBuffer) return;
        const hasChanges = isAdvancedEQ
            ? advancedEQBands.some(v => v !== 0)
            : (eqLow !== 0 || eqMid !== 0 || eqHigh !== 0);

        if (!hasChanges) {
            showToast("No EQ changes to apply", "error");
            return;
        }
        setIsProcessing(true);
        try {
            const processed = await eqBuffer(originalBuffer);

            const desc = (isAdvancedEQ
                ? `Advanced EQ (10 bands)`
                : `EQ (L:${eqLow > 0 ? '+' : ''}${eqLow} M:${eqMid > 0 ? '+' : ''}${eqMid} H:${eqHigh > 0 ? '+' : ''}${eqHigh})`)
                + (eqRegions.length ? ` on ${partCount(eqRegions.length)}` : '');

            const meta = { ...(metadata || {}), slicePoints, tempo: tempo || undefined, id: metadata?.id || slot.fileId || uuidv4(), processing: ['eq' as const] };
            const newBlob = encodeWAV(processed, meta);
            onSave(newBlob, processed.duration, desc, true, ['eq']);

            setEqLow(0); setEqMid(0); setEqHigh(0);
            setAdvancedEQBands(new Array(10).fill(0));
            setTool('eqRegions', NONE);
            setActiveTool(null);
            setIsPreviewingEQ(false);
            setHasNormalized(false);
            showToast("EQ Applied!", "success");
        } catch (e) {
            console.error(e);
            showToast("Failed to apply EQ", "error");
        } finally {
            setIsProcessing(false);
        }
    };


    const handleSliderPointerDown = (idx: number, e: React.PointerEvent) => {
        setDraggingSliderIdx(idx);
        (e.target as Element).setPointerCapture(e.pointerId);
    };

    const handleSliderPointerMove = (idx: number, e: React.PointerEvent) => {
        if (draggingSliderIdx !== idx) return;

        const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
        const y = e.clientY - rect.top;
        const height = rect.height;

        // Map Y position (0 to height) to dB (+24 to -24)
        // Y=0 is +24dB, Y=height is -24dB
        const rawVal = 24 - (y / height) * 48;
        let val = Math.round(rawVal * 2) / 2; // Step 0.5
        val = Math.max(-24, Math.min(24, val));

        const newBands = [...advancedEQBands];
        newBands[idx] = val;
        setAdvancedEQBands(newBands);
        handleDirtyChange();
    };

    const handleSliderPointerUp = () => {
        setDraggingSliderIdx(null);
    };

    /** Reset Tool: the bands to 0, the 3 bands, and no parts (a step undo takes back). */
    const handleResetEQ = () => {
        setEqLow(0); setEqMid(0); setEqHigh(0);
        setAdvancedEQBands(new Array(10).fill(0));
        editTool('eqRegions', NONE);
        setIsAdvancedEQ(false);
        setIsPreviewingEQ(false);
        if (isPreviewingEQ && currentBlob && wavesurfer.current) {
            setIsPlaying(false);
            loadSourceBlob(currentBlob);
        }
    };

    // Limiter Handlers
    /** The Limiter's mode, then its Normalize. The preview and the apply both go through here. */
    const limitBuffer = async (buffer: AudioBuffer) => {
        const limited = limiterMode === 'peak'
            ? await audioProcessor.applyHardLimiter(buffer, limiterThreshold)
            : await audioProcessor.applyLimiter(buffer, limiterCeiling, limiterThreshold);
        return limiterNormalize ? audioProcessor.normalize(limited, LIMITER_NORMALIZE_DB) : limited;
    };

    const handlePreviewLimiter = async () => {
        if (!originalBuffer || !wavesurfer.current) return;
        // The button reads Stop during a preview: back to the file.
        if (isPreviewingLimiter) {
            setIsPreviewingLimiter(false);
            triggerSafePause(async () => {
                if (!currentBlob) return;
                setIsPlaying(false);
                await loadSourceBlob(currentBlob);
            });
            return;
        }
        try {
            setIsProcessing(true);
            const processed = await limitBuffer(originalBuffer);
            const meta = { ...(metadata || {}), slicePoints, tempo: tempo || undefined, id: metadata?.id || slot.fileId || uuidv4() };
            const newBlob = await audioProcessor.toWav(processed, meta);
            triggerSafePause(async () => {
                if (wavesurfer.current) {
                    await loadPreviewBlob(newBlob);
                    armAB(processed, 'limiter');
                    wavesurfer.current.play();
                }
            });
            if (previewingVersionId) {
                previewAudio.pause();
                setPreviewingVersionId(null);
            }
            setIsPreviewingLimiter(true);
            showToast(`Previewing ${limiterMode === 'peak' ? 'Peak Limiter' : 'Limiter'}...`, "success");
        } catch (e) {
            console.error(e);
            showToast("Failed to preview Limiter", "error");
        } finally {
            setIsProcessing(false);
        }
    };

    const handleApplyLimiter = async () => {
        if (!originalBuffer) return;
        setIsProcessing(true);
        try {
            const processed = await limitBuffer(originalBuffer);
            const normalized = limiterNormalize ? `, normalized ${LIMITER_NORMALIZE_DB}dB` : '';
            const desc = limiterMode === 'peak'
                ? `Peak Limited (${limiterThreshold}dB${normalized})`
                : limiterNormalize ? `Limited (T:${limiterThreshold}dB${normalized})` : `Limited (T:${limiterThreshold}dB C:${limiterCeiling}dB)`;
            const processing: ('limited' | 'normalized')[] = limiterNormalize ? ['limited', 'normalized'] : ['limited'];

            const meta = { ...(metadata || {}), slicePoints, tempo: tempo || undefined, id: metadata?.id || slot.fileId || uuidv4(), processing };
            const newBlob = encodeWAV(processed, meta);
            onSave(newBlob, processed.duration, desc, true, processing);

            setLimiterThreshold(-6); setLimiterCeiling(-0.3);
            setActiveTool(null);
            setIsPreviewingLimiter(false);
            setHasNormalized(limiterNormalize);
            showToast("Limiter Applied!", "success");
        } catch (e) {
            console.error(e);
            showToast("Failed to apply Limiter", "error");
        } finally {
            setIsProcessing(false);
        }
    };

    /** Hear original, in a tool whose preview is the whole file at its own length. Off until that tool's preview plays. */
    const hearOriginalButton = (tool: ToolId, on: string, off: string) => {
        const ready = abTool === tool;
        return (
            <button onClick={toggleHearOriginal}
                disabled={!ready}
                aria-pressed={ready && hearOriginal}
                className={`flex items-center gap-1.5 px-2 py-1.5 rounded text-[10px] font-bold uppercase transition-colors disabled:opacity-50 disabled:cursor-not-allowed ${ready && hearOriginal ? on : `bg-gray-800 hover:bg-gray-700 disabled:hover:bg-gray-800 ${off}`}`}
                onMouseEnter={() => setHelpText(ready ? "Switch to the file as it is, at the same moment. Again for the preview" : "Preview first, then switch between the file as it is and the preview")}
                onMouseLeave={() => setHelpText("")}
            >
                <ArrowLeftRight size={12} /> Hear original
            </button>
        );
    };

    // Denoise Handlers
    /**
     * The file on screen with the noise turned down: from the worker, or from the last run
     * when the file and the settings are the same. Null when it failed (a message says why)
     * or another version was loaded meanwhile.
     */
    const runDenoise = async (busy: 'preview' | 'apply', settings: DenoiseSettings): Promise<Float32Array[] | null> => {
        const source = originalBuffer;
        if (!source) return null;
        const key = denoiseKey(settings);
        const last = denoiseResultRef.current;
        if (last && last.key === key && last.source === source) return last.channels;
        setDenoiseBusy(busy);
        setIsProcessing(true);
        try {
            const channels = await denoiseBuffer(source, settings);
            if (originalBufferRef.current !== source) return null;
            denoiseResultRef.current = { key, source, channels };
            return channels;
        } catch (e) {
            console.error(e);
            showToast(e instanceof Error ? e.message : 'Denoise stopped. Try again.', "error");
            return null;
        } finally {
            setDenoiseBusy(null);
            setIsProcessing(false);
        }
    };

    /**
     * Loads a Denoise preview and plays it, inside the picked slices when there are any. A preview
     * that replaces another plays on from the same place. `key`: the state it shows.
     */
    const showDenoisePreview = (source: AudioBuffer, kept: Float32Array[], removed: boolean, key: string) => {
        const result = denoisedOnSlices(source, kept, denoiseRegions);
        const channels = removed
            ? removedPart(Array.from({ length: source.numberOfChannels }, (_, c) => source.getChannelData(c)), result)
            : result;
        const meta = { ...(metadata || {}), slicePoints, tempo: tempo || undefined, id: metadata?.id || slot.fileId || uuidv4() };
        const preview = bufferOf(channels, source.sampleRate);
        const blob = encodeWAV(preview, meta);
        const from = isPreviewingDenoise ? wavesurfer.current?.getCurrentTime() ?? 0 : 0;
        triggerSafePause(async () => {
            if (!wavesurfer.current) return;
            await loadPreviewBlob(blob);
            armAB(preview, 'denoise');
            if (from > 0) wavesurfer.current.setTime(from);
            playPreview();
        });
        if (previewingVersionId) {
            previewAudio.pause();
            setPreviewingVersionId(null);
        }
        setDenoisePreviewKey(key);
    };

    /** Back to the file itself, after a Denoise preview. */
    const stopDenoisePreview = () => {
        setDenoisePreviewKey(null);
        triggerSafePause(async () => {
            if (!currentBlob) return;
            setIsPlaying(false);
            await loadSourceBlob(currentBlob);
        });
    };

    /** Preview, or Stop while the preview on the wave has the settings on screen. */
    const handlePreviewDenoise = async () => {
        if (!originalBuffer || !wavesurfer.current || denoiseNeedsNoise) return;
        const key = denoiseStateKey(denoiseNow);
        if (denoisePreviewKey === key) {
            stopDenoisePreview();
            return;
        }
        const source = originalBuffer;
        const kept = await runDenoise('preview', denoiseNow);
        if (!kept || activeToolRef.current !== 'denoise') return;
        showDenoisePreview(source, kept, denoiseHearRemoved, key);
    };

    /** Hear removed on or off. During a preview it switches what plays, from the same place. */
    const toggleDenoiseHearRemoved = async () => {
        const removed = !denoiseHearRemoved;
        setDenoiseHearRemoved(removed);
        if (!isPreviewingDenoise || !originalBuffer) return;
        const source = originalBuffer;
        const kept = await runDenoise('preview', denoiseNow);
        if (!kept || activeToolRef.current !== 'denoise') return;
        showDenoisePreview(source, kept, removed, denoiseStateKey(denoiseNow));
    };

    /**
     * The file denoised, or only its picked slices, as a new version. The tool stays open with
     * its settings and slices, for a second pass on the new version. Returns when the version is saved, so
     * "Apply & Switch" opens the next tool after it. The transport must be stopped first.
     */
    const handleApplyDenoise = async () => {
        const source = originalBuffer;
        if (!source) return;
        if (denoiseNeedsNoise) {
            showToast(`Mark at least ${MIN_NOISE_SECONDS} s of noise first, or pick Auto`, "warning");
            return;
        }
        const settings = denoiseNow;
        const kept = await runDenoise('apply', settings);
        if (!kept) return;
        try {
            const processing: ['denoised'] = ['denoised'];
            const meta = { ...(metadata || {}), slicePoints, tempo: tempo || undefined, id: metadata?.id || slot.fileId || uuidv4(), processing };
            const buffer = bufferOf(denoisedOnSlices(source, kept, settings.slices), source.sampleRate);
            const name = `Denoised (${denoiseSummary(settings, source.duration)})${settings.slices.length ? ` on ${sliceCount(settings.slices.length)}` : ''}`;
            denoiseSavingFromRef.current = loadedVersionId;
            onSave(encodeWAV(buffer, meta), buffer.duration, name, true, processing);
            denoiseAppliedRef.current = settings;
            setDenoiseApplied(settings);
            setDenoisePreviewKey(null);
            showToast(name, "success");
        } catch (e) {
            console.error(e);
            denoiseSavingFromRef.current = null;
            showToast("Denoise couldn't save the version. Try again.", "error");
        }
    };

    /** Reset Tool: the defaults, no noise parts (a step undo takes back), and the last Apply forgotten, so the tool is clean again. */
    const handleResetDenoise = () => {
        denoiseAppliedRef.current = null;
        setDenoiseApplied(null);
        revertDenoise(editTool);
        if (isPreviewingDenoise) stopDenoisePreview();
    };
    const canResetDenoise = denoiseStateKey(denoiseNow) !== denoiseStateKey(DENOISE_START) || denoiseApplied !== null || noiseRegions.length > 0;

    /** A take from the Mangler tool: it replaces whatever plays in the waveform until applied or discarded. */
    const handleMangleTake = (blob: Blob, duration: number, description: string, cues: number[]) => {
        setMangleTake({ blob, duration, description, cues });
        triggerSafePause(async () => {
            if (wavesurfer.current) {
                await loadPreviewBlob(blob);
                wavesurfer.current.play();
            }
        });
        if (previewingVersionId) {
            previewAudio.pause();
            setPreviewingVersionId(null);
        }
    };

    const handleApplyMangle = () => {
        if (!mangleTake) return;
        onSave(mangleTake.blob, mangleTake.duration, mangleTake.description, true, []);
        setMangleTake(null);
        showToast("Mangled take applied!", "success");
    };

    /** One snippet of the take, from the Mangler's list. */
    const handleMangleAudition = (start: number, end: number) => {
        if (!wavesurfer.current) return;
        if (previewingVersionId) {
            previewAudio.pause();
            setPreviewingVersionId(null);
        }
        looperRef.current?.stop();
        wavesurfer.current.play(start, end);
    };

    const handleMangleStopAudition = () => {
        if (wavesurfer.current?.isPlaying()) handlePlayPause();
    };

    /** The slicer's markers as a take in the Mangler: one snippet per slice, to rearrange. */
    const handleSlicesToMangler = () => {
        setMangleImport({ points: [...slicePoints], key: Date.now() });
        toggleTool('mangle');
    };

    const handleDiscardMangle = () => {
        setMangleTake(null);
        triggerSafePause(async () => {
            if (currentBlob) await loadSourceBlob(currentBlob);
        });
    };

    /**
     * The parts drawn on the wave, each to `level`; without parts, the whole file.
     * The tool stays open for the next parts or level. Returns when the version is
     * saved, so "Apply & Switch" opens the next tool after it. The transport must be
     * stopped first.
     */
    /** The file normalized to `level`: its parts, or the whole of it. The preview and Apply both go through here. */
    const normalizeBuffer = async (source: AudioBuffer, level: number) => {
        const parts = normalizeRegions.map(r => ({ start: r.start, end: r.end }));
        return parts.length ? audioProcessor.normalizeParts(source, parts, level, normalizeFade) : audioProcessor.normalize(source, level);
    };
    const normalizeKey = JSON.stringify([normalizationLevel, normalizeRegions.map(r => [r.start, r.end]), normalizeRegions.length ? normalizeFade : 0]);

    /** Back to the file itself, after a Normalize preview. */
    const stopNormalizePreview = () => {
        setNormalizePreviewKey(null);
        triggerSafePause(async () => {
            if (!currentBlob) return;
            setIsPlaying(false);
            await loadSourceBlob(currentBlob);
        });
    };

    /** Preview, or Stop while the preview on the wave has the level and parts on screen. A new preview plays on from the same place. */
    const handlePreviewNormalize = async () => {
        if (!originalBuffer || !wavesurfer.current) return;
        const key = normalizeKey;
        if (normalizePreviewKey === key) {
            stopNormalizePreview();
            return;
        }
        setIsProcessing(true);
        try {
            const processed = await normalizeBuffer(originalBuffer, normalizationLevel);
            const meta = { ...(metadata || {}), slicePoints, tempo: tempo || undefined, id: metadata?.id || slot.fileId || uuidv4() };
            const blob = encodeWAV(processed, meta);
            const from = normalizePreviewKey !== null ? wavesurfer.current.getCurrentTime() : 0;
            triggerSafePause(async () => {
                if (!wavesurfer.current) return;
                await loadPreviewBlob(blob);
                armAB(processed, 'normalize');
                if (from > 0) wavesurfer.current.setTime(from);
                playPreview();
            });
            if (previewingVersionId) {
                previewAudio.pause();
                setPreviewingVersionId(null);
            }
            setNormalizePreviewKey(key);
        } catch (e) {
            console.error(e);
            showToast("Normalize couldn't make the preview. Try again.", "error");
        } finally {
            setIsProcessing(false);
        }
    };

    const handleApplyNormalization = async (level: number = -1) => {
        if (!originalBuffer) return;
        const parts = normalizeRegions.map(r => ({ start: r.start, end: r.end }));
        const what = parts.length ? `${parts.length} part${parts.length === 1 ? '' : 's'} ` : '';
        setIsProcessing(true);
        try {
            const normalized = await normalizeBuffer(originalBuffer, level);
            const meta = { ...(metadata || {}), slicePoints, tempo: tempo || undefined, id: metadata?.id || slot.fileId || uuidv4(), processing: ['normalized'] };
            const newBlob = await audioProcessor.toWav(normalized, meta);
            const detail = parts.length ? `${level}dB, ${Math.round(normalizeFade * 1000)} ms fade` : `${level}dB`;
            onSave(newBlob, normalized.duration, `Normalized ${what}(${detail})`, true, ['normalized']);
            setNormalizePreviewKey(null);
            if (parts.length) setTool('normalizeRegions', NONE);
            setHasNormalized(true);
            showToast(`Normalized ${what}to ${level}dB!`, "success");
        } catch (e) {
            console.error(e);
            showToast("Normalization Failed", "error");
        } finally {
            setIsProcessing(false);
        }
    };



    // Cutter Handlers
    const pickingSlices = pickSlices && slicePoints.length > 0
        && ((activeTool === 'cutter' && !isPreviewingCut) || activeTool === 'normalize' || activeTool === 'eq' || activeTool === 'denoise' || (activeTool === 'pitch' && !isPreviewing));

    const slicePointsAfterCut = (cuts: Span[], crossfade: number) => !originalBuffer ? [] :
        cutSlicePoints(slicePoints, cutLayout(cuts, originalBuffer.length, originalBuffer.sampleRate, crossfade), originalBuffer.sampleRate);

    /** Previews can change the length: the Cutter's and Pitch's markers move with the audio, the others are left out. */
    const shownSlicePoints = !originalBuffer || activeTool === 'slicer' ? slicePoints
        : isPreviewing && activeTool === 'pitch' && pitchPreview ? pitchPreview.slicePoints
        : Math.abs(editorDuration - originalBuffer.duration) < 0.005 ? slicePoints
        : isPreviewingCut ? slicePointsAfterCut(cutRegions, cutCrossfade) : [];

    const showsQuiet = activeTool === 'cutter' || (activeTool === 'slicer' && detectLevel === 'sounds');
    const floorDb = useMemo(() => !originalBuffer || !showsQuiet ? null
        : noiseFloor(Array.from({ length: originalBuffer.numberOfChannels }, (_, c) => originalBuffer.getChannelData(c)), originalBuffer.sampleRate),
    [originalBuffer, showsQuiet]);
    const floorText = floorDb === null ? '' : floorDb <= -120 ? 'Floor: silent' : `Floor: ${Math.round(floorDb)} dBFS`;

    /** Cuts the quiet parts, joined to the cuts there. A crossfade longer than the margins widens them, so no hit fades in. */
    const handleFindQuiet = () => {
        if (!originalBuffer) return;
        const sr = originalBuffer.sampleRate;
        const found = quietParts(Array.from({ length: originalBuffer.numberOfChannels }, (_, c) => originalBuffer.getChannelData(c)), sr, quietLevel, quietShortest,
            { before: Math.max(QUIET_BEFORE, cutCrossfade), after: Math.max(QUIET_AFTER, cutCrossfade) });
        if (found.length === 1 && found[0].start === 0 && found[0].end * sr >= originalBuffer.length) {
            showToast(`Nothing is over ${quietLevel} dBFS. Lower Level`, 'warning');
            return;
        }
        if (!found.length) {
            showToast(`No part stays under ${quietLevel} dBFS for ${quietShortest} s`, 'warning');
            return;
        }
        const joined = addCuts(cutRegions, found);
        const before = [...cutRegions].sort((a, b) => a.start - b.start);
        if (joined.length === before.length && joined.every((cut, i) => cut.start === before[i].start && cut.end === before[i].end)) {
            showToast('The quiet parts are cut already', 'warning');
            return;
        }
        editTool('cutRegions', joined.map(cut => cutRegions.find(r => r.start === cut.start && r.end === cut.end)
            ?? { ...cut, id: `cut-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, selected: false }));
        const removed = found.reduce((sum, s) => sum + s.end - s.start, 0);
        showToast(`Found ${found.length} quiet part${found.length === 1 ? '' : 's'}, ${removed.toFixed(2)} s`, 'success');
    };

    const cutsEverything = () => {
        if (!originalBuffer || cutLayout(cutRegions, originalBuffer.length, originalBuffer.sampleRate, 0).keeps.length > 0) return false;
        showToast("The cuts cover the whole file. Keep at least one part", "error");
        return true;
    };

    const handlePreviewCut = async () => {
        if (!originalBuffer || !wavesurfer.current || cutRegions.length === 0 || cutsEverything()) return;
        try {
            setIsProcessing(true);
            const regionsToRemove = cutRegions.map(r => ({ start: r.start, end: r.end }));
            const processed = await audioProcessor.cutAndMerge(originalBuffer, regionsToRemove, cutCrossfade);
            const meta = { ...(metadata || {}), slicePoints: slicePointsAfterCut(regionsToRemove, cutCrossfade), tempo: tempo || undefined, id: metadata?.id || slot.fileId || uuidv4() };
            const newBlob = await audioProcessor.toWav(processed, meta);
            triggerSafePause(async () => {
                if (wavesurfer.current) {
                    await loadPreviewBlob(newBlob);
                    wavesurfer.current.play();
                }
            });
            if (previewingVersionId) {
                previewAudio.pause();
                setPreviewingVersionId(null);
            }
            setIsPreviewingCut(true);
            showToast("Previewing Cut...", "success");
        } catch (e) {
            console.error(e);
            showToast("Failed to preview cut", "error");
        } finally {
            setIsProcessing(false);
        }
    };

    const handleApplyCut = async () => {
        if (!originalBuffer || cutRegions.length === 0 || cutsEverything()) return;
        setIsProcessing(true);
        try {
            const regionsToRemove = cutRegions.map(r => ({ start: r.start, end: r.end }));
            const processed = await audioProcessor.cutAndMerge(originalBuffer, regionsToRemove, cutCrossfade);
            const meta = { ...(metadata || {}), slicePoints: slicePointsAfterCut(regionsToRemove, cutCrossfade), tempo: tempo || undefined, id: metadata?.id || slot.fileId || uuidv4(), processing: ['cut'] };
            const newBlob = encodeWAV(processed, meta);

            const removedDuration = cutRegions.reduce((sum, r) => sum + (r.end - r.start), 0);
            onSave(newBlob, processed.duration, `Cut (${cutRegions.length} region${cutRegions.length > 1 ? 's' : ''}, -${removedDuration.toFixed(1)}s)`, true, ['cut']);

            setTool('cutRegions', NONE);
            setActiveTool(null);
            setIsPreviewingCut(false);
            setHasNormalized(false);
            showToast("Cut Applied!", "success");
        } catch (e) {
            console.error(e);
            showToast("Failed to apply cut", "error");
        } finally {
            setIsProcessing(false);
        }
    };



    // Slicer Handlers
    const handleAutoSlice = (count: number) => {
        if (editorDuration <= 0 || count < 1) return;
        const step = editorDuration / (count + 1);
        const points: number[] = [];
        for (let i = 1; i <= count; i++) {
            points.push(+(step * i).toFixed(3));
        }
        editTool('slicePoints', points);
    };

    /**
     * Slices at the hits, as the mangler places transient cues: at most `maxSlices`, the weakest hits dropped first.
     * With Sounds, where each sound starts after a quiet part, rounded down to the millisecond so no attack falls in the slice before.
     */
    const handleDetectSlices = (level: CueLevel | 'sounds', maxSlices: number) => {
        if (!originalBuffer || isSlicerLocked) return;
        setIsProcessing(true);
        // Let the button state paint before the (synchronous) detection runs.
        setTimeout(() => {
            try {
                const left = originalBuffer.getChannelData(0);
                const right = originalBuffer.numberOfChannels > 1 ? originalBuffer.getChannelData(1) : left;
                const sr = originalBuffer.sampleRate;
                const points = level === 'sounds'
                    ? soundStarts([left, right], sr, quietLevel, quietShortest, maxSlices).map(t => Math.floor(t * 1000 + 1e-6) / 1000).filter(t => t > 0)
                    : transientCues([left, right], sr, level, maxSlices).slice(1).map(f => +(f / sr).toFixed(3));
                editTool('slicePoints', points);
                setActiveSliceIdx(0);
                if (points.length === 0) showToast(level === 'sounds' ? `No quiet part of ${quietShortest} s under ${quietLevel} dBFS between two sounds` : "No clear hits found", "warning");
                else showToast(`Detected ${points.length + 1} slices`, "success");
            } catch (e) {
                console.error(e);
                showToast("Hit detection failed", "error");
            } finally {
                setIsProcessing(false);
            }
        }, 0);
    };

    const handleApplySlicer = async () => {
        if (!originalBuffer) return;
        // Save slice markers and tempo into metadata — doesn't modify audio
        setIsProcessing(true);
        try {
            const currentPoints = [...slicePoints].sort((a, b) => a - b);
            const meta: WavMetadata = {
                ...(internalMetadata || metadata || {}),
                id: (internalMetadata || metadata)?.id || slot.fileId || uuidv4(),
                processing: Array.from(new Set([...((internalMetadata || metadata)?.processing || []), 'sliced'])),
                slicePoints: currentPoints,
                tempo: tempo || undefined,
            };
            const newBlob = encodeWAV(originalBuffer, meta);
            onSave(newBlob, originalBuffer.duration, `Sliced (${currentPoints.length} markers)${tempo ? ` @ ${tempo}BPM` : ''}`, true, meta.processing as any, true);

            // AFTER saving, the current state is the "initial" one for the NEXT edit session
            setInitialSlicePoints(currentPoints);
            setTool('slicePoints', currentPoints); // Ensure state is sorted too
            setInitialTempo(tempo);

            showToast("Slicer Settings Saved!", "success");
        } catch (e) {
            console.error(e);
            showToast("Failed to save slicer settings", "error");
        } finally {
            setIsProcessing(false);
        }
    };



    const handleClearAllSlices = () => {
        editTool('slicePoints', NONE);
    };

    const handleRemoveSliceMarker = (idx: number) => {
        editTool('slicePoints', prev => prev.filter((_, i) => i !== idx));
    };

    useEffect(() => {
        if (activeSliceIdx > slicePoints.length) {
            setActiveSliceIdx(slicePoints.length);
        }
    }, [slicePoints.length, activeSliceIdx]);

    const playSliceByIndex = useCallback((idx: number) => {
        if (!wavesurfer.current || editorDuration <= 0) return;
        if (idx < 0 || idx > slicePoints.length) return; // Note: if slicePoints = N, there are N+1 slices (0 to N)
        setActiveSliceIdx(idx);

        const start = idx === 0 ? 0 : slicePoints[idx - 1];
        const end = idx < slicePoints.length ? slicePoints[idx] : editorDuration;

        looperRef.current?.stop();
        wavesurfer.current.play(start, end);
        setIsPlaying(true);

        // Highlight for Map
        if (triggeredSliceTimeout.current) clearTimeout(triggeredSliceTimeout.current);
        setTriggeredSliceIdx(idx);
        triggeredSliceTimeout.current = setTimeout(() => {
            setTriggeredSliceIdx(null);
        }, 300);
    }, [editorDuration, slicePoints]);

    const handlePlaySlice = () => {
        playSliceByIndex(activeSliceIdx);
    };

    /** Slicer: cuts the selected slice's audio out, as a new version. The Slicer stays open on the next slice. */
    const handleCutSlice = async () => {
        if (!originalBuffer || slicePoints.length === 0 || isSlicerLocked) return;
        setIsProcessing(true);
        try {
            const cut = {
                start: activeSliceIdx === 0 ? 0 : slicePoints[activeSliceIdx - 1],
                end: slicePoints[activeSliceIdx] ?? originalBuffer.duration,
            };
            const processed = await audioProcessor.cutAndMerge(originalBuffer, [cut], SLICE_CUT_CROSSFADE);
            const meta = { ...(metadata || {}), slicePoints: slicePointsAfterCut([cut], SLICE_CUT_CROSSFADE), tempo: tempo || undefined, id: metadata?.id || slot.fileId || uuidv4(), processing: ['cut'] };
            onSave(encodeWAV(processed, meta), processed.duration, `Cut slice ${activeSliceIdx + 1} (-${(cut.end - cut.start).toFixed(2)}s)`, true, ['cut']);
            showToast(`Slice ${activeSliceIdx + 1} cut. The version before it is in History.`, "success");
        } catch (e) {
            console.error(e);
            showToast("Failed to cut the slice", "error");
        } finally {
            setIsProcessing(false);
        }
    };

    // Refs for stable event listeners (Keyboard, MIDI) — declared after functions they reference
    const slicePointsRef = useRef<number[]>(slicePoints);
    const playSliceByIndexRef = useRef<(idx: number) => void>(playSliceByIndex);

    useEffect(() => { slicePointsRef.current = slicePoints; }, [slicePoints]);
    useEffect(() => { playSliceByIndexRef.current = playSliceByIndex; }, [playSliceByIndex]);

    // Keyboard Auditioning
    useEffect(() => {
        if (activeTool !== 'slicer') return;

        const QWERTY_MAP = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0', 'q', 'w', 'e', 'r', 't', 'y', 'u', 'i', 'o', 'p', 'a', 's', 'd', 'f', 'g', 'h', 'j', 'k', 'l', 'z', 'x', 'c'];
        const AZERTY_MAP = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0', 'a', 'z', 'e', 'r', 't', 'y', 'u', 'i', 'o', 'p', 'q', 's', 'd', 'f', 'g', 'h', 'j', 'k', 'l', 'w', 'x', 'c'];

        // Also support Numpad keys 1-9

        const handleKeyDown = (e: KeyboardEvent) => {
            if (isCoveredRef.current) return;
            // Ctrl+Z, Ctrl+C: not the slice on that key
            if (e.ctrlKey || e.metaKey || e.altKey) return;
            // Ignore if focus is in an input field (so typing name or BPM doesn't trigger slices)
            if (['INPUT', 'TEXTAREA'].includes((e.target as HTMLElement).tagName)) return;

            const key = e.key.toLowerCase();
            const map = keyboardLayout === 'QWERTY' ? QWERTY_MAP : AZERTY_MAP;
            const idx = map.indexOf(key);

            if (idx !== -1 && idx <= slicePointsRef.current.length) {
                e.preventDefault();
                playSliceByIndexRef.current(idx);
            }
        };

        window.addEventListener('keydown', handleKeyDown);
        return () => window.removeEventListener('keydown', handleKeyDown);
    }, [activeTool, keyboardLayout]);

    // MIDI Auditioning
    useEffect(() => {
        if (activeTool !== 'slicer') return;

        const activeInputs = new Set<any>();
        let isCanceled = false;

        const onMIDIMessage = (message: any) => {
            const [command, note, velocity] = message.data;

            // Note On for any channel (144 to 159). Also ensure velocity > 0
            if (command >= 144 && command <= 159 && velocity > 0) {
                // Map Note 36 (C1) through 67 (G3) to slice index 0-31
                const idx = note - 36;
                if (idx >= 0 && idx <= 31 && idx <= slicePointsRef.current.length) {
                    playSliceByIndexRef.current(idx);
                }
            }
        };

        if (navigator.requestMIDIAccess) {
            navigator.requestMIDIAccess().then((access) => {
                if (isCanceled) return;

                // Bind to all existing inputs
                access.inputs.forEach((input: any) => {
                    input.addEventListener('midimessage', onMIDIMessage);
                    activeInputs.add(input);
                });

                // Handle hot-plugged devices
                access.onstatechange = (e: any) => {
                    const port = e.port;
                    if (port.type === 'input') {
                        if (port.state === 'connected') {
                            port.addEventListener('midimessage', onMIDIMessage);
                            activeInputs.add(port);
                        } else {
                            port.removeEventListener('midimessage', onMIDIMessage);
                            activeInputs.delete(port);
                        }
                    }
                };
            }).catch((err) => console.error("MIDI Request Error:", err));
        }

        return () => {
            isCanceled = true;
            activeInputs.forEach((input) => {
                input.removeEventListener('midimessage', onMIDIMessage);
            });
        };
    }, [activeTool]);

    const handleSliceMarkerChange = (idx: number, newValue: number) => {
        if (isNaN(newValue) || newValue < 0 || newValue > editorDuration) return;

        editTool('slicePoints', prev => {
            const newPoints = [...prev];
            newPoints[idx] = newValue;
            newPoints.sort((a, b) => a - b);
            return newPoints;
        });
    };

    /*
     * The pitch tool is unusable without a region, and Automation without its line.
     * `executeToolSwitch` seeds them when the tool opens, but loading a version (an
     * apply, undo, a pick from History) clears them again while the tool stays open.
     * Seed here too, once the new audio is there.
     */
    useEffect(() => {
        if (!isPreviewing) seedTool(activeTool);
    }, [activeTool, isPreviewing, pitchRegions.length, automationPoints.length, originalBuffer, pickSlices]);

    // Sync pitchSemitones with selected region
    useEffect(() => {
        if (activeTool === 'pitch' && !isPreviewing) {
            const selected = pitchRegions.find(r => r.selected);
            if (selected) {
                // Only update if the value is different to avoid recursive loops
                if (selected.semitones !== pitchSemitones || selected.id !== lastSelectedPitchId.current) {
                    setPitchSemitones(selected.semitones);
                    lastSelectedPitchId.current = selected.id;
                }
            } else {
                lastSelectedPitchId.current = null;
            }
        }
    }, [pitchRegions, activeTool, isPreviewing]);

    // Auto-clear detected pitch if region bounds change
    useEffect(() => {
        if (activeTool === 'pitch') {
            const hasChangedBounds = pitchRegions.some(r => {
                const prev = prevPitchRegionsRef.current.find(p => p.id === r.id);
                return prev && (prev.start !== r.start || prev.end !== r.end);
            });

            if (hasChangedBounds) {
                setTool('pitchRegions', prev => prev.map(r => {
                    const old = prevPitchRegionsRef.current.find(p => p.id === r.id);
                    if (old && (old.start !== r.start || old.end !== r.end)) {
                        return { ...r, detectedNote: undefined, detectedFreq: undefined, confidence: undefined };
                    }
                    return r;
                }));
            }
            prevPitchRegionsRef.current = pitchRegions;
        }
    }, [pitchRegions, activeTool]);

    const handlePitchSliderChange = (val: number) => {
        setPitchSemitones(val);
        editTool('pitchRegions', prev => prev.map(r => r.selected ? { ...r, semitones: val } : r));
    };

    const handleDetectPitch = async () => {
        if (!originalBuffer) return;

        // Find active region or use whole file
        const activeRegion = pitchRegions.find(r => r.selected);
        const start = activeRegion ? activeRegion.start : 0;
        const end = activeRegion ? activeRegion.end : editorDuration;

        setIsProcessing(true);
        try {
            const { frequency, confidence } = await audioProcessor.detectPitch(originalBuffer, start, end);
            setDetectedPitch(frequency);

            if (activeRegion && frequency > 0) {
                const note = audioProcessor.freqToNote(frequency);
                setTool('pitchRegions', prev => prev.map(r => r.id === activeRegion.id ? {
                    ...r,
                    detectedFreq: frequency,
                    detectedNote: note,
                    confidence: confidence
                } : r));

                if (confidence > 0.7) {
                    showToast(`Detected: ${note} (${frequency.toFixed(1)} Hz) - ${Math.round(confidence * 100)}% confidence`, "success");
                } else {
                    showToast(`Uncertain detection: ${frequency.toFixed(1)} Hz (${Math.round(confidence * 100)}%)`, "warning");
                }
            } else if (frequency > 0) {
                const note = audioProcessor.freqToNote(frequency);
                showToast(`Detected (Global): ${note} (${frequency.toFixed(1)} Hz)`, "success");
            } else {
                showToast("No clear pitch detected in selection", "warning");
            }
        } catch (e) {
            console.error(e);
            showToast("Pitch detection failed", "error");
        } finally {
            setIsProcessing(false);
        }
    };

    const handlePreviewPitch = async () => {
        if (!originalBuffer || !wavesurfer.current) return;
        setIsProcessing(true);
        try {
            const { buffer: processed, layout, previewRegions } = await audioProcessor.applyMultiPitchShift(originalBuffer, pitchRegions);
            const blob = await audioProcessor.toWav(processed);
            if (wavesurfer.current) {
                if (previewingVersionId) {
                    previewAudio.pause();
                    setPreviewingVersionId(null);
                }
                wavesurfer.current.pause();
                await loadPreviewBlob(blob);
                wavesurfer.current.play();
            }
            setPitchPreview({
                regions: previewRegions.map(r => ({ ...r, selected: false })),
                slicePoints: pitchSlicePoints(slicePoints, layout, originalBuffer.sampleRate),
            });
            setPreviewDuration(processed.duration);
            setIsPreviewing(true);
            showToast("Previewing Pitch...", "success");
        } catch (e) {
            console.error(e);
            showToast("Pitch preview failed", "error");
        } finally {
            setIsProcessing(false);
        }
    };

    const handleApplyPitch = async () => {
        if (!originalBuffer) return;

        setIsProcessing(true);
        try {
            const { buffer: processed, layout } = await audioProcessor.applyMultiPitchShift(originalBuffer, pitchRegions);

            const newId = uuidv4();
            const processing: ['pitched'] = ['pitched'];
            const meta = { ...(metadata || {}), slicePoints: pitchSlicePoints(slicePoints, layout, originalBuffer.sampleRate), tempo: tempo || undefined, id: newId, processing };
            const newBlob = encodeWAV(processed, meta);

            onSave(newBlob, processed.duration, pitchName(pitchRegions), true, processing);

            setPitchSemitones(0);
            setDetectedPitch(null);
            setTool('pitchRegions', NONE);
            setPitchPreview(null);
            setPreviewDuration(null);
            setIsPreviewing(false);
            setActiveTool(null);
            showToast("Pitch Tuning Applied!", "success");
        } catch (e) {
            console.error(e);
            showToast("Failed to apply pitch shift", "error");
        } finally {
            setIsProcessing(false);
        }
    };

    const handleResetPitch = async () => {
        if (!originalBuffer || !wavesurfer.current) return;

        // If we were previewing, we need to reload the original buffer
        if (isPreviewing) {
            const blob = await audioProcessor.toWav(originalBuffer, metadata);
            setIsPlaying(false);
            await loadSourceBlob(blob);
            setIsPreviewing(false);
            setPitchPreview(null);
            setPreviewDuration(null);
            showToast("Preview Cancelled", "success");
        } else {
            // If not previewing, just deselect all or similar? 
            // The user wants Reset to go back to before preview.
            // If they aren't previewing, maybe it just closes the tool? 
            // Let's keep it simple: Reset = cancel preview.
        }
    };

    const handleSelectAllPitch = () => {
        editTool('pitchRegions', [{
            id: 'pitch-all',
            start: 0,
            end: editorDuration,
            semitones: 0,
            selected: true
        }]);
    };

    const handlePreviewAutomation = async () => {
        if (!originalBuffer || !wavesurfer.current) return;

        try {
            setIsProcessing(true);
            let processed = await audioProcessor.applyEnvelope(originalBuffer, automationPoints, smooth);

            if (automationNormalize) {
                processed = await audioProcessor.normalize(processed);
            }

            const meta = { ...(metadata || {}), slicePoints, tempo: tempo || undefined, id: metadata?.id || slot.fileId || uuidv4() };
            const newBlob = await audioProcessor.toWav(processed, meta);

            await loadPreviewBlob(newBlob);
            armAB(processed, 'automation');
            wavesurfer.current.play();
            setIsPreviewing(true);
            showToast("Previewing changes... (Click again to stop)", "success");
        } catch (e) {
            console.error(e);
            showToast("Failed to preview", "error");
        } finally {
            setIsProcessing(false);
        }
    };

    const handleSplitStereo = async (side: 'L' | 'R' | 'both') => {
        if (!originalBuffer) return;
        setIsProcessing(true);
        try {
            const { left, right } = await audioProcessor.splitToChannels(originalBuffer);
            if (side === 'L' || side === 'both') {
                const blob = await audioProcessor.toWav(left);
                onSave(blob, left.duration, "Channel Left", true, ['normalized' as any]);
            }
            if ((side === 'R' || side === 'both') && right) {
                const blob = await audioProcessor.toWav(right);
                onSave(blob, right.duration, "Channel Right", true, ['normalized' as any]);
            }
            showToast("Channels saved to pool", "success");
            executeToolSwitch(null);
        } catch (e) {
            console.error(e);
            showToast("Failed to split channels", "error");
        } finally {
            setIsProcessing(false);
        }
    };

    /** BPM Sync's fade in seconds, and how much of it there is room for before the loop starts. */
    const syncFadeSeconds = loopBpm && syncFadePerBeat ? beatSeconds(loopBpm) / syncFadePerBeat : 0;

    /*
     * The loop as it will be written, and the stretch of the file it came from.
     * Free: trim, then fold the crossfade (shorter by the fade). BPM Sync: counted
     * in frames, so N bars is N bars to the sample, with the fade inside the loop.
     */
    const renderLoop = async (): Promise<{ looped: AudioBuffer, start: number, end: number }> => {
        const buf = originalBuffer!;
        const sel = getEditRegion();
        if (loopMode !== 'bpm') {
            const trimmed = await audioProcessor.trim(buf, sel.start, sel.end);
            return { looped: await audioProcessor.applyCrossfadeLoop(trimmed, loopCrossfade), start: sel.start, end: sel.end };
        }
        const sr = buf.sampleRate;
        const startFrame = Math.round(sel.start * sr);
        const wanted = loopBpm && loopBarCount ? Math.round(loopBarCount * barSeconds(loopBpm) * sr) : Math.round((sel.end - sel.start) * sr);
        const length = Math.max(1, Math.min(wanted, buf.length - startFrame));
        const channels = Array.from({ length: buf.numberOfChannels }, (_, c) => buf.getChannelData(c));
        const out = loopWithPreRoll(channels, startFrame, length, syncFadeSeconds * sr);
        const looped = new AudioBuffer({ length, numberOfChannels: buf.numberOfChannels, sampleRate: sr });
        out.forEach((data, c) => looped.getChannelData(c).set(data));
        return { looped, start: startFrame / sr, end: (startFrame + length) / sr };
    };

    const handlePreviewLoop = async () => {
        if (!originalBuffer || !wavesurfer.current) return;

        // Toggle: If already previewing, stop and return to edit mode
        if (isPreviewingLoop) {
            if (currentBlob) await loadSourceBlob(currentBlob);
            setIsPreviewingLoop(false);
            return;
        }

        setIsProcessing(true);
        try {
            const { looped } = await renderLoop();
            const meta = { ...(metadata || {}), slicePoints, tempo: tempo || undefined, id: metadata?.id || slot.fileId || uuidv4(), processing: ['trimmed', 'looped'] };
            const newBlob = await audioProcessor.toWav(looped, meta);

            await loadPreviewBlob(newBlob);

            // Loop the rendered buffer itself, wrapping on the sample: exactly the
            // file Apply will write, seam included.
            previewLoopBufferRef.current = looped;
            void looper().play(looped, 0, looped.duration, 0);
            setIsPlaying(true);
            if (previewingVersionId) {
                previewAudio.pause();
                setPreviewingVersionId(null);
            }
            setIsPreviewingLoop(true);
            showToast("Previewing Loop... (Click again to stop)", "success");
        } catch (e) {
            console.error(e);
            showToast("Failed to preview loop", "error");
        } finally {
            setIsProcessing(false);
        }
    };

    const handleApplyLoop = async () => {
        if (!originalBuffer || !wavesurfer.current) return;
        setIsProcessing(true);
        try {
            const { looped, start, end } = await renderLoop();
            const sync = loopMode === 'bpm' && !!loopBpm;

            // Markers: the file's own moved with the trim, or (BPM Sync) a grid from the tempo.
            const step = sync && loopMarkers === 'bars' ? barSeconds(loopBpm!) : sync && loopMarkers === 'beats' ? beatSeconds(loopBpm!) : 0;
            const newSlicePoints = step
                ? gridMarkers(looped.duration, step)
                : slicePoints.filter(p => p >= start && p <= end).map(p => p - start);
            const fileTempo = sync ? loopBpm : tempo;
            const meta = { ...(metadata || {}), slicePoints: newSlicePoints, tempo: fileTempo || undefined, id: metadata?.id || slot.fileId || uuidv4(), processing: ['trimmed', 'looped'] };
            const newBlob = encodeWAV(looped, meta);

            let label = `Loop (${loopCrossfade.toFixed(2)}s xfade)`;
            if (sync) {
                const bars = looped.duration / barSeconds(loopBpm!);
                const barsText = Math.abs(bars - Math.round(bars)) < 0.01 ? `${Math.round(bars)} bars` : `${bars.toFixed(2)} bars`;
                const fade = SYNC_FADES.find(f => f.perBeat === syncFadePerBeat);
                label = `Loop (${barsText} @ ${loopBpm} BPM, ${fade && syncFadeSeconds > 0 && start > 0 ? `${fade.label} fade` : 'no fade'})`;
            }
            onSave(newBlob, looped.duration, label, true, ['looped']);

            setHasNormalized(false);
            resetToolState('loop');
            // executeToolSwitch, not toggleTool: the work is done, and toggleTool would
            // re-run the dirty check on the settings that were just applied and raise
            // the "unsaved changes" modal *after* the apply.
            executeToolSwitch(null);
            showToast("Loop Applied!", "success");
        } catch (e) {
            console.error(e);
            showToast("Failed to apply loop", "error");
        } finally {
            setIsProcessing(false);
        }
    };

    const handleSave = async () => {
        if (!originalBuffer) return;

        setIsProcessing(true);
        try {
            // Check if Dirty (Params changed from default)
            // Default: fades 0, region covers full file
            let isDirty = false;
            if (fadeIn > 0 || fadeOut > 0) isDirty = true;
            if (automationPoints.length > 0) isDirty = true;
            if (regionState.start > 0.01 || regionState.end < (originalBuffer.duration - 0.01)) isDirty = true;
            if (eqLow !== 0 || eqMid !== 0 || eqHigh !== 0) isDirty = true;
            if (activeTool === 'limiter' && (limiterThreshold !== -6 || limiterCeiling !== -0.3)) isDirty = true;
            if (cutRegions.length > 0) isDirty = true;
            if (slicePoints.length > 0) isDirty = true;
            // What if content hasn't changed but we just opened it?
            // "Save to Tape" implies assigning this specific edited version.
            // If nothing changed, we just re-assign the current version. (Handled by parent)

            const { start, end } = getEditRegion();
            // Only markers to write: the audio stays the same.
            const isWhole = regionState.start <= 0.01 && regionState.end >= originalBuffer.duration - 0.01;
            const onlyMarkers = isSlicerDirty && isWhole && fadeIn === 0 && fadeOut === 0 && automationPoints.length === 0;

            // Optimization: If not dirty, we can just pass the original blob back?
            // Prepare blob for saving

            // Apply Volume Automation first (on full buffer)
            let bufferToProcess = originalBuffer;
            if (automationPoints.length > 0) {
                bufferToProcess = await audioProcessor.applyEnvelope(originalBuffer, automationPoints, smooth);
            }

            let finalBlob: Blob;
            let finalDuration: number;

            if (!isDirty) {
                // Not dirty -> Assign to Tape
                const processed = await audioProcessor.trim(bufferToProcess, start, end);
                finalDuration = processed.duration;
                // Preserve metadata and recalculate slice points for trim
                const newSlicePoints = slicePoints.filter(p => p >= start && p <= end).map(p => p - start);
                const meta = { ...(metadata || {}), slicePoints: newSlicePoints, tempo: tempo || undefined, id: metadata?.id || slot.fileId || uuidv4() };
                finalBlob = await audioProcessor.toWav(processed, meta);

                // Preserve processing tags if assigning same version? 
                // Parent handles assignment. If we pass !isDirty, it re-uses current version logic usually?
                // Actually App.tsx creates a NEW version even if not dirty in current logic (unless blob match check).
                // Let's pass current processing tags if we are just "assigning".
                const currentTags = versions.find(v => v.id === loadedVersionId)?.processing;
                onSave(finalBlob, finalDuration, 'Edited', isDirty, currentTags);

            } else {
                let processed = await audioProcessor.trim(bufferToProcess, start, end);
                if (fadeIn > 0 || fadeOut > 0) {
                    processed = await audioProcessor.applyFades(processed, fadeIn, fadeOut);
                }
                finalDuration = processed.duration;
                
                // Preserve metadata and recalculate slice points for trim
                const newSlicePoints = slicePoints.filter(p => p >= start && p <= end).map(p => p - start);
                const meta = { ...(metadata || {}), slicePoints: newSlicePoints, tempo: tempo || undefined, id: metadata?.id || slot.fileId || uuidv4(), processing: ['trimmed'] };
                finalBlob = await audioProcessor.toWav(processed, meta);

                // New edit -> likely 'trimmed' unless it was just fades?
                // We don't distinguish just fades vs trim well. 
                // Let's assume if it's dirty and saved, it's at least "Processed".
                // But specifically for 'trimmed' button state:
                // Only mark 'trimmed' if we explicitly used "Apply Trim" button? 
                // "Save to Tape" effectively applies everything.
                // Let's mark it 'trimmed' if start/end were modified or it's a save.
                onSave(finalBlob, finalDuration, 'Edited', isDirty, ['trimmed'], onlyMarkers);
            }
            showToast(isDirty ? "Version Saved!" : commitLabels.cleanToast, "success");

            if (!isDirty) {
                onClose();
            }

        } catch (e) {
            console.error(e);
            showToast("Failed to save", "error");
        } finally {
            setIsProcessing(false);
        }
    };



    /*
     * Copy this file into the unused pool.
     *
     * `withEdits` decides what the *copy* contains - the trim and fades that are set
     * but not applied, or the file as it stands. Neither answer touches the file that
     * is open: the copy is a copy, and the edit stays pending until it is applied
     * here. (It used to bake the pending trim into the copy without asking, and the
     * parent then wrote that same trimmed blob back over the source file as its new
     * current version. Two files changed when one was asked for.)
     */
    const saveCopyToPool = async (withEdits: boolean) => {
        if (!originalBuffer || !onSaveAsCopy) return;
        setIsProcessing(true);
        try {
            const region = withEdits ? getEditRegion() : { start: 0, end: originalBuffer.duration };
            let processed = await audioProcessor.trim(originalBuffer, region.start, region.end);
            if (withEdits && (fadeIn > 0 || fadeOut > 0)) {
                processed = await audioProcessor.applyFades(processed, fadeIn, fadeOut);
            }
            const newId = uuidv4();
            const newSlicePoints = slicePoints
                .filter(p => p >= region.start && p <= region.end)
                .map(p => p - region.start);
            const meta = { ...(metadata || {}), slicePoints: newSlicePoints, tempo: tempo || undefined, id: newId };
            const newBlob = encodeWAV(processed, meta);
            onSaveAsCopy(newBlob, processed.duration, newId);
            showToast(withEdits ? "Saved copy with edits to Unused Pool!" : "Saved copy to Unused Pool!", "success");
        } catch (e) {
            console.error(e);
            showToast("Failed to save copy", "error");
        } finally {
            setIsProcessing(false);
        }
    };

    /*
     * Apply whatever the given tool is holding.
     *
     * The tool-switch modal used to call `handleSave()` for every tool. handleSave is
     * the *trim* apply — it bakes region, fades and automation and nothing else — so
     * answering "Apply & Switch" out of EQ wrote a version tagged 'trimmed' with the
     * EQ silently dropped, while the EQ controls stayed dirty behind it. Each tool has
     * had its own apply all along; this is the map to them.
     */
    const applyActiveTool = async (tool: ToolId) => {
        // Stop the transport first. An apply replaces the loaded blob, and a transport
        // still running across that swap is where the stuck play button was born.
        if (wavesurfer.current?.isPlaying()) {
            try { wavesurfer.current.pause(); } catch (e) { console.warn(e); }
        }
        resetTransportState();

        switch (tool) {
            case 'automation': await handleApplyAutomation(); break;
            case 'eq': await handleApplyEQ(); break;
            case 'limiter': await handleApplyLimiter(); break;
            case 'pitch': await handleApplyPitch(); break;
            case 'cutter': await handleApplyCut(); break;
            case 'normalize': await handleApplyNormalization(normalizationLevel); break;
            case 'denoise': await handleApplyDenoise(); break;
            case 'slicer': await handleApplySlicer(); break;
            case 'loop': await handleApplyLoop(); break;
            // Without its own case a take fell through to handleSave and the file
            // was saved without it.
            case 'mangle': handleApplyMangle(); break;
            // Trim is the one tool whose apply *is* handleSave.
            case 'trim':
            default:
                await handleSave();
                break;
        }

        resetToolState(tool);
    };

    /*
     * The commit button runs handleSave, which writes the trim, fades, automation
     * and slice markers and nothing else. Only each tool's own Apply can write the
     * settings below, so the commit stops on them instead of dropping them. A tool
     * at its defaults has nothing to apply and stays off the list. EQ and Limiter
     * are checked the way their Apply reads them: the 10-band EQ ignores the three
     * knobs, and Peak ignores the ceiling. The Loop counts only while it is open,
     * as its selection is the trim's too.
     */
    const listUnappliedTools = (): UnappliedTool[] => {
        const list: UnappliedTool[] = [];
        const signed = (v: number, unit: string) => `${v > 0 ? '+' : ''}${v} ${unit}`;
        const span = (a: number, b: number) => `${a.toFixed(2)}–${b.toFixed(2)} s`;

        const eqParts = isAdvancedEQ
            ? ADVANCED_EQ_FREQS.flatMap((f, i) => advancedEQBands[i] !== 0
                ? [`${f >= 1000 ? `${f / 1000} kHz` : `${f} Hz`} ${signed(advancedEQBands[i], 'dB')}`]
                : [])
            : ([['Low', eqLow], ['Mid', eqMid], ['High', eqHigh]] as const).flatMap(([band, v]) => v !== 0 ? [`${band} ${signed(v, 'dB')}`] : []);
        if (eqParts.length > 0) {
            const where = eqRegions.length ? `, on ${partCount(eqRegions.length)}, ${Math.round(eqFade * 1000)} ms fade` : '';
            list.push({ tool: 'eq', detail: eqParts.join(', ') + where + (eqNormalize ? ', then normalize' : '') });
        }

        // With Normalize on, Auto's ceiling makes no difference: normalizing undoes its gain.
        const ceilingCounts = limiterMode !== 'peak' && !limiterNormalize;
        if (limiterThreshold !== -6 || (ceilingCounts && limiterCeiling !== -0.3)) {
            const parts = [`${limiterMode === 'peak' ? 'Peak' : 'Auto'}, threshold ${limiterThreshold} dB`];
            if (ceilingCounts) parts.push(`ceiling ${limiterCeiling} dB`);
            if (limiterNormalize) parts.push(`then normalize to ${LIMITER_NORMALIZE_DB} dB`);
            list.push({ tool: 'limiter', detail: parts.join(', ') });
        }

        const shifted = pitchRegions.filter(r => r.semitones !== 0);
        if (shifted.length > 0) {
            list.push({ tool: 'pitch', detail: shifted.map(r => `${signed(r.semitones, 'st')} at ${span(r.start, r.end)}`).join(', ') });
        }

        if (cutRegions.length > 0) {
            const removed = cutRegions.reduce((sum, r) => sum + (r.end - r.start), 0);
            list.push({ tool: 'cutter', detail: `${cutRegions.length} cut${cutRegions.length === 1 ? '' : 's'}, ${removed.toFixed(2)} s removed` });
        }

        if (normalizeRegions.length > 0) {
            list.push({
                tool: 'normalize',
                detail: `${normalizeRegions.length} part${normalizeRegions.length === 1 ? '' : 's'} to ${normalizationLevel} dB, ${Math.round(normalizeFade * 1000)} ms fade`,
            });
        }

        if (isDenoiseDirty) list.push({ tool: 'denoise', detail: denoiseSummary(denoiseNow, originalBuffer?.duration ?? Infinity) + (denoiseRegions.length ? `, on ${sliceCount(denoiseRegions.length)}` : '') });

        if (activeTool === 'loop' && originalBuffer) {
            const home = defaultSelection(originalBuffer.duration);
            const moved = Math.abs(regionState.start - home.start) > 0.01 || Math.abs(regionState.end - home.end) > 0.01;
            if (moved || loopCrossfade !== 0.2 || loopFitTo42 || loopBarCount !== null || loopMarkers !== 'keep' || syncFadePerBeat !== 0) {
                const fade = SYNC_FADES.find(f => f.perBeat === syncFadePerBeat);
                const parts = loopMode === 'bpm'
                    ? [
                        `${loopBarCount ? `${loopBarCount} bars` : span(regionState.start, regionState.end)}${loopBpm ? ` at ${loopBpm} BPM` : ''}`,
                        ...(fade ? [`${fade.label} fade`] : []),
                    ]
                    : [
                        span(regionState.start, regionState.end),
                        `crossfade ${loopCrossfade.toFixed(2)} s`,
                        ...(loopFitTo42 ? ['fit to 42 s'] : []),
                    ];
                if (loopMarkers !== 'keep') parts.push(`a marker per ${loopMarkers === 'bars' ? 'bar' : 'beat'}`);
                list.push({ tool: 'loop', detail: parts.join(', ') });
            }
        }

        if (mangleTake) {
            list.push({ tool: 'mangle', detail: `${mangleTake.description}, ${mangleTake.duration.toFixed(2)} s` });
        }

        // The open tool first: it is what Apply will do.
        return list.sort((a, b) => Number(b.tool === activeTool) - Number(a.tool === activeTool));
    };

    /** Only the listed tools go back to their defaults. The open one closes, as after an Apply. */
    const discardUnappliedTools = async (tools: UnappliedTool[]) => {
        // Read before resetToolState clears it.
        const hadPreview = isPreviewLoadedRef.current;
        tools.forEach(({ tool }) => resetToolState(tool, editTool));
        // The Loop's selection was on the list, so it goes back too. Left in place,
        // the next commit would trim to it.
        if (originalBuffer && tools.some(({ tool }) => tool === 'loop')) {
            setRegionState(defaultSelection(originalBuffer.duration));
        }
        if (tools.some(({ tool }) => tool === activeTool)) executeToolSwitch(null);
        if (hadPreview && currentBlob && wavesurfer.current) {
            setIsPlaying(false);
            await loadSourceBlob(currentBlob);
        }
    };

    // Version Loading Logic
    const showVersion = (version: AudioVersion) => {
        // Picked, not reached by undo: it opens as saved.
        setTrail(t => (t.restore ? { ...t, restore: null } : t));
        setCurrentBlob(version.blob);
        setLoadedVersionId(version.id);
    };

    const handleLoadVersion = (version: AudioVersion) => {
        if (!isMounted.current) return;

        // If same version, do nothing
        if (version.id === loadedVersionId) return;

        if (isDirty) {
            setPendingVersion(version);
            setShowUnsavedWarning(true);
        } else {
            showVersion(version);
        }
    };

    /*
     * Undo and redo: first the unsaved edits, then from version to version. Going back
     * past an Apply brings the edits back as they were just before it, unsaved, so the
     * next undo carries on from there. See Trail in utils/history.ts.
     */
    const isViewingOther = loadedVersionId !== activeVersionId;
    const { undoSteps, redoSteps } = useMemo(() => {
        const canOpen = (id: string) => !!onAssignVersion && !isViewingOther && versions.some(v => v.id === id && v.blob);
        const here = { trail, history: edits.history };
        return { undoSteps: stepsBack(here, canOpen), redoSteps: stepsForward(here, canOpen, isEditStep, !isDirty) };
    }, [trail, edits.history, versions, isViewingOther, isDirty, onAssignVersion]);
    // With a Mangler take loaded, undo is the Mangler panel's.
    const canUndo = !mangleTake && (undoSteps.length > 0 || isViewingOther);
    const canRedo = !mangleTake && redoSteps.length > 0;
    const versionName = (id: string) => versions.find(v => v.id === id)?.description || 'Edited Version';

    const actionItem = ({ edit, version }: Step<ToolEdits>) => version
        ? { label: version.saved ? versionName(version.id) : `Go to "${versionName(version.id)}"`, tag: 'version' }
        : { label: edit ? describeEdit(edit.before, edit.after) : '' };

    /** A tool with unsaved settings undo doesn't cover. A step past them would seem to do nothing, or drop them. */
    const uncoveredTool = (): ToolId => isEqSettingsDirty ? 'eq' : isLimiterDirty ? 'limiter' : isDenoiseSettingsDirty ? 'denoise'
        : listUnappliedTools().some(({ tool }) => tool === 'loop') ? 'loop' : isTrimDirty ? 'trim' : null;

    /** That many steps back (negative) or on: one by a key or a button, more from the list of actions. */
    const goSteps = (count: number) => {
        const inDialog = showUnsavedWarning || pendingTool !== undefined || unappliedPrompt !== null || showDeleteConfirm || showMoveConfirm || showPoolCopyPrompt || showCleanVersions;
        if (mangleTake || inDialog || isProcessing || !originalBuffer) return;

        const back = count < 0;
        const steps = back ? undoSteps.slice(0, -count) : redoSteps.slice(0, count);
        const leavesVersion = !steps.length || steps.some(s => s.version);
        const uncovered = uncoveredTool();
        if (uncovered && (uncovered === activeTool || leavesVersion)) {
            showToast(`Undo doesn't cover ${TOOL_LABELS[uncovered]} settings. Use Reset Tool.`, "warning");
            return;
        }
        if (!steps.length) {
            const active = versions.find(v => v.id === activeVersionId);
            if (back && isViewingOther && active?.blob) showVersion(active);
            return;
        }

        const { trail: nextTrail, history } = steps[steps.length - 1].to;
        const id = nextTrail.now.id;
        let changed: ToolEditKey | undefined;
        if (id === trail.now.id) {
            // Without a history: as the file holds them.
            const keepNoise = !history && noiseVersionRef.current === id;
            const next = history ?? newHistory(editsInFile(edits.value, initialSlicePoints, initialTempo, keepNoise));
            if (!keepNoise) settleDenoise(next.present);
            changed = changedEdit(edits.value, next.present);
            // The region's bounds jump: not a reason to clear the note that belongs to it.
            prevPitchRegionsRef.current = next.present.pitchRegions;
            setTrail(nextTrail);
            edits.restore(next);
            if (isPreviewLoadedRef.current && currentBlob) {
                setIsPlaying(false);
                clearPreviewFlags();
                void loadSourceBlob(currentBlob);
            }
        } else {
            setTrail({ ...nextTrail, restore: history ? { id, history } : null });
            onAssignVersion?.(id, true);
            changed = history?.past.length ? changedEdit(history.past[0], history.present) : undefined;
            showToast(back ? `Back to "${versionName(id)}". Redo brings "${versionName(activeVersionId)}" back.` : `Forward to "${versionName(id)}"`, "success");
        }
        if (changed && EDIT_TOOL[changed] !== activeTool) executeToolSwitch(EDIT_TOOL[changed]);
        // The noise parts are drawn in From noise only.
        if (changed === 'noiseRegions') setDenoiseMode('noise');
    };
    useUndoKeys(() => goSteps(-1), () => goSteps(1), !isCovered);

    // Preview Logic
    const togglePreview = (v: AudioVersion, e: React.MouseEvent) => {
        e.stopPropagation();
        if (previewingVersionId === v.id) {
            previewAudio.pause();
            setPreviewingVersionId(null);
        } else {
            if (v.blob) {
                if (isPlaying || isPausing) {
                    if (wavesurfer.current) wavesurfer.current.pause();
                    setIsPlaying(false);
                    setIsPausing(false);
                    isPausingRef.current = false;
                }
                const url = URL.createObjectURL(v.blob);
                previewAudio.src = url;
                previewAudio.play().catch(e => console.error("Preview fail", e));
                setPreviewingVersionId(v.id);
                previewAudio.onended = () => setPreviewingVersionId(null);
            } else {
                showToast("Cannot preview: audio file missing", "error");
                setPreviewingVersionId(null);
            }
        }
    };

    // ... initEditor needs to attach listeners for isDirty ...


    // ...

    // We calculate width to force the scroll container to expand
    // Ensure we have a valid width based on duration and zoom
    const contentWidth = Math.max(viewportWidth, editorDuration * zoom);

    // Manual Scrubbing Logic
    const isScrubbingRef = useRef(false);

    const handleWaveformPointerDown = (e: React.PointerEvent) => {
        // Only left click
        if (e.button !== 0) return;

        isScrubbingRef.current = true;
        (e.target as Element).setPointerCapture(e.pointerId);

        // Initial Seek
        handleScrub(e);
    };

    const handleWaveformPointerMove = (e: React.PointerEvent) => {
        if (!isScrubbingRef.current) return;
        handleScrub(e);
    };

    const handleWaveformPointerUp = (e: React.PointerEvent) => {
        if (isScrubbingRef.current) {
            isScrubbingRef.current = false;
            (e.target as Element).releasePointerCapture(e.pointerId);
        }
    };

    const handleScrub = (e: React.PointerEvent) => {
        if (!containerRef.current || !wavesurfer.current || !scrollContainerRef.current) return;

        const rect = scrollContainerRef.current.getBoundingClientRect();
        const localX = e.clientX - rect.left;
        const totalX = scrollContainerRef.current.scrollLeft + localX;

        // Use contentWidth as the true pixel width for mapping (WaveSurfer stretches to viewport if smaller)
        let progress = totalX / contentWidth;
        if (progress < 0) progress = 0;
        if (progress > 1) progress = 1;

        seekEditor(progress * wavesurfer.current.getDuration());
    };

    /**
     * Every seek from the wave, ruler or overlays. While the looper plays, the
     * audio is on Web Audio, so it is moved too (and keeps looping from there).
     */
    const seekEditor = (time: number) => {
        if (!wavesurfer.current) return;
        wavesurfer.current.setTime(time);
        if (looperRef.current?.isPlaying) looperRef.current.seek(time);
    };

    const handleEditorScroll = () => {
        if (!scrollContainerRef.current || !wavesurfer.current) return;
        const scrollLeft = scrollContainerRef.current.scrollLeft;

        // Sync WaveSurfer internal scroll with main scrollbar
        // In v7, the scrollable element is in the shadow DOM, accessible via renderer.scrollContainer
        const shadowScroll = (wavesurfer.current as any).renderer?.scrollContainer;
        if (shadowScroll) {
            shadowScroll.scrollLeft = scrollLeft;
        } else {
            // Fallback for different versions or if renderer is not directly exposed
            const wrapper = wavesurfer.current.getWrapper();
            if (wrapper) {
                const s = wrapper.shadowRoot?.querySelector('[part="scroll"]');
                if (s) (s as HTMLElement).scrollLeft = scrollLeft;
                else wrapper.scrollLeft = scrollLeft;
            }
        }
    };

    /**
     * Nothing left to bake *and* the loaded version is the one in use.
     *
     * The second half matters: stepping back to an older version in the sidebar leaves
     * no pending edits, but the commit button is then an "assign this version" button,
     * not a statement that the file is settled. Hosts styling their own exits around
     * this need the same answer the button gives itself, so it is computed once.
     */
    const commitClean = !isDirty && loadedVersionId === activeVersionId;

    /** Beside the shortcuts, or on a phone at the end of the zoom row, which has the room. */
    const undoButtons = (
        <div className="flex items-center shrink-0">
            <button type="button" onClick={() => goSteps(-1)} disabled={!canUndo} title="Undo (Ctrl+Z)" aria-label="Undo"
                className="p-1 rounded text-gray-400 hover:text-white hover:bg-gray-800 transition-colors disabled:opacity-30 disabled:pointer-events-none">
                <Undo2 size={14} />
            </button>
            <button type="button" onClick={() => goSteps(1)} disabled={!canRedo} title="Redo (Ctrl+Shift+Z)" aria-label="Redo"
                className="p-1 rounded text-gray-400 hover:text-white hover:bg-gray-800 transition-colors disabled:opacity-30 disabled:pointer-events-none">
                <Redo2 size={14} />
            </button>
        </div>
    );

    return (
        <div className="fixed inset-0 bg-black/90 backdrop-blur flex items-center justify-center z-50 p-6 phone:p-0">
            <style>{`
                /* Allow clicks to pass through region body to seek */
                .wavesurfer-region {
                    pointer-events: none !important;
                }
                /* Restrict Region Handles to Bottom 50% for Trimming */
                .wavesurfer-region [data-region-handle] {
                   height: 50% !important;
                   top: 50% !important;
                   pointer-events: auto !important;
                }
                /* Ensure region visuals are above waveform but below handles */
                .wavesurfer-region {
                    z-index: 4 !important;
                }
                /* Toast Animation */
                @keyframes slideIn {
                    from { transform: translateY(-20px) translateX(-50%); opacity: 0; }
                    to { transform: translateY(0) translateX(-50%); opacity: 1; }
                }

                /* Hide WaveSurfer Internal Scrollbar */
                ::part(scroll) {
                    overflow-x: hidden !important;
                }
                
                /* Custom Scrollbar */
                .editor-scroll::-webkit-scrollbar {
                    height: 12px;
                    background: #111;
                    border-top: 1px solid #333;
                }
                .editor-scroll::-webkit-scrollbar-thumb, .history-scroll::-webkit-scrollbar-thumb {
                    background: #444;
                    border-radius: 6px;
                    border: 2px solid #111;
                }
                .editor-scroll::-webkit-scrollbar-thumb:hover, .history-scroll::-webkit-scrollbar-thumb:hover {
                    background: #666;
                }
                
                /* History Sidebar Scrollbar */
                .history-scroll::-webkit-scrollbar {
                    width: 6px;
                    background: #111;
                }

                /* Trim Region Visibility Control */
                .hide-trim-regions .wavesurfer-region {
                    opacity: 0 !important;
                    pointer-events: none !important;
                    visibility: hidden !important;
                }
                .show-trim-regions .wavesurfer-region {
                    opacity: 1 !important;
                    pointer-events: auto !important;
                    visibility: visible !important;
                }
            `}</style>



            {/* Save Copy To Pool — with or without the pending trim/fade */}
            {showPoolCopyPrompt && (
                <div className="absolute inset-0 z-[60] flex items-center justify-center bg-black/60 backdrop-blur-sm">
                    <div className="bg-[#1a1a1a] border border-gray-700 p-6 rounded-xl shadow-2xl max-w-sm w-full text-center">
                        <h3 className="text-xl font-bold text-white mb-2">Copy to pool</h3>
                        <p className="text-gray-400 mb-6 text-sm">
                            You have a trim or fade set but not applied. Should the copy carry it?
                            <span className="block mt-2 text-gray-500">This file stays as it is either way — nothing is applied here.</span>
                        </p>
                        <div className="flex gap-3 justify-center flex-wrap">
                            <button
                                onClick={() => setShowPoolCopyPrompt(false)}
                                className="px-4 py-2 rounded-full bg-gray-800 hover:bg-gray-700 text-gray-300 font-medium text-sm transition-colors"
                            >
                                Cancel
                            </button>
                            <button
                                onClick={() => { setShowPoolCopyPrompt(false); saveCopyToPool(false); }}
                                className="px-4 py-2 rounded-full bg-gray-700 hover:bg-gray-600 text-gray-200 font-bold text-sm transition-colors border border-gray-600"
                            >
                                Copy original
                            </button>
                            <button
                                onClick={() => { setShowPoolCopyPrompt(false); saveCopyToPool(true); }}
                                className="px-4 py-2 rounded-full bg-synthux-blue hover:bg-blue-500 text-white font-bold text-sm transition-colors"
                            >
                                Copy with edits
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {/* Unsaved Changes Modal */}
            {showUnsavedWarning && (
                <div className="absolute inset-0 z-[60] flex items-center justify-center bg-black/60 backdrop-blur-sm">
                    <div className="bg-[#1a1a1a] border border-gray-700 p-6 rounded-xl shadow-2xl max-w-sm w-full text-center">
                        <h3 className="text-xl font-bold text-white mb-2">Unsaved Changes</h3>
                        <p className="text-gray-400 mb-6 text-sm">You have unsaved changes in the current view. Loading a different version will discard them.</p>
                        <div className="flex gap-3 justify-center">
                            <button
                                onClick={() => setShowUnsavedWarning(false)}
                                className="px-4 py-2 rounded-full bg-gray-800 hover:bg-gray-700 text-gray-300 font-medium text-sm transition-colors"
                            >
                                Cancel
                            </button>
                            <button
                                onClick={() => {
                                    if (pendingVersion) {
                                        showVersion(pendingVersion);
                                        setShowUnsavedWarning(false);
                                        setPendingVersion(null);
                                    }
                                }}
                                className="px-4 py-2 rounded-full bg-red-600 hover:bg-red-500 text-white font-bold text-sm transition-colors"
                            >
                                Discard & Load
                            </button>
                        </div>
                    </div>
                </div>
            )}


            {/*
              * A column, not a row. The header used to sit inside the editor column
              * with the history sidebar beside it, which put the modal's close ✕
              * to the *left* of a panel — the one control that should be furthest
              * top-right was neither. The header now spans the whole modal and the
              * two columns share the space beneath it.
              */}
            <div className={`bg-[#1a1a1a] border border-gray-800 rounded-2xl w-full max-w-[1440px] max-h-[95vh] phone:h-full phone:max-h-none phone:rounded-none phone:border-0 shadow-2xl flex flex-col overflow-hidden noise-texture ${activeTool === 'trim' ? 'show-trim-regions' : 'hide-trim-regions'}`}>


                {/* Tool Switch Confirmation */}
                <ConfirmModal
                    isOpen={pendingTool !== undefined}
                    onClose={() => { setPendingTool(undefined); setMangleImport(null); }}
                    onConfirm={async () => {
                        const from = activeTool;
                        const next = pendingTool;
                        setPendingTool(undefined);
                        await applyActiveTool(from);
                        if (next !== undefined) {
                            executeToolSwitch(next);
                        }
                    }}
                    onDiscard={handleDiscardChanges}
                    title="Unsaved Changes"
                    message={`You have unsaved changes${activeTool ? ` in ${TOOL_LABELS[activeTool]}` : ''}. Do you want to apply them before switching tools?`}
                    confirmLabel="Apply & Switch"
                    discardLabel="Discard"
                />

                {/* Commit stopped: settings the commit button can't save */}
                <ConfirmModal
                    isOpen={unappliedPrompt !== null}
                    onClose={() => setUnappliedPrompt(null)}
                    onConfirm={async () => {
                        const first = unappliedPrompt?.[0];
                        setUnappliedPrompt(null);
                        if (first) await applyActiveTool(first.tool);
                    }}
                    onDiscard={async () => {
                        const tools = unappliedPrompt ?? [];
                        setUnappliedPrompt(null);
                        await discardUnappliedTools(tools);
                    }}
                    title="Apply or discard first"
                    message={unappliedPrompt && (
                        <>
                            <p>
                                <strong className="text-white">{commitLabels.dirty}</strong> saves the trim, fades, automation and slice markers.
                                {unappliedPrompt.length === 1 ? ' This needs its own Apply:' : ' These need their own Apply:'}
                            </p>
                            <ul className="space-y-1 text-sm">
                                {unappliedPrompt.map(({ tool, detail }) => (
                                    <li key={tool}><strong className="text-white">{TOOL_LABELS[tool]}</strong>: {detail}</li>
                                ))}
                            </ul>
                            {unappliedPrompt.length > 1 && (
                                <p className="text-sm text-gray-400">
                                    Apply does {TOOL_LABELS[unappliedPrompt[0].tool]} now. Press {commitLabels.dirty} again for the rest.
                                </p>
                            )}
                        </>
                    )}
                    confirmLabel={!unappliedPrompt ? 'Apply' : unappliedPrompt[0].tool === 'mangle' ? 'Apply take' : `Apply ${TOOL_LABELS[unappliedPrompt[0].tool]}`}
                    discardLabel={unappliedPrompt && unappliedPrompt.length > 1 ? 'Discard all' : 'Discard'}
                />

                {/* Batch Delete Confirmation */}
                <ConfirmModal
                    isOpen={showDeleteConfirm}
                    onClose={() => setShowDeleteConfirm(false)}
                    onConfirm={() => {
                        if (onDeleteVersion) {
                            selectedVersionIds.forEach(id => onDeleteVersion(id));
                            setSelectedVersionIds(new Set());
                            setShowDeleteConfirm(false);
                            showToast(`Deleted ${selectedVersionIds.size} versions`, "success");
                        }
                    }}
                    title={`Delete ${selectedVersionIds.size} Version${selectedVersionIds.size > 1 ? 's' : ''}?`}
                    message="This action cannot be undone. These versions will be permanently removed from the history."
                    confirmLabel="Delete Forever"
                    isDestructive={true}
                />

                <ConfirmModal
                    isOpen={showCleanVersions}
                    onClose={() => setShowCleanVersions(false)}
                    onConfirm={() => {
                        const gone = versionsToClean(keepOriginal);
                        gone.forEach(v => onDeleteVersion?.(v.id));
                        setSelectedVersionIds(new Set());
                        setShowCleanVersions(false);
                        showToast(`Removed ${gone.length} version${gone.length === 1 ? '' : 's'}`, "success");
                    }}
                    title="Clean up versions?"
                    message={<>
                        <div role="radiogroup" aria-label="Versions to keep" className="space-y-2">
                            {([[true, 'Keep the original and the current version'], [false, 'Keep only the current version']] as const)
                                .filter(([original]) => original || versions[0]?.id !== activeVersionId)
                                .map(([original, label]) => (
                                    <label key={label} className={`flex items-start gap-3 p-3 rounded-lg border cursor-pointer transition-colors ${keepOriginal === original ? 'border-synthux-blue/60 bg-synthux-blue/10' : 'border-gray-800 hover:border-gray-600'}`}>
                                        <input type="radio" name="keep-versions" checked={keepOriginal === original} onChange={() => setKeepOriginal(original)} className="mt-1 accent-synthux-blue" />
                                        <span>
                                            <span className="block text-sm font-bold text-white">{label}</span>
                                            <span className="block text-xs text-gray-400">
                                                Removes {versionsToClean(original).length} of {versions.length}{original ? '' : ', the original too'}
                                            </span>
                                        </span>
                                    </label>
                                ))}
                        </div>
                        <p className="text-sm text-gray-400">
                            Current: "{versionName(activeVersionId)}". Undo in the editor can't go back to a removed version.
                        </p>
                        {onCleanUpProject && (
                            <p className="text-sm text-gray-400">
                                All files of the project at once:{' '}
                                {/* It closes the editor, which drops unsaved edits. */}
                                <button type="button" disabled={isDirty} onClick={() => { setShowCleanVersions(false); onCleanUpProject(); }}
                                    title={isDirty ? 'Save or discard your edits first: this closes the editor' : 'Closes the editor. Also in Project ▸ Advanced'}
                                    className="font-bold text-synthux-blue hover:underline disabled:text-gray-500 disabled:no-underline disabled:cursor-not-allowed">
                                    Clean Up Project
                                </button>
                                {isDirty && <span className="text-gray-500"> (after saving or discarding your edits)</span>}
                            </p>
                        )}
                    </>}
                    confirmLabel={`Remove ${versionsToClean(keepOriginal).length}`}
                    isDestructive={true}
                />

                {/* Batch Move Confirmation */}
                <ConfirmModal
                    isOpen={showMoveConfirm}
                    onClose={() => setShowMoveConfirm(false)}
                    onConfirm={() => {
                        if (onMoveVersionToPool) {
                            selectedVersionIds.forEach(id => onMoveVersionToPool(id));
                            setSelectedVersionIds(new Set());
                            setShowMoveConfirm(false);
                            showToast(`Moved ${selectedVersionIds.size} versions to Pool`, "success");
                        }
                    }}
                    title={`Move ${selectedVersionIds.size} Version${selectedVersionIds.size > 1 ? 's' : ''} to Pool?`}
                    message="These versions will be removed from this file's history and created as new unassigned files."
                    confirmLabel="Move to Pool"
                />

                {/* MODAL HEADER — full width, so the ✕ is the top-right-most control */}
                <div className="shrink-0 flex justify-between items-center gap-4 p-6 pb-4 phone:gap-2 phone:px-3 phone:py-2 border-b border-gray-800 bg-[#1a1a1a]">
                    <div className="flex items-center gap-4 min-w-0">
                        {/* Tape Icon: Fixed size */}
                        <div className="flex items-center justify-center phone:hidden">
                            <TapeIcon color={tapeColor ? `var(--color-synthux-${tapeColor.toLowerCase()})` : 'gold'} size={40} />
                        </div>
                        <div className="min-w-0">
                            <div className="flex items-center gap-3">
                                {isRenaming ? (
                                    <input
                                        autoFocus
                                        type="text"
                                        value={renameValue}
                                        onChange={e => setRenameValue(e.target.value)}
                                        onBlur={handleRenameSubmit}
                                        onKeyDown={handleRenameKeyDown}
                                        className="text-2xl font-black bg-[#111] text-white tracking-tighter uppercase border border-synthux-yellow rounded outline-none px-2 py-0"
                                    />
                                ) : (
                                    <h2
                                        className="text-2xl phone:text-lg font-black bg-gradient-to-r from-synthux-orange to-synthux-yellow bg-clip-text text-transparent tracking-tighter uppercase cursor-text hover:opacity-80 transition-opacity truncate"
                                        onDoubleClick={(e) => {
                                            e.stopPropagation();
                                            setRenameValue(slot.name);
                                            setIsRenaming(true);
                                        }}
                                        title="Double click to rename"
                                    >
                                        {slot.name}
                                    </h2>
                                )}
                            </div>
                            <div className="text-xs phone:text-[10px] font-bold text-gray-500 tracking-widest uppercase flex items-center gap-2">
                                <span className="phone:hidden">Waveform Editor</span>
                                <span className="w-1 h-1 bg-gray-600 rounded-full phone:hidden"></span>
                                <span className={isDirty ? "text-amber-500" : "text-gray-600"}>
                                    {isDirty ? "Unsaved Changes" : "All Saved"}
                                </span>
                            </div>
                            <div className="text-[10px] text-gray-500 max-w-sm mt-1 leading-[1.2] phone:hidden">
                                Note: Edits save to this slot's history. The original file is not altered until export.
                            </div>
                        </div>
                    </div>
                    <div className="shrink-0 flex items-center gap-4 phone:gap-1">
                        {/* A phone: History is a drawer, opened from here. */}
                        <button onClick={() => setIsHistoryExpanded(o => !o)} aria-expanded={isHistoryExpanded}
                            className={`hidden phone:flex items-center gap-1 px-2 py-1.5 rounded-md border text-[10px] font-bold uppercase tracking-widest transition-colors
                                ${isHistoryExpanded ? 'border-synthux-blue/60 text-white bg-synthux-blue/15' : 'border-gray-700 text-gray-400'}`}
                            title="This file's versions">
                            <HistoryIcon size={13} /> {versions.length}
                        </button>
                        {onReplaceWithRecording && (
                            <button
                                onClick={() => triggerSafePause(onReplaceWithRecording)}
                                aria-label="Replace with recording"
                                className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-md border border-gray-700 text-[10px] font-bold uppercase tracking-widest text-gray-400
                                    hover:border-synthux-red/60 hover:text-synthux-red transition-colors"
                                title="Record a new file for this slot. The current one can stay in the Project Pool."
                            >
                                <Mic size={13} /> <span className="phone:hidden">Replace with recording</span>
                            </button>
                        )}
                        <button onClick={onClose} className="shrink-0 p-2 hover:bg-gray-800 rounded-full transition-colors" aria-label="Close the editor">✕</button>
                    </div>
                </div>

                {/* The two columns, beneath the header they now share. */}
                <div className="flex-1 flex flex-row-reverse min-h-0 overflow-hidden phone:relative">

                {/* A phone: the open History drawer covers the editor; a tap beside it closes it. */}
                {isHistoryExpanded && (
                    <div className="hidden phone:block absolute inset-0 z-[55] bg-black/60" onClick={() => setIsHistoryExpanded(false)} />
                )}

                {/* SIDEBAR: Versions */}
                <div className={`bg-[#111] border-l border-gray-800 flex flex-col shrink-0 transition-all duration-300 ${isHistoryExpanded ? 'w-64' : 'w-16 items-center'}
                    phone:absolute phone:inset-y-0 phone:right-0 phone:z-[60] phone:shadow-2xl phone:shadow-black ${isHistoryExpanded ? 'phone:w-[min(16rem,85vw)]' : 'phone:hidden'}`}>
                    <div className="p-4 border-b border-gray-800 bg-gray-900/50 flex flex-wrap gap-2 justify-between items-center relative overflow-hidden w-full">
                        <div className="flex items-center gap-2 w-full justify-between">
                            <div className="flex items-center gap-2">
                                <button onClick={() => setIsHistoryExpanded(!isHistoryExpanded)} className="text-gray-500 hover:text-white transition-colors select-none" title={isHistoryExpanded ? "Collapse History" : "Expand History"}>
                                    {isHistoryExpanded ? <ChevronRight size={16} /> : <ChevronLeft size={16} />}
                                </button>
                                {isHistoryExpanded && <h4 className="text-sm font-bold text-gray-400 uppercase tracking-widest whitespace-nowrap">History</h4>}
                            </div>
                            {/* Only this file's versions. The cleanup of the whole project is
                                under Project ▸ Advanced. */}
                            {isHistoryExpanded && historyTab === 'versions' && onDeleteVersion && (
                                <button
                                    onClick={() => { setKeepOriginal(true); setShowCleanVersions(true); }}
                                    disabled={isViewingOther || !versionsToClean(true).length}
                                    className="text-[10px] font-bold uppercase tracking-wider text-gray-400 hover:text-white px-2 py-1 rounded border border-gray-700 hover:border-gray-500 transition-colors disabled:opacity-40 disabled:pointer-events-none"
                                >
                                    Clean up
                                </button>
                            )}
                        </div>
                        {isHistoryExpanded && (
                            <div role="tablist" aria-label="History" className="grid grid-cols-2 gap-0.5 p-0.5 w-full rounded-md bg-black/40 border border-gray-800">
                                {([['versions', 'Versions', "Everything saved in this file"], ['actions', 'Actions', 'Every step of undo and redo']] as const).map(([id, label, title]) => (
                                    <button key={id} role="tab" aria-selected={historyTab === id} title={title} onClick={() => setHistoryTab(id)}
                                        className={`py-1 rounded text-[11px] font-bold transition-colors ${historyTab === id ? 'bg-gray-700 text-white' : 'text-gray-500 hover:text-white'}`}>
                                        {label}
                                    </button>
                                ))}
                            </div>
                        )}
                        {isHistoryExpanded && historyTab === 'versions' && selectedVersionIds.size > 0 && (
                            <div className="flex gap-1">
                                {onMoveVersionToPool && (
                                    <button
                                        onClick={() => setShowMoveConfirm(true)}
                                        className="text-xs font-bold text-synthux-yellow hover:text-white flex items-center gap-1 bg-synthux-yellow/10 px-2 py-1 rounded hover:bg-synthux-yellow/30 transition-colors border border-synthux-yellow/20"
                                    >
                                        <X size={12} /> Move
                                    </button>
                                )}
                                {onDeleteVersion && (
                                    <button
                                        onClick={() => setShowDeleteConfirm(true)}
                                        className="text-xs font-bold text-red-400 hover:text-red-300 flex items-center gap-1 bg-red-900/20 px-2 py-1 rounded hover:bg-red-900/40 transition-colors"
                                    >
                                        <Trash2 size={12} /> Delete
                                    </button>
                                )}
                            </div>
                        )}
                    </div>
                    {/* Absolutely filled, so a long history scrolls instead of stretching the modal */}
                    <div className="flex-1 min-h-0 relative w-full">
                    <div className={`absolute inset-0 overflow-y-auto p-2 space-y-2 history-scroll w-full ${!isHistoryExpanded && 'flex flex-col items-center'}`}>
                        {isHistoryExpanded && historyTab === 'actions' ? (mangleTake ? (
                            <p className="p-2 text-xs text-gray-500">The Mangler panel has its own undo while a take is loaded.</p>
                        ) : (<>
                            <UndoList undo={undoSteps.map(actionItem)} redo={redoSteps.map(actionItem)}
                                start={{ label: isViewingOther ? `Opened "${versionName(loadedVersionId)}"` : 'Before these actions' }} onGo={goSteps} />
                            <p className="px-2.5 pt-1 text-[11px] leading-snug text-gray-500">Trim/Fade, EQ, Limiter, Loop and the Denoise settings are listed once applied.</p>
                        </>)) : [...versions].sort((a,b) => b.timestamp - a.timestamp).map((v) => {
                            const isActive = v.id === loadedVersionId;
                            const isSelected = selectedVersionIds.has(v.id);

                            if (!isHistoryExpanded) {
                                return (
                                    <div
                                        key={v.id}
                                        onClick={() => handleLoadVersion(v)}
                                        className={`w-10 h-10 shrink-0 rounded-full border border-gray-800 flex items-center justify-center cursor-pointer transition-all hover:bg-gray-800 relative
                                            ${isActive ? 'bg-synthux-blue text-white border-synthux-blue' : 'bg-[#1a1a1a] text-gray-500'}
                                            ${isSelected ? 'ring-2 ring-synthux-yellow border-synthux-yellow' : ''}
                                        `}
                                        title={`${new Date(v.timestamp).toLocaleString(undefined, { timeStyle: 'short' })} - ${v.description || 'Edited Version'}`}
                                    >
                                        <span className="text-[10px] font-bold uppercase select-none">{v.id.substring(v.id.length - 2)}</span>
                                        {isActive && <div className="absolute -top-0 -right-0 w-3 h-3 bg-synthux-blue rounded-full border-2 border-[#111]" />}
                                    </div>
                                );
                            }

                            return (
                                <div
                                    key={v.id}
                                    onClick={() => {
                                        // If Ctrl/Cmd key is pressed OR in selection mode (at least one selected), toggle selection
                                        // User request: "selection boxes always visible".
                                        // Let's allow clicking the checkbox specifically to toggle, or main body to load?
                                        // Or main body toggles if select mode is active? 
                                        // Standard behavior: Click loads, Checkbox toggles.
                                        handleLoadVersion(v);
                                    }}
                                    className={`group p-3 rounded-lg border cursor-pointer transition-all hover:bg-gray-800 relative select-none
                                        ${isActive ? 'bg-gray-800 border-synthux-blue/50 ring-1 ring-synthux-blue/20' : ''}
                                        ${isSelected ? 'bg-synthux-yellow/10 border-synthux-yellow/50' : (isActive ? '' : 'bg-transparent border-gray-800 opacity-60 hover:opacity-100')}
                                    `}
                                >
                                    <div className="flex justify-between items-start">
                                        <div className="flex items-center gap-2 mb-1">
                                            {/* Checkbox Visual - Always Visible */}
                                            <div
                                                onClick={(e) => {
                                                    e.stopPropagation();
                                                    const newSet = new Set(selectedVersionIds);
                                                    if (newSet.has(v.id)) newSet.delete(v.id);
                                                    else newSet.add(v.id);
                                                    setSelectedVersionIds(newSet);
                                                }}
                                                className={`w-3 h-3 rounded-sm border flex items-center justify-center shrink-0 transition-colors ${isSelected ? 'bg-synthux-yellow border-synthux-yellow' : 'border-gray-600 hover:border-gray-400'}`}
                                            >
                                                {isSelected && <Check size={8} className="text-black stroke-[4]" />}
                                            </div>
                                            <div className="text-xs text-gray-500">{new Date(v.timestamp).toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'short' })}</div>
                                        </div>

                                        {/* Row Actions */}
                                        <div className="flex gap-1">
                                            {/* Standard Actions (Preview/Download) - Hide on Hover if we want cleanup, or keep? Keeping for now but maybe rearrange? */}
                                            {/* User requested: "add the option to also choose move to pool" */}
                                            {/* "add move to pool button (x) and delete (trashcan)" matches browser style. */}

                                            {/* We can group "File Actions" vs "Playback Actions" */}

                                            {/* Preview/Download (Existing) */}
                                            <button
                                                onClick={(e) => togglePreview(v, e)}
                                                className="p-1.5 rounded-full bg-gray-700 hover:bg-synthux-blue text-white transition-colors"
                                                title={previewingVersionId === v.id ? "Stop Preview" : "Preview Audio"}
                                            >
                                                {previewingVersionId === v.id ? <Pause size={10} fill="white" /> : <Play size={10} fill="white" />}
                                            </button>
                                            <button
                                                onClick={(e) => {
                                                    e.stopPropagation();
                                                    import('../utils/exportUtils').then(u => u.exportSingleFile({ ...slot, versions: [v], currentVersionId: v.id, name: `${slot.name} (v${new Date(v.timestamp).getTime()})` }));
                                                }}
                                                className="p-1.5 rounded-full bg-gray-700 hover:bg-gray-600 text-gray-400 hover:text-white transition-colors"
                                                title="Download Version WAV"
                                            >
                                                <Download size={10} />
                                            </button>



                                            {/* Move (X) */}
                                            {onMoveVersionToPool && (
                                                <button
                                                    onClick={(e) => {
                                                        e.stopPropagation();
                                                        onMoveVersionToPool(v.id);
                                                    }}
                                                    className="p-1.5 rounded-full bg-gray-700 hover:bg-synthux-yellow/20 text-gray-400 hover:text-synthux-yellow transition-colors"
                                                    title="Move to Pool"
                                                >
                                                    <X size={10} />
                                                </button>
                                            )}

                                            {/* Delete (Trash) */}
                                            {onDeleteVersion && (
                                                <button
                                                    onClick={(_e) => {
                                                        _e.stopPropagation();
                                                        onDeleteVersion(v.id);
                                                    }}
                                                    className="p-1.5 rounded-full bg-gray-700 hover:bg-red-500 text-gray-400 hover:text-white transition-colors"
                                                    title="Delete Version"
                                                >
                                                    <Trash2 size={10} />
                                                </button>
                                            )}
                                        </div>
                                    </div>
                                    <div className={`text-sm font-medium truncate ${isActive ? 'text-synthux-blue' : 'text-white'}`}>
                                        {v.description || 'Edited Version'}
                                        {v.processing && v.processing.length > 0 && (
                                            <div className="flex gap-1 mt-1 flex-wrap">
                                                {v.processing.map(tag => (
                                                    <span key={tag} className="px-1.5 py-0.5 bg-gray-700/50 rounded text-[10px] uppercase font-bold text-gray-300 border border-gray-600">
                                                        {tag}
                                                    </span>
                                                ))}
                                            </div>
                                        )}
                                    </div>
                                    <div className="text-[10px] text-gray-600 mt-1 flex justify-between items-center">
                                        <span>{(v.duration || 0).toFixed(2)}s • {v.blob ? (v.blob.size / 1024).toFixed(0) : '0'}KB</span>
                                    </div>
                                </div>
                            )
                        })}
                    </div>
                    </div>
                </div>

                {/* MAIN EDITOR AREA */}
                <div className="flex-1 flex flex-col relative bg-[#1a1a1a] min-w-0">

                    {/* Editor Helpers */}

                    {/*
                      * Tool panel, then the view bar, then the wave — top-down, so a
                      * taller tool panel pushes the wave down. If it all outgrows the
                      * modal this body scrolls; the transport below it stays put.
                      */}
                    <div className="flex-1 min-h-0 p-6 pt-4 pb-3 phone:px-2 phone:pt-2 phone:pb-2 flex flex-col overflow-y-auto overflow-x-hidden editor-scroll [scrollbar-gutter:stable]">
                        {/* Toolbar Container */}
                        <div className="flex flex-col mb-1 bg-[#111] relative z-40 p-4 phone:p-2 rounded-xl border border-gray-800 shrink-0 max-w-full">

                            {/* Tool menu: names the open tool, opens a grouped list of all of them */}
                            <EditorToolPicker
                                activeTool={activeTool}
                                onToggle={toggleTool}
                                setHelpText={setHelpText}
                                // On a phone a tool's sheet would cover the menu's lower half.
                                onMenuOpen={isPhone ? () => { setShowAdvancedEQModal(false); setShowKeyboardMapModal(false); } : undefined}
                                tools={[
                                    { id: 'trim', group: 'Edit', label: 'Trim/Fade', icon: <Scissors size={13} />, description: 'Cut the ends, fade in and out', textColor: 'text-synthux-green', activeColor: 'bg-synthux-green', hasContent: isTrimDirty },
                                    { id: 'cutter', group: 'Edit', label: 'Cutter', icon: <Scissors size={13} />, description: 'Remove parts from the middle', textColor: 'text-amber-400', activeColor: 'bg-amber-500', hasContent: isCutterDirty },
                                    { id: 'loop', group: 'Edit', label: 'Loop', icon: <Repeat size={13} />, description: 'Seamless loops: free, or whole bars at a BPM', textColor: 'text-synthux-blue', activeColor: 'bg-synthux-blue', hasContent: false },
                                    { id: 'slicer', group: 'Edit', label: 'Slicer / Cue', icon: <Scissors size={13} className="rotate-90" />, description: 'Cue points for the card, and cutting slices out', textColor: 'text-red-400', activeColor: 'bg-red-500', hasContent: isSlicerDirty },
                                    { id: 'stereo', group: 'Edit', label: 'Stereo', icon: <ArrowLeftRight size={13} />, description: 'Split or keep one side', textColor: 'text-purple-400', activeColor: 'bg-purple-500', hasContent: false },
                                    { id: 'automation', group: 'Level', label: 'Automation', icon: <Activity size={13} />, description: 'Draw the volume over time', textColor: 'text-orange-400', activeColor: 'bg-orange-500', hasContent: isAutomationDirty },
                                    { id: 'normalize', group: 'Level', label: 'Normalize', icon: <BarChart2 size={13} />, description: 'Bring the peak of the file or its parts to a level', textColor: 'text-synthux-yellow', activeColor: 'bg-synthux-yellow', hasContent: isNormalizeDirty },
                                    { id: 'limiter', group: 'Level', label: 'Limiter', icon: <Sliders size={13} />, description: 'Tame the peaks', textColor: 'text-red-400', activeColor: 'bg-red-500', hasContent: isLimiterDirty },
                                    { id: 'eq', group: 'Tone', label: 'EQ', icon: <BarChart2 size={13} />, description: 'Low, mid and high', textColor: 'text-purple-400', activeColor: 'bg-purple-500', hasContent: isEqDirty },
                                    { id: 'pitch', group: 'Tone', label: 'Pitch', icon: <Music size={13} />, description: 'Shift parts by semitones', textColor: 'text-synthux-blue', activeColor: 'bg-synthux-blue', hasContent: isPitchDirty },
                                    { id: 'denoise', group: 'Tone', label: 'Denoise', icon: <Sparkles size={13} />, description: 'Turn down hiss, hum and other steady noise', textColor: 'text-cyan-400', activeColor: 'bg-cyan-500', hasContent: isDenoiseDirty },
                                    ...(noMangler ? [] : [{ id: 'mangle' as const, group: 'FX', label: 'Mangler', icon: <Dices size={13} />, description: 'A new take from random snippets of this file', textColor: 'text-synthux-red', activeColor: 'bg-synthux-red', hasContent: isMangleDirty }]),
                                ]}
                            />

                            {/* Expanded Tool Panel */}
                            {activeTool && (
                                <div className="border-t border-gray-800 pt-3 pb-1 mt-3 max-h-[45vh] overflow-y-auto scrollbar-thin scrollbar-thumb-gray-700 scrollbar-track-transparent">

                                    {/* Trim / Fade Panel */}
                                    {activeTool === 'trim' && (
                                        <div className="flex flex-wrap items-center gap-3">
                                            <div className="flex items-center gap-4 phone:flex-wrap phone:gap-2 bg-black/40 p-1.5 rounded-lg border border-gray-800">
                                                <div className="flex flex-col gap-1">
                                                    <div className="flex justify-between items-center text-[10px] uppercase font-bold text-gray-500 min-w-[6rem]">
                                                        <label>Fade In</label>
                                                        <span className="text-synthux-green">{fadeIn.toFixed(1)}s</span>
                                                    </div>
                                                    <input
                                                        type="range" min="0" max="5" step="0.1" value={fadeIn}
                                                        onChange={(e) => { setFadeIn(Number(e.target.value)); handleDirtyChange(); }}
                                                        onMouseEnter={() => setHelpText("Adjust Fade In Duration")}
                                                        onMouseLeave={() => setHelpText("")}
                                                        className="w-24 h-2 bg-gradient-to-r from-green-900 to-synthux-green rounded-lg appearance-none cursor-pointer"
                                                    />
                                                </div>
                                                <div className="flex flex-col gap-1">
                                                    <div className="flex justify-between items-center text-[10px] uppercase font-bold text-gray-500 min-w-[6rem]">
                                                        <label>Fade Out</label>
                                                        <span className="text-synthux-orange">{fadeOut.toFixed(1)}s</span>
                                                    </div>
                                                    <input
                                                        type="range" min="0" max="5" step="0.1" value={fadeOut}
                                                        onChange={(e) => { setFadeOut(Number(e.target.value)); handleDirtyChange(); }}
                                                        onMouseEnter={() => setHelpText("Adjust Fade Out Duration")}
                                                        onMouseLeave={() => setHelpText("")}
                                                        className="w-24 h-2 bg-gradient-to-r from-synthux-orange to-red-900 rounded-lg appearance-none cursor-pointer"
                                                    />
                                                </div>
                                            </div>

                                            <div className="h-6 w-px bg-gray-800 phone:hidden"></div>

                                            <div className="flex items-center gap-2 phone:flex-wrap">
                                                {(() => {
                                                    const duration = regionState.end - regionState.start;
                                                    const isFullSelection = Math.abs(duration - editorDuration) < 0.05;
                                                    const hasFades = fadeIn > 0 || fadeOut > 0;
                                                    const isDisabled = isProcessing || (isFullSelection && !hasFades) || hasTrimmed;
                                                    const buttonText = hasFades ? "Apply Trim / Fade" : "Apply Trim";

                                                    return (
                                                        <button
                                                            onClick={() => {
                                                                if (wavesurfer.current && isPlaying) {
                                                                    wavesurfer.current.pause();
                                                                    setIsPlaying(false);
                                                                }
                                                                handleSave();
                                                            }}
                                                            disabled={isDisabled}
                                                            className={`flex items-center gap-2 px-3 py-1.5 rounded text-xs font-bold uppercase tracking-wider transition-colors border ${isDisabled
                                                                ? 'bg-gray-900 border-gray-800 text-gray-600 cursor-not-allowed opacity-50'
                                                                : 'bg-gray-800 hover:bg-gray-700 border-gray-700 text-green-400 hover:text-green-300 hover:border-green-800'
                                                                }`}
                                                        >
                                                            <Check size={12} /> {buttonText}
                                                        </button>
                                                    )
                                                })()}
                                                <button onClick={() => { setFadeIn(0); setFadeOut(0); if (originalBuffer) setRegionState({ start: 0, end: originalBuffer.duration }); handleDirtyChange(); }}
                                                    disabled={!isTrimDirty}
                                                    className={`flex items-center gap-2 px-3 py-1.5 rounded text-xs font-bold uppercase tracking-wider transition-colors ${!isTrimDirty ? 'opacity-50 cursor-not-allowed bg-gray-900 text-gray-600 border border-gray-800' : 'bg-gray-800 hover:bg-red-900/50 text-red-400 border border-transparent hover:border-red-900/30'}`}
                                                    onMouseEnter={() => setHelpText("Reset Trim & Fades")}
                                                    onMouseLeave={() => setHelpText("")}
                                                ><RotateCcw size={12} /> Reset Tool</button>
                                            </div>
                                        </div>
                                    )}

                                    {/* Mangler Panel */}
                                    {activeTool === 'mangle' && (
                                        <EditorManglePanel
                                            blob={currentBlob}
                                            sourceKey={`editor:${slot.fileId ?? slot.name}:${loadedVersionId}`}
                                            sourceSeconds={originalBuffer?.duration ?? editorDuration}
                                            fileId={metadata?.id || slot.fileId}
                                            name={slot.name}
                                            hasTake={isMangleDirty}
                                            isCovered={isCovered}
                                            disabled={isProcessing}
                                            onTake={handleMangleTake}
                                            importSlices={mangleImport}
                                            onImportUsed={() => setMangleImport(null)}
                                            playhead={currentTime}
                                            isPlaying={isPlaying}
                                            onAudition={handleMangleAudition}
                                            onStopAudition={handleMangleStopAudition}
                                            onHighlight={setWaveHighlight}
                                            onApply={handleApplyMangle}
                                            onDiscard={handleDiscardMangle}
                                            onOpenFullMangler={onOpenFullMangler && (() => {
                                                if (wavesurfer.current && isPlaying) {
                                                    wavesurfer.current.pause();
                                                    setIsPlaying(false);
                                                }
                                                onOpenFullMangler();
                                            })}
                                            setHelpText={setHelpText}
                                            showToast={showToast}
                                        />
                                    )}

                                    {/* Normalize Panel */}
                                    {activeTool === 'normalize' && (
                                        <div className="flex flex-wrap items-center gap-3">
                                            <div className="bg-black/40 px-3 py-1.5 rounded-lg border border-gray-800 flex items-center gap-4">
                                                <div className="flex flex-col">
                                                    <div className="text-[10px] uppercase font-bold text-gray-500">Target Peak</div>
                                                    <div className="flex items-center gap-1.5 mt-1">
                                                        {[
                                                            { label: '-1 dB', value: -1 },
                                                            { label: '0 dB', value: 0 },
                                                            { label: 'Custom', value: 'custom' }
                                                        ].map(opt => (
                                                            <button
                                                                key={opt.label}
                                                                onClick={() => setNormalizationLevel(opt.value === 'custom' ? -6 : opt.value as number)}
                                                                className={`px-2 py-1 rounded text-[10px] font-bold transition-colors ${(opt.value === 'custom' ? ![-1, 0].includes(normalizationLevel) : normalizationLevel === opt.value)
                                                                    ? 'bg-yellow-500 text-black'
                                                                    : 'bg-gray-800 text-gray-400 hover:bg-gray-700'
                                                                    }`}
                                                            >
                                                                {opt.label}
                                                            </button>
                                                        ))}
                                                    </div>
                                                </div>

                                                {![-1, 0].includes(normalizationLevel) && (
                                                    <div className="flex flex-col gap-1 min-w-[6rem] border-l border-gray-800 pl-4 ml-1">
                                                        <div className="flex justify-between items-center text-[10px] uppercase font-bold text-gray-500">
                                                            <span>Level</span>
                                                            <span className="text-yellow-500">{normalizationLevel}dB</span>
                                                        </div>
                                                        <input
                                                            type="range" min="-24" max="0" step="0.5"
                                                            value={normalizationLevel}
                                                            onChange={(e) => setNormalizationLevel(Number(e.target.value))}
                                                            className="w-24 h-2 bg-gray-700 rounded-lg appearance-none cursor-pointer accent-yellow-500"
                                                        />
                                                    </div>
                                                )}
                                            </div>

                                            <div className="flex items-center gap-4 phone:flex-wrap phone:gap-2 bg-black/40 p-1.5 rounded-lg border border-gray-800">
                                                <div className="flex flex-col gap-0.5 min-w-[4.5rem]">
                                                    <div className="text-[10px] uppercase font-bold text-gray-500">Parts</div>
                                                    <div className="text-xs font-bold text-yellow-400">
                                                        {isNormalizeDirty ? `${normalizeRegions.length} part${normalizeRegions.length === 1 ? '' : 's'}` : 'Whole file'}
                                                    </div>
                                                </div>
                                                <div className={`flex flex-col gap-1 min-w-[6rem] ${isNormalizeDirty ? '' : 'opacity-40'}`}
                                                    onMouseEnter={() => setHelpText(isNormalizeDirty ? "Gain fade inside each end of a part (DBL-Click to Reset)" : "The fade is for parts. Add one on the wave first")}
                                                    onMouseLeave={() => setHelpText("")}
                                                >
                                                    <div className="flex justify-between items-center text-[10px] uppercase font-bold text-gray-500">
                                                        <label htmlFor="normalize-fade">Fade</label>
                                                        <span className="text-yellow-400">{Math.round(normalizeFade * 1000)}ms</span>
                                                    </div>
                                                    <input id="normalize-fade" type="range" min="0" max="0.5" step="0.001" value={normalizeFade}
                                                        disabled={!isNormalizeDirty}
                                                        onChange={(e) => editTool('normalizeFade', Number(e.target.value))}
                                                        onDoubleClick={() => editTool('normalizeFade', PART_FADE)}
                                                        className="w-20 h-2 bg-gray-700 rounded-lg appearance-none cursor-pointer accent-yellow-500 disabled:cursor-not-allowed"
                                                    />
                                                </div>
                                                {slicePoints.length > 0 && (
                                                    <button
                                                        onClick={() => setPickSlices(!pickSlices)}
                                                        aria-pressed={pickSlices}
                                                        className={`flex items-center gap-1.5 px-2 py-1.5 rounded text-[10px] font-bold uppercase transition-colors ${pickSlices ? 'bg-yellow-500 text-black' : 'bg-gray-800 hover:bg-gray-700 text-yellow-400'}`}
                                                        onMouseEnter={() => setHelpText("Click whole slices to normalize them, instead of drawing parts")}
                                                        onMouseLeave={() => setHelpText("")}
                                                    >
                                                        <Flag size={12} /> Pick slices
                                                    </button>
                                                )}
                                                <div className="text-[9px] text-gray-500 max-w-[120px] leading-tight">
                                                    {pickingSlices ? 'Click a slice to add it, again to take it out.'
                                                        : isNormalizeDirty ? 'Drag edges. Delete removes the selected part.'
                                                            : 'Double-click the wave to add a part. None: the whole file.'}
                                                </div>
                                            </div>

                                            <div className="h-6 w-px bg-gray-800 phone:hidden"></div>

                                            <div className="flex items-center gap-2 phone:flex-wrap">
                                                {(() => {
                                                    const stops = normalizePreviewKey === normalizeKey;
                                                    return (
                                                        <button onClick={() => void handlePreviewNormalize()}
                                                            disabled={isProcessing}
                                                            className={`flex items-center gap-2 px-3 py-1.5 rounded text-xs font-bold uppercase tracking-wider transition-colors disabled:cursor-wait ${stops ? 'bg-yellow-500 text-black hover:bg-gray-800 hover:text-white' : 'bg-gray-800 hover:bg-yellow-500 hover:text-black text-white'}`}
                                                            onMouseEnter={() => setHelpText(stops ? "Stop Preview" : normalizePreviewKey !== null ? "Hear Normalize with the new settings" : "Hear Normalize Effect")}
                                                            onMouseLeave={() => setHelpText("")}
                                                        >
                                                            {stops ? <Pause size={12} /> : <Play size={12} />}
                                                            {stops ? "Stop" : "Preview"}
                                                        </button>
                                                    );
                                                })()}
                                                {hearOriginalButton('normalize', 'bg-yellow-500 text-black', 'text-yellow-400')}
                                                <button
                                                    onClick={() => triggerSafePause(() => handleApplyNormalization(normalizationLevel))}
                                                    disabled={isProcessing}
                                                    className={`flex items-center gap-2 px-3 py-1.5 rounded text-xs font-bold uppercase tracking-wider transition-colors border ${isProcessing
                                                        ? 'bg-gray-900 border-gray-800 text-gray-600 cursor-not-allowed opacity-50'
                                                        : 'bg-gray-800 hover:bg-gray-700 border-gray-700 text-yellow-400 hover:text-yellow-300 hover:border-yellow-800'
                                                        }`}
                                                >
                                                    <BarChart2 size={12} /> Normalize{isNormalizeDirty ? ` ${normalizeRegions.length} part${normalizeRegions.length === 1 ? '' : 's'}` : ''}
                                                </button>
                                                <button onClick={() => editTool('normalizeRegions', NONE)}
                                                    disabled={!isNormalizeDirty}
                                                    className={`flex items-center gap-2 px-3 py-1.5 rounded text-xs font-bold uppercase tracking-wider transition-colors ${!isNormalizeDirty ? 'opacity-50 cursor-not-allowed bg-gray-900 text-gray-600 border border-gray-800' : 'bg-gray-800 hover:bg-red-900/50 text-red-400 border border-transparent hover:border-red-900/30'}`}
                                                    onMouseEnter={() => setHelpText("Remove the parts: Normalize works on the whole file again")}
                                                    onMouseLeave={() => setHelpText("")}
                                                ><RotateCcw size={12} /> Clear parts</button>
                                                {hasNormalized && (
                                                    <span className="text-[10px] font-bold text-yellow-500/80 uppercase tracking-tight italic bg-yellow-500/5 px-2 py-1 rounded border border-yellow-500/10 whitespace-nowrap">
                                                        Normalization has already been applied
                                                    </span>
                                                )}
                                            </div>
                                        </div>
                                    )}

                                    {/* Volume Automation Panel */}
                                    {activeTool === 'automation' && (
                                        <div className="flex flex-wrap items-center gap-3">
                                            {/* Point Volume Controls */}
                                            <div className="flex items-center gap-4 phone:flex-wrap phone:gap-2 bg-black/40 p-1.5 rounded-lg border border-gray-800">
                                                <div className="flex flex-col gap-1 min-w-[8rem]">
                                                    <div className="flex justify-between items-center text-[10px] uppercase font-bold text-gray-500">
                                                        <span>Point Volume</span>
                                                        {(() => {
                                                            const selected = automationPoints.filter(p => p.selected);
                                                            if (selected.length === 0) return <span className="text-gray-600">-</span>;
                                                            const val = selected[0].value;
                                                            const db = val > 0 ? 20 * Math.log10(val) : -Infinity;
                                                            const dbStr = db === -Infinity ? '-∞' : db.toFixed(1);
                                                            return (
                                                                <span className={val > 1 ? "text-green-400" : val < 1 ? "text-red-400" : "text-gray-400"}>
                                                                    {dbStr} dB
                                                                </span>
                                                            );
                                                        })()}
                                                    </div>
                                                    <input
                                                        type="range" min="0" max="3.981" step="0.01"
                                                        disabled={!automationPoints.some(p => p.selected)}
                                                        value={(() => {
                                                            const selected = automationPoints.filter(p => p.selected);
                                                            return selected.length > 0 ? selected[0].value : 1.0;
                                                        })()}
                                                        onChange={(e) => {
                                                            const newVal = Number(e.target.value);
                                                            editTool('automationPoints', points => points.map(p => p.selected ? { ...p, value: newVal } : p));
                                                        }}
                                                        onDoubleClick={() => {
                                                            editTool('automationPoints', points => points.map(p => p.selected ? { ...p, value: 1.0 } : p));
                                                        }}
                                                        onMouseEnter={() => setHelpText("Adjust Selected Point Value (DBL-Click to Reset)")}
                                                        onMouseLeave={() => setHelpText("")}
                                                        className={`w-32 h-2 rounded-lg appearance-none cursor-pointer ${automationPoints.some(p => p.selected) ? 'bg-gray-700 accent-synthux-orange' : 'bg-gray-800 opacity-50 cursor-not-allowed'}`}
                                                    />
                                                </div>

                                                {/* Point action buttons */}
                                                <div className="flex items-center gap-1">
                                                    {(() => {
                                                        const hasPointAtPlayhead = automationPoints.some(p => Math.abs(p.time - currentTime) < 0.001);
                                                        return (
                                                            <button onClick={() => {
                                                                if (hasPointAtPlayhead) return;
                                                                const id = `pt-${Date.now()}`;
                                                                editTool('automationPoints', prev => [
                                                                    ...prev.map(p => ({ ...p, selected: false })),
                                                                    { id, time: currentTime, value: 1.0, selected: true }
                                                                ]);
                                                            }}
                                                                title={hasPointAtPlayhead ? "Already Added" : "add point at playhead"}
                                                                disabled={hasPointAtPlayhead}
                                                                className={`p-1.5 rounded transition-colors ${hasPointAtPlayhead ? 'bg-gray-800 text-gray-600 cursor-not-allowed opacity-50' : 'bg-gray-800 hover:bg-synthux-orange text-gray-400 hover:text-white'}`}
                                                                onMouseEnter={() => setHelpText(hasPointAtPlayhead ? "Already Added" : "Add Point at Playhead")}
                                                                onMouseLeave={() => setHelpText("")}
                                                            ><PlusCircle size={14} /></button>
                                                        );
                                                    })()}

                                                    <button onClick={() => {
                                                        editTool('automationPoints', points => points.filter(p => !p.selected || p.id === 'start' || p.id === 'end'));
                                                    }}
                                                        className="p-1.5 rounded bg-gray-800 hover:bg-red-600 text-gray-400 hover:text-white transition-colors"
                                                        onMouseEnter={() => setHelpText("Delete Selected Points")}
                                                        onMouseLeave={() => setHelpText("")}
                                                    ><Trash2 size={14} /></button>

                                                    <button onClick={() => editTool('smooth', !smooth)}
                                                        className={`p-1.5 rounded transition-colors ${smooth ? 'bg-synthux-orange text-white' : 'bg-gray-800 text-gray-400 hover:text-white'}`}
                                                        onMouseEnter={() => setHelpText(smooth ? "Disable Smooth Curves" : "Enable Smooth Curves")}
                                                        onMouseLeave={() => setHelpText("")}
                                                    ><Activity size={14} /></button>
                                                </div>
                                            </div>

                                            <div className="h-6 w-px bg-gray-800 phone:hidden"></div>

                                            <div className="flex items-center gap-3 bg-black/40 p-2 rounded-lg border border-gray-800">
                                                <div className="flex items-center gap-2 phone:flex-wrap">
                                                    <input
                                                        type="checkbox"
                                                        id="automation-normalize"
                                                        checked={automationNormalize}
                                                        onChange={(e) => setAutomationNormalize(e.target.checked)}
                                                        className="w-3 h-3 accent-synthux-yellow"
                                                    />
                                                    <label htmlFor="automation-normalize" className="text-[10px] font-bold uppercase text-gray-500 cursor-pointer select-none">
                                                        Normalize
                                                    </label>
                                                </div>
                                            </div>

                                            <div className="h-6 w-px bg-gray-800 phone:hidden"></div>

                                            {/* Scale Help Text & Toggle */}
                                            <div className="flex items-center gap-3 bg-black/40 px-3 py-1.5 rounded-lg border border-gray-800 group relative">
                                                <div className="flex flex-col">
                                                    <div className="text-[9px] uppercase font-bold text-gray-500 leading-tight">Scale Info</div>
                                                    <div className="text-[10px] text-gray-400 leading-tight max-w-[120px]">
                                                        Left scale is Volume. Right is Waveform.
                                                    </div>
                                                </div>
                                                <button
                                                    onClick={() => setShowDbScale(!showDbScale)}
                                                    className={`px-2 py-1 rounded text-[9px] font-bold uppercase transition-colors border ${showDbScale
                                                        ? 'bg-synthux-yellow/10 border-synthux-yellow/30 text-synthux-yellow hover:bg-synthux-yellow/20'
                                                        : 'bg-gray-800 border-gray-700 text-gray-500 hover:text-gray-300'
                                                        }`}
                                                >
                                                    {showDbScale ? "Hide Waveform Scale" : "Show Waveform Scale"}
                                                </button>
                                            </div>

                                            <div className="h-6 w-px bg-gray-800 phone:hidden"></div>

                                            {/* Automation Actions */}
                                            <div className="flex items-center gap-2 phone:flex-wrap">
                                                <button onClick={handlePreviewAutomation}
                                                    className={`flex items-center gap-2 px-3 py-1.5 rounded text-xs font-bold uppercase tracking-wider transition-colors ${isPreviewing ? 'bg-synthux-blue text-white hover:bg-red-500' : 'bg-gray-800 hover:bg-synthux-blue text-white'}`}
                                                    onMouseEnter={() => setHelpText(isPreviewing ? "Refresh Preview" : "Hear Automation Effect")}
                                                    onMouseLeave={() => setHelpText("")}
                                                >
                                                    {isPreviewing ? <RefreshCw size={12} /> : <Play size={12} />}
                                                    {isPreviewing ? "Refresh" : "Preview"}
                                                </button>
                                                {hearOriginalButton('automation', 'bg-synthux-blue text-white', 'text-synthux-blue')}
                                                <button onClick={handleApplyAutomation}
                                                    className="flex items-center gap-2 px-3 py-1.5 rounded text-xs font-bold uppercase tracking-wider bg-gray-800 hover:bg-green-600 text-green-400 hover:text-white border border-green-900/50 transition-colors"
                                                    onMouseEnter={() => setHelpText("Apply Changes & Bake Audio")}
                                                    onMouseLeave={() => setHelpText("")}
                                                ><Check size={12} /> Apply</button>
                                                <button onClick={handleResetAutomation}
                                                    disabled={!isAutomationDirty}
                                                    className={`flex items-center gap-2 px-3 py-1.5 rounded text-xs font-bold uppercase tracking-wider transition-colors ${!isAutomationDirty ? 'opacity-50 cursor-not-allowed bg-gray-900 text-gray-600 border border-gray-800' : 'bg-gray-800 hover:bg-red-900/50 text-red-400 border border-transparent hover:border-red-900/30'}`}
                                                    onMouseEnter={() => setHelpText("Clear All Automation")}
                                                    onMouseLeave={() => setHelpText("")}
                                                ><RotateCcw size={12} /> Reset Tool</button>
                                            </div>
                                        </div>
                                    )}

                                    {/* Loop Settings Panel */}
                                    {activeTool === 'loop' && (() => {
                                        const chip = 'px-2 py-1 rounded text-[10px] font-bold transition-colors disabled:opacity-30 disabled:cursor-not-allowed';
                                        const idle = 'bg-gray-800 hover:bg-gray-700 text-gray-400 hover:text-white';
                                        const box = 'flex flex-wrap items-center gap-1 bg-black/40 p-1.5 rounded-lg border border-gray-800';
                                        const tag = 'text-[9px] uppercase font-bold text-gray-600 mr-1';
                                        const hint = (text: string) => ({ onMouseEnter: () => setHelpText(text), onMouseLeave: () => setHelpText("") });
                                        const sync = loopMode === 'bpm';
                                        const isDefault = sync
                                            ? loopBarCount === null && loopMarkers === 'keep' && syncFadePerBeat === 0
                                            : loopCrossfade === 0.2;
                                        const selLen = regionState.end - regionState.start;
                                        const bars = loopBpm ? selLen / barSeconds(loopBpm) : 0;
                                        const onGrid = loopBpm ? Math.abs(bars - Math.round(bars)) < 0.002 && Math.round(bars) >= 1 : false;
                                        const sourceLabel: Record<string, string> = { file: 'from file', name: 'from name', detected: 'detected', guess: 'guess', selection: 'from selection', manual: '' };
                                        // The fade reaches back before the loop: there may be less audio there than it wants.
                                        const preRoll = regionState.start;
                                        const fadeShort = syncFadeSeconds > 0 && preRoll < syncFadeSeconds - 1e-4;

                                        return (
                                        <div className="flex flex-col gap-3">
                                        <div className="flex flex-wrap items-center gap-3">
                                            {/* Mode */}
                                            <div className="flex items-center bg-black/40 p-1 rounded-lg border border-gray-800">
                                                {(['free', 'bpm'] as const).map(m => (
                                                    <button key={m} onClick={() => { void handleLoopMode(m); }}
                                                        className={`px-3 py-1 rounded text-[10px] font-black uppercase tracking-wider transition-colors ${loopMode === m ? 'bg-synthux-blue text-white' : 'text-gray-500 hover:text-white'}`}
                                                        {...hint(m === 'free'
                                                            ? "Free: any length; the crossfade folds the end over the start (the loop comes out shorter by the fade)"
                                                            : "BPM Sync: the loop is whole bars at a tempo; the optional fade stays inside it")}
                                                    >{m === 'free' ? 'Free' : 'BPM Sync'}</button>
                                                ))}
                                            </div>

                                            {!sync && (
                                                <div className="flex items-center gap-4 phone:flex-wrap phone:gap-2 bg-black/40 p-1.5 rounded-lg border border-gray-800">
                                                    <div className="flex flex-col gap-1 min-w-[12rem]">
                                                        {(() => {
                                                            const maxCrossfade = Math.min(10, selLen / 2);
                                                            const safeValue = Math.min(loopCrossfade, maxCrossfade);
                                                            return (
                                                                <>
                                                                    <div className="flex justify-between items-center text-[10px] uppercase font-bold text-gray-500">
                                                                        <span>Loop Crossfade</span>
                                                                        <span className="text-synthux-blue">{safeValue.toFixed(2)}s <span className="text-gray-600">/ {maxCrossfade.toFixed(2)}s</span></span>
                                                                    </div>
                                                                    <input
                                                                        type="range" min="0" max={maxCrossfade} step="0.01" value={safeValue}
                                                                        onChange={(e) => { setLoopCrossfade(Number(e.target.value)); handleDirtyChange(); }}
                                                                        onDoubleClick={() => { setLoopCrossfade(0.2); handleDirtyChange(); }}
                                                                        onMouseEnter={() => setHelpText("Set Loop Crossfade Duration (DBL-Click to Reset)")}
                                                                        onMouseLeave={() => setHelpText("")}
                                                                        className="w-40 h-2 bg-gray-700 rounded-lg appearance-none cursor-pointer accent-blue-400"
                                                                    />
                                                                </>
                                                            );
                                                        })()}
                                                    </div>
                                                </div>
                                            )}

                                            {!sync && originalBuffer && originalBuffer.duration > 42 && (
                                                <div className="flex items-center gap-3 bg-black/40 p-2 rounded-lg border border-gray-800">
                                                    <div className="flex items-center gap-2 phone:flex-wrap">
                                                        <input
                                                            type="checkbox"
                                                            id="loop-fit-42"
                                                            checked={loopFitTo42}
                                                            onChange={(e) => setLoopFitTo42(e.target.checked)}
                                                            className="w-3 h-3 accent-synthux-blue"
                                                        />
                                                        <label htmlFor="loop-fit-42" className="text-[10px] font-bold uppercase text-gray-500 cursor-pointer select-none">
                                                            Fit result to 42.00s
                                                        </label>
                                                    </div>
                                                </div>
                                            )}

                                            {sync && (
                                                <div className="flex flex-wrap items-center gap-2 bg-black/40 p-1.5 rounded-lg border border-gray-800">
                                                    <BpmInput value={loopBpm} onChange={(v) => setLoopTempo(v, 'manual')} />
                                                    {sourceLabel[loopBpmSource] && (
                                                        <span className={`text-[9px] uppercase font-bold ${loopBpmSource === 'guess' ? 'text-yellow-500' : 'text-gray-500'}`}>{sourceLabel[loopBpmSource]}</span>
                                                    )}
                                                    <button onClick={handleDetectTempo} className={`${chip} ${idle} flex items-center gap-1`} {...hint("Find the tempo in the selection (or the whole file if the selection is short)")}><Activity size={11} /> Detect</button>
                                                    <button onClick={handleTempoFromSelection} className={`${chip} ${idle}`} {...hint("The selection is a loop: take the tempo that makes it whole bars")}>From Selection</button>
                                                    <button onClick={() => loopBpm && setLoopTempo(tidyBpm(loopBpm / 2), 'manual')} disabled={!loopBpm || loopBpm / 2 < LOOP_BPM_MIN} className={`${chip} ${idle}`} {...hint("Half the tempo")}>÷2</button>
                                                    <button onClick={() => loopBpm && setLoopTempo(tidyBpm(loopBpm * 2), 'manual')} disabled={!loopBpm || loopBpm * 2 > LOOP_BPM_MAX} className={`${chip} ${idle}`} {...hint("Double the tempo")}>×2</button>
                                                </div>
                                            )}

                                            <div className="h-6 w-px bg-gray-800 phone:hidden"></div>

                                            <div className="flex items-center gap-2 phone:flex-wrap">
                                                <button onClick={handlePreviewLoop}
                                                    className={`flex items-center gap-2 px-3 py-1.5 rounded text-xs font-bold uppercase tracking-wider transition-colors ${isPreviewingLoop ? 'bg-synthux-blue text-white hover:bg-red-500' : 'bg-gray-800 hover:bg-synthux-blue text-white'}`}
                                                    onMouseEnter={() => setHelpText(isPreviewingLoop ? "Stop Preview & Return to Edit" : "Preview Loop")}
                                                    onMouseLeave={() => setHelpText("")}
                                                >
                                                    {isPreviewingLoop ? <XCircle size={12} /> : <Play size={12} />}
                                                    {isPreviewingLoop ? "Edit" : "Preview"}
                                                </button>
                                                <button onClick={handleApplyLoop}
                                                    className="flex items-center gap-2 px-3 py-1.5 rounded text-xs font-bold uppercase tracking-wider bg-gray-800 hover:bg-green-600 text-green-400 hover:text-white border border-green-900/50 transition-colors"
                                                    onMouseEnter={() => setHelpText(sync ? "Apply the loop" : "Apply Loop Crossfade")}
                                                    onMouseLeave={() => setHelpText("")}
                                                ><Check size={12} /> Apply</button>
                                                <button onClick={() => {
                                                    if (isPreviewingLoop && wavesurfer.current && currentBlob) {
                                                        loadSourceBlob(currentBlob);
                                                        setIsPreviewingLoop(false);
                                                    }
                                                    if (sync) {
                                                        setLoopBarCount(null);
                                                        setLoopMarkers('keep');
                                                        setSyncFadePerBeat(0);
                                                    } else {
                                                        setLoopCrossfade(0.2);
                                                    }
                                                    handleDirtyChange();
                                                }}
                                                    disabled={isDefault}
                                                    className={`flex items-center gap-2 px-3 py-1.5 rounded text-xs font-bold uppercase tracking-wider transition-colors ${isDefault ? 'opacity-50 cursor-not-allowed bg-gray-900 text-gray-600 border border-gray-800' : 'bg-gray-800 hover:bg-red-900/50 text-red-400 border border-transparent hover:border-red-900/30'}`}
                                                    onMouseEnter={() => setHelpText("Reset Loop Settings")}
                                                    onMouseLeave={() => setHelpText("")}
                                                ><RotateCcw size={12} /> Reset Tool</button>
                                            </div>
                                        </div>

                                        {/* BPM Sync, row 2: length in bars, where it starts, the fade, markers */}
                                        {sync && (
                                            <div className="flex flex-wrap items-center gap-3">
                                                <div className={box}>
                                                    <span className={tag}>Bars</span>
                                                    {LOOP_BAR_CHOICES.map(n => (
                                                        <button key={n} onClick={() => handleLoopBars(n)} disabled={!barsFit(n)}
                                                            className={`${chip} ${loopBarCount === n ? 'bg-synthux-blue text-white' : idle}`}
                                                            {...hint(!loopBpm ? "Set a BPM first" : barsFit(n) ? `Lock the loop to ${n} bar${n > 1 ? 's' : ''} (${(n * barSeconds(loopBpm)).toFixed(3)}s)` : `${n} bars don't fit`)}
                                                        >{n}</button>
                                                    ))}
                                                    {loopBpm && (
                                                        <span className={`ml-2 text-[10px] font-bold ${onGrid ? 'text-green-400' : 'text-gray-500'}`}
                                                            {...hint(onGrid ? "The loop is a whole number of bars" : "The loop is not a whole number of bars at this tempo")}>
                                                            {bars.toFixed(2)} bars{onGrid ? ' ✓' : ''}
                                                        </span>
                                                    )}
                                                </div>

                                                <div className={box}>
                                                    <span className={tag}>Start</span>
                                                    <button onClick={() => handleNudgeBeat(-1)} disabled={!loopBpm} className={`${chip} ${idle}`} {...hint("Move the loop one beat earlier")}><ChevronLeft size={11} /></button>
                                                    <button onClick={handleSnapToHit} className={`${chip} ${idle} flex items-center gap-1`} {...hint("Move the loop to start on the nearest hit")}><Magnet size={11} /> Snap to Hit</button>
                                                    <button onClick={() => handleNudgeBeat(1)} disabled={!loopBpm} className={`${chip} ${idle}`} {...hint("Move the loop one beat later")}><ChevronRight size={11} /></button>
                                                </div>

                                                <div className={box}>
                                                    <span className={tag}>Fade</span>
                                                    <button onClick={() => { setSyncFadePerBeat(0); setHasLoopInteracted(true); }}
                                                        className={`${chip} ${syncFadePerBeat === 0 ? 'bg-synthux-blue text-white' : idle}`}
                                                        {...hint("No fade: a clean cut on the grid")}>Off</button>
                                                    {SYNC_FADES.map(f => {
                                                        const sec = loopBpm ? beatSeconds(loopBpm) / f.perBeat : 0;
                                                        return (
                                                            <button key={f.label} onClick={() => { setSyncFadePerBeat(f.perBeat); setHasLoopInteracted(true); }}
                                                                disabled={!loopBpm}
                                                                className={`${chip} ${syncFadePerBeat === f.perBeat ? 'bg-synthux-blue text-white' : idle}`}
                                                                {...hint(`The last ${f.label} note (${sec.toFixed(3)}s) blends into what led into bar 1, so the loop runs on into its downbeat. Needs that much audio before the loop start.`)}
                                                            >{f.label}</button>
                                                        );
                                                    })}
                                                    {fadeShort && (
                                                        <span className="ml-1 text-[9px] uppercase font-bold text-yellow-500"
                                                            {...hint("The fade blends in the audio before the loop start, and there isn't enough of it here")}>
                                                            {preRoll < 0.001 ? 'no room before start' : `only ${(preRoll * 1000).toFixed(0)} ms before start`}
                                                        </span>
                                                    )}
                                                </div>

                                                <div className={box}>
                                                    <span className={tag}>Markers</span>
                                                    {(['keep', 'bars', 'beats'] as const).map(m => (
                                                        <button key={m} onClick={() => { setLoopMarkers(m); setHasLoopInteracted(true); }} disabled={m !== 'keep' && !loopBpm}
                                                            className={`${chip} uppercase ${loopMarkers === m ? 'bg-red-600 text-white' : idle}`}
                                                            {...hint(m === 'keep' ? "Keep the file's own slice markers" : `On Apply, one slice marker per ${m === 'bars' ? 'bar' : 'beat'}`)}
                                                        >{m === 'keep' ? 'Keep' : `Per ${m === 'bars' ? 'Bar' : 'Beat'}`}</button>
                                                    ))}
                                                </div>
                                            </div>
                                        )}
                                        </div>
                                        );
                                    })()}

                                    {/* EQ Panel */}
                                    {activeTool === 'eq' && (
                                        <div className="flex flex-wrap items-center gap-3">
                                            <div className="flex items-center gap-4 phone:flex-wrap phone:gap-2 bg-black/40 p-1.5 rounded-lg border border-gray-800">
                                                {isAdvancedEQ ? (
                                                    <div className="flex items-center gap-3 px-2">
                                                        <div className="flex flex-col gap-0.5">
                                                            <div className="text-[10px] uppercase font-bold text-gray-500">Advanced EQ</div>
                                                            <div className="text-[9px] text-purple-400 font-bold uppercase tracking-widest animate-pulse">10-Band Mode Active</div>
                                                        </div>
                                                        <button
                                                            onClick={() => setShowAdvancedEQModal(true)}
                                                            className="px-2 py-1 bg-purple-900/40 hover:bg-purple-800/60 border border-purple-700/50 rounded text-[9px] font-bold text-purple-300 uppercase tracking-widest transition-colors flex items-center gap-1.5"
                                                        >
                                                            <Sliders size={10} /> Open Sliders
                                                        </button>
                                                    </div>
                                                ) : (
                                                    [
                                                        { label: 'Low', value: eqLow, setter: setEqLow, hint: 'Low Shelf (300Hz)' },
                                                        { label: 'Mid', value: eqMid, setter: setEqMid, hint: 'Mid Peak (1kHz)' },
                                                        { label: 'High', value: eqHigh, setter: setEqHigh, hint: 'High Shelf (4kHz)' },
                                                    ].map(band => (
                                                        <div key={band.label} className="flex flex-col gap-1 min-w-[5rem]">
                                                            <div className="flex justify-between items-center text-[10px] uppercase font-bold text-gray-500">
                                                                <label>{band.label}</label>
                                                                <span className={band.value > 0 ? "text-green-400" : band.value < 0 ? "text-red-400" : "text-gray-500"}>
                                                                    {band.value > 0 ? '+' : ''}{band.value}dB
                                                                </span>
                                                            </div>
                                                            <input
                                                                type="range" min="-12" max="12" step="0.5" value={band.value}
                                                                onChange={(e) => { band.setter(Number(e.target.value)); handleDirtyChange(); }}
                                                                onDoubleClick={() => { band.setter(0); handleDirtyChange(); }}
                                                                onMouseEnter={() => setHelpText(`${band.hint} (DBL-Click to Reset)`)}
                                                                onMouseLeave={() => setHelpText("")}
                                                                className="w-20 h-2 bg-gray-700 rounded-lg appearance-none cursor-pointer accent-purple-400"
                                                            />
                                                        </div>
                                                    ))
                                                )}

                                                {!isAdvancedEQ && (
                                                    <button
                                                        onClick={() => setEqNormalize(!eqNormalize)}
                                                        className={`flex flex-col items-center gap-0.5 group px-2 border-l border-gray-800 ml-1 ${eqNormalize ? 'text-synthux-green' : 'text-gray-500'}`}
                                                        onMouseEnter={() => setHelpText("Normalize after the EQ")}
                                                        onMouseLeave={() => setHelpText("")}
                                                    >
                                                        <div className="text-[8px] uppercase font-bold group-hover:text-synthux-green transition-colors">Norm</div>
                                                        <div className={`p-1 rounded ${eqNormalize ? 'bg-synthux-green/20' : 'bg-gray-800'} transition-colors`}>
                                                            <Maximize2 size={12} />
                                                        </div>
                                                    </button>
                                                )}

                                                {!isAdvancedEQ && (
                                                    <div className="h-6 w-px bg-gray-800 mx-1 phone:hidden"></div>
                                                )}

                                                {!isAdvancedEQ && (
                                                    <button
                                                        onClick={() => {
                                                            setIsAdvancedEQ(true);
                                                            setShowAdvancedEQModal(true);
                                                        }}
                                                        className="flex flex-col items-center gap-0.5 group px-2"
                                                        onMouseEnter={() => setHelpText("Open 10-Band Advanced EQ")}
                                                        onMouseLeave={() => setHelpText("")}
                                                    >
                                                        <div className="text-[8px] uppercase font-bold text-gray-600 group-hover:text-purple-400">Advanced</div>
                                                        <div className="p-1 rounded bg-gray-800 group-hover:bg-purple-900/40 text-gray-500 group-hover:text-purple-400 transition-colors">
                                                            <Maximize2 size={12} />
                                                        </div>
                                                    </button>
                                                )}
                                            </div>

                                            <div className="flex items-center gap-4 phone:flex-wrap phone:gap-2 bg-black/40 p-1.5 rounded-lg border border-gray-800">
                                                <div className="flex flex-col gap-0.5 min-w-[4.5rem]">
                                                    <div className="text-[10px] uppercase font-bold text-gray-500">Parts</div>
                                                    <div className="text-xs font-bold text-purple-400">{eqRegions.length ? partCount(eqRegions.length) : 'Whole file'}</div>
                                                </div>
                                                <div className={`flex flex-col gap-1 min-w-[6rem] ${eqRegions.length ? '' : 'opacity-40'}`}
                                                    onMouseEnter={() => setHelpText(eqRegions.length ? "EQ fade inside each end of a part (DBL-Click to Reset)" : "The fade is for parts. Add one on the wave first")}
                                                    onMouseLeave={() => setHelpText("")}
                                                >
                                                    <div className="flex justify-between items-center text-[10px] uppercase font-bold text-gray-500">
                                                        <label htmlFor="eq-fade">Fade</label>
                                                        <span className="text-purple-400">{Math.round(eqFade * 1000)}ms</span>
                                                    </div>
                                                    <input id="eq-fade" type="range" min="0" max="0.5" step="0.001" value={eqFade}
                                                        disabled={!eqRegions.length}
                                                        onChange={(e) => editTool('eqFade', Number(e.target.value))}
                                                        onDoubleClick={() => editTool('eqFade', PART_FADE)}
                                                        className="w-20 h-2 bg-gray-700 rounded-lg appearance-none cursor-pointer accent-purple-400 disabled:cursor-not-allowed"
                                                    />
                                                </div>
                                                {slicePoints.length > 0 && (
                                                    <button
                                                        onClick={() => setPickSlices(!pickSlices)}
                                                        aria-pressed={pickSlices}
                                                        className={`flex items-center gap-1.5 px-2 py-1.5 rounded text-[10px] font-bold uppercase transition-colors ${pickSlices ? 'bg-purple-500 text-white' : 'bg-gray-800 hover:bg-gray-700 text-purple-400'}`}
                                                        onMouseEnter={() => setHelpText("Click whole slices to EQ them, instead of drawing parts")}
                                                        onMouseLeave={() => setHelpText("")}
                                                    >
                                                        <Flag size={12} /> Pick slices
                                                    </button>
                                                )}
                                                <div className="text-[9px] text-gray-500 max-w-[120px] leading-tight">
                                                    {pickingSlices ? 'Click a slice to add it, again to take it out.'
                                                        : eqRegions.length ? 'Drag edges. Delete removes the selected part.'
                                                            : 'Double-click the wave to add a part. None: the whole file.'}
                                                </div>
                                            </div>

                                            <div className="h-6 w-px bg-gray-800 phone:hidden"></div>

                                            <div className="flex items-center gap-2 phone:flex-wrap">
                                                <button onClick={handlePreviewEQ}
                                                    disabled={!isAdvancedEQ && eqLow === 0 && eqMid === 0 && eqHigh === 0}
                                                    className={`flex items-center gap-2 px-3 py-1.5 rounded text-xs font-bold uppercase tracking-wider transition-colors ${isPreviewingEQ ? 'bg-purple-500 text-white hover:bg-red-500' : (!isAdvancedEQ && eqLow === 0 && eqMid === 0 && eqHigh === 0) ? 'bg-gray-900 text-gray-600 cursor-not-allowed' : 'bg-gray-800 hover:bg-purple-500 text-white'}`}
                                                    onMouseEnter={() => setHelpText(isPreviewingEQ ? "Refresh Preview" : "Hear EQ Effect")}
                                                    onMouseLeave={() => setHelpText("")}
                                                >
                                                    {isPreviewingEQ ? <RefreshCw size={12} /> : <Play size={12} />}
                                                    {isPreviewingEQ ? "Refresh" : "Preview"}
                                                </button>
                                                {hearOriginalButton('eq', 'bg-purple-500 text-white', 'text-purple-400')}
                                                <button onClick={handleApplyEQ}
                                                    disabled={!isAdvancedEQ && eqLow === 0 && eqMid === 0 && eqHigh === 0}
                                                    className={`flex items-center gap-2 px-3 py-1.5 rounded text-xs font-bold uppercase tracking-wider transition-colors border ${(!isAdvancedEQ && eqLow === 0 && eqMid === 0 && eqHigh === 0) ? 'bg-gray-900 border-gray-800 text-gray-600 cursor-not-allowed' : 'bg-gray-800 hover:bg-green-600 text-green-400 hover:text-white border-green-900/50'}`}
                                                    onMouseEnter={() => setHelpText("Apply EQ & Create Version")}
                                                    onMouseLeave={() => setHelpText("")}
                                                ><Check size={12} /> Apply{eqRegions.length ? ` to ${partCount(eqRegions.length)}` : ''}</button>
                                                <button onClick={() => editTool('eqRegions', NONE)}
                                                    disabled={!eqRegions.length}
                                                    className={`flex items-center gap-2 px-3 py-1.5 rounded text-xs font-bold uppercase tracking-wider transition-colors ${!eqRegions.length ? 'opacity-50 cursor-not-allowed bg-gray-900 text-gray-600 border border-gray-800' : 'bg-gray-800 hover:bg-red-900/50 text-red-400 border border-transparent hover:border-red-900/30'}`}
                                                    onMouseEnter={() => setHelpText("Remove the parts: EQ works on the whole file again")}
                                                    onMouseLeave={() => setHelpText("")}
                                                ><RotateCcw size={12} /> Clear parts</button>
                                                <button onClick={handleResetEQ}
                                                    disabled={!isEqDirty}
                                                    className={`flex items-center gap-2 px-3 py-1.5 rounded text-xs font-bold uppercase tracking-wider transition-colors ${!isEqDirty ? 'opacity-50 cursor-not-allowed bg-gray-900 text-gray-600 border border-gray-800' : 'bg-gray-800 hover:bg-red-900/50 text-red-400 border border-transparent hover:border-red-900/30'}`}
                                                    onMouseEnter={() => setHelpText("Reset EQ Settings")}
                                                    onMouseLeave={() => setHelpText("")}
                                                ><RotateCcw size={12} /> Reset Tool</button>
                                            </div>
                                        </div>
                                    )}

                                    {/* Denoise Panel */}
                                    {activeTool === 'denoise' && (
                                        <div className="flex flex-wrap items-center gap-3">
                                            <div className="flex items-center gap-1 bg-black/40 p-1 rounded-lg border border-gray-800">
                                                <button
                                                    onClick={() => setDenoiseMode('auto')}
                                                    aria-pressed={denoiseMode === 'auto'}
                                                    className={`px-2 py-1 rounded text-[10px] font-bold uppercase transition-colors ${denoiseMode === 'auto' ? 'bg-cyan-500 text-white' : 'text-gray-500 hover:bg-gray-800'}`}
                                                    onMouseEnter={() => setHelpText("Auto: the noise is learned from the quietest moments of each frequency")}
                                                    onMouseLeave={() => setHelpText("")}
                                                >Auto</button>
                                                <button
                                                    onClick={() => setDenoiseMode('noise')}
                                                    aria-pressed={denoiseMode === 'noise'}
                                                    className={`px-2 py-1 rounded text-[10px] font-bold uppercase transition-colors ${denoiseMode === 'noise' ? 'bg-cyan-500 text-white' : 'text-gray-500 hover:bg-gray-800'}`}
                                                    onMouseEnter={() => setHelpText("From noise: the noise is learned from parts you mark on the wave")}
                                                    onMouseLeave={() => setHelpText("")}
                                                >From noise</button>
                                            </div>
                                            {slicePoints.length > 0 && (
                                                <button
                                                    onClick={() => setPickSlices(!pickSlices)}
                                                    aria-pressed={pickSlices}
                                                    className={`flex items-center gap-1.5 px-2 py-1.5 rounded text-[10px] font-bold uppercase transition-colors ${pickSlices ? 'bg-cyan-500 text-white' : 'bg-gray-800 hover:bg-gray-700 text-cyan-400'}`}
                                                    onMouseEnter={() => setHelpText("Click whole slices to denoise only them. None picked: the whole file")}
                                                    onMouseLeave={() => setHelpText("")}
                                                >
                                                    <Flag size={12} /> Pick slices{denoiseRegions.length ? `: ${denoiseRegions.length}` : ''}
                                                </button>
                                            )}

                                            {denoiseMode === 'noise' && (
                                                <div className="flex flex-col gap-0.5 min-w-[6rem] max-w-[13rem] bg-black/40 px-3 py-1.5 rounded-lg border border-gray-800">
                                                    <div className="text-[10px] uppercase font-bold text-gray-500">Noise</div>
                                                    {noiseRegions.length === 0 ? (
                                                        <div className="text-[10px] leading-tight text-gray-400">{pickingSlices
                                                            ? 'Turn Pick slices off to mark a part where only the noise plays.'
                                                            : 'Double-click the wave to mark a part where only the noise plays.'}</div>
                                                    ) : (
                                                        <>
                                                            <div className="text-xs font-bold text-cyan-400">
                                                                {noiseRegions.length} part{noiseRegions.length === 1 ? '' : 's'}, {noiseSeconds.toFixed(1)} s
                                                            </div>
                                                            <div className="text-[9px] leading-tight text-gray-500">
                                                                {denoiseNeedsNoise
                                                                    ? `Preview and Apply need ${MIN_NOISE_SECONDS} s of noise. Make a part longer or mark another.`
                                                                    : 'Drag edges. Delete removes the selected part.'}
                                                            </div>
                                                        </>
                                                    )}
                                                </div>
                                            )}

                                            <div className="flex items-center gap-4 phone:flex-wrap phone:gap-2 bg-black/40 p-1.5 rounded-lg border border-gray-800">
                                                <div className="flex flex-col gap-1 min-w-[7rem]"
                                                    onMouseEnter={() => setHelpText("How far the noise is turned down (DBL-Click to Reset)")}
                                                    onMouseLeave={() => setHelpText("")}
                                                >
                                                    <div className="flex justify-between items-center text-[10px] uppercase font-bold text-gray-500">
                                                        <label htmlFor="denoise-amount">Amount</label>
                                                        <span className="text-cyan-400">{denoiseAmount} dB</span>
                                                    </div>
                                                    <input id="denoise-amount" type="range" min={DENOISE_AMOUNT.min} max={DENOISE_AMOUNT.max} step="1" value={denoiseAmount}
                                                        onChange={(e) => setDenoiseAmount(Number(e.target.value))}
                                                        onDoubleClick={() => setDenoiseAmount(DENOISE_AMOUNT.start)}
                                                        className="w-24 h-2 bg-gray-700 rounded-lg appearance-none cursor-pointer accent-cyan-400"
                                                    />
                                                </div>
                                                <div className="flex flex-col gap-1 min-w-[7rem]"
                                                    onMouseEnter={() => setHelpText("How far over the noise a sound must be to stay. Higher takes more out (DBL-Click to Reset)")}
                                                    onMouseLeave={() => setHelpText("")}
                                                >
                                                    <div className="flex justify-between items-center text-[10px] uppercase font-bold text-gray-500">
                                                        <label htmlFor="denoise-threshold">Threshold</label>
                                                        <span className="text-cyan-400">{denoiseThreshold} dB</span>
                                                    </div>
                                                    <input id="denoise-threshold" type="range" min={DENOISE_THRESHOLD.min} max={DENOISE_THRESHOLD.max} step="0.5" value={denoiseThreshold}
                                                        onChange={(e) => setDenoiseThreshold(Number(e.target.value))}
                                                        onDoubleClick={() => setDenoiseThreshold(DENOISE_THRESHOLD.start)}
                                                        className="w-24 h-2 bg-gray-700 rounded-lg appearance-none cursor-pointer accent-cyan-400"
                                                    />
                                                </div>
                                            </div>

                                            <div className="flex items-center gap-2 phone:flex-wrap">
                                                {(() => {
                                                    const stops = denoisePreviewKey === denoiseStateKey(denoiseNow);
                                                    return (
                                                        <button onClick={() => void handlePreviewDenoise()}
                                                            disabled={denoiseBusy !== null || (denoiseNeedsNoise && !stops)}
                                                            className={`flex items-center gap-2 px-3 py-1.5 rounded text-xs font-bold uppercase tracking-wider transition-colors disabled:cursor-wait ${stops ? 'bg-cyan-500 text-white hover:bg-gray-800' : denoiseNeedsNoise ? 'opacity-50 !cursor-not-allowed bg-gray-900 text-gray-600' : 'bg-gray-800 hover:bg-cyan-500 text-white'}`}
                                                            onMouseEnter={() => setHelpText(stops ? "Stop Preview" : denoiseNeedsNoise ? `Mark at least ${MIN_NOISE_SECONDS} s of noise on the wave first` : isPreviewingDenoise ? "Hear Denoise with the new settings" : "Hear Denoise Effect")}
                                                            onMouseLeave={() => setHelpText("")}
                                                        >
                                                            {denoiseBusy === 'preview' ? <RefreshCw size={12} className="animate-spin" /> : stops ? <Pause size={12} /> : <Play size={12} />}
                                                            {denoiseBusy === 'preview' ? "Working" : stops ? "Stop" : "Preview"}
                                                        </button>
                                                    );
                                                })()}
                                                <button onClick={() => void toggleDenoiseHearRemoved()}
                                                    disabled={denoiseBusy !== null}
                                                    aria-pressed={denoiseHearRemoved}
                                                    className={`flex items-center gap-1.5 px-2 py-1.5 rounded text-[10px] font-bold uppercase transition-colors disabled:cursor-wait ${denoiseHearRemoved ? 'bg-cyan-500 text-white' : 'bg-gray-800 hover:bg-gray-700 text-cyan-400'}`}
                                                    onMouseEnter={() => setHelpText("Preview plays what Denoise takes out. Music in it: lower Threshold or Amount")}
                                                    onMouseLeave={() => setHelpText("")}
                                                >
                                                    <Eye size={12} /> Hear removed
                                                </button>
                                                {hearOriginalButton('denoise', 'bg-cyan-500 text-white', 'text-cyan-400')}
                                                <button onClick={() => triggerSafePause(() => void handleApplyDenoise())}
                                                    disabled={denoiseBusy !== null || denoiseNeedsNoise}
                                                    className={`flex items-center gap-2 px-3 py-1.5 rounded text-xs font-bold uppercase tracking-wider transition-colors border disabled:cursor-wait ${denoiseNeedsNoise ? 'opacity-50 !cursor-not-allowed bg-gray-900 text-gray-600 border-gray-800' : 'bg-gray-800 hover:bg-green-600 text-green-400 hover:text-white border-green-900/50 disabled:hover:bg-gray-800 disabled:hover:text-green-400'}`}
                                                    onMouseEnter={() => setHelpText(denoiseNeedsNoise ? `Mark at least ${MIN_NOISE_SECONDS} s of noise on the wave first` : denoiseRegions.length ? "Denoise the picked slices & Create Version" : "Denoise the whole file & Create Version")}
                                                    onMouseLeave={() => setHelpText("")}
                                                >
                                                    {denoiseBusy === 'apply' ? <RefreshCw size={12} className="animate-spin" /> : <Check size={12} />}
                                                    {denoiseBusy === 'apply' ? "Working" : `Apply${denoiseRegions.length ? ` to ${sliceCount(denoiseRegions.length)}` : ''}`}
                                                </button>
                                                <button onClick={handleResetDenoise}
                                                    disabled={!canResetDenoise || denoiseBusy !== null}
                                                    className={`flex items-center gap-2 px-3 py-1.5 rounded text-xs font-bold uppercase tracking-wider transition-colors ${!canResetDenoise ? 'opacity-50 cursor-not-allowed bg-gray-900 text-gray-600 border border-gray-800' : 'bg-gray-800 hover:bg-red-900/50 text-red-400 border border-transparent hover:border-red-900/30'}`}
                                                    onMouseEnter={() => setHelpText(`Reset Denoise to ${DENOISE_START.amountDb} dB and threshold ${DENOISE_START.thresholdDb} dB`)}
                                                    onMouseLeave={() => setHelpText("")}
                                                ><RotateCcw size={12} /> Reset Tool</button>
                                            </div>
                                        </div>
                                    )}

                                    {/* Limiter Panel */}
                                    {activeTool === 'limiter' && (
                                        <div className="flex flex-wrap items-center gap-3">
                                            <div className="flex items-center gap-1 bg-black/40 p-1 rounded-lg border border-gray-800">
                                                <button
                                                    onClick={() => setLimiterMode('compressor')}
                                                    className={`px-2 py-1 rounded text-[10px] font-bold uppercase transition-colors ${limiterMode === 'compressor' ? 'bg-red-500 text-white' : 'text-gray-500 hover:bg-gray-800'}`}
                                                    onMouseEnter={() => setHelpText("Auto Limiter: Acts like an upward compressor, pushing volume up towards the ceiling.")}
                                                    onMouseLeave={() => setHelpText("")}
                                                >Auto</button>
                                                <button
                                                    onClick={() => setLimiterMode('peak')}
                                                    className={`px-2 py-1 rounded text-[10px] font-bold uppercase transition-colors ${limiterMode === 'peak' ? 'bg-red-500 text-white' : 'text-gray-500 hover:bg-gray-800'}`}
                                                    onMouseEnter={() => setHelpText("Peak Limiter: Cuts off any volume over the threshold.")}
                                                    onMouseLeave={() => setHelpText("")}
                                                >Peak</button>
                                            </div>

                                            <div className="flex items-center gap-4 phone:flex-wrap phone:gap-2 bg-black/40 p-1.5 rounded-lg border border-gray-800">
                                                <div className="flex flex-col gap-1 min-w-[7rem]">
                                                    <div className="flex justify-between items-center text-[10px] uppercase font-bold text-gray-500">
                                                        <label>{limiterMode === 'peak' ? 'Limit' : 'Threshold'}</label>
                                                        <span className="text-red-400">{limiterThreshold}dB</span>
                                                    </div>
                                                    <input type="range" min="-24" max="0" step="0.5" value={limiterThreshold}
                                                        onChange={(e) => { setLimiterThreshold(Number(e.target.value)); handleDirtyChange(); }}
                                                        onDoubleClick={() => { setLimiterThreshold(-6); handleDirtyChange(); }}
                                                        onMouseEnter={() => setHelpText(limiterMode === 'peak' ? "Peak Threshold (DBL-Click to Reset)" : "Limiter Threshold (DBL-Click to Reset)")}
                                                        onMouseLeave={() => setHelpText("")}
                                                        className="w-24 h-2 bg-gray-700 rounded-lg appearance-none cursor-pointer accent-red-400"
                                                    />
                                                </div>

                                                {limiterMode === 'compressor' && (
                                                    <div className={`flex flex-col gap-1 min-w-[7rem] ${limiterNormalize ? 'opacity-40' : ''}`}
                                                        onMouseEnter={() => setHelpText(limiterNormalize ? "Normalize sets the level, so the ceiling has no effect. Turn Normalize off to use it" : "Limiter Output Ceiling (DBL-Click to Reset)")}
                                                        onMouseLeave={() => setHelpText("")}
                                                    >
                                                        <div className="flex justify-between items-center text-[10px] uppercase font-bold text-gray-500">
                                                            <label htmlFor="limiter-ceiling">Ceiling</label>
                                                            <span className="text-red-400">{limiterCeiling.toFixed(1)}dB</span>
                                                        </div>
                                                        <input id="limiter-ceiling" type="range" min="-3" max="0" step="0.1" value={limiterCeiling}
                                                            disabled={limiterNormalize}
                                                            onChange={(e) => { setLimiterCeiling(Number(e.target.value)); handleDirtyChange(); }}
                                                            onDoubleClick={() => { setLimiterCeiling(-0.3); handleDirtyChange(); }}
                                                            className="w-24 h-2 bg-gray-700 rounded-lg appearance-none cursor-pointer accent-red-400 disabled:cursor-not-allowed"
                                                        />
                                                    </div>
                                                )}

                                                <button
                                                    onClick={() => setLimiterNormalize(!limiterNormalize)}
                                                    aria-pressed={limiterNormalize}
                                                    className={`flex items-center gap-1.5 px-2 py-1.5 rounded text-[10px] font-bold uppercase transition-colors ${limiterNormalize ? 'bg-red-500 text-white' : 'bg-gray-800 hover:bg-gray-700 text-red-400'}`}
                                                    onMouseEnter={() => setHelpText(`After limiting, bring the peak to ${LIMITER_NORMALIZE_DB} dB`)}
                                                    onMouseLeave={() => setHelpText("")}
                                                >
                                                    <Maximize2 size={12} /> Normalize {LIMITER_NORMALIZE_DB} dB
                                                </button>
                                            </div>

                                            <div className="flex items-center gap-2 phone:flex-wrap">
                                                <button onClick={handlePreviewLimiter}
                                                    className={`flex items-center gap-2 px-3 py-1.5 rounded text-xs font-bold uppercase tracking-wider transition-colors ${isPreviewingLimiter ? 'bg-red-500 text-white hover:bg-gray-800' : 'bg-gray-800 hover:bg-red-500 text-white'}`}
                                                    onMouseEnter={() => setHelpText(isPreviewingLimiter ? "Stop Preview" : "Hear Limiter Effect")}
                                                    onMouseLeave={() => setHelpText("")}
                                                >
                                                    {isPreviewingLimiter ? <Pause size={12} /> : <Play size={12} />}
                                                    {isPreviewingLimiter ? "Stop" : "Preview"}
                                                </button>
                                                {hearOriginalButton('limiter', 'bg-red-500 text-white', 'text-red-400')}
                                                <button onClick={handleApplyLimiter}
                                                    className="flex items-center gap-2 px-3 py-1.5 rounded text-xs font-bold uppercase tracking-wider bg-gray-800 hover:bg-green-600 text-green-400 hover:text-white transition-colors border border-green-900/50"
                                                    onMouseEnter={() => setHelpText("Apply Limiter & Create Version")}
                                                    onMouseLeave={() => setHelpText("")}
                                                ><Check size={12} /> Apply</button>
                                                <button onClick={() => { setLimiterThreshold(-6); setLimiterCeiling(-0.3); if (isPreviewingLimiter && wavesurfer.current && currentBlob) { loadSourceBlob(currentBlob); setIsPreviewingLimiter(false); } handleDirtyChange(); }}
                                                    disabled={!isLimiterDirty}
                                                    className={`flex items-center gap-2 px-3 py-1.5 rounded text-xs font-bold uppercase tracking-wider transition-colors ${!isLimiterDirty ? 'opacity-50 cursor-not-allowed bg-gray-900 text-gray-600 border border-gray-800' : 'bg-gray-800 hover:bg-red-900/50 text-red-400 border border-transparent hover:border-red-900/30'}`}
                                                    onMouseEnter={() => setHelpText("Reset Limiter Settings")}
                                                    onMouseLeave={() => setHelpText("")}
                                                ><RotateCcw size={12} /> Reset Tool</button>
                                            </div>
                                        </div>
                                    )}

                                    {/* Cutter Panel */}
                                    {activeTool === 'cutter' && (
                                        <div className="flex flex-wrap items-center gap-3">
                                            <div className="flex items-center gap-4 phone:flex-wrap phone:gap-2 bg-black/40 p-1.5 rounded-lg border border-gray-800">
                                                <div className="flex flex-col gap-0.5 min-w-[6rem]">
                                                    <div className="text-[10px] uppercase font-bold text-gray-500">Regions</div>
                                                    <div className="text-xs font-bold text-amber-400">
                                                        {cutRegions.length} cut{cutRegions.length !== 1 ? 's' : ''}
                                                        {cutRegions.length > 0 && (
                                                            <span className="text-gray-500 ml-1">(-{cutRegions.reduce((s, r) => s + (r.end - r.start), 0).toFixed(2)}s)</span>
                                                        )}
                                                    </div>
                                                </div>
                                                <div className="flex flex-col gap-1 min-w-[6rem]">
                                                    <div className="flex justify-between items-center text-[10px] uppercase font-bold text-gray-500">
                                                        <label>Crossfade</label>
                                                        <span className="text-amber-400">{(cutCrossfade * 1000).toFixed(0)}ms</span>
                                                    </div>
                                                    <input type="range" min="0" max="0.1" step="0.001" value={cutCrossfade}
                                                        onChange={(e) => editTool('cutCrossfade', Number(e.target.value))}
                                                        onDoubleClick={() => editTool('cutCrossfade', 0.01)}
                                                        onMouseEnter={() => setHelpText("Crossfade at cut seams (DBL-Click to Reset)")}
                                                        onMouseLeave={() => setHelpText("")}
                                                        className="w-20 h-2 bg-gray-700 rounded-lg appearance-none cursor-pointer accent-amber-400"
                                                    />
                                                </div>
                                                {slicePoints.length > 0 && (
                                                    <button
                                                        onClick={() => setPickSlices(!pickSlices)}
                                                        disabled={isPreviewingCut}
                                                        aria-pressed={pickSlices}
                                                        className={`flex items-center gap-1.5 px-2 py-1.5 rounded text-[10px] font-bold uppercase transition-colors disabled:opacity-40 ${pickSlices ? 'bg-amber-500 text-white' : 'bg-gray-800 hover:bg-gray-700 text-amber-400'}`}
                                                        onMouseEnter={() => setHelpText("Click whole slices to cut them, instead of drawing cuts")}
                                                        onMouseLeave={() => setHelpText("")}
                                                    >
                                                        <Flag size={12} /> Pick slices
                                                    </button>
                                                )}
                                                <div className="text-[9px] text-gray-500 max-w-[110px] leading-tight">
                                                    {pickingSlices ? 'Click a slice to cut it, again to keep it.' : 'Double-click waveform to add. Drag edges.'}
                                                </div>
                                            </div>

                                            <div className="h-6 w-px bg-gray-800 phone:hidden"></div>

                                            <div className="flex items-center gap-2 phone:flex-wrap">
                                                <button
                                                    onClick={() => {
                                                        if (isPreviewingCut && currentBlob && wavesurfer.current) {
                                                            loadSourceBlob(currentBlob);
                                                            setIsPreviewingCut(false);
                                                        } else {
                                                            handlePreviewCut();
                                                        }
                                                    }}
                                                    disabled={cutRegions.length === 0}
                                                    className={`flex items-center gap-2 px-3 py-1.5 rounded text-xs font-bold uppercase tracking-wider transition-colors ${isPreviewingCut ? 'bg-amber-500 text-white hover:bg-amber-600' : cutRegions.length === 0 ? 'bg-gray-900 text-gray-600 cursor-not-allowed' : 'bg-gray-800 hover:bg-amber-500 text-white'}`}
                                                    onMouseEnter={() => setHelpText(isPreviewingCut ? "Return to editing cuts" : "Hear Result After Cuts")}
                                                    onMouseLeave={() => setHelpText("")}
                                                >
                                                    {isPreviewingCut ? <Scissors size={12} /> : <Play size={12} />}
                                                    {isPreviewingCut ? "Tweak Cuts" : "Preview"}
                                                </button>
                                                <button onClick={handleApplyCut} disabled={cutRegions.length === 0}
                                                    className={`flex items-center gap-2 px-3 py-1.5 rounded text-xs font-bold uppercase tracking-wider transition-colors border ${cutRegions.length === 0 ? 'bg-gray-900 border-gray-800 text-gray-600 cursor-not-allowed' : 'bg-gray-800 hover:bg-green-600 text-green-400 hover:text-white border-green-900/50'}`}
                                                    onMouseEnter={() => setHelpText("Apply Cuts & Create Version")}
                                                    onMouseLeave={() => setHelpText("")}
                                                ><Check size={12} /> Apply</button>
                                                <button onClick={() => { editTool('cutRegions', NONE); editTool('cutCrossfade', 0.01); if (isPreviewingCut && wavesurfer.current && currentBlob) { loadSourceBlob(currentBlob); setIsPreviewingCut(false); } }}
                                                    disabled={!isCutterDirty}
                                                    className={`flex items-center gap-2 px-3 py-1.5 rounded text-xs font-bold uppercase tracking-wider transition-colors ${!isCutterDirty ? 'opacity-50 cursor-not-allowed bg-gray-900 text-gray-600 border border-gray-800' : 'bg-gray-800 hover:bg-red-900/50 text-red-400 border border-transparent hover:border-red-900/30'}`}
                                                    onMouseEnter={() => setHelpText("Clear All Cut Regions")}
                                                    onMouseLeave={() => setHelpText("")}
                                                ><RotateCcw size={12} /> Reset Tool</button>
                                            </div>

                                            <div className="flex items-center gap-2 phone:flex-wrap bg-black/40 p-1.5 rounded-lg border border-gray-800">
                                                <QuietSettings level={quietLevel} shortest={quietShortest} onLevel={setQuietLevel} onShortest={setQuietShortest} setHelpText={setHelpText} />
                                                <button
                                                    onClick={handleFindQuiet}
                                                    disabled={!originalBuffer || isPreviewingCut}
                                                    className="flex items-center gap-1.5 px-2 py-1.5 rounded text-[10px] font-bold uppercase transition-colors bg-gray-800 hover:bg-amber-500 text-amber-400 hover:text-white disabled:opacity-40 disabled:cursor-not-allowed"
                                                    onMouseEnter={() => setHelpText(`Cut every part under ${quietLevel} dBFS for ${quietShortest} s or more. ${Math.round(Math.max(QUIET_BEFORE, cutCrossfade) * 1000)} ms before each sound and ${Math.round(Math.max(QUIET_AFTER, cutCrossfade) * 1000)} ms after it stay.`)}
                                                    onMouseLeave={() => setHelpText("")}
                                                >
                                                    <VolumeX size={12} /> Find quiet
                                                </button>
                                                {floorText && <div className="text-[9px] text-gray-500 leading-tight">{floorText}</div>}
                                            </div>
                                        </div>
                                    )}

                                    {/* Slicer Panel */}
                                    {activeTool === 'slicer' && (
                                        <div className="flex flex-col gap-2">
                                            {/* Row 1: Inspector & Primary Actions */}
                                            <div className="flex flex-wrap items-center gap-3">
                                                {/* Active Slice Inspector */}
                                                <div className="flex items-center gap-3 bg-black/40 p-1.5 rounded-lg border border-gray-800">
                                                    <div className="flex items-center gap-1">
                                                        <button
                                                            onClick={() => setActiveSliceIdx(Math.max(0, activeSliceIdx - 1))}
                                                            disabled={activeSliceIdx === 0}
                                                            className="p-1 rounded bg-gray-800 hover:bg-gray-700 disabled:opacity-50 text-gray-400 hover:text-white transition-colors"
                                                        >
                                                            <ChevronDown size={14} className="rotate-90" />
                                                        </button>
                                                        <div className="flex flex-col gap-0.5 min-w-[3.5rem] items-center">
                                                            <div className="text-[10px] uppercase font-bold text-gray-500">Slice</div>
                                                            <div className="text-xs font-bold text-red-400">{activeSliceIdx + 1}</div>
                                                        </div>
                                                        <button
                                                            onClick={() => setActiveSliceIdx(Math.min(slicePoints.length, activeSliceIdx + 1))}
                                                            disabled={activeSliceIdx === slicePoints.length}
                                                            className="p-1 rounded bg-gray-800 hover:bg-gray-700 disabled:opacity-50 text-gray-400 hover:text-white transition-colors"
                                                        >
                                                            <ChevronDown size={14} className="-rotate-90" />
                                                        </button>
                                                    </div>

                                                    <button
                                                        onClick={handlePlaySlice}
                                                        className="flex items-center justify-center w-8 h-8 rounded-full bg-red-900/40 hover:bg-red-600 text-red-400 hover:text-white border border-red-500/30 transition-colors"
                                                        title="Play Slice"
                                                    >
                                                        <Play size={14} className="ml-0.5" />
                                                    </button>
                                                    <button
                                                        onClick={handleCutSlice}
                                                        disabled={slicePoints.length === 0 || isSlicerLocked || isProcessing}
                                                        className="flex items-center gap-1.5 px-2 py-1.5 rounded text-[10px] font-bold uppercase bg-gray-800 hover:bg-red-600 text-red-400 hover:text-white transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
                                                        title="Cut this slice's audio out of the file"
                                                        onMouseEnter={() => setHelpText("Cut this slice's audio out. The version before it stays in History")}
                                                        onMouseLeave={() => setHelpText("")}
                                                    >
                                                        <Scissors size={12} /> Cut slice
                                                    </button>

                                                    <div className="flex items-center gap-2 ml-2">
                                                        {/* Start Marker */}
                                                        <div className="flex flex-col gap-0.5 text-center">
                                                            <div className="text-[9px] uppercase font-bold text-gray-500">
                                                                {activeSliceIdx === 0 ? 'Start' : `M${activeSliceIdx}`}
                                                            </div>
                                                            <div className="flex items-center gap-1">
                                                                {activeSliceIdx === 0 ? (
                                                                    <div className="text-xs font-bold text-gray-400 w-12 bg-gray-900/50 rounded py-0.5 text-center">0.000</div>
                                                                ) : (
                                                                    <>
                                                                        <ScrubNumber
                                                                            value={slicePoints[activeSliceIdx - 1] ?? 0} step={0.001} width="w-[4.5rem]"
                                                                            min={slicePoints[activeSliceIdx - 2] ?? 0} max={slicePoints[activeSliceIdx] ?? editorDuration}
                                                                            disabled={isSlicerLocked} ariaLabel={`Marker ${activeSliceIdx - 1 + 1}, seconds`}
                                                                            onChange={(v) => handleSliceMarkerChange(activeSliceIdx - 1, v)}
                                                                            onHover={(on) => setHelpText(on ? "Marker time in seconds: drag or click to type" : "")}
                                                                        />
                                                                        <button
                                                                            onClick={() => handleRemoveSliceMarker(activeSliceIdx - 1)}
                                                                            onMouseEnter={() => setHoveredMarkerIdx(activeSliceIdx - 1)}
                                                                            onMouseLeave={() => setHoveredMarkerIdx(null)}
                                                                            className="p-1 rounded hover:bg-red-500/20 text-gray-500 hover:text-red-400 transition-colors"
                                                                            title="Remove Marker"
                                                                        >
                                                                            <X size={10} />
                                                                        </button>
                                                                    </>
                                                                )}
                                                            </div>
                                                        </div>
                                                        <span className="text-gray-600 text-xs font-bold">-</span>
                                                        {/* End Marker */}
                                                        <div className="flex flex-col gap-0.5 text-center">
                                                            <div className="text-[9px] uppercase font-bold text-gray-500">
                                                                {activeSliceIdx === slicePoints.length ? 'End' : `M${activeSliceIdx + 1}`}
                                                            </div>
                                                            <div className="flex items-center gap-1">
                                                                {activeSliceIdx === slicePoints.length ? (
                                                                    <div className="text-xs font-bold text-gray-400 w-12 bg-gray-900/50 rounded py-0.5 text-center">{editorDuration.toFixed(3)}</div>
                                                                ) : (
                                                                    <>
                                                                        <ScrubNumber
                                                                            value={slicePoints[activeSliceIdx] ?? 0} step={0.001} width="w-[4.5rem]"
                                                                            min={slicePoints[activeSliceIdx - 1] ?? 0} max={slicePoints[activeSliceIdx + 1] ?? editorDuration}
                                                                            disabled={isSlicerLocked} ariaLabel={`Marker ${activeSliceIdx + 1}, seconds`}
                                                                            onChange={(v) => handleSliceMarkerChange(activeSliceIdx, v)}
                                                                            onHover={(on) => setHelpText(on ? "Marker time in seconds: drag or click to type" : "")}
                                                                        />
                                                                        <button
                                                                            onClick={() => handleRemoveSliceMarker(activeSliceIdx)}
                                                                            onMouseEnter={() => setHoveredMarkerIdx(activeSliceIdx)}
                                                                            onMouseLeave={() => setHoveredMarkerIdx(null)}
                                                                            className="p-1 rounded hover:bg-red-500/20 text-gray-500 hover:text-red-400 transition-colors"
                                                                            title="Remove Marker"
                                                                        >
                                                                            <X size={10} />
                                                                        </button>
                                                                    </>
                                                                )}
                                                            </div>
                                                        </div>
                                                    </div>
                                                </div>

                                                <div className="flex items-center gap-1 bg-black/40 p-1.5 rounded-lg border border-gray-800">
                                                    <button 
                                                        onClick={() => setIsSlicerLocked(!isSlicerLocked)}
                                                        className={`p-1.5 rounded transition-colors ${isSlicerLocked ? 'bg-red-900/40 text-red-500 hover:text-red-400' : 'bg-gray-800 text-gray-500 hover:text-gray-300'}`}
                                                        title={isSlicerLocked ? "Unlock Slices" : "Lock Slices"}
                                                    >
                                                        {isSlicerLocked ? <Lock size={12} /> : <Unlock size={12} />}
                                                    </button>
                                                    <button 
                                                        onClick={() => setSnapToSlices(!snapToSlices)}
                                                        className={`p-1.5 rounded transition-colors ${snapToSlices ? 'bg-synthux-blue/40 text-synthux-blue hover:text-blue-400' : 'bg-gray-800 text-gray-500 hover:text-gray-300'}`}
                                                        title="Snap Edits to Slices"
                                                    >
                                                        <Magnet size={12} />
                                                    </button>
                                                </div>

                                                <div className="flex items-center gap-2 phone:flex-wrap">
                                                    <button onClick={handleApplySlicer}
                                                        className={`flex items-center gap-2 px-3 py-1.5 rounded text-xs font-bold uppercase tracking-wider transition-colors border ${JSON.stringify([...slicePoints].sort()) === JSON.stringify([...initialSlicePoints].sort())
                                                            ? 'bg-gray-800 hover:bg-gray-700 text-gray-400 border-gray-700/50'
                                                            : 'bg-green-900/40 hover:bg-green-600 text-green-400 hover:text-white border-green-500/30'
                                                            }`}
                                                        onMouseEnter={() => setHelpText("Save Slice Markers to Metadata")}
                                                        onMouseLeave={() => setHelpText("")}
                                                    >
                                                        <Check size={12} />
                                                        Save to File
                                                        {JSON.stringify([...slicePoints].sort()) !== JSON.stringify([...initialSlicePoints].sort()) && (
                                                            <span className="text-[8px] opacity-70 ml-1">(not saved)</span>
                                                        )}
                                                    </button>

                                                    <button onClick={() => { editTool('slicePoints', initialSlicePoints); editTool('tempo', initialTempo); }}
                                                        disabled={!isSlicerDirty}
                                                        className={`flex items-center gap-2 px-3 py-1.5 rounded text-xs font-bold uppercase tracking-wider transition-colors ${!isSlicerDirty ? 'opacity-50 cursor-not-allowed bg-gray-900 text-gray-600 border border-gray-800' : 'bg-gray-800 hover:bg-red-900/50 text-red-400 border border-transparent hover:border-red-900/30'}`}
                                                        onMouseEnter={() => setHelpText("Revert to file's original slices")}
                                                        onMouseLeave={() => setHelpText("")}
                                                    ><RotateCcw size={12} /> Reset Tool</button>

                                                    <button onClick={handleClearAllSlices}
                                                        className="flex items-center gap-2 px-3 py-1.5 rounded text-xs font-bold uppercase tracking-wider bg-gray-800 hover:bg-red-900/50 text-red-400 transition-colors"
                                                        onMouseEnter={() => setHelpText("Remove All Slice Markers")}
                                                        onMouseLeave={() => setHelpText("")}
                                                    ><Trash2 size={12} /> Remove All</button>
                                                </div>
                                            </div>

                                            {/* Row 2: Generation & Formatting */}
                                            <div className="flex flex-wrap items-center gap-3">
                                                <div className="flex flex-wrap items-center gap-x-4 gap-y-2 bg-black/40 p-1.5 rounded-lg border border-gray-800">
                                                    <div className="flex flex-col gap-0.5 min-w-[5rem]">
                                                        <div className="text-[10px] uppercase font-bold text-gray-500">Markers</div>
                                                        <div className="text-xs font-bold text-red-400">{slicePoints.length}</div>
                                                    </div>

                                                    <div className="h-6 w-px bg-gray-800 phone:hidden"></div>

                                                    <BpmInput value={tempo} onChange={(bpm) => editTool('tempo', bpm)} />

                                                    <div className="h-6 w-px bg-gray-800 phone:hidden"></div>

                                                    <div className="flex items-center gap-1">
                                                        <div className="text-[9px] uppercase font-bold text-gray-600 mr-2">Auto-Slice:</div>
                                                        {[4, 8, 16, 32].map(n => (
                                                            <button key={n} onClick={() => handleAutoSlice(n - 1)}
                                                                className={`px-2 py-1 rounded text-[10px] font-bold transition-colors ${slicePoints.length === n - 1 ? 'bg-red-600 text-white' : 'bg-gray-800 hover:bg-gray-700 text-gray-400 hover:text-white'}`}
                                                                onMouseEnter={() => setHelpText(`Auto-divide into ${n} slices`)}
                                                                onMouseLeave={() => setHelpText("")}
                                                            >{n}</button>
                                                        ))}
                                                        <div className="flex items-center gap-1 pl-2 ml-1 border-l border-gray-700">
                                                            <ScrubNumber
                                                                value={customSliceCount} min={1} max={MAX_SLICES} width="w-14"
                                                                onChange={setCustomSliceCount} ariaLabel="Slice count"
                                                                onHover={(on) => setHelpText(on ? "Number of equal slices: drag or click to type" : "")}
                                                            />
                                                            <button
                                                                onClick={() => handleAutoSlice(customSliceCount - 1)}
                                                                className="px-2 py-1 rounded text-[10px] font-bold bg-gray-800 hover:bg-red-600 text-red-400 hover:text-white transition-colors"
                                                                onMouseEnter={() => setHelpText(`Auto-divide into ${customSliceCount} slices`)}
                                                                onMouseLeave={() => setHelpText("")}
                                                            >
                                                                Slice
                                                            </button>
                                                        </div>
                                                    </div>

                                                    <div className="h-6 w-px bg-gray-800 mx-2 phone:hidden"></div>

                                                    <div className="flex items-center gap-1">
                                                        <div className="text-[9px] uppercase font-bold text-gray-600 mr-2">Detect:</div>
                                                        <select
                                                            value={detectLevel}
                                                            onChange={(e) => setDetectLevel(e.target.value as CueLevel | 'sounds')}
                                                            className="bg-gray-900 border border-gray-700 text-red-400 text-[10px] font-bold py-1 px-1 rounded focus:outline-none focus:border-red-500"
                                                            onMouseEnter={() => setHelpText(detectLevel === 'sounds' ? 'A marker where each sound starts after a quiet part' : detectLevel === 'auto' ? 'Normal, eased off until it fits the max' : CUE_LEVELS.find(l => l.value === detectLevel)?.hint || '')}
                                                            onMouseLeave={() => setHelpText("")}
                                                        >
                                                            {CUE_LEVELS.map(l => <option key={l.value} value={l.value}>Hits: {l.label}</option>)}
                                                            <option value="sounds">Sounds</option>
                                                        </select>
                                                        {detectLevel === 'sounds' && <QuietSettings level={quietLevel} shortest={quietShortest} onLevel={setQuietLevel} onShortest={setQuietShortest} setHelpText={setHelpText} />}
                                                        <div className="text-[9px] uppercase font-bold text-gray-600 ml-1">Max</div>
                                                        <ScrubNumber
                                                            value={detectMaxSlices} min={2} max={MAX_SLICES} width="w-16"
                                                            onChange={setDetectMaxSlices} ariaLabel="Most slices"
                                                            onHover={(on) => setHelpText(on ? `Most slices to keep: over this, ${detectLevel === 'sounds' ? 'the sounds after the shortest quiet parts' : 'the weakest hits'} are dropped` : "")}
                                                        />
                                                        <button
                                                            onClick={() => handleDetectSlices(detectLevel, detectMaxSlices)}
                                                            disabled={!originalBuffer || isSlicerLocked || isProcessing}
                                                            className="px-2 py-1 rounded text-[10px] font-bold bg-gray-800 hover:bg-red-600 text-red-400 hover:text-white transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                                                            onMouseEnter={() => setHelpText(`${detectLevel === 'sounds' ? 'Slice where each sound starts after a quiet part' : 'Slice at the hits'}, up to ${detectMaxSlices} slices (replaces current markers)`)}
                                                            onMouseLeave={() => setHelpText("")}
                                                        >
                                                            Detect
                                                        </button>
                                                        {detectLevel === 'sounds' && floorText && <div className="text-[9px] text-gray-500 leading-tight ml-1">{floorText}</div>}
                                                    </div>

                                                    <div className="h-6 w-px bg-gray-800 mx-2 phone:hidden"></div>

                                                    <button
                                                        onClick={() => setShowKeyboardMapModal(true)}
                                                        className="flex items-center gap-1.5 px-2 py-1 rounded text-[10px] font-bold bg-gray-800 hover:bg-gray-700 text-gray-400 transition-colors"
                                                        onMouseEnter={() => setHelpText("View Keyboard Map")}
                                                        onMouseLeave={() => setHelpText("")}
                                                    >
                                                        <Keyboard size={12} /> Map
                                                    </button>

                                                    {!noMangler && (
                                                        <button
                                                            onClick={handleSlicesToMangler}
                                                            disabled={slicePoints.length === 0}
                                                            className="flex items-center gap-1.5 px-2 py-1 rounded text-[10px] font-bold bg-gray-800 hover:bg-synthux-red/30 text-synthux-red transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
                                                            onMouseEnter={() => setHelpText("Open these slices in the Mangler: one snippet per slice, to reorder, remove or repitch")}
                                                            onMouseLeave={() => setHelpText("")}
                                                        >
                                                            <Dices size={12} /> Edit in Mangler
                                                        </button>
                                                    )}
                                                </div>
                                            </div>
                                        </div>
                                    )}
                                    {/* Pitch Panel */}
                                    {activeTool === 'pitch' && (
                                        <div className="flex flex-wrap items-center gap-3">
                                            <div className="flex items-center gap-4 phone:flex-wrap phone:gap-2 bg-black/40 p-1.5 rounded-lg border border-gray-800">
                                                <div className="flex flex-col gap-0.5 min-w-[7rem]">
                                                    <div className="text-[10px] uppercase font-bold text-gray-500">Semitones</div>
                                                    <div className="text-xs font-bold text-synthux-blue">
                                                        {pitchSemitones > 0 ? '+' : ''}{pitchSemitones} ST
                                                    </div>
                                                </div>
                                                <div className="flex flex-col gap-1">
                                                    <input type="range" min="-12" max="12" step="1" value={pitchSemitones}
                                                        onChange={(e) => handlePitchSliderChange(parseInt(e.target.value))}
                                                        onDoubleClick={() => handlePitchSliderChange(0)}
                                                        onMouseEnter={() => setHelpText("Pitch Shift in Semitones (DBL-Click to Reset)")}
                                                        onMouseLeave={() => setHelpText("")}
                                                        className="w-32 h-2 bg-gray-700 rounded-lg appearance-none cursor-pointer accent-synthux-blue"
                                                    />
                                                </div>
                                                <div className="text-[9px] text-gray-600 max-w-[100px] leading-tight">
                                                    {pickingSlices ? 'Click a slice to add it. Shift+click selects more.' : 'Shift pitch up/down. Detection uses current region.'}
                                                </div>
                                            </div>

                                            <div className="h-6 w-px bg-gray-800 phone:hidden"></div>

                                            <div className="flex items-center gap-2 phone:flex-wrap">
                                                <button onClick={handleSelectAllPitch} disabled={isPreviewing}
                                                    className={`flex items-center gap-2 px-3 py-1.5 rounded text-xs font-bold uppercase tracking-wider transition-colors ${isPreviewing ? 'bg-gray-900 text-gray-700 cursor-not-allowed' : 'bg-gray-800 hover:bg-gray-700 text-gray-300'}`}
                                                    onMouseEnter={() => setHelpText("Select entire waveform for pitching")}
                                                    onMouseLeave={() => setHelpText("")}
                                                >
                                                    <Maximize2 size={12} /> All
                                                </button>
                                                {slicePoints.length > 0 && (
                                                    <button
                                                        onClick={togglePitchPickSlices}
                                                        disabled={isPreviewing}
                                                        aria-pressed={pickSlices}
                                                        className={`flex items-center gap-2 px-3 py-1.5 rounded text-xs font-bold uppercase tracking-wider transition-colors disabled:opacity-40 ${pickSlices ? 'bg-synthux-blue text-white' : 'bg-gray-800 hover:bg-gray-700 text-synthux-blue'}`}
                                                        onMouseEnter={() => setHelpText("Click whole slices to pitch them, each at its own semitones. Shift+click selects more")}
                                                        onMouseLeave={() => setHelpText("")}
                                                    >
                                                        <Flag size={12} /> Pick slices
                                                    </button>
                                                )}

                                                <div className="h-4 w-px bg-gray-700 mx-1 phone:hidden"></div>

                                                <button onClick={isPreviewing ? handleResetPitch : handlePreviewPitch} disabled={isProcessing || (pitchRegions.length === 0 && !isPreviewing)}
                                                    className={`flex items-center gap-2 px-3 py-1.5 rounded text-xs font-bold uppercase tracking-wider transition-colors ${isProcessing || (pitchRegions.length === 0 && !isPreviewing) ? 'bg-gray-900 text-gray-700 cursor-not-allowed' : (isPreviewing ? 'bg-synthux-blue text-white hover:bg-red-500' : 'bg-gray-800 hover:bg-synthux-blue text-white')}`}
                                                    onMouseEnter={() => setHelpText(isPreviewing ? "Stop Preview & Restore Selections" : "Preview pitch changes")}
                                                    onMouseLeave={() => setHelpText("")}
                                                >
                                                    {isPreviewing ? <Pause size={12} /> : <Play size={12} />}
                                                    {isPreviewing ? "Stop" : "Preview"}
                                                </button>

                                                <button onClick={handleApplyPitch} disabled={pitchRegions.length === 0 || isProcessing}
                                                    className={`flex items-center gap-2 px-3 py-1.5 rounded text-xs font-bold uppercase tracking-wider transition-all border ${pitchRegions.length === 0 || isProcessing ? 'bg-gray-900 border-gray-800 text-gray-700 cursor-not-allowed' : 'bg-synthux-blue/20 hover:bg-synthux-blue text-synthux-blue hover:text-white border-synthux-blue/30'}`}
                                                    onMouseEnter={() => setHelpText("Apply all pitch tunings to file")}
                                                    onMouseLeave={() => setHelpText("")}
                                                >
                                                    <Check size={12} /> Apply
                                                </button>

                                                <button onClick={() => { editTool('pitchRegions', NONE); setPitchSemitones(0); if (isPreviewing) handleResetPitch(); }}
                                                    disabled={!isPitchDirty}
                                                    className={`flex items-center gap-2 px-3 py-1.5 rounded text-xs font-bold uppercase tracking-wider transition-colors ${!isPitchDirty ? 'opacity-50 cursor-not-allowed bg-gray-900 text-gray-600 border border-gray-800' : 'bg-gray-800 hover:bg-red-900/50 text-red-400 border border-transparent hover:border-red-900/30'}`}
                                                    onMouseEnter={() => setHelpText("Reset Pitch Tool")}
                                                    onMouseLeave={() => setHelpText("")}
                                                ><RotateCcw size={12} /> Reset Tool</button>


                                                <div className="h-4 w-px bg-gray-700 mx-1 phone:hidden"></div>

                                                <button onClick={handleDetectPitch} disabled={isProcessing || isPreviewing}
                                                    className={`flex items-center gap-2 px-3 py-1.5 rounded text-xs font-bold uppercase tracking-wider transition-colors ${isProcessing || isPreviewing ? 'bg-gray-900 text-gray-700 cursor-not-allowed' : 'bg-gray-800 hover:bg-synthux-blue hover:text-white text-gray-400'}`}
                                                    onMouseEnter={() => setHelpText("Detect pitch of selected region")}
                                                    onMouseLeave={() => setHelpText("")}
                                                >
                                                    <Activity size={12} className={isProcessing ? 'animate-pulse' : ''} />
                                                    {detectedPitch ? `${detectedPitch.toFixed(1)} Hz` : 'Detect'}
                                                </button>
                                            </div>
                                        </div>
                                    )}

                                    {/* Stereo Panel */}
                                    {activeTool === 'stereo' && (
                                        <div className="flex flex-wrap items-center gap-3">
                                            <div className="flex items-center gap-4 phone:flex-wrap phone:gap-2 bg-black/40 p-1.5 rounded-lg border border-gray-800">
                                                <div className="flex flex-col gap-0.5 min-w-[7rem]">
                                                    <div className="text-[10px] uppercase font-bold text-gray-500">Channels</div>
                                                    <div className="text-xs font-bold text-purple-400">
                                                        {originalBuffer?.numberOfChannels || 1} Channel(s)
                                                    </div>
                                                </div>
                                                <div className="text-[9px] text-gray-600 max-w-[150px] leading-tight">
                                                    Split stereo into mono versions or keep specific sides.
                                                </div>
                                            </div>

                                            <div className="flex items-center gap-2 phone:flex-wrap">
                                                <button
                                                    onClick={() => setStereoSplitView(!stereoSplitView)}
                                                    disabled={!originalBuffer || originalBuffer.numberOfChannels <= 1}
                                                    className={`flex items-center gap-2 px-3 py-1.5 rounded text-xs font-bold uppercase tracking-wider transition-all border ${!originalBuffer || originalBuffer.numberOfChannels <= 1
                                                        ? 'bg-gray-900 border-gray-800 text-gray-700 cursor-not-allowed'
                                                        : stereoSplitView
                                                            ? 'bg-synthux-blue/20 border-synthux-blue text-synthux-blue shadow-lg shadow-blue-500/10'
                                                            : 'bg-gray-800 border-gray-700 text-gray-400 hover:text-gray-300'
                                                        }`}
                                                    onMouseEnter={() => setHelpText(stereoSplitView ? "Superimpose channels (Merged View)" : "Split channels vertically (Stacked View)")}
                                                    onMouseLeave={() => setHelpText("")}
                                                >
                                                    {stereoSplitView ? <Maximize2 size={12} /> : <Minimize2 size={12} />}
                                                    {stereoSplitView ? "STACKED" : "MERGED"}
                                                </button>
                                            </div>

                                            <div className="h-6 w-px bg-gray-800 phone:hidden"></div>


                                            <div className="flex items-center gap-2 phone:flex-wrap">
                                                <button onClick={() => handleSplitStereo('L')}
                                                    className="flex items-center gap-2 px-3 py-1.5 rounded text-xs font-bold uppercase tracking-wider bg-[#00A3FF]/20 border border-[#00A3FF]/30 text-[#00A3FF] hover:bg-[#00A3FF] hover:text-white transition-all shadow-lg shadow-blue-500/10"
                                                    onMouseEnter={() => setHelpText("Save Left Channel to Pool")}
                                                    onMouseLeave={() => setHelpText("")}
                                                >L</button>
                                                <button onClick={() => handleSplitStereo('R')}
                                                    disabled={originalBuffer?.numberOfChannels === 1}
                                                    className={`flex items-center gap-2 px-3 py-1.5 rounded text-xs font-bold uppercase tracking-wider transition-all border ${originalBuffer?.numberOfChannels === 1
                                                        ? 'bg-gray-900 border-gray-800 text-gray-700 cursor-not-allowed'
                                                        : 'bg-[#FFB900]/20 border border-[#FFB900]/30 text-[#FFB900] hover:bg-[#FFB900] hover:text-black shadow-lg shadow-yellow-500/10'
                                                        }`}
                                                    onMouseEnter={() => setHelpText("Save Right Channel to Pool")}
                                                    onMouseLeave={() => setHelpText("")}
                                                >R</button>
                                                <button onClick={() => handleSplitStereo('both')}
                                                    disabled={originalBuffer?.numberOfChannels === 1}
                                                    className={`flex items-center gap-2 px-3 py-1.5 rounded text-xs font-bold uppercase tracking-wider transition-colors border ${originalBuffer?.numberOfChannels === 1 ? 'bg-gray-900 border-gray-800 text-gray-700 cursor-not-allowed' : 'bg-gray-800 hover:bg-green-600 text-green-400 hover:text-white border-green-900/50'}`}
                                                    onMouseEnter={() => setHelpText("Save Both Channels Separately")}
                                                    onMouseLeave={() => setHelpText("")}
                                                ><Check size={12} /> Split Both</button>
                                            </div>
                                        </div>
                                    )}
                                </div>
                            )}
                        </div>

                        {/* Hover Help Text: in the flow under the toolbar, so a taller toolbar pushes it down instead of covering it */}
                        <div className="shrink-0 h-4 mb-1 px-1 leading-4 truncate text-[10px] text-synthux-blue font-mono tracking-widest uppercase pointer-events-none">
                            {helpText || "Ready"}
                        </div>

                        {/* VIEW TOOLBAR (42s status & zoom) - sits right on top of the wave it controls */}
                        <div className="relative z-30 flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-2 phone:px-2 phone:gap-x-2 bg-[#111] border border-gray-800 rounded-t-xl shrink-0">

                            {/* Shortcuts (Left corner) + 42s Status */}
                            <div className="flex-1 flex items-center justify-start gap-4">
                                <div className="relative group shrink-0 phone:hidden">
                                    <button
                                        type="button"
                                        className="p-1 rounded text-gray-500 hover:text-white hover:bg-gray-800 focus:text-white focus:outline-none transition-colors"
                                        aria-label="Keyboard and mouse shortcuts"
                                    >
                                        <Keyboard size={14} />
                                    </button>
                                    <div className="absolute left-0 top-full mt-2 z-50 hidden group-hover:block group-focus-within:block w-60 p-3 rounded-lg border border-gray-700 bg-[#0d0d0d] shadow-xl shadow-black/60 text-[11px] text-gray-300 pointer-events-none">
                                        <div className="mb-2 text-[10px] font-bold uppercase tracking-widest text-gray-500">Shortcuts</div>
                                        {([
                                            ['Space', 'Play / pause'],
                                            ['Ctrl + Z', 'Undo'],
                                            ['Ctrl + Shift + Z', 'Redo'],
                                            ['Ctrl + scroll', 'Horizontal zoom'],
                                            ['Alt + scroll', 'Wave height'],
                                            ['Shift + scroll', 'dB zoom'],
                                            ['Drag bottom edge', 'Wave height'],
                                        ] as const).map(([keys, what]) => (
                                            <div key={keys} className="flex justify-between gap-3 py-0.5">
                                                <kbd className="font-mono text-synthux-yellow">{keys}</kbd>
                                                <span className="text-gray-400">{what}</span>
                                            </div>
                                        ))}
                                    </div>
                                </div>
                                {!isPhone && undoButtons}
                                {(() => {
                                    const duration = regionState.end - regionState.start;
                                    const isTrimOverLimit = duration > 42.01;
                                    const isFileOverLimit = editorDuration > 42.01;

                                    // Always show if it's a long file OR we're in the trim tool
                                    const showStatus = isFileOverLimit || activeTool === 'trim';

                                    // Explicitly safe if we are in the trim tool and within limit
                                    const isSafe = activeTool === 'trim' && !isTrimOverLimit;

                                    // Show warning if the TRIM is over 42s OR if the FILE is over 42s (but we're not in the "safe" trim view)
                                    const showWarning = isTrimOverLimit || (isFileOverLimit && activeTool !== 'trim');

                                    if (!showStatus) return null;

                                    return (
                                        <div className="flex items-center gap-4">
                                            <div className={`text-xs font-bold uppercase tracking-widest flex items-center gap-2 ${showWarning ? 'text-red-500' : isSafe ? 'text-green-500' : 'text-gray-500'}`}>
                                                {showWarning && <span>⚠️</span>}
                                                {isSafe && <span>✅</span>}
                                                <span>Trim: {duration.toFixed(2)}s</span>
                                                {isSafe && <span className="text-[10px] normal-case opacity-80">(Safe)</span>}
                                                {isFileOverLimit && !isTrimOverLimit && activeTool !== 'trim' && <span className="text-[10px] normal-case opacity-80">(File: {editorDuration.toFixed(2)}s)</span>}
                                                {isTrimOverLimit && <span className="text-[10px] normal-case opacity-80">(Max 42s)</span>}
                                            </div>
                                            {activeTool === 'trim' && (
                                                <button
                                                    onClick={() => {
                                                        if (regions.current) {
                                                            const list = regions.current.getRegions();
                                                            if (list.length > 0) {
                                                                const r = list[0];
                                                                const center = r.start + (duration / 2);
                                                                const newStart = Math.max(0, center - 21);
                                                                const newEnd = Math.min(editorDuration, center + 21);
                                                                r.setOptions({ start: newStart, end: newEnd });
                                                                setRegionState({ start: newStart, end: newEnd });
                                                                handleDirtyChange();
                                                            }
                                                        }
                                                    }}
                                                    className={`px-2 py-0.5 rounded text-[10px] font-bold uppercase transition-all border ${isTrimOverLimit
                                                        ? 'bg-red-900/30 hover:bg-red-900/50 border-red-500/50 text-red-200'
                                                        : 'bg-gray-800 hover:bg-gray-700 border-gray-600 text-gray-400 hover:text-white'
                                                        }`}
                                                >
                                                    Set 42s
                                                </button>
                                            )}
                                        </div>
                                    )
                                })()}
                            </div>

                            {/* Zoom Controls (Right) */}
                            <div className="flex flex-wrap items-center gap-2">
                                {/* Vertical Zoom (Visual Gain) */}
                                <div className="flex items-center gap-1.5 px-2 py-1 bg-gray-900/50 rounded-lg border border-gray-800/50 mr-1" title="Vertical Zoom (Amplitude)">
                                    <Activity size={12} className="text-gray-500" />
                                    <input
                                        type="range"
                                        min={V_ZOOM_MIN}
                                        max={V_ZOOM_MAX}
                                        step="0.1"
                                        value={vZoom}
                                        onChange={(e) => setVZoom(Number(e.target.value))}
                                        onDoubleClick={() => setVZoom(1.0)}
                                        onMouseEnter={() => setHelpText("Amplitude zoom · Shift+scroll · Double-click to reset")}
                                        onMouseLeave={() => setHelpText("")}
                                        className="w-[150px] phone:w-12 h-1.5 bg-gray-700 rounded-lg appearance-none cursor-pointer accent-synthux-blue"
                                    />
                                    <button
                                        onClick={() => setVZoom(1.0)}
                                        className="p-1 hover:bg-gray-800 rounded text-gray-400 hover:text-white transition-colors ml-1"
                                        title="Fit Vertically"
                                    >
                                        <Maximize2 size={12} />
                                    </button>
                                </div>

                                <button
                                    onClick={() => setShowDbScale(!showDbScale)}
                                    className={`mr-2 flex items-center gap-1 transition-all ${showDbScale ? 'text-synthux-yellow opacity-100' : 'text-gray-500 opacity-50'}`}
                                    title={showDbScale ? "Hide dB Scale" : "Show dB Scale"}
                                    onMouseEnter={() => setHelpText(showDbScale ? "Hide dB Scale Overlay" : "Show dB Scale Overlay")}
                                    onMouseLeave={() => setHelpText("")}
                                >
                                    <Eye size={14} />
                                </button>
                                <button
                                    onClick={cycleCueView}
                                    disabled={slicePoints.length === 0 || activeTool === 'slicer'}
                                    className={`mr-2 flex items-center gap-1 text-[10px] font-bold uppercase transition-all disabled:opacity-30 ${cueView === 'off' ? 'text-gray-500 opacity-50' : 'text-red-400'}`}
                                    title={slicePoints.length === 0 ? 'No cue points in this file' : activeTool === 'slicer' ? 'Always shown in the Slicer' : CUE_VIEWS[cueView].title}
                                >
                                    <Flag size={cueView === 'small' ? 10 : 14} /> <span className="phone:hidden">Cues</span>
                                </button>
                                <button onClick={handleFitView} className="px-2 py-1 hover:bg-gray-800 rounded text-[10px] font-bold uppercase text-gray-400 hover:text-white flex items-center gap-1 border border-transparent hover:border-gray-700 transition-all" title="Fit All">
                                    <ArrowLeftRight size={14} /> <span className="phone:hidden">Fit View</span>
                                </button>
                                <button onClick={handleFitTrim} className="px-2 py-1 hover:bg-gray-800 rounded text-[10px] font-bold uppercase text-gray-400 hover:text-white flex items-center gap-1 border border-transparent hover:border-gray-700 transition-all" title="Fit Trim">
                                    <Scissors size={14} /> <span className="phone:hidden">Fit Trim</span>
                                </button>
                                <div className="w-px h-4 bg-gray-700 mx-2 phone:hidden"></div>
                                <button onClick={handleZoomOut} disabled={zoom <= (minZoom * 1.001)} className={`p-1 hover:bg-gray-800 rounded text-gray-400 hover:text-white ${zoom <= (minZoom * 1.001) ? 'opacity-30' : ''}`}><ZoomOut size={16} /></button>
                                <input
                                    type="range" min={minZoom || 0.1} max="1000" step="0.1" value={zoom}
                                    onChange={(e) => setZoomCentered(Number(e.target.value))}
                                    onDoubleClick={() => setZoomCentered(minZoom)}
                                    onMouseEnter={() => setHelpText("Horizontal zoom · Ctrl+scroll · Double-click to fit")}
                                    onMouseLeave={() => setHelpText("")}
                                    className="w-[150px] phone:w-14 h-1.5 bg-gray-700 rounded-lg appearance-none cursor-pointer"
                                />
                                <button onClick={handleZoomIn} className="p-1 hover:bg-gray-800 rounded text-gray-400 hover:text-white"><ZoomIn size={16} /></button>
                                {isPhone && undoButtons}
                            </div>
                        </div>

                        {/* Editor Container - SCROLLABLE WINDOW, as tall as the wave */}
                        <div className="shrink-0 bg-[#111] border-x border-gray-800 relative z-20 flex flex-col overflow-hidden min-w-0 max-w-full">

                            {/* Scroll Area Wrapper - This handles the overflow-x */}
                            <div
                                ref={scrollContainerRef}
                                className="w-full overflow-x-auto overflow-y-hidden editor-scroll touch-none"
                                style={{ userSelect: 'none' }}
                                onScroll={handleEditorScroll}
                            >

                                {/* Fixed Height Content Strip with Ruler */}
                                <div className="relative flex flex-col" style={{ width: contentWidth }}>

                                    {/* Playhead Ruler - Always visible seeking */}
                                    <PlayheadRuler
                                        duration={editorDuration}
                                        currentTime={currentTime}
                                        points={automationPoints}
                                        onSeek={(t) => {
                                            seekEditor(t);
                                        }}
                                        onPointsChange={(pts) => {
                                            editTool('automationPoints', pts);
                                        }}
                                        className="w-full z-30"
                                    />

                                    {/* Waveform Area */}
                                    <div className="relative" style={{ height: waveHeight }}>
                                        {/* WaveSurfer Sticky Window */}
                                        <div
                                            className="sticky left-0 h-full z-0 overflow-hidden pointer-events-none"
                                            style={{ width: viewportWidth }}
                                        >
                                            {/* dB Scale Background Overlay - Now inside sticky window with viewportWidth */}
                                            {showDbScale && <DbScale width={viewportWidth} height={waveHeight} vZoom={vZoom} />}

                                            <div
                                                ref={containerRef}
                                                className="w-full h-full bg-black/20 cursor-text touch-none pointer-events-auto"
                                                onPointerDown={handleWaveformPointerDown}
                                                onPointerMove={handleWaveformPointerMove}
                                                onPointerUp={handleWaveformPointerUp}
                                                onPointerLeave={handleWaveformPointerUp}
                                            />
                                        </div>

                                        {/* Automation Overlay (New) */}
                                        <AutomationOverlay
                                            points={automationPoints}
                                            duration={editorDuration}
                                            width={contentWidth}
                                            height={waveHeight}
                                            active={activeTool === 'automation'}
                                            onPointsChange={(pts) => {
                                                editTool('automationPoints', pts);
                                                // Auto-enable panel if adding points
                                                if (pts.length > 0 && activeTool !== 'automation') {
                                                    setActiveTool('automation');
                                                }
                                            }}
                                            onSeek={seekEditor}
                                            smooth={smooth}
                                            snapPoints={slicePoints}
                                            snapToSlices={snapToSlices}
                                        />

                                        {/* Cutter Overlay */}
                                        <CutterOverlay
                                            regions={cutRegions}
                                            duration={editorDuration}
                                            width={contentWidth}
                                            height={waveHeight}
                                            onRegionsChange={(updated) => editTool('cutRegions', updated)}
                                            active={activeTool === 'cutter'}
                                            isPreviewing={isPreviewingCut}
                                            pickSlices={pickingSlices}
                                            snapPoints={slicePoints}
                                            snapToSlices={snapToSlices}
                                        />

                                        {/* Normalize's parts */}
                                        <CutterOverlay
                                            look="normalize"
                                            regions={normalizeRegions}
                                            duration={editorDuration}
                                            width={contentWidth}
                                            height={waveHeight}
                                            onRegionsChange={(updated) => editTool('normalizeRegions', updated)}
                                            active={activeTool === 'normalize'}
                                            pickSlices={pickingSlices}
                                            snapPoints={slicePoints}
                                            snapToSlices={snapToSlices}
                                            fade={normalizeFade}
                                            label={`${normalizationLevel} dB`}
                                            onSeek={seekEditor}
                                        />

                                        {/* EQ's parts */}
                                        <CutterOverlay
                                            look="eq"
                                            regions={eqRegions}
                                            duration={editorDuration}
                                            width={contentWidth}
                                            height={waveHeight}
                                            onRegionsChange={(updated) => editTool('eqRegions', updated)}
                                            active={activeTool === 'eq'}
                                            pickSlices={pickingSlices}
                                            snapPoints={slicePoints}
                                            snapToSlices={snapToSlices}
                                            fade={eqFade}
                                            onSeek={seekEditor}
                                        />

                                        {/* Denoise's noise parts, in From noise. Shown but not drawn while Pick slices is on. */}
                                        <CutterOverlay
                                            look="noise"
                                            regions={noiseRegions}
                                            duration={editorDuration}
                                            width={contentWidth}
                                            height={waveHeight}
                                            onRegionsChange={(updated) => editTool('noiseRegions', updated)}
                                            active={activeTool === 'denoise' && denoiseMode === 'noise' && !pickingSlices}
                                            shown={activeTool === 'denoise' && denoiseMode === 'noise'}
                                            snapPoints={slicePoints}
                                            snapToSlices={snapToSlices}
                                        />

                                        {/* The slices Denoise cleans: picked while Pick slices is on, shown all the time */}
                                        <CutterOverlay
                                            look="clean"
                                            regions={denoiseRegions}
                                            duration={editorDuration}
                                            width={contentWidth}
                                            height={waveHeight}
                                            onRegionsChange={(updated) => editTool('denoiseRegions', updated)}
                                            active={activeTool === 'denoise' && pickingSlices}
                                            shown={activeTool === 'denoise'}
                                            pickSlices
                                            snapPoints={slicePoints}
                                            fade={PART_FADE}
                                        />

                                        {/* Slicer Overlay */}
                                        {/* While the Mangler has a take loaded, its cue points (read-only) instead of the file's slices */}
                                        {activeTool === 'mangle' && mangleTake ? (
                                            <SlicerOverlay
                                                points={mangleTake.cues}
                                                duration={editorDuration}
                                                width={contentWidth}
                                                height={waveHeight}
                                                maxSlices={255}
                                                onPointsChange={() => { }}
                                                active={false}
                                                view="full"
                                                isLocked
                                            />
                                        ) : (
                                            <SlicerOverlay
                                                points={shownSlicePoints}
                                                duration={editorDuration}
                                                width={contentWidth}
                                                height={waveHeight}
                                                maxSlices={MAX_SLICES}
                                                onPointsChange={(points) => editTool('slicePoints', points)}
                                                active={activeTool === 'slicer'}
                                                activeSliceIdx={activeSliceIdx}
                                                onActiveSliceChange={setActiveSliceIdx}
                                                hoveredMarkerIdx={hoveredMarkerIdx}
                                                view={pickingSlices && cueView === 'off' ? 'full' : cueView}
                                                isLocked={isSlicerLocked}
                                            />
                                        )}

                                        {/* The snippet hovered in the Mangler's list */}
                                        {activeTool === 'mangle' && mangleTake && waveHighlight && editorDuration > 0 && (
                                            <div
                                                className="absolute top-0 bottom-0 z-40 pointer-events-none bg-white/10 border-x border-white/50"
                                                style={{
                                                    left: (waveHighlight[0] / editorDuration) * contentWidth,
                                                    width: Math.max(1, ((waveHighlight[1] - waveHighlight[0]) / editorDuration) * contentWidth),
                                                }}
                                            />
                                        )}

                                        {/* Pitch Selection Overlay */}
                                        <PitchOverlay
                                            regions={pitchRegions}
                                            duration={isPreviewing && previewDuration ? previewDuration : editorDuration}
                                            width={contentWidth}
                                            height={waveHeight}
                                            onRegionsChange={(updated) => editTool('pitchRegions', updated)}
                                            active={activeTool === 'pitch'}
                                            currentPitch={pitchSemitones}
                                            isPreviewing={isPreviewing && activeTool === 'pitch'}
                                            previewRegions={pitchPreview?.regions}
                                            snapPoints={slicePoints}
                                            pickSlices={pickingSlices && activeTool === 'pitch'}
                                        />

                                        {/* Limiter Overlay (New) */}
                                        <LimiterOverlay
                                            thresholdDb={limiterThreshold}
                                            onThresholdChange={(db) => {
                                                setLimiterThreshold(db);
                                                handleDirtyChange();
                                            }}
                                            width={contentWidth}
                                            height={waveHeight}
                                            vZoom={vZoom}
                                            active={activeTool === 'limiter' && limiterMode === 'peak'}
                                        />

                                        {/* Fade Overlay - PLACED LAST FOR MAX Z-INDEX PRIORITY */}
                                        {activeTool === 'trim' && editorDuration > 0 && (
                                            <div className="absolute inset-0 z-50 pointer-events-none" style={{ width: contentWidth, height: waveHeight }}>
                                                <FadeOverlay
                                                    width={contentWidth}
                                                    height={waveHeight}
                                                    fadeIn={fadeIn}
                                                    fadeOut={fadeOut}
                                                    duration={editorDuration}
                                                    region={regionState}
                                                    active={activeTool === 'trim'}
                                                    onFadeChange={(type, duration) => {
                                                        if (activeTool !== 'trim') return;
                                                        const rounded = Math.round(duration * 100) / 100;
                                                        if (type === 'in') setFadeIn(rounded);
                                                        else setFadeOut(rounded);
                                                        if (hasTrimmed) setHasTrimmed(false);
                                                        handleDirtyChange();
                                                    }}
                                                    onRegionChange={(start, end) => {
                                                        if (activeTool !== 'trim') return;
                                                        const regionList = regions.current?.getRegions();
                                                        if (regionList && regionList.length > 0) {
                                                            regionList[0].setOptions({ start, end });
                                                        }
                                                        setRegionState({ start, end });
                                                        if (hasTrimmed) setHasTrimmed(false);
                                                    }}
                                                />
                                            </div>
                                        )}

                                        {/* Loop Overlay */}
                                        {activeTool === 'loop' && editorDuration > 0 && (
                                            <div className="absolute inset-0 z-50 pointer-events-none" style={{ width: contentWidth, height: waveHeight }}>
                                                {loopMode === 'bpm' ? (
                                                    <SyncLoopOverlay
                                                        width={contentWidth}
                                                        height={waveHeight}
                                                        duration={editorDuration}
                                                        region={regionState}
                                                        bpm={loopBpm}
                                                        fade={Math.min(syncFadeSeconds, regionState.start)}
                                                        isPreview={isPreviewingLoop}
                                                    />
                                                ) : (
                                                    <LoopOverlay
                                                        width={contentWidth}
                                                        height={waveHeight}
                                                        duration={editorDuration}
                                                        region={regionState}
                                                        crossfade={loopCrossfade}
                                                        onCrossfadeChange={(val) => {
                                                            setLoopCrossfade(val);
                                                            handleDirtyChange();
                                                        }}
                                                        active={activeTool === 'loop'}
                                                        isPreview={isPreviewingLoop}
                                                    />
                                                )}
                                            </div>
                                        )}

                                        {/* Center Line Visual */}
                                        <div className="absolute inset-0 pointer-events-none border-t border-b border-dashed border-gray-700/30 top-1/2 -translate-y-1/2 h-0 z-0"></div>
                                    </div>
                                </div>
                            </div>
                        </div>

                        {/* Resize grip: drag the wave's bottom edge (Alt+scroll does the same) */}
                        <div
                            onPointerDown={handleWaveResizeStart}
                            onDoubleClick={() => setWaveHeight(defaultWaveHeight())}
                            onMouseEnter={() => setHelpText("Drag to resize the wave · Alt+scroll · Double-click to reset")}
                            onMouseLeave={() => setHelpText("")}
                            className="shrink-0 h-3 flex items-center justify-center bg-[#111] border border-t-0 border-gray-800 rounded-b-xl cursor-ns-resize group touch-none"
                            title={`Wave height ${waveHeight}px`}
                        >
                            <div className="w-10 h-1 rounded-full bg-gray-700 group-hover:bg-synthux-blue transition-colors" />
                        </div>
                        </div>{/* /scrolling body */}

                        {/* Playback Controls - FIXED at bottom (outside scroll) */}
                        <div className="flex flex-col shrink-0 border-t border-gray-800 bg-[#1a1a1a] z-50 transition-all duration-200">



                            <div className="flex flex-wrap phone:flex-nowrap justify-center gap-4 px-6 pb-4 pt-3 phone:gap-2 phone:px-2 phone:pt-2 phone:pb-[max(0.5rem,env(safe-area-inset-bottom))]">
                                <button
                                    onClick={() => {
                                        const newLooping = !isLooping;
                                        setIsLooping(newLooping);

                                        // Only set region loop if TRIM TOOL is active
                                        if (activeTool === 'trim' && regions.current) {
                                            const list = regions.current.getRegions();
                                            const trimRegion = list.find((r: any) => r.id === 'trim-region');
                                            if (trimRegion) {
                                                trimRegion.setOptions({ loop: newLooping });
                                            }
                                        }
                                    }}
                                    className={`flex items-center justify-center w-12 h-12 phone:w-10 phone:h-10 phone:shrink-0 rounded-full border border-gray-700 transition-all ${isLooping ? 'bg-synthux-blue text-white border-transparent' : 'bg-gray-800 text-gray-400 hover:text-white'}`}
                                    title={isLooping ? "Looping Active" : "Enable Looping"}
                                >
                                    <Repeat size={20} />
                                </button>

                                <button
                                    onClick={handlePlayPause}
                                    aria-label={isPlaying ? 'Pause' : 'Play'}
                                    className="flex items-center justify-center gap-2 px-6 h-12 phone:w-10 phone:shrink-0 phone:px-0 phone:h-10 bg-gray-800 hover:bg-gray-700 rounded-full text-base font-bold transition-all hover:scale-105 active:scale-95 shadow-lg shadow-black/50"
                                >
                                    {isPlaying ? <Pause fill="white" size={18} /> : <Play fill="white" size={18} />}
                                    <span className="phone:hidden">{isPlaying ? 'PAUSE' : 'PLAY'}</span>
                                </button>
                                <div title={commitClean ? "File is up to date" : commitLabels.hint} className="phone:flex-1 phone:min-w-0">
                                    <button
                                        onClick={() => {
                                            if (!isDirty && loadedVersionId !== activeVersionId && onAssignVersion) {
                                                onAssignVersion(loadedVersionId);
                                            } else {
                                                const unapplied = listUnappliedTools();
                                                if (unapplied.length > 0) {
                                                    setUnappliedPrompt(unapplied);
                                                    return;
                                                }
                                                if (wavesurfer.current && isPlaying) {
                                                    wavesurfer.current.pause();
                                                    setIsPlaying(false);
                                                }
                                                handleSave();
                                            }
                                        }}
                                        disabled={isProcessing}
                                        className={`flex items-center gap-2 px-6 h-12 phone:w-full phone:justify-center phone:px-3 phone:h-10 phone:gap-1.5 phone:text-[11px] rounded-full text-base font-bold transition-all shadow-lg ${
                                            isProcessing
                                                ? 'bg-gray-800 text-gray-500 cursor-not-allowed shadow-none'
                                                : !commitClean
                                                    ? 'bg-synthux-blue hover:bg-blue-500 text-white hover:scale-105 active:scale-95 shadow-synthux-blue/20'
                                                    : commitCleanTone === 'quiet'
                                                        ? 'bg-transparent border border-green-700/50 text-green-500/80 hover:text-green-400 hover:border-green-600 shadow-none'
                                                        : 'bg-green-600/90 hover:bg-green-600 text-white shadow-green-900/40'
                                        }`}
                                    >
                                        {isProcessing ? <RefreshCw className="animate-spin shrink-0" size={18} /> : commitClean ? <Check size={18} className="shrink-0" /> : <Save size={18} className="shrink-0" />}
                                        {/* A long label takes two lines on a phone rather than the row */}
                                        <span className="phone:min-w-0 phone:text-left phone:leading-tight phone:line-clamp-2">
                                            {isProcessing ? 'SAVING...' : commitClean ? commitLabels.clean : commitLabels.dirty}
                                        </span>
                                    </button>
                                </div>

                                {/*
                                  * Always CLOSE, always secondary. It used to turn green with a
                                  * check and read DONE once the work was saved — beside a commit
                                  * button that was also green with a check, saying something else.
                                  * "You are safe to leave" is the commit button's signal and it
                                  * already gives it; this one only ever closes the editor.
                                  */}
                                <button
                                    onClick={onClose}
                                    className="phone:hidden flex items-center gap-2 px-6 h-12 rounded-full text-base font-bold transition-all shadow-lg border
                                        bg-gray-800 hover:bg-gray-700 text-gray-400 border-transparent hover:border-gray-500"
                                    title={isDirty ? "Close without saving" : "Close Editor"}
                                >
                                    <X size={18} />
                                    CLOSE
                                </button>

                                {/* Save Unique Button (For Duplicates) */}
                                {isDuplicate && onSaveUnique && (
                                    <button
                                        onClick={async () => {
                                            if (!originalBuffer) return;
                                            setIsProcessing(true);
                                            try {
                                                // 1. Process Audio (Trim & Fade)
                                                const { start, end } = getEditRegion();

                                                // Determine processing tags
                                                const processingTags: ('normalized' | 'trimmed' | 'looped')[] = [];
                                                if (start > 0.01 || end < originalBuffer.duration - 0.01) processingTags.push('trimmed');
                                                // We don't have normalize state explicit here unless we ran it, but let's stick to trim/loop
                                                if (isLooping) processingTags.push('looped');

                                                let processed = await audioProcessor.trim(originalBuffer, start, end);
                                                if (fadeIn > 0 || fadeOut > 0) {
                                                    processed = await audioProcessor.applyFades(processed, fadeIn, fadeOut);
                                                }

                                                // 2. Encode
                                                const newId = uuidv4();
                                                const newSlicePoints = slicePoints.filter(p => p >= start && p <= end).map(p => p - start);
                                                const meta = { ...(metadata || {}), slicePoints: newSlicePoints, tempo: tempo || undefined, id: newId, processing: processingTags };
                                                const newBlob = encodeWAV(processed, meta);

                                                // 3. Callback
                                                onSaveUnique(newBlob, processed.duration, processingTags, newId);
                                                showToast("Saved as Unique File!", "success");
                                            } catch (e) {
                                                console.error(e);
                                                showToast("Failed to save unique file", "error");
                                            } finally {
                                                setIsProcessing(false);
                                            }
                                        }}
                                        disabled={isProcessing}
                                        className="flex items-center gap-2 px-6 h-12 phone:px-3 phone:h-10 phone:gap-1.5 phone:text-xs bg-orange-600 hover:bg-orange-500 rounded-full text-sm font-bold transition-all hover:scale-105 active:scale-95 shadow-lg border border-orange-500 text-white"
                                        title="Save as a new unique file and assign to this slot, leaving other duplicates unchanged."
                                    >
                                        <Copy size={16} /> SAVE UNIQUE
                                    </button>
                                )}

                                {/* The unused pool is a project concept — no project, no button. */}
                                {onSaveAsCopy && (
                                    <button
                                        onClick={() => {
                                            // Only ask when there is something to bake in. With
                                            // nothing pending the two answers are the same file.
                                            if (isTrimDirty || fadeIn > 0 || fadeOut > 0) {
                                                setShowPoolCopyPrompt(true);
                                            } else {
                                                saveCopyToPool(false);
                                            }
                                        }}
                                        disabled={isProcessing}
                                        className="flex items-center gap-2 px-6 h-12 phone:px-3 phone:h-10 phone:gap-1.5 phone:text-xs bg-gray-700 hover:bg-gray-600 rounded-full text-sm font-bold transition-all hover:scale-105 active:scale-95 shadow-lg border border-gray-600 text-gray-300"
                                        title="Save as a new Parked file (Unassigned)"
                                    >
                                        <Save size={16} /> SAVE COPY TO POOL
                                    </button>
                                )}

                                {typeof transportActions === 'function'
                                    ? transportActions({ commitClean })
                                    : transportActions}
                            </div>
                        </div>
                </div>
                </div>{/* /the two columns */}
            </div>

            {/* Advanced EQ Modal */}
            {
                showAdvancedEQModal && (
                    <FloatingPanel phone={isPhone} width={600} height={400} position={advancedEQPos} onMove={setAdvancedEQPos} zIndex="z-[100]">
                        <div className="bg-[#1a1a1a] border border-gray-700 rounded-2xl p-4 w-full h-full shadow-2xl relative overflow-hidden flex flex-col">
                            {/* Background Decoration */}
                            <div className="absolute top-0 left-0 w-full h-1 bg-gradient-to-r from-purple-500 via-pink-500 to-purple-500 drag-handle cursor-move"></div>

                            <div className="flex justify-between items-start mb-2 drag-handle cursor-move">
                                <div>
                                    <h3 className="text-xl font-black bg-gradient-to-r from-purple-400 to-pink-500 bg-clip-text text-transparent uppercase tracking-tighter leading-tight">Advanced 10-Band EQ</h3>
                                    <p className="text-gray-400 text-[10px] font-bold uppercase tracking-[0.1em] mt-0.5 flex items-center gap-1.5 focus:outline-none">
                                        <Activity size={12} className="text-purple-500" /> Surgical Frequency Control • ±24dB
                                    </p>
                                </div>
                                <button
                                    onClick={() => setShowAdvancedEQModal(false)}
                                    className="p-1.5 bg-gray-800/50 hover:bg-gray-800 rounded-full transition-colors text-gray-400 hover:text-white pointer-events-auto"
                                >
                                    <X size={18} />
                                </button>
                            </div>

                            <div className="flex justify-between items-center h-56 phone:h-44 gap-0.5 mb-4 phone:mb-3 bg-black/40 p-3 rounded-xl border border-gray-800/50 relative">
                                {/* DB Scale Background */}
                                <div className="absolute left-1 inset-y-4 flex flex-col justify-between text-[11px] font-mono text-gray-600 pointer-events-none pr-1 border-r border-gray-800/30">
                                    <span>+24</span>
                                    <span className="text-gray-500">0</span>
                                    <span>-24</span>
                                </div>

                                {ADVANCED_EQ_FREQS.map((freq, i) => (
                                    <div key={freq} className="flex-1 flex flex-col items-center h-full group pointer-events-none">
                                        <div
                                            className="flex-1 w-full flex flex-col items-center relative mb-2 pointer-events-auto cursor-ns-resize touch-none"
                                            onPointerDown={(e) => handleSliderPointerDown(i, e)}
                                            onPointerMove={(e) => handleSliderPointerMove(i, e)}
                                            onPointerUp={handleSliderPointerUp}
                                            onPointerLeave={handleSliderPointerUp}
                                        >
                                            {/* Interaction Logic Slider */}
                                            <div className="w-1 h-full bg-gray-900 rounded-full relative overflow-hidden flex flex-col justify-center pointer-events-none">
                                                {/* Track Gradient */}
                                                <div
                                                    className="absolute left-0 right-0 transition-all duration-75 rounded-full"
                                                    style={{
                                                        height: `${Math.abs(advancedEQBands[i]) / 48 * 100}%`,
                                                        bottom: advancedEQBands[i] >= 0 ? '50%' : `${50 - (Math.abs(advancedEQBands[i]) / 48 * 100)}%`,
                                                        backgroundColor: advancedEQBands[i] > 0 ? 'var(--color-synthux-green, #10b981)' : 'var(--color-synthux-orange, #f59e0b)',
                                                        boxShadow: `0 0 10px ${advancedEQBands[i] > 0 ? 'rgba(16, 185, 129, 0.4)' : 'rgba(245, 158, 11, 0.4)'}`
                                                    }}
                                                />
                                                {/* Zero Line */}
                                                <div className="absolute top-1/2 left-0 right-0 h-px bg-gray-700 z-0"></div>
                                            </div>

                                            {/* Custom Handle Visual */}
                                            <div
                                                className="absolute w-4 h-2 bg-white rounded-sm shadow-lg z-20 pointer-events-none transition-all duration-75 border border-gray-400"
                                                style={{
                                                    bottom: `${(advancedEQBands[i] + 24) / 48 * 100}%`,
                                                    transform: 'translateY(50%)'
                                                }}
                                            />
                                        </div>

                                        <div className="text-[11px] font-black text-gray-500 uppercase tracking-tighter group-hover:text-purple-400 transition-colors">
                                            {freq >= 1000 ? `${freq / 1000}k` : freq}
                                        </div>
                                        <div className={`text-[10px] font-mono mt-0.5 font-bold ${advancedEQBands[i] > 0 ? 'text-green-400' : advancedEQBands[i] < 0 ? 'text-red-400' : 'text-gray-600'}`}>
                                            {advancedEQBands[i] > 0 ? '+' : ''}{advancedEQBands[i].toFixed(1)}
                                        </div>
                                    </div>
                                ))}
                            </div>

                            <div className="flex flex-col gap-3 mt-auto">
                                <div className="flex justify-between items-center phone:flex-wrap phone:gap-2 bg-black/20 p-2 rounded-xl border border-white/5">
                                    <div className="flex items-center gap-1.5">
                                        <button
                                            onClick={() => { setIsAdvancedEQ(false); setShowAdvancedEQModal(false); }}
                                            className="px-2.5 py-1.5 bg-gray-800/80 hover:bg-gray-700 text-purple-400 rounded-lg text-[10px] font-black uppercase tracking-wider transition-colors border border-purple-500/20 flex items-center gap-1.5"
                                            title="Back to Basic 3-Band EQ"
                                        >
                                            <Minimize2 size={12} /> BASIC
                                        </button>
                                        <button
                                            onClick={() => setEqNormalize(!eqNormalize)}
                                            className={`px-2.5 py-1.5 rounded-lg text-[10px] font-black uppercase tracking-wider transition-all border flex items-center gap-1.5 ${eqNormalize ? 'bg-synthux-green/20 border-synthux-green text-synthux-green shadow-lg shadow-green-900/10' : 'bg-gray-800/80 border-gray-700 text-gray-400 hover:text-gray-300'}`}
                                        >
                                            <Maximize2 size={12} /> NORMALIZE
                                        </button>
                                        <button
                                            onClick={() => { setAdvancedEQBands(new Array(10).fill(0)); handleDirtyChange(); }}
                                            className="px-2.5 py-1.5 bg-gray-800/80 hover:bg-gray-700 text-gray-400 rounded-lg text-[10px] font-black uppercase tracking-wider transition-colors border border-gray-700"
                                        >
                                            RESET
                                        </button>
                                    </div>

                                    <div className="flex items-center gap-2">
                                        <button
                                            onClick={handlePreviewEQ}
                                            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[10px] font-black uppercase tracking-wider transition-all ${isPreviewingEQ ? 'bg-purple-600 text-white shadow-lg shadow-purple-500/20' : 'bg-gray-800/80 hover:bg-purple-600 text-white border border-gray-700'}`}
                                        >
                                            {isPreviewingEQ ? <RefreshCw size={12} className="animate-spin" /> : <Play size={12} fill="currentColor" />}
                                            PREVIEW
                                        </button>
                                        {hearOriginalButton('eq', 'bg-purple-500 text-white', 'text-purple-400')}
                                        <button
                                            onClick={() => { handleApplyEQ(); setShowAdvancedEQModal(false); }}
                                            className="flex items-center gap-1.5 px-4 py-1.5 bg-green-600 hover:bg-green-500 text-white rounded-lg text-[10px] font-black uppercase tracking-wider transition-all shadow-lg shadow-green-900/20"
                                        >
                                            <Check size={14} strokeWidth={3} /> Apply{eqRegions.length ? ` to ${partCount(eqRegions.length)}` : ''}
                                        </button>
                                    </div>
                                </div>
                            </div>
                        </div>
                    </FloatingPanel>
                )
            }

            {/* Keyboard Slicer Map Panel */}
            {showKeyboardMapModal && (
                <FloatingPanel phone={isPhone} width={550} height={320} position={keyboardSlicerPos} onMove={setKeyboardSlicerPos} zIndex="z-[200]">
                    <KeyboardSlicerModal
                        isOpen={showKeyboardMapModal}
                        onClose={() => setShowKeyboardMapModal(false)}
                        layout={keyboardLayout}
                        onLayoutChange={setKeyboardLayout}
                        onPlaySlice={playSliceByIndex}
                        activeSliceIdx={activeSliceIdx}
                        triggeredSliceIdx={triggeredSliceIdx}
                    />
                </FloatingPanel>
            )}
        </div>
    );
};
