import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import {
    X, Mic, Square, Circle, Play, ZoomIn, ZoomOut, Maximize2, Scan, RotateCcw, AlertTriangle, Check, Loader2, Scissors, ScreenShare,
} from 'lucide-react';
import {
    AudioRecorder, CHANNEL_MODES, CLIP_LEVEL, InputSuperseded, PRE_ROLL_SECONDS, START_THRESHOLD_DB, TAKE_LIMIT_SECONDS,
    TAKE_LIMIT_WARNING_SECONDS, describeInputError, describeShareError, extractCut, listInputs, loadChannelMode,
    loadInputDevice, loadInputSource, loadStartAtSound, microphoneAllowed, recordingUnsupportedReason, saveChannelMode,
    saveInputDevice, saveInputSource, saveStartAtSound, shareAudioSupported,
    type ChannelMode, type InputDevice, type InputSource, type OpenInput, type ShareSurface, type Take,
} from '../../lib/audio/audioRecorder';
import { TakePlayer } from '../../lib/audio/takePlayer';
import { barSeconds, LOOP_BPM_MAX, LOOP_BPM_MIN, tidyBpm } from '../../lib/audio/loopTempo';
import type { Hit } from '../../mangler/hits';
import { findHitsInMono } from '../../mangler/hitsClient';
import { useEscapeKey } from '../../shell/escapeStack';
import { loadPhoneMode } from '../../mangler/ui/phoneMode';
import { formatSeconds } from '../../mangler/ui/format';
import { HARDWARE_MAX_SECONDS } from '../../submission/validate';
import { claimFileName, sanitizeFileName } from '../../utils/fileName';
import { LIBRARY_DIR, RECORDINGS_FOLDER, cleanFolder } from '../../utils/libraryFolder';
import { appStorage } from '../../utils/storageNamespace';
import { ConfirmModal } from '../ConfirmModal';
import { ScrubNumber } from '../ScrubNumber';
import { SmartTagInput } from '../SmartTagInput';
import { InputMeter, type Levels } from './InputMeter';
import { TakeWaveform } from './TakeWaveform';
import { minFrames, snapToBars, zoomView, type FrameRange } from './frameRange';
import {
    addMarker, equalParts, markersIn, MAX_PARTS, moveMarker, PART_COUNTS, PART_HIT_OPTIONS, partsAtSound, partsFrom,
    removeMarker, type PartMode, type PartStart, type TakePart,
} from './parts';

/**
 * One window for recording, from every place that can record. It knows nothing
 * about slots, pools or libraries: the host passes the places a cut can go, and
 * gets each cut back as a 48 kHz stereo buffer. The take itself stays in RAM and
 * is never handed out whole.
 */

export interface RecordTarget {
    id: string;
    label: string;
    primary?: boolean;
    /** Saves and leaves the window open, for the next cut from the same take. */
    keepsOpen?: boolean;
    /** Shown greyed out with this reason, such as "No empty slot left". */
    disabledReason?: string;
    /** A Spotykach slot: a selection over 42 s gets a warning. */
    slot?: boolean;
    /** The user library: its cuts carry the window's folder. */
    library?: boolean;
}

export interface RecordedCut {
    /** 48 kHz stereo. */
    buffer: AudioBuffer;
    /** A file name ending in `.wav`, unique against `takenNames` and earlier cuts. */
    name: string;
    tags: string[];
    /** For a library target: the folder under `User_Library/`, cleaned. Empty: the root. */
    folder?: string;
}

interface RecordModalProps {
    isOpen: boolean;
    onClose: () => void;
    targets: RecordTarget[];
    /**
     * Saves one cut, and may say where it went ("Blue 4") for the saved list. A
     * rejection is shown in the window and the take is kept.
     */
    onCut: (targetId: string, cut: RecordedCut) => Promise<string | void>;
    /** File names already in the project pool and the user library. */
    takenNames?: readonly string[];
    /** The host's word on what a target does, such as which file it replaces, above the window's own notices. */
    banner?: ReactNode;
}

export const RecordModal = (props: RecordModalProps) =>
    props.isOpen ? createPortal(<RecordWindow {...props} />, document.body) : null;

/** `waiting`: Start at sound, recording but still silent. */
type Phase = 'ready' | 'waiting' | 'recording' | 'stopping' | 'cut';

const RECORDED_TAG = 'recorded';

/** The library folder last saved to, `''` for the root. */
const FOLDER_KEY = 'record_library_folder';

const defaultName = (at: Date) => {
    const p = (n: number) => String(n).padStart(2, '0');
    return `Recording ${at.getFullYear()}-${p(at.getMonth() + 1)}-${p(at.getDate())} ${p(at.getHours())}-${p(at.getMinutes())}`;
};

const parseTags = (raw: string) => raw.split(',').map(t => t.trim()).filter(Boolean);

const sameRange = (a: FrameRange | null, b: FrameRange) => a !== null && a.start === b.start && a.end === b.end;

/** A tempo the editor's loop tools accept, or null. */
const parseBpm = (text: string) => {
    const bpm = parseFloat(text.replace(',', '.'));
    return bpm >= LOOP_BPM_MIN && bpm <= LOOP_BPM_MAX ? bpm : null;
};

const formatBars = (bars: number) => {
    const whole = Math.round(bars);
    return Math.abs(bars - whole) < 0.005 ? `${whole} bar${whole === 1 ? '' : 's'}` : `${bars.toFixed(2)} bars`;
};

/** Text entry, where R and Space are typed. On a focused checkbox, as on a button, the window's keys still work. */
const isTyping = (el: EventTarget | null) =>
    el instanceof HTMLElement && (el.isContentEditable || /^(TEXTAREA|SELECT)$/.test(el.tagName)
        || (el instanceof HTMLInputElement && !/^(checkbox|radio|button|range)$/.test(el.type)));

const LOST_MESSAGES = {
    ended: 'The input stopped: the device was unplugged or access was revoked.',
    muted: 'The input was paused by the system: a call, another app, or the tab was hidden.',
    shareEnded: 'Sharing stopped: the shared tab or window closed, or Stop sharing was clicked.',
};

const SHARED: Record<ShareSurface, string> = { browser: 'A tab', window: 'A window', monitor: 'The whole screen' };

