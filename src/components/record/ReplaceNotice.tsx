interface ReplaceNoticeProps {
    fileName: string;
    /** Such as "Blue slot 4". */
    slotLabel: string;
    versions: number;
    /** Another slot uses the file too: it stays in the project whatever happens here. */
    usedElsewhere: boolean;
    /** The editor has edits that aren't saved to the file. */
    editsLost: boolean;
    keep: boolean;
    onKeepChange: (keep: boolean) => void;
}

/** The Record window's banner when it was opened to replace a slot's file. */
export const ReplaceNotice = ({ fileName, slotLabel, versions, usedElsewhere, editsLost, keep, onKeepChange }: ReplaceNoticeProps) => (
    <div className="space-y-1.5">
        <p>
            <span className="font-bold">Replace this slot's file</span> puts the cut in {slotLabel} in place of{' '}
            <span className="font-bold">{fileName}</span>.{editsLost && ' Unsaved edits in the editor are lost.'}
        </p>
        {usedElsewhere ? (
            <p className="text-gray-400">{fileName} stays in the project: another slot uses it.</p>
        ) : (
            <>
                <label className="flex w-fit cursor-pointer items-center gap-2">
                    <input
                        type="checkbox"
                        checked={keep}
                        onChange={e => onKeepChange(e.target.checked)}
                        className="rounded border-gray-600 bg-gray-800 text-synthux-orange focus:ring-synthux-orange focus:ring-offset-gray-900"
                    />
                    Keep {fileName} in the Project Pool
                </label>
                {!keep && (
                    <p className="text-red-300">
                        {versions > 1 ? `${fileName} and its ${versions} versions leave` : `${fileName} leaves`} the project.
                    </p>
                )}
            </>
        )}
    </div>
);
