import { useEffect, useRef, type RefObject } from 'react';

export interface Levels { left: number; right: number }

interface InputMeterProps {
    /** Written about 40 times a second by the recorder; read here once per frame. */
    levels: RefObject<Levels>;
    clipped: { left: boolean; right: boolean };
    onResetClip: (channel: 'left' | 'right') => void;
    /** A channel the mono mode doesn't record. */
    unused?: 'left' | 'right';
    /** A level to mark on both bars, in dBFS: where Start at sound starts. */
    threshold?: number;
}

const FLOOR_DB = -60;
const TICKS = [-48, -36, -24, -12, -6, 0];
const toPercent = (db: number) => Math.max(0, Math.min(100, ((db - FLOOR_DB) / -FLOOR_DB) * 100));
/** Fall rate of the bars per frame, so short peaks stay readable. */
const DECAY = 0.9;

/**
 * Stereo input meter, -60 to 0 dBFS, with a clip light per channel that stays
 * lit until clicked: the browser can't set the interface's input gain, so the
 * user has to see that a take clipped.
 */
export const InputMeter = ({ levels, clipped, onResetClip, unused, threshold }: InputMeterProps) => {
    const covers = useRef<Record<'left' | 'right', HTMLDivElement | null>>({ left: null, right: null });

    useEffect(() => {
        const shown = { left: 0, right: 0 };
        let frame = 0;
        const draw = () => {
            for (const ch of ['left', 'right'] as const) {
                shown[ch] = Math.max(levels.current?.[ch] ?? 0, shown[ch] * DECAY);
                const db = shown[ch] > 0 ? 20 * Math.log10(shown[ch]) : FLOOR_DB;
                const cover = covers.current[ch];
                if (cover) cover.style.width = `${100 - toPercent(db)}%`;
            }
            frame = requestAnimationFrame(draw);
        };
        frame = requestAnimationFrame(draw);
        return () => cancelAnimationFrame(frame);
    }, [levels]);

    return (
        <div className="space-y-1" aria-label="Input level">
            {(['left', 'right'] as const).map(ch => (
                <div key={ch} className={`flex items-center gap-2 ${unused === ch ? 'opacity-30' : ''}`}>
                    <span className="w-3 text-[10px] font-bold text-gray-500">{ch === 'left' ? 'L' : 'R'}</span>
                    <div className="relative h-2.5 flex-1 overflow-hidden rounded-sm bg-gradient-to-r from-synthux-green via-synthux-yellow via-[85%] to-synthux-red">
                        <div ref={el => { covers.current[ch] = el; }} className="absolute inset-y-0 right-0 w-full bg-gray-900" />
                        {threshold !== undefined && (
                            <div className="absolute inset-y-0 w-0.5 -translate-x-1/2 bg-white/70" style={{ left: `${toPercent(threshold)}%` }} />
                        )}
                    </div>
                    <button
                        onClick={() => onResetClip(ch)}
                        className={`w-10 rounded-sm py-0.5 text-[9px] font-bold tracking-wide transition-colors ${clipped[ch]
                            ? 'bg-synthux-red text-white'
                            : 'bg-gray-800 text-gray-600'}`}
                        title={clipped[ch] ? 'Clipped. Lower the input gain on your interface. Click to reset.' : 'Lights when the input clips'}
                    >
                        CLIP
                    </button>
                </div>
            ))}
            <div className="relative ml-5 mr-12 h-3 text-[9px] text-gray-600">
                {TICKS.map(db => (
                    <span key={db} className="absolute -translate-x-1/2" style={{ left: `${toPercent(db)}%` }}>{db}</span>
                ))}
            </div>
        </div>
    );
};
