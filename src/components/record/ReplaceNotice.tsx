interface ReplaceNoticeProps {
    /** The target's label, such as "Replace this slot's file". */
    action: string;
    fileName: string;
    /** Where the cut goes, such as "Blue slot 4". Absent: in the file's place. */
    place?: string;
    /** Where a kept file goes, such as "the Project Pool". */
    pool: string;
    /** Versions that leave with the file. Default 1: just the file. */
    versions?: number;
    /**
     * Where the file leaves with Keep cleared, such as "the project". Absent: the
     * file exists only here, and the notice says to download it first.
     */
    scope?: string;
    /** Why the file stays whatever happens here, such as another slot using it. Hides the Keep box. */
    stays?: string;
    /** The editor has edits that aren't saved to the file. */
    editsLost: boolean;
    keep: boolean;
    onKeepChange: (keep: boolean) => void;
}

/** The Record window's banner when it was opened from an editor to replace its file. */
export const ReplaceNotice = ({ action, fileName, place, pool, versions = 1, scope, stays, editsLost, keep, onKeepChange }: ReplaceNoticeProps) => (
    <div className="space-y-1.5">
        <p>
            <span className="font-bold">{action}</span> puts the cut {place ? `in ${place} ` : ''}in place of{' '}
            <span className="font-bold">{fileName}</span>.{editsLost && ' Unsaved edits in the editor are lost.'}
        </p>
        {stays ? (
            <p className="text-gray-400">{stays}</p>
        ) : (
            <>
                <label className="flex w-fit cursor-pointer items-center gap-2">
                    <input
                        type="checkbox"
                        checked={keep}
                        onChange={e => onKeepChange(e.target.checked)}
                        className="rounded border-gray-600 bg-gray-800 text-synthux-orange focus:ring-synthux-orange focus:ring-offset-gray-900"
                    />
                    Keep {fileName} in {pool}
                </label>
                {!keep && (
                    <p className="text-red-300">
                        {scope
                            ? `${versions > 1 ? `${fileName} and its ${versions} versions leave` : `${fileName} leaves`} ${scope}.`
                            : `${fileName} is not kept anywhere. Download it first if you need it.`}
                    </p>
                )}
            </>
        )}
    </div>
);
