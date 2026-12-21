import React, { useState, useEffect } from 'react';
import { X, Disc, Check, Download, HardDrive, FileDown } from 'lucide-react';
import { Rnd } from 'react-rnd';
import { ConfigForm } from './ConfigForm';
import { UsbConfigBar } from './UsbConfigBar';
import { downloadConfig, ensureWritable, readConfigFromCard, writeConfigToCard } from '../utils/configFile';
import type { ProjectConfig, ProjectSummary } from '../types';
import { useEscapeKey } from '../shell/escapeStack';

interface ConfigModalProps {
    isOpen: boolean;
    onClose: () => void;
    config: ProjectConfig;
    onChange: (config: ProjectConfig) => void;
    projects: ProjectSummary[];
    currentProjectName?: string;
    workHandle: FileSystemDirectoryHandle | null;
    sdHandle?: FileSystemDirectoryHandle | null;
}

const SIZE_KEY = 'configWindow.size';
/** Room for the form and the file beside it. */
const WIDTH = 780;

/** The size the window was last given, made to fit this screen. Height 'auto': as tall as the settings. */
const startSize = (): { width: number; height: number | 'auto' } => {
    try {
        const saved = JSON.parse(localStorage.getItem(SIZE_KEY) ?? 'null');
        if (saved?.width > 0 && saved?.height > 0) {
            return { width: Math.min(saved.width, window.innerWidth - 16), height: Math.min(saved.height, window.innerHeight - 16) };
        }
    } catch { /* unreadable: the default */ }
    return { width: Math.min(WIDTH, window.innerWidth * 0.96), height: 'auto' };
};

/**
 * Studio's `config.txt` surface: the project's own settings, in a window to drag and resize.
 *
 * The fields and the presets live in `ConfigForm`, shared with the standalone
 * Config mode (`#/config`) — this component is the Studio container around them,
 * plus the card I/O, which goes through `utils/configFile` for the same reason.
 */
const FOOT_BUTTON = 'flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg font-bold text-[11px] uppercase tracking-wider transition-all';

