import React from 'react';

export interface UndoListItem {
    label: string;
    /** A small mark at the end of the row: "saved". */
    tag?: string;
}

interface UndoListProps {
    /** What undo takes back, the next one first. */
    undo: UndoListItem[];
    /** What redo brings back, the next one first. */
    redo: UndoListItem[];
    /** The row at the end: before any of these steps. */
    start: UndoListItem;
    /** That many steps back (negative) or on. */
    onGo: (steps: number) => void;
}

/** The steps of undo and redo, newest first. A click goes to how it was right after that step. */
export const UndoList: React.FC<UndoListProps> = ({ undo, redo, start, onGo }) => {
    const rows = [
        ...redo.map((item, i) => ({ item, steps: i + 1 })).reverse(),
        ...[...undo, start].map((item, i) => ({ item, steps: -i })),
    ];
    return (
        <ol className="space-y-0.5">
            {rows.map(({ item, steps }) => (
                // Numbered from the start, so a row stays itself when the current step moves.
                <li key={undo.length + steps}>
                    <button
                        type="button"
                        onClick={() => { if (steps) onGo(steps); }}
                        aria-current={steps === 0 ? 'step' : undefined}
                        title={steps === 0 ? `${item.label} (now)` : `${steps < 0 ? 'Undo back to' : 'Redo up to'}: ${item.label}`}
                        className={`w-full flex items-center gap-2 px-2.5 py-1.5 rounded-md text-left text-xs transition-colors ${steps === 0
                            ? 'bg-synthux-blue/25 text-white font-bold'
                            : steps > 0 ? 'text-gray-500 hover:text-white hover:bg-white/10' : 'text-gray-300 hover:text-white hover:bg-white/10'}`}
                    >
                        <span className={`flex-1 min-w-0 truncate ${steps > 0 ? 'line-through decoration-gray-600' : ''}`}>{item.label}</span>
                        {item.tag && <span className="shrink-0 px-1.5 rounded bg-white/10 text-[10px] font-bold uppercase text-gray-300 no-underline">{item.tag}</span>}
                    </button>
                </li>
            ))}
        </ol>
    );
};