const RecordWindow = ({ onClose, targets, onCut, takenNames = [], banner }: RecordModalProps) => {
    const unsupported = useMemo(recordingUnsupportedReason, []);
    const phone = useMemo(loadPhoneMode, []);
    const limitSeconds = phone ? TAKE_LIMIT_SECONDS.phone : TAKE_LIMIT_SECONDS.desktop;
    const shareAllowed = useMemo(() => !phone && shareAudioSupported(), [phone]);
    const [source, setSource] = useState<InputSource>(() => (shareAllowed ? loadInputSource() : 'device'));

    const recorderRef = useRef<AudioRecorder | null>(null);
    const recorder = () => (recorderRef.current ??= new AudioRecorder());
    const playerRef = useRef<TakePlayer | null>(null);
    const player = () => (playerRef.current ??= new TakePlayer());

    const [phase, setPhaseState] = useState<Phase>('ready');
    // Read by the recorder's callbacks and the key handler, which outlive a render.
    const phaseRef = useRef<Phase>('ready');
    const setPhase = (p: Phase) => { phaseRef.current = p; setPhaseState(p); };

    const [input, setInput] = useState<OpenInput | null>(null);
    const [opening, setOpening] = useState(false);
    const [devices, setDevices] = useState<InputDevice[]>([]);
    const [mode, setMode] = useState<ChannelMode>('stereo');
    const [monitor, setMonitor] = useState(false);
    const [atSound, setAtSound] = useState(loadStartAtSound);
    const [error, setError] = useState<string | null>(null);
    const [notice, setNotice] = useState<string | null>(null);
    const levels = useRef<Levels>({ left: 0, right: 0 });
    const [clipped, setClipped] = useState({ left: false, right: false });

    const [take, setTake] = useState<Take | null>(null);
    const [elapsed, setElapsed] = useState(0);
    const startedAt = useRef(new Date());

    const [selection, setSelection] = useState<FrameRange>({ start: 0, end: 0 });
    const [view, setView] = useState<FrameRange>({ start: 0, end: 0 });
    const [playing, setPlaying] = useState(false);
    const [loop, setLoop] = useState(true);
    const [declick, setDeclick] = useState(true);
    const [baseName, setBaseName] = useState('');
    const [tags, setTags] = useState<string[]>([RECORDED_TAG]);
    const [tagInput, setTagInput] = useState('');
    const [folderText, setFolderText] = useState(() => appStorage.getItem(FOLDER_KEY) ?? RECORDINGS_FOLDER);
    const [saved, setSaved] = useState<{ name: string; target: string }[]>([]);
    const [busyTarget, setBusyTarget] = useState<string | null>(null);
    /** Parts saved so far by the busy target. */
    const [progress, setProgress] = useState<{ done: number; of: number } | null>(null);
    /** Split into parts: the range that was split, while the parts are shown. */
    const [partRange, setPartRange] = useState<FrameRange | null>(null);
    const [partMode, setPartMode] = useState<PartMode>('sound');
    const [partCount, setPartCount] = useState(4);
    /** Markers placed or moved by hand, kept while At sounds or Equal is looked at. */
    const [custom, setCustom] = useState<PartStart[] | null>(null);
    /** Where sounds start in `partRange`, from its start. Found once per range. */
    const [sounds, setSounds] = useState<Hit[] | null>(null);
    const [finding, setFinding] = useState(false);
    /** Starts of the parts not ticked. */
    const [unticked, setUnticked] = useState<ReadonlySet<number>>(new Set());
    /** Counts searches, so a slower earlier one can't overwrite a later one. */
    const findRun = useRef(0);
    /** Snap to bars: the tempo as typed. One in range snaps the handles. */
    const [bpmText, setBpmText] = useState('');
    const [confirm, setConfirm] = useState<null | 'close' | 'new-take'>(null);
    /** Names this window has saved, on top of `takenNames` (which the host may update late). */
    const savedNames = useRef(new Set<string>());

    const unsaved = take !== null && saved.length === 0;

    // --- Input

    /** Opens `deviceId`, or with `from` a share, which asks Chrome's picker and needs a click just before. */
    const openInput = async (deviceId?: string, from: InputSource = 'device'): Promise<OpenInput | null> => {
        setOpening(true);
        setError(null);
        try {
            const info = from === 'display' ? await recorder().openDisplay() : await recorder().open(deviceId);
            setInput(info);
            setMonitor(false);
            setClipped({ left: false, right: false });
            setMode(loadChannelMode(info.deviceId));
            if (info.source === 'device') {
                if (info.deviceId) saveInputDevice(info.deviceId);
                setDevices(await listInputs());
            }
            return info;
        } catch (e) {
            if (!(e instanceof InputSuperseded)) {
                setInput(null);
                setError(from === 'display' ? describeShareError(e) : describeInputError(e));
            }
            return null;
        } finally {
            setOpening(false);
        }
    };

    /** The source's input: a device as before, or a share, whose picker opens now. */
    const openSource = (from = source) => openInput(from === 'device' ? (input?.deviceId ?? loadInputDevice()) : undefined, from);

    /** A share opens its picker at once: the click that chose it lets Chrome ask. */
    const changeSource = (next: InputSource) => {
        if (next === source || phaseRef.current !== 'ready') return;
        setSource(next);
        saveInputSource(next);
        setNotice(null);
        recorder().closeInput();
        setInput(null);
        void openInput(next === 'device' ? loadInputDevice() : undefined, next);
    };

    const changeMode = (next: ChannelMode) => {
        setMode(next);
        if (input?.deviceId) saveChannelMode(input.deviceId, next);
    };

    const changeMonitor = (on: boolean) => {
        recorder().setMonitor(on);
        setMonitor(on);
    };

    // --- Recording

    const startRecording = async () => {
        if (phaseRef.current !== 'ready' || opening) return;
        setNotice(null);
        setError(null);
        let channelMode = mode;
        if (!recorder().isOpen) {
            const info = await openSource();
            if (!info) return;
            channelMode = loadChannelMode(info.deviceId);
        }
        startedAt.current = new Date();
        setTake(recorder().start(channelMode, limitSeconds, atSound));
        setElapsed(0);
        setSaved([]);
        setPhase(atSound ? 'waiting' : 'recording');
    };

    /** Stops waiting for a sound: back to Ready with the input still on. */
    const cancelWaiting = async (note?: string) => {
        if (phaseRef.current !== 'waiting') return;
        setPhase('stopping');
        await recorder().stop();
        setTake(null);
        setNotice(note ?? null);
        setPhase('ready');
    };

    const closeParts = () => {
        findRun.current++;
        setPartRange(null);
        setCustom(null);
        setSounds(null);
        setFinding(false);
        setUnticked(new Set());
    };

    /** Shows the Cut view for `t`, or Ready again when nothing was recorded. */
    const finishTake = (t: Take | null, note?: string) => {
        closeParts();
        recorder().closeInput();
        setInput(null);
        if (!t || t.length === 0) {
            setTake(null);
            setPhase('ready');
            setNotice(note ?? 'Nothing was recorded. Check the input and try again.');
            return null;
        }
        setTake(t);
        setSelection({ start: 0, end: t.length });
        setView({ start: 0, end: t.length });
        setBaseName(defaultName(startedAt.current));
        setNotice(note ?? null);
        setPhase('cut');
        return t;
    };

    /** Stops a take in progress and shows it. Resolves with the take, or null when there was none. */
    const endTake = async (note?: string): Promise<Take | null> => {
        if (phaseRef.current !== 'recording') return null;
        setPhase('stopping');
        return finishTake(await recorder().stop(), note);
    };

    const toggleRecord = () => {
        if (phaseRef.current === 'recording') void endTake();
        else if (phaseRef.current === 'waiting') void cancelWaiting();
        else void startRecording();
    };

    // --- Audition

    const stopPlayback = () => {
        player().stop();
        setPlaying(false);
    };

    const play = (from: number, to: number, loopIt: boolean) => {
        if (!take) return;
        const p = player();
        p.onEnded = () => setPlaying(false);
        void p.play(recorder().context(), take, from, to, loopIt);
        setPlaying(true);
    };

    const togglePlay = () => {
        if (player().isPlaying) stopPlayback();
        else play(selection.start, selection.end, loop);
    };

    /** A click inside the selection plays to its end; outside it, to the end of the take. */
    const seek = (frame: number) => {
        if (!take) return;
        const inside = frame >= selection.start && frame < selection.end;
        play(frame, inside ? selection.end : take.length, false);
    };

    // --- Faster cutting

    /** Finds where sounds start in `range`, from a mono copy of it, in the hit worker. */
    const findSounds = async (range: FrameRange) => {
        if (!take) return;
        const run = ++findRun.current;
        setFinding(true);
        setError(null);
        try {
            const found = await findHitsInMono(take.mono(range.start, range.end), take.sampleRate, PART_HIT_OPTIONS);
            if (run === findRun.current) setSounds(found);
        } catch (e) {
            if (run === findRun.current) setError(`Finding the parts failed: ${e instanceof Error ? e.message : String(e)}`);
        } finally {
            if (run === findRun.current) setFinding(false);
        }
    };

    /**
     * Splits the selection as it is now. Sounds are only searched for when parts
     * start at them; Custom keeps the markers inside the selection.
     */
    const splitSelection = () => {
        findRun.current++;
        setPartRange(selection);
        setCustom(c => (take && c && partMode === 'custom' ? markersIn(c, selection, minFrames(take)) : null));
        setSounds(null);
        setFinding(false);
        setUnticked(new Set());
        if (partMode === 'sound') void findSounds(selection);
    };

    /** Custom shows the markers set by hand before, or else the parts shown now. */
    const changePartMode = (mode: PartMode) => {
        if (mode === partMode) return;
        if (mode === 'custom') {
            if (custom) setUnticked(new Set());
            else if (parts) setCustom(parts.map(p => ({ start: p.start, atSound: p.atSound })));
            else return;
            setPartMode(mode);
            return;
        }
        setPartMode(mode);
        setUnticked(new Set());
        if (mode === 'sound' && partRange && !sounds && !finding) void findSounds(partRange);
    };

    const changePartCount = (count: number) => {
        setPartCount(count);
        setUnticked(new Set());
    };

    const parts = useMemo((): TakePart[] | null => {
        if (!take || !partRange) return null;
        if (partMode === 'custom') return custom && partsFrom(custom, partRange);
        if (partMode === 'equal') return equalParts(partRange, partCount, minFrames(take));
        return sounds && partsAtSound(sounds, partRange, partCount, take.sampleRate);
    }, [take, partRange, partMode, partCount, sounds, custom]);

    const tickParts = (on: (part: TakePart) => boolean) =>
        setUnticked(new Set((parts ?? []).filter(p => !on(p)).map(p => p.start)));

    const bpm = parseBpm(bpmText);
    const barFrames = take && bpm ? barSeconds(bpm) * take.sampleRate : undefined;

    /** With a tempo, a marker lands on a bar line, counted from the start of the split. */
    const onBar = (frame: number, from = partRange?.start ?? selection.start) =>
        barFrames ? from + Math.round((frame - from) / barFrames) * barFrames : frame;

    /** Markers edited by hand make the split Custom. A moved marker keeps its part's tick. */
    const editMarkers = (next: PartStart[], moved?: { from: number; to: number }) => {
        setCustom(next);
        setPartMode('custom');
        if (moved && moved.from !== moved.to) {
            setUnticked(u => {
                if (!u.has(moved.from)) return u;
                const n = new Set(u);
                n.delete(moved.from);
                n.add(moved.to);
                return n;
            });
        }
    };

    const moveMarkerTo = (index: number, frame: number) => {
        if (!take || !parts || !partRange) return;
        const next = moveMarker(parts, index, onBar(frame), partRange, minFrames(take));
        editMarkers(next, { from: parts[index].start, to: next[index].start });
    };

    const addMarkerAt = (frame: number) => {
        if (!take || !parts || !partRange) return;
        const next = addMarker(parts, onBar(frame), partRange, minFrames(take));
        if (next) editMarkers(next);
    };

    const removeMarkerAt = (index: number) => {
        if (!parts || index === 0) return;
        setUnticked(u => { const n = new Set(u); n.delete(parts[index].start); return n; });
        editMarkers(removeMarker(parts, index));
    };

    /** M while playing: a marker at the playhead. Without parts shown, it splits the selection there, in Custom. */
    const markAtPlayhead = () => {
        const at = player().isPlaying ? player().position() : null;
        if (at === null || !take || finding) return;
        if (partRange) {
            addMarkerAt(at);
            return;
        }
        const next = addMarker([{ start: selection.start, atSound: false }], onBar(at, selection.start), selection, minFrames(take));
        if (!next) return;
        findRun.current++;
        setPartRange(selection);
        setSounds(null);
        setUnticked(new Set());
        editMarkers(next);
    };

    /** A tempo typed in fits the selection to whole bars from its start. */
    const changeBpm = (text: string) => {
        setBpmText(text);
        const next = parseBpm(text);
        if (!take || !next) return;
        const end = snapToBars(selection.start, selection.end, barSeconds(next) * take.sampleRate, take.length);
        if (end !== null) setSelection({ start: selection.start, end });
    };

    // --- Leaving

    const close = () => {
        player().stop();
        onClose();
    };

    const requestClose = async () => {
        if (confirm || phaseRef.current === 'stopping') return;
        if (phaseRef.current === 'waiting') {
            await cancelWaiting();
            close();
            return;
        }
        if (phaseRef.current === 'recording') {
            if (await endTake()) setConfirm('close');
            else close();
            return;
        }
        if (unsaved) setConfirm('close');
        else close();
    };

    const backToReady = () => {
        stopPlayback();
        closeParts();
        setTake(null);
        setSaved([]);
        setNotice(null);
        setPhase('ready');
        // A share waits for its button or Record: its picker shouldn't pop up unasked.
        if (source === 'device') void openInput(loadInputDevice());
    };

    const requestNewTake = () => {
        if (unsaved) setConfirm('new-take');
        else backToReady();
    };

    useEscapeKey(() => void requestClose());

    // Callbacks and handlers outside React read the latest closures through this.
    const latest = useRef({ endTake, cancelWaiting, toggleRecord, togglePlay, markAtPlayhead, source });
    useEffect(() => { latest.current = { endTake, cancelWaiting, toggleRecord, togglePlay, markAtPlayhead, source }; });

    useEffect(() => {
        if (unsupported) return;
        const r = recorder();
        r.callbacks = {
            onLevel: (left, right) => {
                levels.current = { left, right };
                const l = left >= CLIP_LEVEL, rr = right >= CLIP_LEVEL;
                if (l || rr) setClipped(c => ((c.left || !l) && (c.right || !rr) ? c : { left: c.left || l, right: c.right || rr }));
            },
            onProgress: t => {
                const tenths = Math.floor(t.duration * 10) / 10;
                setElapsed(prev => (prev === tenths ? prev : tenths));
            },
            onInputLost: (reason, wasRecording) => {
                const share = latest.current.source === 'display';
                const message = share ? LOST_MESSAGES.shareEnded : LOST_MESSAGES[reason];
                if (wasRecording) {
                    void latest.current.endTake(`${message} What was recorded is kept.`);
                } else {
                    // Waiting for a sound: the recorder has stopped the empty take.
                    if (phaseRef.current === 'waiting') {
                        setTake(null);
                        setPhase('ready');
                    }
                    setInput(null);
                    setNotice(`${message} ${share ? 'Share again' : 'Turn the input on'} to continue.`);
                }
            },
            onLimitReached: () => void latest.current.endTake(
                `Stopped at the ${formatSeconds(limitSeconds)} limit. Cut what you need, then record a new take.`,
            ),
            onSound: () => {
                if (phaseRef.current !== 'waiting') return;
                startedAt.current = new Date();
                setPhase('recording');
            },
        };
        // An input the browser already allows opens at once, for the meter. Otherwise
        // the prompt waits for Turn on input or Record. A share always waits.
        if (source === 'device') void microphoneAllowed().then(ok => { if (ok) void openInput(loadInputDevice()); });

        const onDevices = () => { if (r.isOpen) void listInputs().then(setDevices); };
        navigator.mediaDevices.addEventListener('devicechange', onDevices);
        return () => {
            navigator.mediaDevices.removeEventListener('devicechange', onDevices);
            playerRef.current?.stop();
            r.callbacks = {};
            r.dispose();
        };
    }, []); // eslint-disable-line react-hooks/exhaustive-deps

    // A hidden tab can lose the microphone on a phone: keep what is there.
    useEffect(() => {
        if (!phone) return;
        const onVisibility = () => {
            if (document.visibilityState !== 'hidden') return;
            if (phaseRef.current === 'recording') {
                void latest.current.endTake('Recording stopped when the tab was hidden. What was recorded is kept.');
            } else if (phaseRef.current === 'waiting') {
                void latest.current.cancelWaiting('Stopped waiting for a sound when the tab was hidden.');
            }
        };
        document.addEventListener('visibilitychange', onVisibility);
        return () => document.removeEventListener('visibilitychange', onVisibility);
    }, [phone]);

    const guardUnload = phase === 'recording' || phase === 'stopping' || unsaved;
    useEffect(() => {
        if (!guardUnload) return;
        const onBeforeUnload = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ''; };
        window.addEventListener('beforeunload', onBeforeUnload);
        return () => window.removeEventListener('beforeunload', onBeforeUnload);
    }, [guardUnload]);

    // Space or R records and stops; Space plays the selection, M marks a part there.
    // Capture phase, so the editor or player under the window doesn't also take the key.
    const confirmOpen = confirm !== null;
    useEffect(() => {
        if (confirmOpen) return;
        const onKey = (e: KeyboardEvent) => {
            if (e.ctrlKey || e.metaKey || e.altKey || e.repeat || isTyping(e.target)) return;
            const p = phaseRef.current;
            const record = (p === 'ready' || p === 'waiting' || p === 'recording') && (e.code === 'Space' || e.key.toLowerCase() === 'r');
            const audition = p === 'cut' && e.code === 'Space';
            const mark = p === 'cut' && e.key.toLowerCase() === 'm';
            if (!record && !audition && !mark) return;
            e.preventDefault();
            e.stopPropagation();
            if (record) latest.current.toggleRecord();
            else if (mark) latest.current.markAtPlayhead();
            else latest.current.togglePlay();
        };
        window.addEventListener('keydown', onKey, true);
        return () => window.removeEventListener('keydown', onKey, true);
    }, [confirmOpen]);

    // --- Saving

    const taken = useMemo(() => new Set(takenNames.map(n => n.toLowerCase())), [takenNames]);
    const cleanBase = sanitizeFileName(baseName) || 'Recording';
    const nextName = useMemo(
        () => claimFileName(cleanBase, new Set([...taken, ...savedNames.current])),
        [cleanBase, taken, saved], // eslint-disable-line react-hooks/exhaustive-deps
    );

    /** With the parts shown, the targets save the ticked ones; otherwise the selection. */
    const ticked = partRange ? (parts ?? []).filter(p => !unticked.has(p.start)) : null;

    /** Why a target can't take what is picked now: the host's reason, or the parts'. */
    const blockedBy = (target: RecordTarget) => target.disabledReason
        ?? (finding ? 'Finding the parts' : undefined)
        ?? (ticked?.length === 0 ? 'Tick a part first' : undefined)
        ?? (ticked && ticked.length > 1 && !target.keepsOpen ? 'Takes one cut: tick a single part' : undefined);

    const saveCut = async (target: RecordTarget) => {
        if (!take || busyTarget || blockedBy(target)) return;
        const ranges: TakePart[] = ticked ?? [{ ...selection, atSound: false }];
        const cutTags = Array.from(new Set([...tags, ...parseTags(tagInput)]));
        const folder = target.library ? cleanFolder(folderText) : undefined;
        if (folder !== undefined) appStorage.setItem(FOLDER_KEY, folder);
        setBusyTarget(target.id);
        setProgress(ticked ? { done: 0, of: ranges.length } : null);
        setError(null);
        let done = 0;
        try {
            for (const range of ranges) {
                const name = claimFileName(cleanBase, new Set([...taken, ...savedNames.current]));
                // A part at a sound starts on a zero crossing: de-click fades only its end.
                const buffer = await extractCut(take, range.start, range.end, declick, !range.atSound);
                const where = await onCut(target.id, { buffer, name, tags: cutTags, folder });
                savedNames.current.add(name.toLowerCase());
                setSaved(s => [...s, { name, target: where || target.label }]);
                done++;
                if (ticked) setProgress({ done, of: ranges.length });
            }
            if (!target.keepsOpen) close();
        } catch (e) {
            // The parts already saved are unticked, so trying again carries on from here.
            if (ticked && done) setUnticked(u => new Set([...u, ...ranges.slice(0, done).map(p => p.start)]));
            const after = ticked && done ? ` after ${done} of ${ranges.length} parts` : '';
            setError(`${target.label} failed${after}: ${e instanceof Error ? e.message : String(e)}. The take is still here, try again.`);
        } finally {
            setBusyTarget(null);
            setProgress(null);
        }
    };

    // --- View helpers

    const restartLoop = () => {
        if (playing && loop) play(selection.start, selection.end, true);
    };

    const zoom = (factor: number) => {
        if (take) setView(v => zoomView(v, factor, take.length, minFrames(take)));
    };

    const zoomToSelection = () => {
        if (!take) return;
        const pad = Math.round((selection.end - selection.start) * 0.05);
        setView({ start: Math.max(0, selection.start - pad), end: Math.min(take.length, selection.end + pad) });
    };

    const selectionSeconds = take ? (selection.end - selection.start) / take.sampleRate : 0;
    const slotTarget = targets.some(t => t.slot);
    const libraryTarget = targets.some(t => t.library);
    const folderShown = cleanFolder(folderText);
    /** Targets that close the window, which take one cut. */
    const singleTargets = targets.filter(t => !t.keepsOpen && !t.disabledReason).map(t => t.label);
    const remaining = limitSeconds - elapsed;
    const unusedChannel = mode === 'left' ? 'right' : mode === 'right' ? 'left' : undefined;

    const deviceOptions = input && !devices.some(d => d.deviceId === input.deviceId)
        ? [{ deviceId: input.deviceId, label: input.label || 'Input' }, ...devices]
        : devices;

    const button = 'flex items-center justify-center gap-2 rounded-lg px-3 py-2 text-sm font-bold transition-colors disabled:opacity-40 disabled:cursor-not-allowed';
    const quiet = `${button} border border-gray-700 text-gray-300 hover:border-gray-500 hover:text-white`;
    const iconButton = 'p-2 rounded-lg text-gray-400 hover:text-white hover:bg-gray-800 transition-colors';
    const field = 'w-full rounded-lg border border-gray-700 bg-black/40 px-3 py-2 text-sm text-white outline-none focus:border-synthux-blue disabled:opacity-50';

    const channelSelect = (
        <label className="space-y-1 text-xs font-bold uppercase tracking-wide text-gray-500">
            <span>Channels</span>
            <select
                value={mode}
                onChange={e => changeMode(e.target.value as ChannelMode)}
                disabled={phase !== 'ready'}
                className={field}
            >
                {CHANNEL_MODES.map(m => <option key={m.id} value={m.id}>{m.label}</option>)}
            </select>
        </label>
    );

    const meter = (
        <InputMeter
            levels={levels}
            clipped={clipped}
            onResetClip={ch => setClipped(c => ({ ...c, [ch]: false }))}
            unused={unusedChannel}
            threshold={atSound ? START_THRESHOLD_DB : undefined}
        />
    );

    const shareButton = (label: string, primary: boolean) => (
        <button
            onClick={() => void openInput(undefined, 'display')}
            disabled={opening || phase !== 'ready'}
            className={primary ? `${button} bg-synthux-blue text-white hover:bg-blue-600` : quiet}
        >
            {opening ? <Loader2 size={16} className="animate-spin" /> : <ScreenShare size={16} />}
            {label}
        </button>
    );

    const readyView = (
        <>
            {shareAllowed && (
                <div className="flex flex-wrap items-center gap-3">
                    <span className="text-xs font-bold uppercase tracking-wide text-gray-500">Source</span>
                    <div className="flex overflow-hidden rounded-lg border border-gray-700" role="group" aria-label="Source">
                        {([['device', 'Audio input'], ['display', 'Tab or screen']] as const).map(([id, label]) => (
                            <button
                                key={id}
                                onClick={() => changeSource(id)}
                                disabled={phase !== 'ready'}
                                aria-pressed={source === id}
                                className={`px-3 py-1.5 text-xs font-bold disabled:cursor-not-allowed ${source === id ? 'bg-synthux-blue text-white' : 'text-gray-400 hover:text-white'}`}
                            >
                                {label}
                            </button>
                        ))}
                    </div>
                </div>
            )}

            {source === 'display' ? (!input ? (
                <div className="flex flex-wrap items-center gap-3 rounded-xl border border-gray-800 bg-black/30 p-4">
                    {shareButton('Choose what to share', true)}
                    <span className="text-xs text-gray-400">Chrome asks for a tab or the whole screen. Leave its audio option ticked.</span>
                </div>
            ) : (
                <div className="space-y-3">
                    <div className="grid gap-3 sm:grid-cols-[1fr_12rem]">
                        <div className="space-y-1">
                            <span className="block text-xs font-bold uppercase tracking-wide text-gray-500">Sharing</span>
                            <div className="flex flex-wrap items-center gap-3">
                                <span className="text-sm text-white">{input.surface ? SHARED[input.surface] : 'Shared audio'}</span>
                                {shareButton('Share something else', false)}
                            </div>
                        </div>
                        {channelSelect}
                    </div>
                    {meter}
                </div>
            )) : !input ? (
                <div className="flex flex-wrap items-center gap-3 rounded-xl border border-gray-800 bg-black/30 p-4">
                    <button
                        onClick={() => void openInput(loadInputDevice())}
                        disabled={opening}
                        className={`${button} bg-synthux-blue text-white hover:bg-blue-600`}
                    >
                        {opening ? <Loader2 size={16} className="animate-spin" /> : <Mic size={16} />}
                        Turn on input
                    </button>
                    <span className="text-xs text-gray-400">The browser asks for microphone access the first time.</span>
                </div>
            ) : (
                <div className="space-y-3">
                    <div className="grid gap-3 sm:grid-cols-[1fr_12rem]">
                        <label className="space-y-1 text-xs font-bold uppercase tracking-wide text-gray-500">
                            <span>Input</span>
                            <select
                                value={input.deviceId}
                                onChange={e => void openInput(e.target.value)}
                                disabled={phase !== 'ready' || opening}
                                className={field}
                            >
                                {deviceOptions.map(d => <option key={d.deviceId} value={d.deviceId}>{d.label}</option>)}
                            </select>
                        </label>
                        {channelSelect}
                    </div>
                    {meter}
                    <label className="flex items-center gap-2 text-sm text-gray-300">
                        <input type="checkbox" checked={monitor} onChange={e => changeMonitor(e.target.checked)} className="accent-synthux-blue" />
                        Monitor
                        <span className="text-xs text-gray-500">through the browser, with a delay. Use headphones.</span>
                    </label>
                </div>
            )}

            <div className="relative">
                <TakeWaveform take={phase === 'ready' ? null : take} height={110} live markSeconds={HARDWARE_MAX_SECONDS} />
                <div className="pointer-events-none absolute bottom-1 right-2 font-mono text-xs text-gray-300">
                    {phase === 'ready' || phase === 'waiting' ? '' : `${formatSeconds(elapsed)} / ${formatSeconds(limitSeconds)}`}
                </div>
            </div>

            <div className="flex flex-wrap items-center gap-4">
                <button
                    onClick={toggleRecord}
                    disabled={phase === 'stopping' || opening}
                    aria-label={phase === 'recording' ? 'Stop' : phase === 'waiting' ? 'Stop waiting' : 'Record'}
                    className={`flex h-16 w-16 shrink-0 items-center justify-center rounded-full border-2 transition-all disabled:opacity-40 ${phase === 'recording'
                        ? 'border-synthux-red bg-synthux-red/20 animate-pulse'
                        : phase === 'waiting'
                            ? 'border-synthux-yellow bg-synthux-yellow/10 animate-pulse'
                            : 'border-gray-600 bg-gray-900 hover:border-synthux-red hover:scale-105'}`}
                >
                    {phase === 'recording' || phase === 'waiting' || phase === 'stopping'
                        ? <Square size={22} className="fill-white text-white" />
                        : <Circle size={26} className="fill-synthux-red text-synthux-red" />}
                </button>
                <div>
                    <div className="font-bold text-white">
                        {phase === 'recording' ? 'Recording' : phase === 'waiting' ? 'Waiting for a sound' : phase === 'stopping' ? 'Stopping…' : 'Ready'}
                    </div>
                    <div className="text-xs text-gray-500">
                        {phase === 'recording' ? 'Space or R to stop.'
                            : phase === 'waiting' ? `Records from ${START_THRESHOLD_DB} dB on. Space or R to stop waiting.`
                                : source === 'display' && !input ? 'Space or R asks what to share, then records.' : 'Space or R to record.'}
                        {' '}Up to {formatSeconds(limitSeconds)} per take.
                    </div>
                </div>
                {phase === 'recording' && remaining <= TAKE_LIMIT_WARNING_SECONDS && (
                    <div className="flex items-center gap-2 text-sm font-bold text-synthux-yellow">
                        <AlertTriangle size={16} /> Stops in {Math.max(0, Math.ceil(remaining))} s
                    </div>
                )}
            </div>

            <label className="flex items-center gap-2 text-sm text-gray-300">
                <input
                    type="checkbox"
                    checked={atSound}
                    onChange={e => { setAtSound(e.target.checked); saveStartAtSound(e.target.checked); }}
                    disabled={phase !== 'ready'}
                    className="accent-synthux-blue"
                />
                Start at sound
                <span className="text-xs text-gray-500">
                    Record waits for {START_THRESHOLD_DB} dB, the line on the meter, and keeps the {PRE_ROLL_SECONDS} s before.
                </span>
            </label>

            <details className="text-xs text-gray-400">
                <summary className="cursor-pointer select-none font-bold text-gray-500 hover:text-gray-300">Tips</summary>
                {source === 'display' ? (
                    <ul className="mt-2 list-disc space-y-1 pl-5">
                        <li>A tab’s audio works on every computer. The whole screen carries system audio on Windows and ChromeOS, on a Mac only with recent Chrome and macOS, and not on Linux.</li>
                        <li>To record one app without the system’s other sounds, route it through a loopback (VB-Cable, BlackHole, a PipeWire monitor) and record that as an audio input.</li>
                        <li>This app’s own tab can’t be shared, so its playback never ends up in a take.</li>
                        <li>Stop sharing in Chrome’s bar ends a take and keeps what was recorded.</li>
                    </ul>
                ) : (
                    <ul className="mt-2 list-disc space-y-1 pl-5">
                        <li>Browsers see only inputs 1 and 2 of most interfaces. Route the source there, or use the interface’s loopback or mix channel.</li>
                        <li>A single mic or guitar on input 1 arrives on the left only. Pick Mono (L) to record it on both sides.</li>
                        <li>Watch the CLIP lights: set the input gain on the interface, the browser can’t change it.</li>
                        <li>Monitoring through the browser adds delay. Use your interface’s direct monitoring when you can.</li>
                        {shareAllowed && <li>For a tab’s or the computer’s own sound, pick Tab or screen as the source.</li>}
                        {phone && <li>For takes longer than {formatSeconds(limitSeconds)} or with the screen off, use your phone’s recorder app and open the file here.</li>}
                    </ul>
                )}
            </details>
        </>
    );

    const cutView = take && (
        <>
            <div className="space-y-2">
                <TakeWaveform
                    take={take}
                    height={150}
                    view={view}
                    selection={selection}
                    onSelection={setSelection}
                    onSelectionEnd={restartLoop}
                    onView={setView}
                    onSeek={seek}
                    playhead={() => player().position()}
                    markSeconds={slotTarget ? HARDWARE_MAX_SECONDS : undefined}
                    barFrames={barFrames}
                    marks={parts?.map(p => ({ start: p.start, end: p.end, on: !unticked.has(p.start) }))}
                    markers={finding ? undefined : parts?.map(p => p.start)}
                    onMarkerMove={moveMarkerTo}
                    onMarkerAdd={partRange ? addMarkerAt : undefined}
                    onMarkerRemove={removeMarkerAt}
                />
                {view.end - view.start < take.length && (
                    <input
                        type="range"
                        aria-label="Scroll"
                        min={0}
                        max={take.length - (view.end - view.start)}
                        value={view.start}
                        onChange={e => {
                            const start = Number(e.target.value);
                            setView(v => ({ start, end: start + (v.end - v.start) }));
                        }}
                        className="w-full accent-gray-500"
                    />
                )}
            </div>

            <div className="flex flex-wrap items-center gap-3">
                <button onClick={togglePlay} className={`${button} bg-gray-800 text-white hover:bg-gray-700`}>
                    {playing ? <Square size={14} className="fill-white" /> : <Play size={14} className="fill-white" />}
                    {playing ? 'Stop' : 'Play selection'}
                </button>
                <label className="flex items-center gap-2 text-sm text-gray-300">
                    <input type="checkbox" checked={loop} onChange={e => setLoop(e.target.checked)} className="accent-synthux-blue" />
                    Loop
                </label>
                <span className="text-xs text-gray-500">Space plays. Drag to select, click to play from there.</span>
                <div className="ml-auto flex items-center">
                    <button onClick={() => zoom(0.5)} className={iconButton} title="Zoom in (Ctrl + wheel)"><ZoomIn size={16} /></button>
                    <button onClick={() => zoom(2)} className={iconButton} title="Zoom out"><ZoomOut size={16} /></button>
                    <button onClick={zoomToSelection} className={iconButton} title="Zoom to the selection"><Scan size={16} /></button>
                    <button onClick={() => setView({ start: 0, end: take.length })} className={iconButton} title="Show the whole take"><Maximize2 size={16} /></button>
                </div>
            </div>

            <div className="text-sm text-gray-400">
                Selection {formatSeconds(selection.start / take.sampleRate)} to {formatSeconds(selection.end / take.sampleRate)}:{' '}
                <span className="font-bold text-white">{formatSeconds(selectionSeconds)}</span> of {formatSeconds(take.duration)}
                {barFrames && bpm && <>, <span className="font-bold text-white">{formatBars((selection.end - selection.start) / barFrames)}</span> at {tidyBpm(bpm)} BPM</>}
                {slotTarget && selectionSeconds > HARDWARE_MAX_SECONDS && (
                    <div className="mt-1 flex items-start gap-2 text-xs text-synthux-yellow">
                        <AlertTriangle size={14} className="mt-0.5 shrink-0" />
                        Longer than {HARDWARE_MAX_SECONDS} s. A Spotykach slot plays the first {HARDWARE_MAX_SECONDS} s; trim it later in the editor.
                    </div>
                )}
            </div>

            <div className="flex flex-wrap items-center gap-3">
                <button
                    onClick={() => splitSelection()}
                    disabled={finding || (sameRange(partRange, selection) && parts !== null)}
                    className={quiet}
                    title={partRange ? 'The parts below are from an earlier selection' : 'Cut the selection into parts, each saved as a file of its own'}
                >
                    {finding ? <Loader2 size={14} className="animate-spin" /> : <Scissors size={14} />}
                    {partRange ? 'Split the selection again' : 'Split into parts'}
                </button>
                <label className="ml-auto flex items-center gap-2 text-sm text-gray-300" title="With a tempo, a dragged handle lands whole bars of 4/4 from the other one">
                    Snap to bars at
                    <input
                        type="text"
                        inputMode="decimal"
                        value={bpmText}
                        onChange={e => changeBpm(e.target.value)}
                        placeholder="BPM"
                        aria-label="BPM"
                        className="w-20 rounded-lg border border-gray-700 bg-black/40 px-2 py-1.5 text-sm text-white outline-none focus:border-synthux-blue"
                    />
                    BPM
                </label>
            </div>

            {partRange && (
                <div className="space-y-3 rounded-xl border border-gray-800 bg-black/30 p-3">
                    <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-sm text-gray-300">
                        <div className="flex items-center gap-2">
                            Split
                            <div className="flex overflow-hidden rounded-lg border border-gray-700" role="group" aria-label="Split">
                                {([['sound', 'At sounds'], ['equal', 'Equal'], ['custom', 'Custom']] as const).map(([mode, label]) => (
                                    <button
                                        key={mode}
                                        onClick={() => changePartMode(mode)}
                                        aria-pressed={partMode === mode}
                                        className={`px-2.5 py-1 text-xs font-bold ${partMode === mode ? 'bg-synthux-blue text-white' : 'text-gray-400 hover:text-white'}`}
                                    >
                                        {label}
                                    </button>
                                ))}
                            </div>
                        </div>
                        {partMode !== 'custom' && <div className="flex items-center gap-1.5">
                            {partMode === 'sound' ? 'Up to' : 'Into'}
                            {PART_COUNTS.map(n => (
                                <button
                                    key={n}
                                    onClick={() => changePartCount(n)}
                                    aria-pressed={partCount === n}
                                    className={`rounded px-2 py-1 text-xs font-bold ${partCount === n ? 'bg-synthux-blue text-white' : 'bg-gray-800 text-gray-400 hover:text-white'}`}
                                >
                                    {n}
                                </button>
                            ))}
                            <ScrubNumber value={partCount} min={2} max={MAX_PARTS} onChange={changePartCount} ariaLabel="Parts" width="w-14" />
                            parts
                        </div>}
                        <button onClick={closeParts} className="ml-auto text-xs text-gray-400 hover:text-white">Back to one cut</button>
                    </div>

                    <p className="text-xs text-gray-500">
                        {partMode === 'sound' && 'Each part starts where a sound starts, after the longest pauses first. The first starts at the first sound. '}
                        {partMode === 'equal' && parts && parts.length > 0 && `${parts.length} parts of ${barFrames && bpm
                            ? formatBars((partRange.end - partRange.start) / parts.length / barFrames)
                            : formatSeconds((partRange.end - partRange.start) / parts.length / take.sampleRate)}. `}
                        {partMode === 'custom' && 'Parts start at your markers. '}
                        Drag a marker to move it{barFrames ? ' on the bar lines' : ''}, double-click to add or remove one, or press M while playing.
                    </p>

                    {finding ? (
                        <p className="flex items-center gap-2 text-xs text-gray-400"><Loader2 size={12} className="animate-spin" /> Finding where sounds start…</p>
                    ) : !parts ? (
                        <p className="text-xs text-gray-500">No parts yet. Split the selection again, or split it into equal parts.</p>
                    ) : parts.length === 0 ? (
                        <p className="text-xs text-gray-500">No sound starts in the selection. Split it into equal parts, or select a louder stretch.</p>
                    ) : (
                        <>
                            <div className="flex flex-wrap items-center gap-3 text-sm text-gray-300">
                                <span>
                                    <span className="font-bold text-white">{ticked?.length ?? 0}</span> of {parts.length} parts ticked
                                    {partMode === 'sound' && parts.length < partCount && (
                                        <span className="text-xs text-gray-500"> (only {parts.length === 1 ? 'one sound starts' : `${parts.length} sounds start`} in the selection)</span>
                                    )}
                                </span>
                                <div className="ml-auto flex items-center gap-3 text-xs">
                                    <button onClick={() => tickParts(() => true)} className="text-gray-400 hover:text-white">All</button>
                                    <button onClick={() => tickParts(() => false)} className="text-gray-400 hover:text-white">None</button>
                                </div>
                            </div>
                            <ul className="grid max-h-44 gap-1 overflow-y-auto sm:grid-cols-2">
                                {parts.map((p, i) => (
                                    <li key={p.start} className="flex items-center gap-2 rounded-md bg-black/30 px-2 py-1 text-xs text-gray-300">
                                        <input
                                            type="checkbox"
                                            checked={!unticked.has(p.start)}
                                            onChange={e => tickParts(q => (q === p ? e.target.checked : !unticked.has(q.start)))}
                                            aria-label={`Part ${i + 1}`}
                                            className="accent-synthux-blue"
                                        />
                                        <button
                                            onClick={() => play(p.start, p.end, false)}
                                            aria-label={`Play part ${i + 1}`}
                                            className="rounded p-1 text-gray-400 hover:bg-gray-800 hover:text-white"
                                        >
                                            <Play size={11} className="fill-current" />
                                        </button>
                                        <span className="w-6 font-mono text-gray-500">{i + 1}</span>
                                        <span className="font-mono">{formatSeconds(p.start / take.sampleRate)}</span>
                                        <span className="ml-auto font-mono text-gray-500">{formatSeconds((p.end - p.start) / take.sampleRate)}</span>
                                        {i > 0 ? (
                                            <button
                                                onClick={() => removeMarkerAt(i)}
                                                aria-label={`Remove marker ${i + 1}`}
                                                title={`Join with part ${i}`}
                                                className="rounded p-0.5 text-gray-500 hover:bg-gray-800 hover:text-white"
                                            >
                                                <X size={11} />
                                            </button>
                                        ) : <span className="w-4" />}
                                    </li>
                                ))}
                            </ul>
                        </>
                    )}
                    <p className="text-xs text-gray-500">
                        The targets below save the ticked parts, one file each.
                        {singleTargets.length > 0 && ` ${singleTargets.join(' and ')} take${singleTargets.length === 1 ? 's' : ''} a single part.`}
                    </p>
                </div>
            )}

            <div className="grid gap-3 sm:grid-cols-2">
                <label className="space-y-1 text-xs font-bold uppercase tracking-wide text-gray-500">
                    <span>Name</span>
                    <input value={baseName} onChange={e => setBaseName(e.target.value)} className={field} />
                    <span className="block font-normal normal-case tracking-normal text-gray-500">
                        Saves as {nextName}{ticked && ticked.length > 1 && ', the other parts numbered on from it'}
                    </span>
                </label>
                <div className="space-y-1">
                    <span className="block text-xs font-bold uppercase tracking-wide text-gray-500">Tags</span>
                    <SmartTagInput
                        value={tagInput}
                        onChange={setTagInput}
                        onAdd={val => {
                            setTags(prev => Array.from(new Set([...prev, ...parseTags(val)])));
                            setTagInput('');
                        }}
                        placeholder="Add tags and press Enter"
                    />
                    {tags.length > 0 && (
                        <div className="flex flex-wrap gap-1.5 pt-1">
                            {tags.map(tag => (
                                <button
                                    key={tag}
                                    onClick={() => setTags(prev => prev.filter(t => t !== tag))}
                                    title="Remove tag"
                                    className="rounded-full border border-synthux-blue/40 bg-synthux-blue/20 px-2 py-0.5 text-[10px] font-bold text-synthux-blue"
                                >
                                    {tag} ×
                                </button>
                            ))}
                        </div>
                    )}
                </div>
                {libraryTarget && (
                    <label className="space-y-1 text-xs font-bold uppercase tracking-wide text-gray-500">
                        <span>Library folder</span>
                        <input value={folderText} onChange={e => setFolderText(e.target.value)} placeholder="Empty: the library's root" className={field} />
                        <span className="block font-normal normal-case tracking-normal text-gray-500">
                            The User Library saves into {LIBRARY_DIR}/{folderShown && `${folderShown}/`}
                        </span>
                    </label>
                )}
            </div>

            <label className="flex items-center gap-2 text-sm text-gray-300">
                <input type="checkbox" checked={declick} onChange={e => setDeclick(e.target.checked)} className="accent-synthux-blue" />
                De-click
                <span className="text-xs text-gray-500">
                    5 ms fade at both ends{parts?.some(p => p.atSound) && ', at the end only for a part at a sound: it starts on a zero crossing'}. Longer fades are in the editor.
                </span>
            </label>

            {targets.length > 0 && (
                <div className="space-y-2">
                    <div className="flex flex-wrap gap-2">
                        {targets.map(t => (
                            <button
                                key={t.id}
                                onClick={() => void saveCut(t)}
                                disabled={busyTarget !== null || !!blockedBy(t)}
                                title={blockedBy(t)}
                                className={t.primary ? `${button} bg-synthux-blue text-white hover:bg-blue-600` : quiet}
                            >
                                {busyTarget === t.id && <Loader2 size={14} className="animate-spin" />}
                                {t.label}
                                {busyTarget === t.id && progress && <span className="font-mono text-xs opacity-80">{progress.done}/{progress.of}</span>}
                            </button>
                        ))}
                    </div>
                    {targets.filter(t => t.disabledReason).map(t => (
                        <div key={t.id} className="text-xs text-gray-500">{t.label}: {t.disabledReason}</div>
                    ))}
                </div>
            )}

            {saved.length > 0 && (
                <ul className="space-y-1 text-xs text-gray-400">
                    {saved.map((s, i) => (
                        <li key={i} className="flex items-center gap-2">
                            <Check size={12} className="text-synthux-green" /> {s.name} → {s.target}
                        </li>
                    ))}
                </ul>
            )}

            <button onClick={requestNewTake} className={quiet}>
                <RotateCcw size={14} /> Record new take
            </button>
        </>
    );

    return (
        <div
            className="fixed inset-0 z-[200] flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
            onPointerDown={e => { if (e.target === e.currentTarget) void requestClose(); }}
        >
            <div
                role="dialog"
                aria-modal="true"
                aria-label="Record"
                className="flex max-h-full w-full max-w-3xl flex-col overflow-y-auto rounded-2xl border border-gray-800 bg-synthux-panel shadow-2xl"
            >
                <div className="flex items-center justify-between gap-4 border-b border-gray-800 bg-black/20 px-6 py-4">
                    <h3 className="flex items-center gap-2 font-header text-xl font-bold text-white">
                        <Mic size={20} className="text-synthux-red" />
                        {phase === 'cut' ? 'Cut and save' : 'Record'}
                    </h3>
                    <button onClick={() => void requestClose()} aria-label="Close" className="rounded-full p-2 text-gray-400 transition-colors hover:bg-gray-800 hover:text-white">
                        <X size={20} />
                    </button>
                </div>

                <div className="space-y-4 p-6">
                    {banner && (
                        <div className="rounded-lg border border-synthux-orange/30 bg-synthux-orange/10 px-3 py-2 text-sm text-gray-200">
                            {banner}
                        </div>
                    )}
                    {notice && (
                        <div className="flex items-start gap-2 rounded-lg border border-synthux-yellow/30 bg-synthux-yellow/10 px-3 py-2 text-sm text-synthux-yellow">
                            <AlertTriangle size={16} className="mt-0.5 shrink-0" /> {notice}
                        </div>
                    )}
                    {error && (
                        <div className="flex items-start gap-2 rounded-lg border border-synthux-red/40 bg-synthux-red/10 px-3 py-2 text-sm text-red-300">
                            <AlertTriangle size={16} className="mt-0.5 shrink-0" /> {error}
                        </div>
                    )}
                    {unsupported
                        ? <p className="text-sm text-gray-300">{unsupported}</p>
                        : phase === 'cut' ? cutView : readyView}
                </div>

                <div className="border-t border-gray-800 px-6 py-3 text-xs text-gray-500">
                    Audio stays in this browser until you save a cut.
                </div>
            </div>

            <ConfirmModal
                isOpen={confirm !== null}
                onClose={() => setConfirm(null)}
                onConfirm={() => {
                    const which = confirm;
                    setConfirm(null);
                    if (which === 'close') close();
                    else backToReady();
                }}
                title="Discard this take?"
                message={confirm === 'close'
                    ? 'No cut from it is saved. Closing deletes the recording.'
                    : 'No cut from it is saved. A new take replaces it.'}
                confirmLabel={confirm === 'close' ? 'Discard take' : 'Discard and record'}
                cancelLabel="Keep it"
                isDestructive
                layerClass="z-[220]"
            />
        </div>
    );
};
