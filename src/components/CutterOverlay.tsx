import React, { useRef, useCallback, useState, useEffect } from 'react';
import { isCoarsePointer } from '../utils/touchGestures';
import { isTyping } from '../utils/keyboard';
import { toggleCut } from '../lib/audio/cuts';

export interface CutRegion {
    id: string;
    start: number; // seconds
    end: number;   // seconds
    selected: boolean;
}

interface CutterOverlayProps {
    regions: CutRegion[];
    duration: number;
    width: number;
    height: number;
    onRegionsChange: (regions: CutRegion[]) => void;
    active: boolean;
    isPreviewing?: boolean;
    snapPoints?: number[];
    snapToSlices?: boolean;
    /** A click cuts the slice between two `snapPoints`, or keeps it again. Cuts can't be drawn or dragged meanwhile. */
    pickSlices?: boolean;
    /** The Cutter's red stripes, Normalize's parts in yellow, EQ's in purple, Denoise's noise parts in dark cyan, or the slices it cleans in light cyan. */
    look?: 'cut' | 'normalize' | 'eq' | 'noise' | 'clean';
    /** Drawn while not active too, without taking clicks: Denoise shows its noise parts and picked slices together. */
    shown?: boolean;
    /** Normalize and EQ: seconds the effect fades in and out over, inside each end of a part. */
    fade?: number;
    /** Over each part. Default: the look's own. */
    label?: string;
    /** A click on the wave or a part, not a drag, seeks there too. */
    onSeek?: (time: number) => void;
}

const LOOKS = {
    cut: { edge: '#dc2626', selectedEdge: '#ef4444', body: 'url(#cutStripes)', tint: 'rgba(239,68,68,0.15)', text: '#ef4444', dim: 'rgba(239,68,68,0.7)', label: '✂ CUT' },
    normalize: { edge: '#ca8a04', selectedEdge: '#eab308', body: 'rgba(234,179,8,0.06)', tint: 'rgba(234,179,8,0.18)', text: '#eab308', dim: 'rgba(234,179,8,0.7)', label: 'NORMALIZE' },
    eq: { edge: '#9333ea', selectedEdge: '#a855f7', body: 'rgba(168,85,247,0.06)', tint: 'rgba(168,85,247,0.18)', text: '#c084fc', dim: 'rgba(192,132,252,0.7)', label: 'EQ' },
    noise: { edge: '#0891b2', selectedEdge: '#06b6d4', body: 'rgba(6,182,212,0.06)', tint: 'rgba(6,182,212,0.18)', text: '#22d3ee', dim: 'rgba(34,211,238,0.7)', label: 'NOISE' },
    clean: { edge: '#67e8f9', selectedEdge: '#a5f3fc', body: 'rgba(103,232,249,0.12)', tint: 'rgba(103,232,249,0.24)', text: '#a5f3fc', dim: 'rgba(165,243,252,0.7)', label: 'CLEAN' },
} as const;