export const ConfigModal: React.FC<ConfigModalProps> = ({
    isOpen,
    onClose,
    config,
    onChange,
    projects,
    currentProjectName,
    workHandle,
    sdHandle
}) => {
    const [size, setSize] = useState(startSize);
    const [pos, setPos] = useState(() => ({ x: Math.max(8, (window.innerWidth - size.width) / 2), y: 80 }));
    const [saveStatus, setSaveStatus] = useState<string | null>(null);

    useEscapeKey(onClose, isOpen);

    useEffect(() => {
        if (saveStatus) {
            const t = setTimeout(() => setSaveStatus(null), 3000);
            return () => clearTimeout(t);
        }
    }, [saveStatus]);

    const handleDownloadConfig = async () => {
        await downloadConfig(config);
        setSaveStatus("Downloaded config.txt");
    };

    const handleSaveToSD = async () => {
        try {
            const targetHandle = sdHandle || workHandle;
            if (!targetHandle) {
                alert("No SD card or work folder is open. Open your SD card root first, or use the Download button.");
                return;
            }
            if (!await ensureWritable(targetHandle)) {
                alert("Write permission for that folder was declined.");
                return;
            }
            await writeConfigToCard(targetHandle, config);
            setSaveStatus(sdHandle ? `Saved to ${sdHandle.name}/SK/config.txt` : "Saved to the work folder, not the card");
        } catch (e) {
            console.error("Failed to save to SD", e);
            alert("Failed to save to SD. Make sure you have granted write permissions.");
        }
    };

    // The card is the device's truth (open question 4), so what's on it can be read
    // back into the project rather than only ever being overwritten by it.
    const handleReadFromSD = async () => {
        if (!sdHandle) return;
        try {
            const result = await readConfigFromCard(sdHandle);
            if (!result) {
                alert("No config.txt was found on the connected card.");
                return;
            }
            onChange(result.config);
            setSaveStatus(`Read from card (${result.location === 'sk' ? 'SK/' : 'card root'})`);
        } catch (e) {
            console.error("Failed to read config from SD", e);
            alert("Could not read config.txt from the card.");
        }
    };

    if (!isOpen) return null;

    return (
        <Rnd
            position={pos}
            onDragStop={(_, d) => setPos({ x: d.x, y: d.y })}
            size={size}
            onResizeStop={(_e, _direction, ref, _delta, position) => {
                const next = { width: ref.offsetWidth, height: ref.offsetHeight };
                setSize(next);
                setPos(position);
                localStorage.setItem(SIZE_KEY, JSON.stringify(next));
            }}
            minWidth={380}
            minHeight={300}
            bounds="window"
            dragHandleClassName="config-drag-handle"
            className="z-[80] !fixed"
            // Inside the border, where the grip is drawn: the library puts them half outside.
            resizeHandleStyles={{
                top: { top: '0', height: '8px' },
                bottom: { bottom: '0', height: '8px' },
                left: { left: '0', width: '8px' },
                right: { right: '0', width: '8px' },
                topRight: { top: '0', right: '0', width: '14px', height: '14px' },
                bottomRight: { bottom: '0', right: '0', width: '16px', height: '16px' },
                bottomLeft: { bottom: '0', left: '0', width: '14px', height: '14px' },
                topLeft: { top: '0', left: '0', width: '14px', height: '14px' },
            }}
            resizeHandleComponent={{
                bottomRight: <div title="Drag to resize" className="absolute bottom-1 right-1 w-2.5 h-2.5 border-r-2 border-b-2 border-gray-500 rounded-br-sm pointer-events-none" />,
            }}
        >
            <div className={`w-full ${size.height === 'auto' ? 'max-h-[85vh]' : 'h-full'} flex flex-col border border-gray-700/80 rounded-xl bg-[#0f0f11] shadow-2xl overflow-hidden`}>
                {/* Header */}
                <div className="config-drag-handle flex items-center justify-between px-4 py-3 bg-black border-b border-gray-800 cursor-move shrink-0">
                    <div className="flex items-center gap-2">
                        <Disc size={16} className="text-synthux-yellow" />
                        <span className="text-xs font-bold uppercase tracking-wider text-gray-300 select-none">Config.txt Settings</span>
                    </div>
                    <button onClick={onClose} className="p-1 text-gray-400 hover:text-red-400 hover:bg-white/10 rounded transition-colors">
                        <X size={18} />
                    </button>
                </div>

                {/* Content */}
                <div className="flex-1 p-5 overflow-y-auto custom-scrollbar scroll-smooth">
                    <ConfigForm
                        config={config}
                        onChange={onChange}
                        onStatus={setSaveStatus}
                        projects={projects}
                        currentProjectName={currentProjectName}
                        workHandle={workHandle}
                        // A panel opening below the fold is easier to reach if the
                        // window isn't sitting low on the screen.
                        onPanelOpen={() => setPos(prev => (prev.y > 60 ? { ...prev, y: 60 } : prev))}
                    />
                </div>

                {/* Footer: a row per way to the device, each with its label in front */}
                <div className="px-4 py-3 bg-black border-t border-gray-800 space-y-2 shrink-0">
                    <div className="flex flex-wrap items-center gap-2">
                        <span className="w-16 flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-widest text-gray-500">
                            <HardDrive size={12} /> {sdHandle ? 'Card' : 'File'}
                        </span>
                        {sdHandle && (
                            <button onClick={handleReadFromSD} className={`${FOOT_BUTTON} border border-gray-800 bg-black/40 text-gray-300 hover:text-white hover:bg-white/5`}>
                                <FileDown size={14} /> Read
                            </button>
                        )}
                        <button onClick={handleSaveToSD} className={`${FOOT_BUTTON} bg-synthux-blue text-black hover:brightness-110`}>
                            {/* Without a card open the save lands in the work folder, which the
                                device never reads: the label says so rather than promising the card. */}
                            <HardDrive size={14} strokeWidth={3} /> {sdHandle ? 'Save to card' : 'Save to work folder'}
                        </button>
                        <button onClick={handleDownloadConfig} className={`${FOOT_BUTTON} bg-gray-800 text-white hover:bg-gray-700`}>
                            <Download size={14} /> Download
                        </button>
                        <button onClick={onClose} className={`${FOOT_BUTTON} ml-auto px-5 bg-synthux-yellow text-black hover:brightness-110`}>
                            <Check size={14} strokeWidth={3} /> Done
                        </button>
                    </div>

                    <UsbConfigBar compact config={config} onRead={onChange} onDone={setSaveStatus} />

                    {saveStatus && <p role="status" className="pl-[4.5rem] text-[11px] text-synthux-yellow font-bold">{saveStatus}</p>}
                </div>
            </div>
        </Rnd>
    );
};
