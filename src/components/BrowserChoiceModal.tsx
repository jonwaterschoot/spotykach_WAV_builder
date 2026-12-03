import { X, FolderOpen, HardDrive, Dices, Mic } from 'lucide-react';

/** Every empty slot asks: each way to fill it is as good as the others. */
interface BrowserChoiceModalProps {
    isOpen: boolean;
    onClose: () => void;
    onChoice: (choice: 'os' | 'sample-browser') => void;
    /** The smaller third way: make a sound for the slot in the Sample Mangler. */
    onMangler?: () => void;
    /** And record one from a microphone, an interface, a tab or the screen. */
    onRecord?: () => void;
}

const BrowserChoiceModal = ({ isOpen, onClose, onChoice, onMangler, onRecord }: BrowserChoiceModalProps) => {
    if (!isOpen) return null;

    return (
        <div className="fixed inset-0 z-[200] flex items-center justify-center bg-black/60 backdrop-blur-sm p-4">
            <div className="bg-synthux-panel border border-white/10 rounded-lg p-6 w-full max-w-md max-h-full overflow-y-auto shadow-2xl relative">
                <button
                    onClick={onClose}
                    className="absolute top-4 right-4 text-gray-400 hover:text-white transition-colors"
                >
                    <X size={20} />
                </button>

                <h2 className="text-xl font-bold mb-2">Choose Browser</h2>
                <p className="text-gray-400 text-sm mb-6">
                    How would you like to assign an audio file to this slot?
                </p>

                <div className="flex flex-col gap-3">
                    <button
                        onClick={() => onChoice('sample-browser')}
                        className="flex flex-col items-center justify-center gap-2 p-4 rounded-lg bg-gray-800 hover:bg-gray-700 border border-gray-700 hover:border-synthux-orange hover:text-synthux-orange transition-all"
                    >
                        <FolderOpen size={32} />
                        <span className="font-bold">App Sample Browser</span>
                        <span className="text-xs text-gray-400 text-center uppercase tracking-wide">
                            Curated Library & Packs
                        </span>
                    </button>

                    <button
                        onClick={() => onChoice('os')}
                        className="flex flex-col items-center justify-center gap-2 p-4 rounded-lg bg-gray-800 hover:bg-gray-700 border border-gray-700 hover:border-synthux-blue hover:text-synthux-blue transition-all"
                    >
                        <HardDrive size={32} />
                        <span className="font-bold">OS File Browser</span>
                        <span className="text-xs text-gray-400 text-center uppercase tracking-wide">
                            Local File System
                        </span>
                    </button>

                    {(onMangler || onRecord) && (
                        <div className="flex gap-2">
                            {onMangler && (
                                <button
                                    onClick={onMangler}
                                    className="flex-1 flex items-center justify-center gap-2 px-4 py-2 rounded-lg text-sm text-gray-400 border border-gray-800
                                        hover:border-synthux-red/60 hover:text-synthux-red transition-all"
                                    title="Make a new sound from random snippets of this project's files"
                                >
                                    <Dices size={16} />
                                    <span className="font-bold">Sample Mangler</span>
                                    <span className="text-[10px] uppercase tracking-wide text-gray-500">from this project</span>
                                </button>
                            )}
                            {onRecord && (
                                <button
                                    onClick={onRecord}
                                    className="flex items-center justify-center gap-2 px-4 py-2 rounded-lg text-sm text-gray-400 border border-gray-800
                                        hover:border-synthux-red/60 hover:text-synthux-red transition-all"
                                    title="Record from a microphone or an audio interface, then cut what goes in the slot"
                                >
                                    <Mic size={16} />
                                    <span className="font-bold">Record</span>
                                </button>
                            )}
                        </div>
                    )}
                </div>
            </div>
        </div>
    );
};

export default BrowserChoiceModal;