const CutterOverlay: React.FC<CutterOverlayProps> = ({
    regions,
    duration,
    width,
    height,
    onRegionsChange,
    active,
    isPreviewing = false,
    snapPoints = [],
    snapToSlices = false,
    pickSlices = false,
    look = 'cut',
    shown = false,
    fade = 0,
    label,
    onSeek,
}) => {
    const tone = LOOKS[look];
    const svgRef = useRef<SVGSVGElement>(null);
    const coarse = isCoarsePointer();
    const [dragState, setDragState] = useState<{
        type: 'create' | 'move' | 'resize-start' | 'resize-end';
        regionId?: string;
        startX: number;
        startTime: number;
        originalRegion?: CutRegion;
    } | null>(null);

    const timeToX = useCallback((t: number) => (t / duration) * width, [duration, width]);
    const xToTime = useCallback((x: number) => Math.max(0, Math.min(duration, (x / width) * duration)), [duration, width]);

    const getMouseX = useCallback((e: React.MouseEvent | MouseEvent) => {
        if (!svgRef.current) return 0;
        const rect = svgRef.current.getBoundingClientRect();
        return e.clientX - rect.left;
    }, []);

    const getSnappedTime = useCallback((time: number, thresholdPx = 10) => {
        if (!snapToSlices || !snapPoints || snapPoints.length === 0) return time;
        const snapThreshold = (thresholdPx / width) * duration;
        let nearest = time;
        let minDiff = Infinity;
        for (const p of snapPoints) {
            const diff = Math.abs(p - time);
            if (diff < minDiff) {
                minDiff = diff;
                nearest = p;
            }
        }
        return minDiff <= snapThreshold ? nearest : time;
    }, [snapToSlices, snapPoints, duration, width]);

    // Generate unique ID
    const genId = () => `cut-${Date.now()}-${Math.random().toString(36).substr(2, 4)}`;

    const [hovered, setHovered] = useState<number | null>(null); // seconds
    const sliceAt = (time: number) => {
        const edges = [0, ...[...snapPoints].sort((a, b) => a - b), duration];
        const end = edges.findIndex((edge, i) => i > 0 && time < edge);
        return end < 1 ? null : { start: edges[end - 1], end: edges[end] };
    };

    const handlePickSlice = (e: React.MouseEvent) => {
        const slice = sliceAt(xToTime(getMouseX(e)));
        // The second click of a double-click would undo the first.
        if (!slice || e.detail > 1) return;
        onRegionsChange(toggleCut(regions, slice).map(cut =>
            regions.find(r => r.start === cut.start && r.end === cut.end) ?? { ...cut, id: genId(), selected: false }));
    };
    const hoveredSlice = pickSlices && hovered !== null ? sliceAt(hovered) : null;

    // Double-click to create a new cut region (default 0.5s wide)
    const handleDoubleClick = useCallback((e: React.MouseEvent) => {
        if (!active || isPreviewing) return;
        e.preventDefault();
        e.stopPropagation();
        const x = getMouseX(e);
        const time = xToTime(x);
        const halfWidth = 0.25; // 0.25s on each side
        let newStart = Math.max(0, time - halfWidth);
        let newEnd = Math.min(duration, time + halfWidth);
        
        // If snapping, optionally snap the newly created region entirely or just center it on the snapped time?
        // If we snap creation, the center of the region snaps to the slice.
        const snappedTime = getSnappedTime(time, 15);
        if (snappedTime !== time) {
            newStart = Math.max(0, snappedTime - halfWidth);
            newEnd = Math.min(duration, snappedTime + halfWidth);
        }

        const newRegion: CutRegion = {
            id: genId(),
            start: newStart,
            end: newEnd,
            selected: true,
        };
        // Deselect others, add new
        const updated = regions.map(r => ({ ...r, selected: false }));
        updated.push(newRegion);
        onRegionsChange(updated);
    }, [active, getMouseX, xToTime, duration, regions, onRegionsChange]);

    /** A drag moved a part or an edge: the click that ends it is not a seek. */
    const draggedRef = useRef(false);
    const seekAt = useCallback((e: React.MouseEvent) => {
        const dragged = draggedRef.current;
        draggedRef.current = false;
        if (!dragged) onSeek?.(xToTime(getMouseX(e)));
    }, [onSeek, xToTime, getMouseX]);

    // Click to select/deselect
    const handleRegionClick = useCallback((e: React.MouseEvent, regionId: string) => {
        if (!active || isPreviewing) return;
        e.stopPropagation();
        const updated = regions.map(r => ({
            ...r,
            selected: r.id === regionId ? !r.selected : false,
        }));
        onRegionsChange(updated);
        seekAt(e);
    }, [active, isPreviewing, regions, onRegionsChange, seekAt]);

    // Click on background to deselect all
    const handleBackgroundClick = useCallback((e: React.MouseEvent) => {
        if (!active || isPreviewing) return;
        // Only deselect if not double-clicking
        const updated = regions.map(r => ({ ...r, selected: false }));
        onRegionsChange(updated);
        seekAt(e);
    }, [active, isPreviewing, regions, onRegionsChange, seekAt]);

    // Start drag for creating or resizing
    const handleEdgeMouseDown = useCallback((e: React.MouseEvent, regionId: string, edge: 'start' | 'end') => {
        if (!active || isPreviewing) return;
        e.preventDefault();
        e.stopPropagation();
        const region = regions.find(r => r.id === regionId);
        if (!region) return;
        draggedRef.current = false;
        setDragState({
            type: edge === 'start' ? 'resize-start' : 'resize-end',
            regionId,
            startX: getMouseX(e),
            startTime: edge === 'start' ? region.start : region.end,
            originalRegion: { ...region },
        });
    }, [active, regions, getMouseX]);

    const handleBodyMouseDown = useCallback((e: React.MouseEvent, regionId: string) => {
        if (!active || isPreviewing) return;
        e.preventDefault();
        e.stopPropagation();
        const region = regions.find(r => r.id === regionId);
        if (!region) return;
        // Select this region
        const updated = regions.map(r => ({ ...r, selected: r.id === regionId }));
        onRegionsChange(updated);
        draggedRef.current = false;
        setDragState({
            type: 'move',
            regionId,
            startX: getMouseX(e),
            startTime: region.start,
            originalRegion: { ...region },
        });
    }, [active, regions, getMouseX, onRegionsChange]);

    // Global mouse move/up for drag
    useEffect(() => {
        if (!dragState) return;

        const handleMouseMove = (e: MouseEvent) => {
            if (!svgRef.current || !dragState.originalRegion) return;
            const currentX = getMouseX(e);
            const dx = currentX - dragState.startX;
            if (Math.abs(dx) > 2) draggedRef.current = true;
            const dt = (dx / width) * duration;
            const orig = dragState.originalRegion;

            let updated: CutRegion[];
            switch (dragState.type) {
                case 'resize-start': {
                    let newStart = Math.max(0, Math.min(orig.end - 0.05, orig.start + dt));
                    newStart = getSnappedTime(newStart);
                    updated = regions.map(r =>
                        r.id === dragState.regionId ? { ...r, start: newStart, selected: true } : r
                    );
                    break;
                }
                case 'resize-end': {
                    let newEnd = Math.min(duration, Math.max(orig.start + 0.05, orig.end + dt));
                    newEnd = getSnappedTime(newEnd);
                    updated = regions.map(r =>
                        r.id === dragState.regionId ? { ...r, end: newEnd, selected: true } : r
                    );
                    break;
                }
                case 'move': {
                    const segLen = orig.end - orig.start;
                    let newStart = orig.start + dt;
                    newStart = Math.max(0, Math.min(duration - segLen, newStart));
                    // Snap the start (or end)
                    const snappedStart = getSnappedTime(newStart);
                    const snappedEnd = getSnappedTime(newStart + segLen);
                    
                    // Prioritize snapping start, then end, but don't snap both if it changes length
                    if (snappedStart !== newStart) {
                        newStart = snappedStart;
                    } else if (snappedEnd !== newStart + segLen) {
                        newStart = snappedEnd - segLen;
                    }

                    updated = regions.map(r =>
                        r.id === dragState.regionId ? { ...r, start: newStart, end: newStart + segLen, selected: true } : r
                    );
                    break;
                }
                default:
                    return;
            }
            onRegionsChange(updated);
        };

        const handleMouseUp = () => {
            setDragState(null);
        };

        window.addEventListener('pointermove', handleMouseMove);
        window.addEventListener('pointerup', handleMouseUp);
        window.addEventListener('pointercancel', handleMouseUp);
        return () => {
            window.removeEventListener('pointermove', handleMouseMove);
            window.removeEventListener('pointerup', handleMouseUp);
            window.removeEventListener('pointercancel', handleMouseUp);
        };
    }, [dragState, regions, duration, width, getMouseX, onRegionsChange]);

    // Delete key removes selected regions
    useEffect(() => {
        if (!active || isPreviewing) return;
        const handleKeyDown = (e: KeyboardEvent) => {
            if ((e.key === 'Delete' || e.key === 'Backspace') && !isTyping(e.target)) {
                const hasSelected = regions.some(r => r.selected);
                if (hasSelected) {
                    e.preventDefault();
                    onRegionsChange(regions.filter(r => !r.selected));
                }
            }
        };
        window.addEventListener('keydown', handleKeyDown);
        return () => window.removeEventListener('keydown', handleKeyDown);
    }, [active, regions, onRegionsChange]);

    if ((!active && !shown) || width <= 0 || duration <= 0) return null;

    return (
        <svg
            ref={svgRef}
            className="absolute inset-0 z-20"
            width={width}
            height={height}
            style={{ pointerEvents: active ? 'auto' : 'none', cursor: pickSlices ? 'pointer' : undefined }}
            onClick={pickSlices ? handlePickSlice : handleBackgroundClick}
            onDoubleClick={pickSlices ? undefined : handleDoubleClick}
            onPointerMove={pickSlices ? e => setHovered(xToTime(getMouseX(e))) : undefined}
            onPointerLeave={() => setHovered(null)}
        >
            {/* Striped pattern for cut regions */}
            <defs>
                <pattern id="cutStripes" patternUnits="userSpaceOnUse" width="8" height="8" patternTransform="rotate(45)">
                    <line x1="0" y1="0" x2="0" y2="8" stroke="rgba(239,68,68,0.3)" strokeWidth="4" />
                </pattern>
                {(['in', 'out'] as const).map(way => (
                    <linearGradient key={way} id={`${look}Fade-${way}`} x1={way === 'in' ? '0%' : '100%'} x2={way === 'in' ? '100%' : '0%'} y1="0%" y2="0%">
                        <stop offset="0%" stopColor={tone.tint} stopOpacity="0" />
                        <stop offset="100%" stopColor={tone.tint} />
                    </linearGradient>
                ))}
            </defs>

            {hoveredSlice && (
                <rect
                    x={timeToX(hoveredSlice.start)} y={0} width={timeToX(hoveredSlice.end) - timeToX(hoveredSlice.start)} height={height}
                    fill="rgba(255,255,255,0.08)" pointerEvents="none"
                />
            )}

            {isPreviewing ? (() => {
                const sorted = [...regions].sort((a, b) => a.start - b.start);
                let accumulatedLoss = 0;
                return sorted.map(region => {
                    const jointTime = region.start - accumulatedLoss;
                    accumulatedLoss += (region.end - region.start);
                    const x = timeToX(jointTime);
                    return (
                        <g key={`joint-${region.id}`}>
                            <line
                                x1={x} y1={0} x2={x} y2={height}
                                stroke="#ef4444" strokeWidth="2"
                                pointerEvents="none"
                            />
                            {/* Optional diamond marker at top */}
                            <path
                                d={`M ${x} 0 L ${x-4} 6 L ${x} 12 L ${x+4} 6 Z`}
                                fill="#ef4444"
                                pointerEvents="none"
                            />
                        </g>
                    );
                });
            })() : regions.map((region) => {
                const x = timeToX(region.start);
                const w = timeToX(region.end) - x;
                const isSelected = region.selected;
                const edgeColor = isSelected ? tone.selectedEdge : tone.edge;
                // The tint follows the effect: it rises over the fade in and drops over the fade out.
                const fadePx = Math.min(timeToX(fade), w / 2);

                return (
                    <g key={region.id} style={pickSlices ? { pointerEvents: 'none' } : undefined}>
                        {/* Region background */}
                        <rect
                            x={x}
                            y={0}
                            width={Math.max(2, w)}
                            height={height}
                            fill={tone.body}
                            stroke={edgeColor}
                            strokeWidth={isSelected ? 2 : 1}
                            opacity={isSelected ? 0.9 : 0.6}
                            style={{ cursor: 'move' }}
                            onPointerDown={(e) => handleBodyMouseDown(e, region.id)}
                            onClick={(e) => handleRegionClick(e, region.id)}
                        />

                        <rect
                            x={x + fadePx}
                            y={0}
                            width={Math.max(2, w - 2 * fadePx)}
                            height={height}
                            fill={tone.tint}
                            pointerEvents="none"
                        />
                        {fadePx > 0 && (['in', 'out'] as const).map(way => (
                            <rect
                                key={way}
                                x={way === 'in' ? x : x + w - fadePx}
                                y={0}
                                width={fadePx}
                                height={height}
                                fill={`url(#${look}Fade-${way})`}
                                pointerEvents="none"
                            />
                        ))}

                        {/* Left edge handle */}
                        <rect
                            x={x - 3}
                            y={0}
                            width={6}
                            height={height}
                            fill={edgeColor}
                            opacity={0.8}
                            style={{ cursor: 'ew-resize' }}
                            onPointerDown={(e) => handleEdgeMouseDown(e, region.id, 'start')}
                        />

                        {/* Right edge handle */}
                        <rect
                            x={x + w - 3}
                            y={0}
                            width={6}
                            height={height}
                            fill={edgeColor}
                            opacity={0.8}
                            style={{ cursor: 'ew-resize' }}
                            onPointerDown={(e) => handleEdgeMouseDown(e, region.id, 'end')}
                        />

                        {/* A fingertip's grab round each edge */}
                        {coarse && (['start', 'end'] as const).map(edge => (
                            <rect
                                key={edge}
                                x={(edge === 'start' ? x : x + w) - 16}
                                y={0}
                                width={32}
                                height={height}
                                fill="transparent"
                                onPointerDown={(e) => handleEdgeMouseDown(e, region.id, edge)}
                            />
                        ))}

                        {w > 30 && (
                            <text
                                x={x + w / 2}
                                y={16}
                                textAnchor="middle"
                                fill={tone.text}
                                fontSize="10"
                                fontWeight="bold"
                                fontFamily="monospace"
                                letterSpacing="2"
                                pointerEvents="none"
                            >
                                {label ?? tone.label}
                            </text>
                        )}

                        {/* Duration label */}
                        {w > 50 && (
                            <text
                                x={x + w / 2}
                                y={height - 6}
                                textAnchor="middle"
                                fill={tone.dim}
                                fontSize="9"
                                fontFamily="monospace"
                                pointerEvents="none"
                            >
                                {(region.end - region.start).toFixed(2)}s
                            </text>
                        )}
                    </g>
                );
            })}
        </svg>
    );
};

export default CutterOverlay;
