import type { AutomationPoint } from '../components/AutomationOverlay';
import type { CutRegion } from '../components/CutterOverlay';
import type { PitchRegion } from '../components/PitchOverlay';

/** The unsaved work the editor's undo covers. The other tools' settings (Trim/Fade, EQ's bands, Limiter, Loop, Normalize's level, Denoise's mode and sliders) are not in here yet. */
export interface ToolEdits {
    slicePoints: number[];
    tempo: number | null;
    cutRegions: CutRegion[];
    /** Seconds. */
    cutCrossfade: number;
    automationPoints: AutomationPoint[];
    smooth: boolean;
    pitchRegions: PitchRegion[];
    /** Normalize: the parts to bring to the level. None: the whole file. */
    normalizeRegions: CutRegion[];
    /** Seconds. */
    normalizeFade: number;
    /** EQ: the parts it changes. None: the whole file. */
    eqRegions: CutRegion[];
    /** Seconds. */
    eqFade: number;
    /** Denoise's From noise: the parts where only the noise plays. */
    noiseRegions: CutRegion[];
    /** Denoise: the slices it changes. None: the whole file. */
    denoiseRegions: CutRegion[];
}
export type ToolEditKey = keyof ToolEdits;

/** The tool that shows each edit, to open when undo changes it. */
export const EDIT_TOOL = {
    slicePoints: 'slicer',
    tempo: 'slicer',
    cutRegions: 'cutter',
    cutCrossfade: 'cutter',
    automationPoints: 'automation',
    smooth: 'automation',
    pitchRegions: 'pitch',
    normalizeRegions: 'normalize',
    normalizeFade: 'normalize',
    eqRegions: 'eq',
    eqFade: 'eq',
    noiseRegions: 'denoise',
    denoiseRegions: 'denoise',
} as const satisfies Record<ToolEditKey, string>;

/** One empty list for all: `useUndoable`'s `rewrite` finds the steps with the same value by identity. */
export const NONE: never[] = [];

const NOT_A_STEP = new Set(['selected', 'detectedNote', 'detectedFreq', 'confidence']);
const editText = (value: unknown) => JSON.stringify(value, (key, v) => (NOT_A_STEP.has(key) ? undefined : v));

/** The first edit that differs, apart from selections and detected notes. */
export const changedEdit = (a: ToolEdits, b: ToolEdits) =>
    (Object.keys(EDIT_TOOL) as ToolEditKey[]).find(key => a[key] !== b[key] && editText(a[key]) !== editText(b[key]));
export const isEditStep = (a: ToolEdits, b: ToolEdits) => changedEdit(a, b) !== undefined;

/**
 * No unsaved work: the markers and tempo as the file holds them. `keepDenoise` for the version
 * Denoise's Apply made: its noise parts and picked slices stay, for a second pass. Any other
 * tool's version can move the audio in time, so the parts would mark other audio.
 */
export const editsInFile = (e: ToolEdits, slicePoints: number[], tempo: number | null, keepDenoise = false): ToolEdits => ({
    ...e, slicePoints, tempo, cutRegions: NONE, automationPoints: NONE, pitchRegions: NONE, normalizeRegions: NONE, eqRegions: NONE,
    noiseRegions: keepDenoise ? e.noiseRegions : NONE, denoiseRegions: keepDenoise ? e.denoiseRegions : NONE,
});

const at = (seconds: number) => `at ${seconds.toFixed(2)} s`;

/** What changed in a list of things that keep their id: one of them, or how many there are now. */
function describeList<T extends { id: string }>(a: T[], b: T[], one: string, many: string, where: (item: T) => string) {
    const added = b.filter(x => !a.some(y => y.id === x.id));
    const removed = a.filter(x => !b.some(y => y.id === x.id));
    const changed = b.filter(x => a.some(y => y.id === x.id && editText(y) !== editText(x)));
    if (!b.length) return `Clear the ${many}`;
    if (added.length + removed.length + changed.length === 1) {
        if (added.length) return `Add ${one} ${where(added[0])}`;
        return removed.length ? `Remove ${one} ${where(removed[0])}` : `Change ${one} ${where(changed[0])}`;
    }
    return `Change the ${many}: ${b.length}`;
}

/** What an edit did, for the list of actions: "Move cue point to 1.23 s". */
export function describeEdit(a: ToolEdits, b: ToolEdits): string {
    switch (changedEdit(a, b)) {
        case 'slicePoints': {
            const added = b.slicePoints.filter(p => !a.slicePoints.includes(p));
            const removed = a.slicePoints.filter(p => !b.slicePoints.includes(p));
            if (!b.slicePoints.length) return 'Clear the cue points';
            if (added.length === 1 && removed.length === 1) return `Move cue point to ${added[0].toFixed(2)} s`;
            if (added.length + removed.length === 1) return added.length ? `Add cue point ${at(added[0])}` : `Remove cue point ${at(removed[0])}`;
            return `Change the cue points: ${b.slicePoints.length}`;
        }
        case 'tempo': return b.tempo === null ? 'Clear the tempo' : `Set the tempo to ${+b.tempo.toFixed(2)} BPM`;
        case 'cutRegions': return describeList(a.cutRegions, b.cutRegions, 'cut', 'cuts', r => at(r.start));
        case 'cutCrossfade': return `Set the crossfade to ${Math.round(b.cutCrossfade * 1000)} ms`;
        case 'automationPoints': return describeList(a.automationPoints, b.automationPoints, 'volume point', 'volume points', p => at(p.time));
        case 'smooth': return `Smooth curve ${b.smooth ? 'on' : 'off'}`;
        case 'pitchRegions': return describeList(a.pitchRegions, b.pitchRegions, 'pitch', 'pitch parts',
            r => `${r.semitones > 0 ? '+' : ''}${+r.semitones.toFixed(2)} ${at(r.start)}`);
        case 'normalizeRegions': return describeList(a.normalizeRegions, b.normalizeRegions, 'normalize part', 'normalize parts', r => at(r.start));
        case 'normalizeFade': return `Set the normalize fade to ${Math.round(b.normalizeFade * 1000)} ms`;
        case 'eqRegions': return describeList(a.eqRegions, b.eqRegions, 'EQ part', 'EQ parts', r => at(r.start));
        case 'eqFade': return `Set the EQ fade to ${Math.round(b.eqFade * 1000)} ms`;
        case 'noiseRegions': return describeList(a.noiseRegions, b.noiseRegions, 'noise part', 'noise parts', r => at(r.start));
        case 'denoiseRegions': return describeList(a.denoiseRegions, b.denoiseRegions, 'Denoise slice', 'Denoise slices', r => at(r.start));
        default: return 'Edit';
    }
}
