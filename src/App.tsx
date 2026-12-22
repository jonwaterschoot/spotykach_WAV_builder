import React, { useState, useRef, useEffect, useMemo, useCallback, Suspense } from 'react';
import { TapeSelector } from './components/TapeSelector';

import logoImg from './assets/img/Spotykach_Logo.webp?url';
import tapeIcon from './assets/img/spotykachtapeicon.svg?url';
import { SlotGrid } from './components/SlotGrid';
import { AllViewGrid } from './components/AllViewGrid';
import { GlobalPlayerBar } from './components/GlobalPlayerBar';
import { FileBrowser } from './components/FileBrowser';
import type { AppState, TapeColor, FileRecord, AudioVersion, ExportOptions } from './types';
import { DEFAULT_PROJECT_CONFIG, TAPE_COLORS } from './types';
import { getInitialState } from './utils/initialState';
import { audioEngine } from './lib/audio/audioEngine';
import { AboutHelpModal } from './components/AboutHelpModal';
// dynamic modal imports
import { ExportProgressModal } from './components/ExportProgressModal';
import BrowserChoiceModal from './components/BrowserChoiceModal';
import type { RecordedCut, RecordTarget } from './components/record/RecordModal';
import { fileFromCut } from './components/record/recordedFile';
import { ReplaceNotice } from './components/record/ReplaceNotice';
import type { StudioSourceFile } from './modes/MangleMode';
import { TapeIcon } from './components/TapeIcon';
import { DuplicateResolveModal } from './components/DuplicateResolveModal';
import { BulkConflictModal } from './components/BulkConflictModal';
import { fetchSampleManifest, type PresetManifestEntry } from './data/samplePacks';
import { NewsModal } from './components/NewsModal';
// dynamic descriptor imports

const WaveformEditor = React.lazy(() => import('./components/WaveformEditor').then(m => ({ default: m.WaveformEditor })));
const ProjectManager = React.lazy(() => import('./components/ProjectManager').then(m => ({ default: m.ProjectManager })));
const PresetsPanel = React.lazy(() => import('./components/PresetsPanel').then(m => ({ default: m.PresetsPanel })));
const LibraryManager = React.lazy(() => import('./components/LibraryManager').then(m => ({ default: m.LibraryManager })));
const SampleBrowser = React.lazy(() => import('./components/SampleBrowser').then(m => ({ default: m.SampleBrowser })));
const ExportModal = React.lazy(() => import('./components/ExportModal').then(m => ({ default: m.ExportModal })));
const LibrarySyncModal = React.lazy(() => import('./components/LibrarySyncModal').then(m => ({ default: m.LibrarySyncModal })));
const WorkspaceBackupModal = React.lazy(() => import('./components/WorkspaceBackupModal').then(m => ({ default: m.WorkspaceBackupModal })));
const RecordModal = React.lazy(() => import('./components/record/RecordModal').then(m => ({ default: m.RecordModal })));
const ConfigModal = React.lazy(() => import('./components/ConfigModal').then(m => ({ default: m.ConfigModal })));
const MangleMode = React.lazy(() => import('./modes/MangleMode'));

// dynamic modal imports
import { AlertTriangle, Folder, Save, Loader, Download, Upload, HelpCircle, FilePlus, Settings, StickyNote, ScrollText, ChevronDown, ChevronLeft, X, FileText, Package, Copy, Newspaper, Trash2, Undo2, Redo2, Usb } from 'lucide-react';
import { RiSdCardMiniLine } from 'react-icons/ri';

import { ProjectNameModal } from './components/modals/ProjectNameModal';

import { ConfirmModal } from './components/ConfirmModal';
import { Toast, type ToastType, type ToastData } from './components/Toast';
import { LogModal } from './components/LogModal';
import { logger } from './utils/logger';
import { SetupWizard } from './components/SetupWizard';
import { SettingsModal } from './components/SettingsModal';
import { ExportPreviewModal } from './components/ExportPreviewModal';
import { CleanupModal } from './components/CleanupModal';
import { NotesEditor } from './components/NotesEditor';
import { MissingFilesResolver, type MissingAsset } from './components/MissingFilesResolver';
// dynamic modal imports
import { ErrorBoundary } from './components/ErrorBoundary';
import { Rnd } from 'react-rnd';
import { Dropdown } from './components/Dropdown';
import { UndoList } from './components/UndoList';

import { useAudioPlayer } from './contexts/AudioPlayerContext';
import { useAudioConverter } from './utils/useAudioConverter';

// Confirm Action Helper
// dynamic persistence imports
import { saveDirectoryHandle } from './utils/storageUtils';
import { getDurabilityPrefs, getDurabilityPref } from './utils/durabilityPrefs';
import { resolveAssetPath, hashBlob } from './utils/assetUtils';
import { hydratePreset, missingAssetCount, writeToSD, type PresetProgress } from './utils/presetLoader';
import { collapseVersionHistoryOnSave } from './utils/versionHistory';
import { useProjectSession } from './session/ProjectSession';
import { useEscapeKey, useEscapeLayer } from './shell/escapeStack';
import { useGesture, useUndoKeys } from './utils/useUndoKeys';
import { appStorage } from './utils/storageNamespace';
import { LIBRARY_DIR, folderHandle, libraryKey, libraryPath, matchFolderCase, walkLibrary } from './utils/libraryFolder';
import { useUsbTransferEnabled } from './lib/usb/flag';
import { preloadUsb, usbSession, useUsbSession } from './lib/usb/usbSession';
import { CardSourceBar, type CardSource } from './components/CardSourceBar';
import { TransferProgressModal } from './components/TransferProgressModal';
import { CardRouteInfoDialog, type ReaderCheck } from './components/CardRouteInfoDialog';
import { useTransferJob } from './session/transferJob';
import { describeSnapshotCheck, importedSnapshotSlot } from './lib/card/cardSnapshot';
import type { CardBackend } from './lib/card/cardBackend';

const sanitizeFilename = (name: string) => {
  return name.trim().replace(/\s+/g, '-').replace(/[^a-zA-Z0-9.\-_]/g, '');
};

const getNotePreview = (notes?: string) => {
  if (!notes) return '';
  const firstLine = notes.split('\n').find(line => line.trim() !== '') || '';
  // Basic markdown removal: # title, **bold**, *italic*, [link](url), `code`
  return firstLine
    .replace(/^[#\s\*-\+>]+/, '') // Headers, lists, quotes
    .replace(/(\*\*|__)(.*?)\1/g, '$2') // Bold
    .replace(/(\*|_)(.*?)\1/g, '$2') // Italic
    .replace(/\[(.*?)\]\(.*?\)/g, '$1') // Links
    .replace(/`{1,3}(.*?)`{1,3}/g, '$1') // Code
    .trim();
};

/**
 * Where the Record window was opened, which sets where its cuts can go: an empty
 * slot, the Project Pool's header, the editor on a slot (to replace that slot's
 * file), or the user library (the browser's curated library, the Library Manager).
 */
type RecordFrom =
  | { kind: 'slot'; color: TapeColor; slotId: number }
  | { kind: 'pool' }
  | { kind: 'editor'; color: TapeColor; slotId: number; fileId: string }
  | { kind: 'library' };

/** A slot other than `from`'s, on any tape, holds `from.fileId`. */
const usedInAnotherSlot = (tapes: AppState['tapes'], from: { color: TapeColor; slotId: number; fileId: string }) =>
  Object.entries(tapes).some(([color, tape]) =>
    tape.slots.some(s => s.fileId === from.fileId && !(color === from.color && s.id === from.slotId)));

interface AppProps {
  /** Provided by the shell; absent when Studio is mounted on its own. */
  onExitToHub?: () => void;
}

function App({ onExitToHub }: AppProps) {
  console.log("App Component Rendered");
  // ==========================================
  // STATE DEFINITIONS
  // ==========================================
  // The project itself — state, handles, name, dirty tracking — lives in the
  // session hook. Everything else in this file is the studio shell around it.
  // V4_PERVAK.md, Appendix C.3.
  const {
    state, setState,
    editProject, stepProject, projectSteps, clearUndo,
    workHandle, setWorkHandle,
    sdHandle, setSdHandle: setBackupHandle,
    projectRootHandleRef,
    restorableHandles, isRestoreResolved,
    currentProjectName, setCurrentProjectName,
    hasUnsavedChanges, markSaved,
    isEditorDirty, setIsEditorDirty,
    applySystemUpdate,
  } = useProjectSession();

  /**
   * True until the shell knows whether it can walk back in without asking.
   *
   * The setup wizard would otherwise render for the second or so the handle lookup
   * and permission check take — a setup screen flashing in front of someone who has
   * a workspace, which is the thing this is here to prevent.
   */
  const [isAutoRestoring, setIsAutoRestoring] = useState(true);

  const [currentTapeColor, setCurrentTapeColor] = useState<TapeColor>('Blue');
  /**
   * The all-tapes grid is the overview, so it is what a project opens on — always,
   * not remembered from last time. Single-tape is where you go to work on one of the
   * six, and picking a tape is how you say so. Every path that makes a different
   * project the live one puts this back to 'all' (see `handleLoadProject` and
   * friends); renaming or saving-as the project you are already in does not, because
   * neither is opening anything. Roadmap S1-1.
   */
  const [viewMode, setViewMode] = useState<'single' | 'all'>('all');
  const [activeSlotId, setActiveSlotId] = useState<number | null>(null);

  const { stop: stopGlobalPlayer } = useAudioPlayer();
  const { convertAudioToWav } = useAudioConverter();

  // Modals & UI State
  const [showAboutHelp, setShowAboutHelp] = useState(false);
  const [aboutHelpTab, setAboutHelpTab] = useState<'about' | 'help'>('about');
  /** The Help section to open on, once (the route dialog's formatting link). */
  const [aboutHelpSection, setAboutHelpSection] = useState<string | undefined>(undefined);
  const [showProjectNotes, setShowProjectNotes] = useState(false);
  const [isProjectNotesMinimized, setIsProjectNotesMinimized] = useState(false);

  // Track RND position explicitly for snapping
  const [projectNotesPos, setProjectNotesPos] = useState({
    x: window.innerWidth > 650 ? window.innerWidth - 620 : 20,
    y: 70
  });
  // Track where it was before minimizing
  const [projectNotesPreMinPos, setProjectNotesPreMinPos] = useState({ x: 0, y: 0 });

  // Track explicit sizing for Project Notes to prevent auto-resize conflicts
  const [projectNotesSize, setProjectNotesSize] = useState({
    width: Math.min(600, window.innerWidth - 40),
    height: 400
  });


  const [showExport, setShowExport] = useState(false);
  const [showExportProgress, setShowExportProgress] = useState(false);
  const [showSampleBrowser, setShowSampleBrowser] = useState(false);
  /** The Sample Mangler over the project, and the empty slot it was opened from (if any). */
  const [showMangler, setShowMangler] = useState(false);
  const [manglerTarget, setManglerTarget] = useState<{ color: TapeColor; slotId: number } | null>(null);
  const [isLogModalOpen, setIsLogModalOpen] = useState(false);

  const [sampleBrowserPos, setSampleBrowserPos] = useState({
    x: Math.max(20, (window.innerWidth - 1000) / 2),
    y: 50
  });
  const [sampleBrowserSize, setSampleBrowserSize] = useState({
    width: Math.min(1000, window.innerWidth - 40),
    height: Math.min(window.innerHeight * 0.85, 800)
  });
  const [showBrowserChoiceModal, setShowBrowserChoiceModal] = useState(false);
  const [recordFrom, setRecordFrom] = useState<RecordFrom | null>(null);
  /** The Record window's "Keep … in the Project Pool", for the file a recording replaces. */
  const [keepReplacedFile, setKeepReplacedFile] = useState(true);
  /**
   * Slots the open Record window has filled, as "Blue:4". Its hits are saved one
   * after another in one click, faster than `state` renders, so the next empty
   * slot is looked up past these too.
   */
  const recordClaimed = useRef(new Set<string>());

  const [showDuplicateModal, setShowDuplicateModal] = useState(false);
  const [showNews, setShowNews] = useState(false);

  // Export Logic State
  const [exportLogs, setExportLogs] = useState<string[]>([]);
  const [isExportComplete, setIsExportComplete] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  const [exportProgress, setExportProgress] = useState<number | null>(null);

  // General UI
  const [toasts, setToasts] = useState<ToastData[]>([]);
  /** `replaces`: a message with the same key makes way for this one. */
  const showToast = useCallback((msg: string, type: ToastType = 'success', replaces = '') => {
    setToasts(prev => [
      ...prev.filter(t => !replaces || !t.id.startsWith(`${replaces}:`)),
      { id: `${replaces}:${Date.now()}${Math.random()}`, msg, type },
    ]);
    // Map ToastType to LogLevel
    const level = type === 'error' ? 'error' : (type === 'warning' ? 'warn' : 'info');
    logger[level](msg);
  }, []);
  const removeToast = useCallback((id: string) => {
    setToasts(prev => prev.filter(t => t.id !== id));
  }, []);
  const [isProcessing, setIsProcessing] = useState(false);
  const [progressMsg, setProgressMsg] = useState('');

  // Confirm Action Helper
  const [confirmAction, setConfirmAction] = useState<{
    title: string;
    message: React.ReactNode;
    onConfirm: () => void;
    // The third way out, sitting apart from confirm/cancel: used where "no" and
    // "not like that" are different answers — see checkUnsavedChanges.
    onDiscard?: () => void;
    discardLabel?: string;
    isDestructive?: boolean;
    confirmLabel?: string;
    showCancel?: boolean;
    wide?: boolean;
  } | null>(null);

  const [missingFilesWarning, setMissingFilesWarning] = useState<MissingAsset[] | null>(null);


  // Project Manager State
  const [showProjectManager, setShowProjectManager] = useState(false);
  const [showCleanupModal, setShowCleanupModal] = useState(false);
  const [orphanedAssets, setOrphanedAssets] = useState<{ name: string, size: number }[]>([]);

  // Presets Panel State
  const [showPresetsPanel, setShowPresetsPanel] = useState(false);
  const [presets, setPresets] = useState<PresetManifestEntry[]>([]);
  /** Set when the panel was opened from a pack in the sample browser — that card gets ringed. */
  const [focusPresetId, setFocusPresetId] = useState<string | null>(null);
  const [showLibrarySyncModal, setShowLibrarySyncModal] = useState(false);
  const [isWelcomeActive, setIsWelcomeActive] = useState(true); // NEW: Track welcome screen visibility
  const [foundProjects, setFoundProjects] = useState<import('./types').ProjectSummary[]>([]);
  const [skBackups, setSkBackups] = useState<{ timestamp: string; sizeBytes: number }[]>([]);
  const SK_BACKUP_LIMIT = 5;

  const [allViewNoteStates, setAllViewNoteStates] = useState<Record<TapeColor, 'collapsed' | 'preview' | 'expanded'>>({
    Blue: 'collapsed', Green: 'collapsed', Pink: 'collapsed', Red: 'collapsed', Turquoise: 'collapsed', Yellow: 'collapsed'
  });

  const [expandedProjectTapeNotes, setExpandedProjectTapeNotes] = useState<Record<TapeColor, boolean>>({
    Blue: false, Green: false, Pink: false, Red: false, Turquoise: false, Yellow: false
  });

  const toggleAllNotes = () => {
    const vals = Object.entries(allViewNoteStates)
      .filter(([color]) => {
        const tape = state.tapes[color as TapeColor];
        return !!tape.notes && tape.notes.trim() !== '';
      })
      .map(([_, s]) => s);

    let newState: 'collapsed' | 'preview' | 'expanded' = 'preview';

    if (vals.length > 0) {
      const anyCollapsed = vals.some(s => s === 'collapsed');
      const anyPreview = vals.some(s => s === 'preview');

      if (anyCollapsed) {
        newState = 'preview';
      } else if (anyPreview) {
        newState = 'expanded';
      } else {
        newState = 'collapsed';
      }
    } else {
      // If there are no tapes with notes, just toggle between expanded and collapsed
      // or probably just default to collapsed to hide everything empty.
      const currentlyAnyExpanded = Object.values(allViewNoteStates).some(s => s !== 'collapsed');
      newState = currentlyAnyExpanded ? 'collapsed' : 'expanded'; // actually probably better to just leave as collapsed
    }

    const newStates = { ...allViewNoteStates };
    TAPE_COLORS.forEach(c => {
      const tape = state.tapes[c];
      const hasNotes = !!tape.notes && tape.notes.trim() !== '';
      if (hasNotes) {
        newStates[c] = newState;
      } else {
        newStates[c] = 'collapsed';
      }
    });

    setAllViewNoteStates(newStates);
  };

  // Workflow / Settings State
  const [showConfigModal, setShowConfigModal] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [showWorkspaceBackup, setShowWorkspaceBackup] = useState(false);

  // Sync Logic State
  const [syncModalState, setSyncModalState] = useState<{
    isOpen: boolean;
    projectName: string;
    diff: import('./utils/importUtils').SyncDiff | null;
    defaultMode?: 'import' | 'push';
    defaultPreset?: import('./components/ExportPreviewModal').QuickPreset;
  } | null>(null);

  /** The sync modal's card can't be read (ejected); checked while the modal is open. */
  const [sdCardMissing, setSdCardMissing] = useState(false);

  /** Unless switched off (Settings ▸ System, or ?usb=0): the sync modal can also reach the card over Spotykach's rear USB. */
  const usbEnabled = useUsbTransferEnabled();
  /** Where the sync modal reaches the card. The last choice is remembered, not a lock. */
  const [cardSource, setCardSource] = useState<CardSource>(() =>
    usbEnabled && appStorage.getItem('spotykach_cardSource') === 'usb' ? 'usb' : 'reader');
  const usb = useUsbSession();
  // Turned off in Settings: back to the card reader, and let go of the device.
  useEffect(() => {
    if (usbEnabled) return;
    setCardSource(prev => prev === 'usb' ? 'reader' : prev);
    if (usbSession.state.backend) void usbSession.disconnect();
  }, [usbEnabled]);
  /** The running (or just finished) sync, for the transfer window. */
  const transfer = useTransferJob();
  /** The header's SD | USB toggle: picks the route, gets it ready and says what it reaches. */
  const [routeDialog, setRouteDialog] = useState<CardSource | null>(null);
  const [readerCheck, setReaderCheck] = useState<ReaderCheck>({ status: 'checking' });
  const [usbSlots, setUsbSlots] = useState<number | null>(null);
  /** Nothing in the open project: no files, no slots. */
  const projectIsEmpty = Object.keys(state.files).length === 0
    && TAPE_COLORS.every(c => state.tapes[c].slots.every(slot => !slot.fileId));

  const [activeSKProject, setActiveSKProject] = useState<string | null>(null);
  const [deviceDiff, setDeviceDiff] = useState<import('./utils/importUtils').DeviceDiff | null>(null);

  const [projectNameModal, setProjectNameModal] = useState<{
    isOpen: boolean;
    title: string;
    confirmLabel: string;
    initialValue: string;
    onConfirm: (name: string) => void;
    message?: React.ReactNode;
    validate?: (name: string) => string | null;
  } | null>(null);

  // ── SK Backup helpers ─────────────────────────────────────────────────────
  const scanSKBackups = async (projectName: string, handle: FileSystemDirectoryHandle) => {
    try {
      const projectDir = await handle.getDirectoryHandle('Projects', { create: false })
        .then(d => d.getDirectoryHandle(projectName, { create: false }));
      let backupsDir: FileSystemDirectoryHandle | null = null;
      try { backupsDir = await projectDir.getDirectoryHandle('_sk_backups', { create: false }); } catch { /* not yet created */ }
      if (!backupsDir) { setSkBackups([]); return; }
      const entries: { timestamp: string; sizeBytes: number }[] = [];
      for await (const [name, entry] of (backupsDir as any).entries()) {
        if (entry.kind === 'directory') {
          let size = 0;
          try {
            for await (const [, fh] of (entry as any).entries()) {
              if ((fh as any).kind === 'file') {
                const f = await (fh as FileSystemFileHandle).getFile();
                size += f.size;
              }
            }
          } catch { /* ignore */ }
          entries.push({ timestamp: name, sizeBytes: size });
        }
      }
      setSkBackups(entries);
    } catch { setSkBackups([]); }
  };

  const createSKBackup = async (projectName: string, workDir: FileSystemDirectoryHandle, sdHandle: FileSystemDirectoryHandle) => {
    try {
      const projectDir = await workDir.getDirectoryHandle('Projects', { create: true })
        .then(d => d.getDirectoryHandle(projectName, { create: true }));
      const backupsDir = await projectDir.getDirectoryHandle('_sk_backups', { create: true });

      const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
      const targetDir = await backupsDir.getDirectoryHandle(timestamp, { create: true });

      // Copy SK folder root files from the SD card into target
      const copyDir = async (src: FileSystemDirectoryHandle, dst: FileSystemDirectoryHandle) => {
        for await (const [name, entry] of (src as any).entries()) {
          if ((entry as any).kind === 'file') {
            const file = await (entry as FileSystemFileHandle).getFile();
            const buf = await file.arrayBuffer();
            const writer = await (await dst.getFileHandle(name, { create: true })).createWritable();
            await writer.write(buf);
            await writer.close();
          } else {
            const subDst = await dst.getDirectoryHandle(name, { create: true });
            await copyDir(entry as FileSystemDirectoryHandle, subDst);
          }
        }
      };

      let skFolder: FileSystemDirectoryHandle | null = null;
      try { skFolder = await sdHandle.getDirectoryHandle('SK', { create: false }); } catch { /* maybe a flat structure */ }
      if (skFolder) await copyDir(skFolder, targetDir);

      // Prune old backups beyond the limit
      const allEntries: string[] = [];
      for await (const [name] of (backupsDir as any).entries()) allEntries.push(name);
      const sorted = allEntries.sort();
      if (sorted.length > SK_BACKUP_LIMIT) {
        for (const old of sorted.slice(0, sorted.length - SK_BACKUP_LIMIT)) {
          try { await backupsDir.removeEntry(old, { recursive: true }); } catch { /* ignore */ }
        }
      }
    } catch (e) {
      console.warn('SK backup failed (non-fatal):', e);
    }
  };

  const handleDeleteSKBackup = async (timestamp: string) => {
    if (!workHandle || !currentProjectName) return;
    try {
      const backupsDir = await workHandle
        .getDirectoryHandle('Projects', { create: false })
        .then(d => d.getDirectoryHandle(currentProjectName, { create: false }))
        .then(d => d.getDirectoryHandle('_sk_backups', { create: false }));
      await backupsDir.removeEntry(timestamp, { recursive: true });
      setSkBackups(prev => prev.filter(b => b.timestamp !== timestamp));
      showToast('SK backup deleted', 'success');
    } catch (e: any) {
      showToast('Failed to delete backup: ' + e.message, 'error');
    }
  };

  /** The project folders in a work folder, by lowercased name, as Windows and macOS compare them. */
  const projectFolderNames = async (handle: FileSystemDirectoryHandle): Promise<Map<string, string>> => {
    const names = new Map<string, string>();
    try {
      for await (const [name, entry] of (await handle.getDirectoryHandle('Projects')).entries()) {
        if (entry.kind === 'directory') names.set(name.toLowerCase(), name);
      }
    } catch { /* no projects yet */ }
    return names;
  };

  /** `base` when it's free, else the first free `base_1`, `base_2`… */
  const freeProjectName = (base: string, taken: Map<string, string>) => {
    let name = base;
    for (let n = 1; taken.has(name.toLowerCase()); n++) name = `${base}_${n}`;
    return name;
  };

  /** For the name prompts: a usable folder name that no project has yet. */
  const newProjectNameError = (taken: Map<string, string>) => (raw: string): string | null => {
    const clean = sanitizeFilename(raw);
    if (!clean) return 'Use letters, digits, hyphens or underscores.';
    return taken.has(clean.toLowerCase()) ? `"${clean}" is taken. Pick another name.` : null;
  };

  // ── Zip Import / Export ───────────────────────────────────────────────────
  const handleImportZip = async () => {
    // The import is saved as a project, which needs a work folder.
    if (!workHandle) {
      showBrowserOnlyNote('import');
      return;
    }

    // The unsaved-changes question comes after the ZIP is picked and checked, not
    // before: the file picker needs the click that opened it, and an awaited save
    // in between can use that up. Nothing is written until the answer is in.
    try {
      // @ts-ignore – showOpenFilePicker is not in all TS libs yet
      const [handle] = await window.showOpenFilePicker({
        types: [{ description: 'Zip Archive', accept: { 'application/zip': ['.zip'] } }],
        multiple: false,
      });
      const file = await handle.getFile();
      const JSZip = (await import('jszip')).default;
      const zip = await JSZip.loadAsync(file);

      /*
       * Know what this is before writing a single byte.
       *
       * This used to unpack any ZIP straight into `Projects/<name>/` and only then
       * try to load it — so the wrong archive left a folder of somebody else's files
       * on disk and a "Failed to load project" with nothing to act on. The commonest
       * wrong archive is a submission built by the Submit tool, which is a genuinely
       * reasonable mistake: it holds a descriptor and audio, it just isn't a project.
       */
      if (zip.file('submission.json')) {
        setConfirmAction({
          title: 'That is a submission, not a project',
          message: (
            <>
              <p className="mb-3">
                This archive was built by the <strong className="text-white">Submit</strong> tool. It holds a
                sample pack and its details for a maintainer to publish — not a project this app can open.
                Nothing has been written to your work folder.
              </p>
              <p className="mb-3">
                To carry on working on the submission, open the Submit tool and drop this same ZIP onto its
                audio step. Everything comes back: the files, the details, the licence and the preset.
              </p>
              <p className="text-gray-400 text-sm">
                To share a <em>project</em> with someone instead, use Project ▸ Export ▸ Project file. That
                zip holds the project, and Project ▸ Import project file opens it.
              </p>
            </>
          ),
          confirmLabel: 'Open the Submit tool',
          onConfirm: () => {
            setConfirmAction(null);
            window.location.hash = '#/submit';
          },
        });
        return;
      }

      // Any export this app has made: the project file, an older Project Manager zip
      // or Full Backup Bundle, an SD card folder holding the project.
      const { findProjectInZip, folderReader, loadProject, readManifest } = await import('./utils/projectFile');
      const found = await findProjectInZip(zip, file.name);
      if (!found) {
        showToast('That zip holds no WAV Builder project, so there is nothing here to import.', 'error');
        return;
      }
      const zipName = sanitizeFilename(found.name) || 'Imported-project';

      const projectsDir = await workHandle.getDirectoryHandle('Projects', { create: true });
      const folderNames = await projectFolderNames(workHandle);
      const isTaken = (name: string) => folderNames.has(name.toLowerCase());

      // Read into memory and saved like any project, so the folder is in the normal
      // layout whatever the zip held. Library samples left out of it download here.
      // `replacing` is deleted only once the import is read in full, so a bad zip or
      // a failed download leaves it as it was.
      const saveAndOpen = async (projectName: string, replacing?: string) => {
        setIsProcessing(true);
        setProgressMsg(`Importing "${projectName}"...`);
        try {
          const imported = await loadProject(found.manifest, found.read, { onProgress: (msg) => setProgressMsg(msg) });

          let target = projectName;
          let notice = '';
          if (replacing) {
            setProgressMsg(`Replacing "${replacing}"...`);
            try {
              await projectsDir.removeEntry(replacing, { recursive: true });
            } catch (e) {
              // Part of it may be gone already. A new folder keeps the import apart from the rest.
              target = freeProjectName(projectName, folderNames);
              notice = `Couldn't delete all of "${replacing}" (${e instanceof Error ? e.message : String(e)}). A file in it may be open in another app. The import went in as "${target}".`;
            }
          }

          const { saveProjectToDirectory } = await import('./utils/exportUtils');
          await saveProjectToDirectory(imported, workHandle, (msg) => setProgressMsg(msg || ''), target);

          await scanProjects(workHandle, sdHandle);
          if (!notice) showToast(replacing ? `"${replacing}" replaced by the import` : `"${target}" imported`, 'success');

          // Opening it replaces the open project, which is why the import asked first.
          await handleLoadProject(target);
          if (notice) showToast(notice, 'error');
        } catch (e) {
          showToast('Import failed: ' + (e instanceof Error ? e.message : String(e)), 'error');
        } finally {
          setIsProcessing(false);
          setProgressMsg('');
        }
      };

      const importAs = (projectName: string) => checkUnsavedChanges(() => saveAndOpen(projectName), {
        offerSave: true,
        consequence: `The imported "${projectName}" replaces "${currentProjectName || 'the open project'}" in the studio.`,
        proceedLabel: 'Import without saving',
      });

      // A new folder, so the two projects' files never mix.
      const askNewName = (why: React.ReactNode) => setProjectNameModal({
        isOpen: true,
        title: 'Import as a new project',
        message: why,
        confirmLabel: 'Import',
        initialValue: freeProjectName(zipName, folderNames),
        validate: newProjectNameError(folderNames),
        onConfirm: (name) => importAs(sanitizeFilename(name)),
      });

      if (!isTaken(zipName)) {
        importAs(zipName);
        return;
      }

      // The name is taken: compare first. The same project needs no import, and a
      // changed one can replace the one in the work folder.
      const existingName = folderNames.get(zipName.toLowerCase())!;
      const existingDir = await projectsDir.getDirectoryHandle(existingName);
      const isOpen = existingName.toLowerCase() === currentProjectName?.toLowerCase();
      const { compareProjects, describeDifference, isIdentical } = await import('./utils/projectCompare');
      setIsProcessing(true);
      setProgressMsg(`Comparing with "${existingName}"...`);
      let difference: Awaited<ReturnType<typeof compareProjects>> | null = null;
      try {
        const read = folderReader(existingDir);
        const manifest = await readManifest(read);
        if (manifest) difference = await compareProjects({ manifest, read }, found, (msg) => setProgressMsg(msg));
      } catch (e) {
        console.warn(`[Import] Couldn't compare with "${existingName}"`, e);
      } finally {
        setIsProcessing(false);
        setProgressMsg('');
      }

      if (!difference) {
        askNewName(
          <p>"{existingName}" is already in your work folder, and couldn't be read to compare. The import goes into a new project.</p>,
        );
        return;
      }

      if (isIdentical(difference)) {
        const asLastSaved = isOpen && (hasUnsavedChanges || isEditorDirty) ? ', as last saved' : '';
        setConfirmAction({
          title: 'Already in your work folder',
          message: (
            <p>
              "{existingName}" in your work folder is this same project: the same files in every slot, and the
              same pool, notes and device settings.{isOpen ? ` It's the project open in the studio${asLastSaved}.` : ''}
            </p>
          ),
          confirmLabel: isOpen ? 'OK' : `Open "${existingName}"`,
          showCancel: !isOpen,
          wide: true,
          onConfirm: () => {
            setConfirmAction(null);
            if (isOpen) return;
            checkUnsavedChanges(() => handleLoadProject(existingName), {
              offerSave: true,
              consequence: `"${existingName}" replaces "${currentProjectName || 'the open project'}" in the studio.`,
              proceedLabel: 'Open without saving',
            });
          },
        });
        return;
      }

      const summary = describeDifference(difference);

      // Decision 2 of the import/export plan: Replace overwrites, after this says what goes.
      const confirmReplace = async () => {
        let snapshots = 0;
        try {
          for await (const [, entry] of (await existingDir.getDirectoryHandle('_sk_backups')).entries()) {
            if (entry.kind === 'directory') snapshots++;
          }
        } catch { /* none */ }
        const losesUnsaved = isOpen && (hasUnsavedChanges || isEditorDirty);
        setConfirmAction({
          title: `Replace "${existingName}"?`,
          isDestructive: true,
          wide: true,
          message: (
            <>
              <p>
                "{existingName}" is deleted from your work folder with its version history
                {snapshots ? ` and ${snapshots} card snapshot${snapshots === 1 ? '' : 's'}` : ''}, and the imported
                project takes its place.{losesUnsaved ? ' The unsaved changes in the studio go too.' : ''}
              </p>
              <p>{summary}</p>
              <p className="text-sm text-gray-400">This can't be undone.</p>
            </>
          ),
          confirmLabel: 'Replace',
          onConfirm: () => {
            setConfirmAction(null);
            const run = () => saveAndOpen(zipName, existingName);
            // The open project's own unsaved changes were named above.
            if (isOpen) {
              void run();
              return;
            }
            checkUnsavedChanges(run, {
              offerSave: true,
              consequence: `The imported "${zipName}" replaces "${currentProjectName || 'the open project'}" in the studio.`,
              proceedLabel: 'Replace without saving',
            });
          },
        });
      };

      setConfirmAction({
        title: `"${existingName}" is already in your work folder`,
        message: (
          <>
            <p>The project in the file is different. {summary}</p>
            <p className="text-sm text-gray-400">
              Import it as a new project to keep both, or replace the one in your work folder with it.
            </p>
          </>
        ),
        // Keeping both is the safe answer, so it's the main button. Replace sits apart, in red.
        confirmLabel: 'Import as a new project',
        wide: true,
        onConfirm: () => {
          setConfirmAction(null);
          askNewName(<p>The import goes into a new project, beside "{existingName}".</p>);
        },
        // The title names the project already.
        discardLabel: 'Replace…',
        onDiscard: () => { void confirmReplace(); },
      });
    } catch (e: any) {
      if (e.name !== 'AbortError') showToast('Import failed: ' + e.message, 'error');
    }
  };

  /**
   * The project file (projectFile.ts): the project folder zipped, each file's
   * original and current version. Without a name it is the open project, from
   * memory, so Browser Cache Mode can export too. Another project is read from its
   * folder. Unedited sample-library files go as references unless `libraryAudio`.
   */
  const handleExportZip = async (projectName?: string, options: { libraryAudio?: boolean } = {}) => {
    const isOpenProject = !projectName || projectName === currentProjectName;
    const name = projectName || currentProjectName || 'Untitled-project';
    if (!isOpenProject && !workHandle) {
      showToast('Connect a Work Folder first.', 'error');
      return;
    }
    setIsProcessing(true);
    setProgressMsg(`Zipping "${name}"...`);
    try {
      let projectState: AppState;

      if (isOpenProject) {
        // The open project from memory, unsaved changes included.
        projectState = state;
      } else {
        const { loadProjectFromDirectory } = await import('./utils/exportUtils');
        projectState = await loadProjectFromDirectory(name, workHandle!);
      }

      const { buildProjectFile } = await import('./utils/projectFile');
      const blob = await buildProjectFile(projectState, name, { libraryAudio: options.libraryAudio ?? false }, (msg, percent) =>
        setProgressMsg(percent === undefined ? msg : `${msg} ${Math.round(percent)}%`));
      const { downloadBlob, downloadFileName } = await import('./utils/exportUtils');
      downloadBlob(blob, downloadFileName(name));
      showToast(`"${name}" exported as a project file`, 'success');
    } catch (e: any) {
      showToast('Export failed: ' + e.message, 'error');
    } finally {
      setIsProcessing(false);
      setProgressMsg('');
    }
  };

  // Computed Mode for UI/Logic compatibility
  // const workflowMode: 'LOCAL' | 'BROWSER' = workHandle ? 'LOCAL' : 'BROWSER';

  // Bulk Conflict State
  const [bulkConflictState, setBulkConflictState] = useState<{
    targetSlotId: number;
    fileIds: string[];
    conflicts: number;
    targetColor?: TapeColor;
    sourceSlotKeys?: string[];
  } | null>(null);

  const [userLibrary, setUserLibrary] = useState<import('./types').UserLibrary>({
    files: {},
    metadata: { artist: '', license: '' }
  });
  const [showLibraryManager, setShowLibraryManager] = useState(false);
  const [libraryManagerInitialTab, setLibraryManagerInitialTab] = useState<'upload' | 'project' | 'manage' | 'settings'>('upload');
  const [libraryManagerHighlightFileId, setLibraryManagerHighlightFileId] = useState<string | null>(null);
  const [missingLibraryFiles, setMissingLibraryFiles] = useState<string[]>([]);
  /**
   * Paths under `User_Library/` of the library at the last folder save.
   * The next save deletes only those the library no longer has: a diff of two
   * index states, so a file on disk the index hasn't picked up yet is never
   * touched. Null until the first save, which deletes nothing.
   */
  const libraryOnDisk = useRef<Set<string> | null>(null);

  // Keep missing library files in sync if entries are removed from the index
  useEffect(() => {
    setMissingLibraryFiles(prev => prev.filter(id => !!userLibrary.files[id]));
  }, [userLibrary.files]);

  // Visual Filters State
  const [visualFilters, setVisualFilters] = useState<import('./types').VisualFilters>(() => {
    try {
      const saved = appStorage.getItem('spotykach_visual_filters');
      if (saved) return JSON.parse(saved);
    } catch (e) {
      console.warn('Failed to load visual filters', e);
    }
    return {
      invert: 0,
      grayscale: 0,
      contrast: 1,
      brightness: 1,
      textureOpacity: 0.05,
      fontSize: 1,
      cornerRadius: 1,
      textureImage: 'highrestexture_tapenoisevhs_whitetrans.png',
      textureSize: 'cover',
      texturePosition: 'center'
    };
  });

  // Sync Visual Filters to CSS Variables
  useEffect(() => {
    appStorage.setItem('spotykach_visual_filters', JSON.stringify(visualFilters));
    const root = document.documentElement;
    /*
     * One `filter` value, and `none` when there is nothing to filter.
     *
     * An identity filter is still a filter as far as the containing block goes: it
     * makes #root the anchor for every `position: fixed` descendant in the app, which
     * on a page taller than the viewport means modals centre themselves in the whole
     * document. Nobody was asking for a filter by default, so nobody should pay for
     * one — the four channels are composed here and collapse to `none` at rest.
     * See the `#root` rule in index.css.
     */
    const { invert, grayscale, contrast, brightness } = visualFilters;
    const isFiltered = invert !== 0 || grayscale !== 0 || contrast !== 1 || brightness !== 1;
    root.style.setProperty(
      '--master-filter',
      isFiltered
        ? `invert(${invert}) grayscale(${grayscale}) contrast(${contrast}) brightness(${brightness})`
        : 'none',
    );
    root.style.setProperty('--master-texture-opacity', String(visualFilters.textureOpacity));
    root.style.setProperty('--master-font-size', `${visualFilters.fontSize * 16}px`);
    root.style.setProperty('--master-radius-scale', String(visualFilters.cornerRadius ?? 1));
    const imgDir = visualFilters.textureImage.endsWith('.mp4') || visualFilters.textureImage.endsWith('.gif') ? '/vid/' : '/img/';
    root.style.setProperty('--master-texture-image', `url('${resolveAssetPath(`${imgDir}${visualFilters.textureImage}`)}')`);
    root.style.setProperty('--master-texture-size', visualFilters.textureSize || 'cover');
    root.style.setProperty('--master-texture-position', visualFilters.texturePosition || 'center');
  }, [visualFilters]);

  // The Look settings are Studio's. Leaving Studio hands the other screens back their
  // defaults from index.css; left in place, the hub's grain took Studio's texture size.
  useEffect(() => () => {
    const root = document.documentElement;
    ['--master-filter', '--master-texture-opacity', '--master-font-size', '--master-radius-scale', '--master-texture-image',
      '--master-texture-size', '--master-texture-position'].forEach(name => root.style.removeProperty(name));
  }, []);

  const handleSaveVisualSettings = async () => {
    if (!projectRootHandleRef.current) {
      showToast("No active project folder found", "error");
      return;
    }

    try {
      const fileHandle = await projectRootHandleRef.current.getFileHandle('visual_settings.json', { create: true });
      const writable = await (fileHandle as any).createWritable();
      await writable.write(JSON.stringify(visualFilters, null, 2));
      await writable.close();
      showToast("Visual settings saved to workspace", "success");
    } catch (e) {
      console.error("Failed to save visual settings", e);
      showToast("Save failed - folder access might be restricted", "error");
    }
  };

  // Advanced Selection
  const [selectedSlots, setSelectedSlots] = useState<Set<string>>(new Set());
  const [lastSelectedSlot, setLastSelectedSlot] = useState<string | null>(null);
  const [anchorSlot, setAnchorSlot] = useState<string | null>(null);

  // Refs
  const singleFileInputRef = useRef<HTMLInputElement>(null);
  const [targetSlotForUpload, setTargetSlotForUpload] = useState<number | null>(null);
  const isSlotSampleImportInFlightRef = useRef(false);


  // Escape closes the topmost studio panel. This is one layer of the shell's escape
  // stack (see shell/escapeStack.ts) — returning false lets anything below it try.
  // Don't grow this chain: new surfaces register their own layer instead.
  useEscapeLayer(true, () => {
    // Priority order for closing (inner/layered modals first)
    if (confirmAction) {
      setConfirmAction(null);
      return true;
    }
    if (projectNameModal) {
      setProjectNameModal(null);
      return true;
    }
    if (syncModalState) {
      setSyncModalState(null);
      return true;
    }
    if (bulkConflictState) {
      setBulkConflictState(null);
      return true;
    }
    if (missingFilesWarning) {
      setMissingFilesWarning(null);
      return true;
    }

    // Major panels
    if (showSampleBrowser) {
      setShowSampleBrowser(false);
      setTargetSlotForUpload(null);
      return true;
    }
    if (showLibraryManager) {
      setShowLibraryManager(false);
      return true;
    }
    if (showProjectNotes) {
      setShowProjectNotes(false);
      setIsProjectNotesMinimized(false);
      return true;
    }
    if (showNews) {
      setShowNews(false);
      return true;
    }
    if (showAboutHelp) {
      setShowAboutHelp(false);
      return true;
    }
    if (showExport) {
      setShowExport(false);
      return true;
    }
    if (isLogModalOpen) {
      setIsLogModalOpen(false);
      return true;
    }
    if (showPresetsPanel) {
      setShowPresetsPanel(false);
      return true;
    }
    if (showConfigModal) {
      setShowConfigModal(false);
      return true;
    }
    if (showCleanupModal) {
      setShowCleanupModal(false);
      return true;
    }
    if (showSettings) {
      setShowSettings(false);
      return true;
    }
    if (showProjectManager) {
      setShowProjectManager(false);
      return true;
    }
    if (showLibrarySyncModal) {
      setShowLibrarySyncModal(false);
      return true;
    }
    return false;
  });

  const handleReset = () => {
    setConfirmAction({
      title: "Reset Application?",
      message: (
        <div className="space-y-2">
          <p>This will <strong>delete all projects, files, and settings</strong>.</p>
          <p className="text-sm text-gray-400">The application will reload with a clean state.</p>
        </div>
      ),
      confirmLabel: "Reset Everything",
      isDestructive: true,
      onConfirm: async () => {
        try {
          const { clearState } = await import('./utils/persistence');
          await clearState();
          appStorage.removeItem('spotykach_state');
          setState(getInitialState());
          showToast("Application Reset", "success");
          window.location.reload();
        } catch (e) {
          console.error(e);
          showToast("Reset Failed", "error");
        }
      }
    });
  };

  /**
   * The guard in front of anything that replaces the open project.
   *
   * `offerSave` adds the way out a plain "continue anyway" can't give: save to the
   * project folder first, then carry on. It is opt-in because it only makes sense
   * where the action itself doesn't already deal with the save — and it is only
   * actually offered when there is somewhere to save to (a work folder and a
   * project name), since without those `executeSaveProject` starts prompting for
   * one, which is not what "save first" should mean here.
   */
  /** Nothing worth keeping: no files and no notes. */
  const nothingToKeep = () =>
    Object.keys(state.files).length === 0 &&
    !state.projectNotes?.trim() &&
    !TAPE_COLORS.some(color => state.tapes[color]?.notes?.trim());

  const checkUnsavedChanges = (
    action: () => void,
    options?: {
      offerSave?: boolean;
      /** What is about to happen, as one sentence. Shown above the unsaved-changes line. */
      consequence?: string;
      /** Label for going ahead without saving. */
      proceedLabel?: string;
    }
  ) => {
    // Only warn if something changed AND the project isn't empty (we don't care about saving empty projects)
    if (!((hasUnsavedChanges || isEditorDirty) && !nothingToKeep())) {
      action();
      return;
    }

    // Not softened for auto-save. Its recovery copy doesn't bring the work back:
    // returning to Studio, or a reload, reads the project from the folder over it,
    // and the other actions here replace the project outright.
    const changesLine = 'Changes since the last save will be lost.';
    const canSave = !!(workHandle && currentProjectName);
    const offerSave = !!options?.offerSave && canSave;
    const proceedLabel = options?.proceedLabel || 'Continue anyway';

    const message = (
      <>
        {options?.consequence && <p>{options.consequence}</p>}
        <p>{changesLine}</p>
      </>
    );

    if (!offerSave) {
      setConfirmAction({
        title: 'Unsaved changes',
        message,
        isDestructive: true,
        confirmLabel: proceedLabel,
        onConfirm: () => { setConfirmAction(null); action(); },
      });
      return;
    }

    setConfirmAction({
      title: 'Unsaved changes',
      message,
      // Saving first is the safe answer, so it takes the primary button and the
      // discard sits off to the side in red.
      confirmLabel: `Save "${currentProjectName}" first`,
      discardLabel: proceedLabel,
      onDiscard: () => { setConfirmAction(null); action(); },
      onConfirm: async () => {
        setConfirmAction(null);
        const saved = await handleSaveProject();
        // A save can stop short — missing assets put the resolver up instead, and a
        // write can fail. Going ahead then would throw away exactly what the user
        // just asked to keep, so the action waits for another try.
        if (saved) action();
        else showToast('Nothing was replaced — the save didn\'t finish.', 'warning');
      },
    });
  };

  // ==========================================
  // PROJECT MANAGEMENT HANDLERS
  // ==========================================

  const handleScanProjects = async () => {
    await scanProjects(workHandle, sdHandle);
    setShowProjectManager(true);
  };

  const handleLoadProject = async (projectName: string, overrideWorkHandle?: FileSystemDirectoryHandle | null) => {
    const activeWorkHandle = overrideWorkHandle || workHandle;
    if (!activeWorkHandle) return;

    setIsProcessing(true);
    setProgressMsg(`Loading ${projectName}...`);

    try {
      const { loadProjectFromDirectory } = await import('./utils/exportUtils');
      const loadedState = await loadProjectFromDirectory(projectName, activeWorkHandle, (msg) => {
        setProgressMsg(msg || "Loading...");
      });
      const missingAssets = loadedState.loadIssues?.missingAssets || [];

      // Update Ref to point to this new project folder
      const projectsDir = await activeWorkHandle.getDirectoryHandle('Projects');
      projectRootHandleRef.current = await projectsDir.getDirectoryHandle(projectName);

      // Merge with current running state specifics if needed? 
      // No, replace state.
      setState(loadedState);
      setCurrentProjectName(projectName);
      setShowProjectManager(false);
      setViewMode('all'); // A different project opens on the overview, not on whichever tape the last one left behind.

      // --- NEW: Load Visual Settings from Workspace ---
      try {
        const projectsDir = await activeWorkHandle.getDirectoryHandle('Projects', { create: false });
        const pDir = await projectsDir.getDirectoryHandle(projectName, { create: false });
        try {
          const vHandle = await pDir.getFileHandle('visual_settings.json', { create: false });
          const vFile = await vHandle.getFile();
          const vText = await vFile.text();
          const vJson = JSON.parse(vText);
          setVisualFilters(vJson);
          console.log("[ProjectLoad] Applied visual settings from workspace");
        } catch (e) {
          // No visual settings file, ignore
        }
      } catch (e) {
        console.warn("[ProjectLoad] Failed to check for visual_settings.json", e);
      }
      if (missingAssets.length > 0) {
        const missingRefsUnique = Array.from(new Set(missingAssets.map(m => m.blobRef)));

        const resolveBackupProjectDir = async (): Promise<FileSystemDirectoryHandle | null> => {
          if (!sdHandle) return null;
          try {
            const wbHandle = await sdHandle.getDirectoryHandle('WAV_Builder', { create: false });
            const projects = await wbHandle.getDirectoryHandle('Projects', { create: false });
            return await projects.getDirectoryHandle(projectName, { create: false });
          } catch {
            try {
              const projects = await sdHandle.getDirectoryHandle('Projects', { create: false });
              return await projects.getDirectoryHandle(projectName, { create: false });
            } catch {
              return null;
            }
          }
        };

        const recoverableRefs = new Set<string>();
        if (sdHandle) {
          try {
            const backupProjectDir = await resolveBackupProjectDir();
            if (backupProjectDir) {
              const backupAssets = await backupProjectDir.getDirectoryHandle('Assets', { create: false });
              for (const blobRef of missingRefsUnique) {
                const parts = blobRef.split('/');
                const fileName = parts[parts.length - 1];
                try {
                  await backupAssets.getFileHandle(fileName, { create: false });
                  recoverableRefs.add(blobRef);
                } catch {
                  // Not recoverable from backup.
                }
              }
            }
          } catch (err) {
            console.warn("Backup cross-reference failed", err);
          }
        }

        const projectMissingAssets: MissingAsset[] = missingAssets.map((asset) => {
          const file = loadedState.files[asset.fileId];
          const slotRefs: string[] = [];

          (Object.entries(loadedState.tapes) as [keyof typeof loadedState.tapes, typeof loadedState.tapes[keyof typeof loadedState.tapes]][]).forEach(([color, tape]) => {
            tape.slots.forEach(slot => {
              if (slot.fileId === asset.fileId) {
                slotRefs.push(`${String(color).charAt(0).toUpperCase()}${slot.id}`);
              }
            });
          });

          return {
            ...asset,
            slots: slotRefs,
            versionCount: file?.versions.length || 1,
            sdRecoverable: recoverableRefs.has(asset.blobRef)
          };
        });

        const sdMatchCount = recoverableRefs.size;
        showToast(`Project "${projectName}" loaded with ${missingAssets.length} missing asset(s).${sdMatchCount > 0 ? ` ${sdMatchCount} match(es) found on SD.` : ''}`, 'info');
        setMissingFilesWarning(projectMissingAssets);
      } else {
        showToast(`Project "${projectName}" Loaded`, 'success');
      }
    } catch (e) {
      console.error(e);
      showToast("Failed to load project", "error");
    } finally {
      setIsProcessing(false);
      setProgressMsg('');
    }
  };




  /** The new project's state and name, or null when it wasn't created. */
  const handleCreateEmptyProject = async (rawProjectName: string, overrideWorkHandle?: FileSystemDirectoryHandle | null): Promise<{ state: AppState; projectName: string } | null> => {
    const activeWorkHandle = overrideWorkHandle || workHandle;
    if (!activeWorkHandle) {
      showToast("Please set a Work Folder first.", "error");
      return null;
    }

    if (!rawProjectName) return null;
    const projectName = sanitizeFilename(rawProjectName);

    setIsProcessing(true);
    setProgressMsg(`Creating Empty Project ${projectName}...`);

    try {
      // 1. Get/Create 'Projects' folder
      const projectsDir = await activeWorkHandle.getDirectoryHandle('Projects', { create: true });

      // 2. Create specific Project folder
      const projectDir = await projectsDir.getDirectoryHandle(projectName, { create: true });

      // 3. Update Ref to point to this new project folder
      projectRootHandleRef.current = projectDir;

      // 4. Save blank state
      const emptyState = getInitialState();
      const { saveProjectToDirectory } = await import('./utils/exportUtils');
      // @ts-ignore
      await saveProjectToDirectory(emptyState, activeWorkHandle, (msg) => setProgressMsg(msg || ''), projectName);

      // 5. Load blank state into UI map
      setState(emptyState);
      setCurrentProjectName(projectName);
      setViewMode('all');
      showToast("Empty Project Created", "success");

      handleSmartScan(activeWorkHandle);
      return { state: emptyState, projectName };
    } catch (e: any) {
      console.error(e);
      showToast("Failed to create project: " + e.message, "error");
      return null;
    } finally {
      setIsProcessing(false);
    }
  };

  const handleSaveProjectAs = async (rawProjectName: string) => {
    // If we are in Browser Mode (no workHandle), we can't "Save As" to disk directly without picking a folder.
    // The UI should handle this by asking to Set Work Folder first.
    if (!workHandle) {
      showToast("Please set a Work Folder first.", "error");
      return;
    }

    if (!rawProjectName) return;
    const projectName = sanitizeFilename(rawProjectName);

    setIsProcessing(true);
    setProgressMsg(`Creating Project ${projectName}...`);

    try {
      // 1. Get/Create 'Projects' folder
      const projectsDir = await workHandle.getDirectoryHandle('Projects', { create: true });

      // 2. Create specific Project folder
      const projectDir = await projectsDir.getDirectoryHandle(projectName, { create: true });

      // 3. Update Ref to point to this new project folder
      projectRootHandleRef.current = projectDir;

      // 4. Save
      const { saveProjectToDirectory } = await import('./utils/exportUtils');
      await saveProjectToDirectory(state, workHandle, (msg) => setProgressMsg(msg || ''), projectName);

      // Match the live state to what went to disk — see executeSaveProject.
      setState(prev => collapseVersionHistoryOnSave(prev));

      setCurrentProjectName(projectName);
      markSaved();
      showToast("Project Created & Saved", 'success');

      // Refresh found projects list?
      // Maybe trigger a silent scan or just add to list?
      // For now, simple scan:
      handleSmartScan(workHandle);

    } catch (e: any) {
      console.error(e);
      showToast("Failed to create project: " + e.message, 'error');
    } finally {
      setIsProcessing(false);
    }
  };

  const handleImportBackupProject = async (projectName: string) => {
    if (!workHandle || !sdHandle) {
      showToast("Both Project Folder and SD Card must be connected.", 'error');
      return;
    }

    setIsProcessing(true);
    setProgressMsg(`Importing "${projectName}" from backup...`);

    try {
      // 1. Locate the project on the card. scanForProjects reads both the standard
      //    WAV_Builder/Projects/ layout and a bare Projects/ at the card root, so
      //    the import has to accept either or it throws on cards it just listed.
      const sourceProjectDir = await (async () => {
        try {
          const wavBuilderDir = await sdHandle.getDirectoryHandle('WAV_Builder', { create: false });
          const dir = await wavBuilderDir.getDirectoryHandle('Projects', { create: false });
          return await dir.getDirectoryHandle(projectName, { create: false });
        } catch {
          const dir = await sdHandle.getDirectoryHandle('Projects', { create: false });
          return await dir.getDirectoryHandle(projectName, { create: false });
        }
      })();

      // 2. Get/create the local projects directory handle
      const localProjectsDir = await workHandle.getDirectoryHandle('Projects', { create: true });
      const localProjectDir = await localProjectsDir.getDirectoryHandle(projectName, { create: true });

      // 3. Recursive directory copy helper
      const { safeWriteBlob } = await import('./utils/exportUtils');
      const copyDirRecursive = async (src: FileSystemDirectoryHandle, dst: FileSystemDirectoryHandle) => {
        // @ts-ignore
        for await (const [name, entry] of src.entries()) {
          if (entry.kind === 'file') {
            const file = await src.getFileHandle(name).then(h => h.getFile());
            await safeWriteBlob(dst, name, file);
          } else if (entry.kind === 'directory') {
            const srcSub = await src.getDirectoryHandle(name);
            const dstSub = await dst.getDirectoryHandle(name, { create: true });
            await copyDirRecursive(srcSub, dstSub);
          }
        }
      };

      // 4. Perform recursive copy
      await copyDirRecursive(sourceProjectDir, localProjectDir);

      showToast(`Project "${projectName}" imported successfully.`, 'success');

      // 5. Rescan projects to update state
      await scanProjects(workHandle, sdHandle);

    } catch (e: any) {
      console.error(e);
      showToast("Failed to import project: " + e.message, 'error');
    } finally {
      setIsProcessing(false);
      setProgressMsg('');
    }
  };

  const handleDeleteProject = async (projectName: string) => {
    setConfirmAction({
      title: "Delete Project",
      message: `Are you sure you want to delete "${projectName}"? This cannot be undone.`,
      confirmLabel: "Delete",
      isDestructive: true,
      showCancel: true,
      onConfirm: async () => {
        setConfirmAction(null);
        if (!workHandle) return;
        setIsProcessing(true);
        setProgressMsg(`Deleting ${projectName}...`);
        try {
          const { deleteProject } = await import('./utils/exportUtils');
          await deleteProject(workHandle, projectName);
          showToast("Project Deleted", 'success');

          // If current project was deleted, create new
          if (currentProjectName === projectName) {
            setCurrentProjectName(undefined);
            setState(getInitialState());
          }

          await scanProjects(workHandle, sdHandle);
        } catch (e: any) {
          console.error(e);
          showToast("Delete Failed: " + e.message, 'error');
        } finally {
          setIsProcessing(false);
          setProgressMsg('');
        }
      }
    });
  };

  const handleCleanupProject = async () => {
    if (workHandle && currentProjectName) {
      const { getOrphanedAssets } = await import('./utils/exportUtils');
      const orphans = await getOrphanedAssets(workHandle, currentProjectName, state.files);
      setOrphanedAssets(orphans);
    } else {
      setOrphanedAssets([]);
    }
    setShowCleanupModal(true);
  };

  const executeProjectCleanup = async (deleteFileIds: string[], deleteVersionIds: Record<string, string[]>) => {
    setShowCleanupModal(false);
    setIsProcessing(true);
    setProgressMsg("Cleaning up project...");

    try {
      const newFiles = { ...state.files };
      let removedFilesCount = 0;
      let removedVersionsCount = 0;

      // 1. Delete entirely selected files
      deleteFileIds.forEach(id => {
        if (newFiles[id]) {
          delete newFiles[id];
          removedFilesCount++;
        }
      });

      // 2. Delete specific versions for other files
      Object.entries(deleteVersionIds).forEach(([fileId, versionIds]) => {
        const file = newFiles[fileId];
        if (file) {
          const vSet = new Set(versionIds);
          const newVersions = file.versions.filter(v => !vSet.has(v.id));
          
          if (newVersions.length < file.versions.length) {
            removedVersionsCount += file.versions.length - newVersions.length;
            
            if (newVersions.length === 0) {
              delete newFiles[fileId];
              removedFilesCount++;
            } else {
              // Ensure currentVersionId still points to a valid version
              let nextCurrentId = file.currentVersionId;
              if (vSet.has(file.currentVersionId)) {
                nextCurrentId = newVersions[0].id;
              }
              newFiles[fileId] = { 
                ...file, 
                versions: newVersions,
                currentVersionId: nextCurrentId
              };
            }
          }
        }
      });

      setState(prev => ({ ...prev, files: newFiles }));
      clearUndo(); // the audio of deleted files leaves the disk next

      // Clean up orphaned disk assets if we're working locally
      if (workHandle && currentProjectName) {
        setProgressMsg("Cleaning up disk...");
        const { cleanOrphanedAssets, saveProjectToDirectory } = await import('./utils/exportUtils');
        await cleanOrphanedAssets(workHandle, currentProjectName, newFiles, (msg) => setProgressMsg(msg));

        // Auto-save the updated state to project.json so it matches the new disk state
        setProgressMsg("Saving Project...");
        await saveProjectToDirectory(
          { ...state, files: newFiles },
          workHandle,
          (msg) => setProgressMsg(msg || ''),
          currentProjectName
        );
        setState(prev => collapseVersionHistoryOnSave(prev));
        markSaved();
      }

      showToast(`Cleaned ${removedFilesCount} files and ${removedVersionsCount} history versions. Project saved.`, 'success');
    } catch (e: any) {
      console.error(e);
      showToast("Cleanup Failed: " + e.message, 'error');
    } finally {
      setIsProcessing(false);
      setProgressMsg('');
    }
  };

  // Renames the project in the workspace, and only there. The "also rename it on the
  // backup drive?" prompt went with the mirror in Phase 7 — a copy sitting on a card
  // is a copy, not a linked second location the app is responsible for keeping in step.
  const handleRenameProject = async (oldName: string, rawNewName: string) => {
    if (!workHandle) return;
    const newName = sanitizeFilename(rawNewName);
    try {
      setIsProcessing(true);
      setProgressMsg("Renaming Project...");
      const { renameProject } = await import('./utils/exportUtils');
      // @ts-ignore
      await renameProject(workHandle, oldName, newName);
      showToast(`Renamed to "${newName}"`, 'success');

      if (currentProjectName === oldName) {
        setCurrentProjectName(newName);
      }
      handleScanProjects();
    } catch (e) {
      console.error(e);
      showToast("Failed to rename project", 'error');
    } finally {
      setIsProcessing(false);
    }
  };

  /**
   * The sync diff for the modal. When the card can't be read (ejected), a diff
   * against no card instead, flagged missing: the modal opens and asks for the
   * card rather than failing with a toast.
   */
  const scanSyncDiff = async (projectState: AppState, source: CardSource = cardSource) => {
    const { calculateSyncDiff } = await import('./utils/importUtils');
    const { unreachableCard } = await import('./lib/card/cardBackend');
    if (source === 'usb') {
      // Not connected yet: the modal opens on its Connect bar, against no card.
      setSdCardMissing(false);
      return calculateSyncDiff(projectState, (await cardFor('usb')) ?? unreachableCard, { convert: convertAudioToWav });
    }
    if (!sdHandle) {
      setSdCardMissing(true);
      return calculateSyncDiff(projectState, unreachableCard);
    }
    const { FolderBackend, CardUnavailableError } = await import('./lib/card/folderBackend');
    try {
      const diff = await calculateSyncDiff(projectState, new FolderBackend(sdHandle));
      setSdCardMissing(false);
      return diff;
    } catch (e) {
      if (!(e instanceof CardUnavailableError)) throw e;
      setSdCardMissing(true);
      return calculateSyncDiff(projectState, unreachableCard);
    }
  };

  /** The card on a route: the picked folder, or the connected Spotykach. Null when there is none. */
  const cardFor = async (source: CardSource): Promise<CardBackend | null> => {
    if (source === 'usb') {
      const backend = usbSession.state.backend;
      return backend?.connected ? backend : null;
    }
    if (!sdHandle) return null;
    const { FolderBackend } = await import('./lib/card/folderBackend');
    return new FolderBackend(sdHandle);
  };

  /** A click on SD or USB in the header. USB connects straight away: the click lets the port picker open. */
  const openCardRoute = (route: CardSource) => {
    handleCardSourceChange(route);
    setRouteDialog(route);
    const { status, backend } = usbSession.state;
    if (route === 'usb' && !backend?.connected && status !== 'connecting') void usbSession.connect();
  };

  /**
   * Import / Build in the header. An empty project opens on Import, with every
   * card slot going to its own place: there is nothing to build.
   */
  const openImportBuild = () => {
    void handleOpenSyncModal(projectIsEmpty ? 'import' : 'push', { preset: projectIsEmpty ? 'import_merge_project' : undefined });
  };

  /**
   * Import tab ▸ Into a new project: a clean project, then the card into it.
   * `whole` copies every slot into its place straight away, otherwise the import
   * opens again to choose slots.
   */
  const importCardIntoNewProject = (whole: boolean) => {
    const source = cardSource;
    setSyncModalState(null);
    if (!workHandle) { handleSetWorkFolder(); return; }
    checkUnsavedChanges(() => {
      setProjectNameModal({
        isOpen: true,
        title: 'New project from the card',
        confirmLabel: 'Create and import',
        initialValue: `Card import ${new Date().toISOString().slice(0, 10)}`,
        onConfirm: async (name) => {
          const created = await handleCreateEmptyProject(name);
          if (!created) return;
          if (whole) await importWholeCard(source, created.state, created.projectName);
          else await handleOpenSyncModal('import', { source, state: created.state, projectName: created.projectName, preset: 'import_merge_project' });
        },
      });
    }, {
      offerSave: true,
      consequence: `A new project replaces "${currentProjectName || 'the open project'}" in the studio.`,
      proceedLabel: 'New project without saving',
    });
  };

  const handleCardSourceChange = (source: CardSource) => {
    if (source === cardSource) return;
    setCardSource(source);
    try { appStorage.setItem('spotykach_cardSource', source); } catch { /* remembered for this session only */ }
    if (source === 'usb') preloadUsb();
    void handleSKRefresh(source);
  };

  const handleSKRefresh = async (source: CardSource = cardSource) => {
    if (!syncModalState) return;

    setIsProcessing(true);
    setProgressMsg('Scanning SK folder on SD...');
    try {
      const projectName = syncModalState.projectName;

      let projectState = state;
      if (projectName && projectName !== currentProjectName && workHandle) {
        const { loadProjectFromDirectory } = await import('./utils/exportUtils');
        projectState = await loadProjectFromDirectory(projectName, workHandle, (msg) => setProgressMsg(msg || 'Loading...'));
      }

      const diff = await scanSyncDiff(projectState, source);

      setSyncModalState(prev => prev ? { ...prev, diff } : null);
      // A missing card or a USB connection to make shows in the modal itself.
      if (source === 'usb') {
        if (usbSession.state.backend?.connected) showToast("Spotykach rescanned", "success");
      } else if (sdHandle) {
        const { FolderBackend } = await import('./lib/card/folderBackend');
        if (await new FolderBackend(sdHandle).isReachable()) showToast("SD Card rescanned", "success");
      }
    } catch (e: any) {
      console.error(e);
      showToast("SK scan failed: " + e.message, 'error');
    } finally {
      setIsProcessing(false);
      setProgressMsg('');
    }
  };

  // ==========================================
  // EFFECTS
  // ==========================================

  // While the sync modal is open, notice an ejected card instead of offering
  // to write to it, and rescan once it is back.
  const syncModalOpen = !!syncModalState?.isOpen;
  const handleSKRefreshRef = useRef(handleSKRefresh);
  handleSKRefreshRef.current = handleSKRefresh;
  const sdCardMissingRef = useRef(sdCardMissing);
  sdCardMissingRef.current = sdCardMissing;
  useEffect(() => {
    if (!syncModalOpen || !sdHandle || cardSource !== 'reader') {
      if (!syncModalOpen || cardSource !== 'reader') setSdCardMissing(false);
      return;
    }
    let cancelled = false;
    // Carried over a Change SD pick, so the new folder gets scanned.
    let wasMissing = sdCardMissingRef.current;
    const check = async () => {
      const { FolderBackend } = await import('./lib/card/folderBackend');
      const missing = !(await new FolderBackend(sdHandle).isReachable());
      if (cancelled) return;
      setSdCardMissing(missing);
      if (wasMissing && !missing) void handleSKRefreshRef.current();
      wasMissing = missing;
    };
    void check();
    const timer = setInterval(check, 2000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [syncModalOpen, sdHandle, cardSource]);

  // Over USB, rescan when Spotykach connects or goes away while the modal is open.
  const lastUsbBackend = useRef(usb.backend);
  useEffect(() => {
    const changed = lastUsbBackend.current !== usb.backend;
    lastUsbBackend.current = usb.backend;
    if (changed && syncModalOpen && cardSource === 'usb') void handleSKRefreshRef.current('usb');
  }, [usb.backend, syncModalOpen, cardSource]);

  // The route dialog on SD: is the card folder there, and what's on it? Checked
  // again every 2 s until it is, so inserting the card is enough.
  useEffect(() => {
    if (routeDialog !== 'reader') return;
    if (!sdHandle) { setReaderCheck({ status: 'none' }); return; }
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    setReaderCheck({ status: 'checking' });
    const check = async () => {
      const { FolderBackend } = await import('./lib/card/folderBackend');
      const card = new FolderBackend(sdHandle);
      const reachable = await card.isReachable();
      const slots = reachable ? (await card.listSlots().catch(() => [])).length : 0;
      if (cancelled) return;
      if (reachable) setReaderCheck({ status: 'ok', label: sdHandle.name, slots });
      else {
        setReaderCheck({ status: 'missing', label: sdHandle.name });
        timer = setTimeout(check, 2000);
      }
    };
    void check();
    return () => { cancelled = true; clearTimeout(timer); };
  }, [routeDialog, sdHandle]);

  // The route dialog on USB: how many slots the card holds (one LIST, no audio).
  useEffect(() => {
    setUsbSlots(null);
    if (routeDialog !== 'usb' || !usb.backend) return;
    let cancelled = false;
    usb.backend.listSlots().then(slots => { if (!cancelled) setUsbSlots(slots.length); }).catch(() => {});
    return () => { cancelled = true; };
  }, [routeDialog, usb.backend]);

  // Dirty tracking moved into useProjectSession — see session/ProjectSession.tsx.

  // Load manifest (packs + presets) on mount
  useEffect(() => {
    fetchSampleManifest()
      .then(({ presets: fetchedPresets }) => {
        setPresets(fetchedPresets);
      })
      .catch(e => {
        console.warn('[Presets] Failed to load manifest:', e);
      });
  }, []);

  // Preset handling is three separable things, and only Studio does all three:
  // `hydratePreset` (shared, in utils/presetLoader) fetches the descriptor and its
  // audio; `adoptPresetAsProject` below writes it to the work folder and takes it
  // over as the current project; `writeToSD` (shared) puts it on the card. Tier 2
  // at `#/presets` calls the first and the third and never touches this file.
  // See V4_PERVAK.md, Phase 3.

  /** Tier 3: make the hydrated state the live project, on disk and on screen. */
  const adoptPresetAsProject = async (newState: AppState, baseName: string) => {
    // Deduplicate against the projects already in the work folder
    let finalName = baseName;
    let counter = 1;
    while (foundProjects.some(p => p.name === finalName)) {
      finalName = `${baseName}_${counter++}`;
    }

    if (workHandle) {
      setIsProcessing(true);
      setProgressMsg(`Saving "${finalName}"…`);
      const { saveProjectToDirectory } = await import('./utils/exportUtils');
      await saveProjectToDirectory(newState, workHandle, (msg) => setProgressMsg(msg || ''), finalName);
      await scanProjects(workHandle, sdHandle);
    }

    setState(newState);
    setCurrentProjectName(finalName);
    setShowPresetsPanel(false);
    setViewMode('all'); // A preset fills all six tapes — show them.

    const missing = missingAssetCount(newState);
    showToast(
      `Preset "${finalName}" loaded${missing ? ' (some samples missing, check internet connection)' : ' successfully'}`,
      missing ? 'warning' : 'success'
    );
  };

  const handleLoadPreset = async (entry: PresetManifestEntry, onProgress: PresetProgress) => {
    try {
      const { state: newState, name } = await hydratePreset(entry, (msg, pct) => {
        onProgress(msg, pct);
        setProgressMsg(`${msg} (${Math.round(pct)}%)`);
      });
      await adoptPresetAsProject(newState, name);
    } catch (e: any) {
      console.error('[handleLoadPreset]', e);
      throw e; // Let PresetsPanel surface the error inline
    } finally {
      setIsProcessing(false);
      setProgressMsg('');
    }
  };

  /**
   * Studio's card write. Same two calls Tier 2 makes, but aimed at the card that's
   * already connected — no second picker when the SD handle is in hand. The current
   * project is left alone: nothing here touches `state`.
   */
  const handleWritePresetToSD = async (
    entry: PresetManifestEntry,
    onProgress: PresetProgress,
    destination?: FileSystemDirectoryHandle,
  ) => {
    try {
      const { state: presetState, name } = await hydratePreset(entry, (msg, pct) => {
        onProgress(msg, pct * 0.55);
        setProgressMsg(`${msg} (${Math.round(pct)}%)`);
      });

      await writeToSD(
        presetState,
        // The panel asked for the card before any of this downloaded, so `destination`
        // is normally set; `sdHandle` stays as the fallback for callers that didn't.
        { projectName: name, destinationHandle: destination ?? sdHandle ?? undefined },
        (msg, pct) => {
          const scaled = 55 + ((pct ?? 0) * 0.45);
          onProgress(msg || 'Writing to card…', scaled);
          if (msg) setProgressMsg(msg);
        }
      );

      const missing = missingAssetCount(presetState);
      showToast(
        `"${name}" written to the SD card${missing ? `, ${missing} sample(s) missing` : ''}`,
        missing ? 'warning' : 'success'
      );
      if (missing > 0) {
        return `${missing} sample${missing === 1 ? '' : 's'} could not be downloaded, so ${missing === 1 ? 'that slot is' : 'those slots are'} empty.`;
      }
    } catch (e: any) {
      if (e?.name !== 'AbortError') console.error('[handleWritePresetToSD]', e);
      throw e;
    } finally {
      // Deliberately not touching `isProcessing`: the card write is the preset
      // panel's own business and shouldn't drop Studio's blocking overlay over it.
      setProgressMsg('');
    }
  };

  // The project state's own initial load moved into useProjectSession. The user
  // library is a separate IDB store with a separate lifetime, so it stays here.
  useEffect(() => {
    import('./utils/persistence').then(({ loadUserLibraryFromDB }) => {
      loadUserLibraryFromDB().then(saved => {
        if (saved) {
          setUserLibrary(saved);
        } else {
          // Fallback for old sessions that may have used localStorage only
          try {
            const raw = appStorage.getItem('spotykach_user_library');
            if (raw) {
              const parsed = JSON.parse(raw);
              if (parsed && parsed.files && parsed.metadata) {
                setUserLibrary(parsed);
              }
            }
          } catch (e) {
            console.error('Failed to parse local user library fallback', e);
          }
        }
      });
    });
  }, []);

  // Looking for stored handles on mount moved into useProjectSession; asking for
  // their permission back stays here, because it needs a user gesture and a toast.
  const handleRestoreSession = async () => {
    if (!restorableHandles) return;

    // @ts-ignore
    let workPermission = await restorableHandles.work.queryPermission({ mode: 'readwrite' });
    if (workPermission !== 'granted') {
      // @ts-ignore
      workPermission = await restorableHandles.work.requestPermission({ mode: 'readwrite' });
    }

    if (workPermission !== 'granted') {
      showToast("Permission denied for Work Folder", 'error');
      return;
    }

    setWorkHandle(restorableHandles.work);

    // Verify Backup Handle (if exists)
    if (restorableHandles.backup) {
      // @ts-ignore
      let backupPermission = await restorableHandles.backup.queryPermission({ mode: 'readwrite' });
      if (backupPermission !== 'granted') {
        // @ts-ignore
        backupPermission = await restorableHandles.backup.requestPermission({ mode: 'readwrite' });
      }
      if (backupPermission === 'granted') {
        setBackupHandle(restorableHandles.backup);
      }
    }

    setIsWelcomeActive(false);
    showToast("Session Restored", 'success');

    // Scan
    await handleSmartScan(restorableHandles.work);

    if (currentProjectName) {
      await handleLoadProject(currentProjectName, restorableHandles.work);
    }
  };

  /**
   * Walk straight in when the permission is still live.
   *
   * The setup wizard is the right screen for someone who has to grant something —
   * `requestPermission` needs a user gesture, so the Restore button exists to
   * provide one. But arriving from Browse's "Import into a project", the folder was
   * picked seconds ago and permission is *already* granted: the wizard then asked
   * the user to re-announce a decision they had just made, and put a setup screen
   * between them and the project they had asked for.
   *
   * `queryPermission` needs no gesture, so a still-granted handle can restore
   * itself. A reload drops permission back to `prompt`, where this does nothing and
   * the wizard behaves exactly as before.
   */
  const autoRestoreAttempted = useRef(false);
  useEffect(() => {
    if (autoRestoreAttempted.current) return;
    // Nothing stored, or already in: either way there is no restore to do, and the
    // wizard (or the studio) can render.
    if (!isRestoreResolved) return;
    if (!restorableHandles || workHandle) {
      autoRestoreAttempted.current = true;
      setIsAutoRestoring(false);
      return;
    }
    autoRestoreAttempted.current = true;

    let cancelled = false;
    (async () => {
      try {
        // @ts-ignore — permission methods are not in the TS DOM lib yet.
        const permission = await restorableHandles.work.queryPermission({ mode: 'readwrite' });
        if (cancelled) return;
        if (permission === 'granted') await handleRestoreSession();
      } catch (e) {
        console.warn('Could not check the stored workspace permission', e);
      } finally {
        // Even when cancelled: the attempt runs once, so a run cut short by a
        // dependency change would otherwise leave the spinner up for good.
        setIsAutoRestoring(false);
      }
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isRestoreResolved, restorableHandles, workHandle]);

  // Autosave User Library (DB + Local Folder Sync)
  useEffect(() => {
    const handler = setTimeout(async () => {
      // 1. Always save to DB
      const { saveUserLibraryToDB } = await import('./utils/persistence');
      await saveUserLibraryToDB(userLibrary);
      appStorage.setItem('spotykach_user_library', JSON.stringify(userLibrary));

      // 2. Sync to local folder if connected
      if (workHandle) {
        try {
          const { saveUserLibraryToDirectory } = await import('./utils/exportUtils');
          const skipIds = new Set(missingLibraryFiles);
          libraryOnDisk.current = await saveUserLibraryToDirectory(
            userLibrary, workHandle, skipIds, undefined, libraryOnDisk.current ?? undefined,
          );
        } catch (e) {
          console.error("Local Library Sync Failed", e);
        }
      }
    }, 2000);
    return () => clearTimeout(handler);
  }, [userLibrary, workHandle, missingLibraryFiles]);

  // Ensure User_Library directory exists when manager opens
  const handleRefreshLibrary = useCallback(async () => {
    if (!workHandle) return;
    try {
      const libDir = await workHandle.getDirectoryHandle(LIBRARY_DIR, { create: true });
      // Subfolders too, each file keyed by its path under User_Library/.
      const diskFiles = new Map<string, { file: File; folder: string }>();
      for await (const entry of walkLibrary(libDir)) {
        const file = await entry.handle.getFile();
        diskFiles.set(libraryKey({ name: entry.name, folder: entry.folder }), { file, folder: entry.folder });
      }

      let missingFromDisk: string[] = [];
      setUserLibrary(prev => {
        const nextFiles: Record<string, FileRecord> = {};
        const diskFileNamesProcessed = new Set<string>();
        const notAtPath: FileRecord[] = [];
        missingFromDisk = []; // reset for this run

        // Group existing records by path to identify duplicates
        const recordsByName: Record<string, FileRecord[]> = {};
        Object.values(prev.files).forEach(f => {
          const lowerName = libraryKey({ name: f.name || '', folder: f.folder });
          if (!recordsByName[lowerName]) recordsByName[lowerName] = [];
          recordsByName[lowerName].push(f);
        });

        // 1. Process existing records and reconcile with disk
        for (const [lowerName, records] of Object.entries(recordsByName)) {
          const diskFile = diskFiles.get(lowerName)?.file;

          // Merge duplicates if they exist (keep the first ID, combine versions)
          let canonical = records[0];
          if (records.length > 1) {
            const allVersions = records.flatMap(r => r.versions);
            // Unique versions by ID
            const versionMap = new Map<string, AudioVersion>();
            allVersions.forEach(v => {
              if (!versionMap.has(v.id)) versionMap.set(v.id, v);
            });
            const uniqueVersions = Array.from(versionMap.values()).sort((a, b) => b.timestamp - a.timestamp);

            canonical = {
              ...canonical,
              versions: uniqueVersions,
              currentVersionId: uniqueVersions[0]?.id || canonical.currentVersionId
            };
          }

          if (diskFile) {
            // Found on disk: update blob of current version to point to the live File object
            const updatedVersions = canonical.versions.map(v =>
              v.id === canonical.currentVersionId ? { ...v, blob: diskFile } : v
            );
            // On disk now, so a pending write from outside Studio is done.
            nextFiles[canonical.id] = { ...canonical, pendingDiskWrite: undefined, versions: updatedVersions };
            diskFileNamesProcessed.add(lowerName);
          } else if (canonical.pendingDiskWrite) {
            // Added by the Sample Mangler through IDB: not missing, just not written
            // yet. The autosave below puts it in User_Library/.
            nextFiles[canonical.id] = canonical;
          } else {
            notAtPath.push(canonical);
          }
        }

        // Moved to another folder on disk: the one unclaimed file with its name.
        // Names are unique across the library, so a second one means a copy.
        for (const canonical of notAtPath) {
          const name = canonical.name.toLowerCase();
          const moved = [...diskFiles.entries()]
            .filter(([key, disk]) => !diskFileNamesProcessed.has(key) && disk.file.name.toLowerCase() === name);
          if (moved.length === 1) {
            const [key, { file, folder }] = moved[0];
            diskFileNamesProcessed.add(key);
            nextFiles[canonical.id] = {
              ...canonical,
              folder: folder || undefined,
              versions: canonical.versions.map(v => v.id === canonical.currentVersionId ? { ...v, blob: file } : v),
            };
          } else {
            // Not on disk: keep in index but mark as missing
            nextFiles[canonical.id] = canonical;
            missingFromDisk.push(canonical.id);
          }
        }

        // 2. Add new files from disk (those not already in index)
        for (const [lowerName, { file, folder }] of diskFiles.entries()) {
          if (!diskFileNamesProcessed.has(lowerName)) {
            const fileId = crypto.randomUUID();
            const versionId = crypto.randomUUID();
            nextFiles[fileId] = {
              id: fileId,
              name: file.name,
              ...(folder ? { folder } : {}),
              originalName: file.name,
              isParked: true,
              origin: 'User Library',
              currentVersionId: versionId,
              versions: [{
                id: versionId,
                timestamp: file.lastModified || Date.now(),
                description: 'Workspace Library',
                blob: file,
                duration: 0
              }],
              tags: []
            };
          }
        }

        return { ...prev, files: nextFiles };
      });
      setMissingLibraryFiles(missingFromDisk);
    } catch (e) {
      console.error('Failed to load workspace User_Library', e);
    }
  }, [workHandle]);

  const handleDownloadLibraryZip = async () => {
    const files = Object.values(userLibrary.files);
    if (files.length === 0) {
      showToast("Library is empty.", "warning");
      return;
    }

    try {
      const JSZip = (await import('jszip')).default;
      const zip = new JSZip();
      let addedCount = 0;

      for (const file of files) {
        const currentVersion = file.versions.find(v => v.id === file.currentVersionId) || file.versions[0];
        if (currentVersion?.blob) {
          zip.file(libraryPath(file), currentVersion.blob);
          addedCount++;
        }
      }

      if (addedCount === 0) {
        showToast("No files with audio data found in library.", "warning");
        return;
      }

      // @ts-ignore
      const content = await zip.generateAsync({ type: "blob" });
      const url = URL.createObjectURL(content);
      const a = document.createElement("a");
      a.href = url;
      a.download = `Spotykach_Library_${new Date().toISOString().split('T')[0]}.zip`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    } catch (e) {
      console.error("ZIP Generation failed", e);
      showToast("Failed to generate ZIP.", "error");
    }
  };

  const handleOpenLibraryManager = (tab?: 'upload' | 'project' | 'manage' | 'settings', highlightFileId?: string) => {
    setShowSampleBrowser(false);
    setTargetSlotForUpload(null);
    if (tab) setLibraryManagerInitialTab(tab);
    setLibraryManagerHighlightFileId(highlightFileId || null);
    setShowLibraryManager(true);
  };

  const handleRemoveLibraryFile = useCallback(async (id: string) => {
    const fileRec = userLibrary.files[id];
    if (!fileRec) return;

    // 1. Remove from state
    setUserLibrary(prev => {
      const nextFiles = { ...prev.files };
      delete nextFiles[id];
      return { ...prev, files: nextFiles };
    });

    // 2. Remove from physical disk if possible
    if (workHandle) {
      try {
        const libDir = await workHandle.getDirectoryHandle(LIBRARY_DIR, { create: false });
        await (await folderHandle(libDir, fileRec.folder, false)).removeEntry(fileRec.name);
      } catch (e) {
        // Might be already gone or no permission, that's okay.
      }
    }
  }, [workHandle, userLibrary.files]);

  // Bootstrap user library from workspace User_Library folder
  useEffect(() => {
    if (workHandle) {
      handleRefreshLibrary();
    }
  }, [workHandle]);

  // Ensure User_Library directory exists when manager opens
  useEffect(() => {
    if (showLibraryManager && workHandle) {
      workHandle.getDirectoryHandle(LIBRARY_DIR, { create: true }).catch(e => {
        console.error("Failed to create/access User_Library folder", e);
      });
    }
  }, [showLibraryManager, workHandle]);


  // --- Background Hashing for Duplicate Detection ---
  useEffect(() => {
    const runHashScan = async () => {
      const assigned = new Set(Object.values(state.tapes).flatMap(tape => tape.slots.flatMap(s => s.fileId ?? [])));
      const hashes = new Map<string, string>(); // by version id
      for (const fileId of assigned) {
        const file = state.files[fileId];
        const version = file?.versions.find(v => v.id === file.currentVersionId);
        if (!version?.blob || version.hash) continue;
        try {
          hashes.set(version.id, await hashBlob(version.blob));
        } catch (e) {
          console.warn(`Failed to hash file ${file.name}`, e);
        }
      }
      if (hashes.size === 0) return;

      // Only the hashes go in: a file may be deleted, renamed or edited while they were made.
      applySystemUpdate(prev => ({
        ...prev,
        files: Object.fromEntries(Object.entries(prev.files).map(([id, file]) => [id,
          file.versions.some(v => hashes.has(v.id))
            ? { ...file, versions: file.versions.map(v => hashes.has(v.id) ? { ...v, hash: hashes.get(v.id) } : v) }
            : file,
        ])),
      }));
    };

    runHashScan();
  }, [state.tapes, state.files]); // Re-run when tapes (assignments) or files change

  // ==========================================
  // HANDLERS
  // ==========================================





  // Duplicate Detection - Bit-Level (SHA-256)
  // Map<HashOrFileID, Array<{slotId, color, fileId}>>
  const duplicatesMap = new Map<string, { slotId: number, color: TapeColor, fileId: string }[]>();
  const duplicateFileIds = new Set<string>();

  // Helper to calculate duplicates
  // We scan all tapes and build the map based on content hash
  Object.entries(state.tapes).forEach(([color, tape]) => {
    tape.slots.forEach(slot => {
      if (slot.fileId) {
        const file = state.files[slot.fileId];
        const version = file?.versions.find(v => v.id === file.currentVersionId);
        
        // Use hash as identity if available, otherwise fallback to fileId
        const identity = version?.hash || slot.fileId;
        
        const currentList = duplicatesMap.get(identity) || [];
        currentList.push({ slotId: slot.id, color: color as TapeColor, fileId: slot.fileId });
        duplicatesMap.set(identity, currentList);
      }
    });
  });

  // Filter out non-duplicates (count <= 1)
  for (const [id, locs] of duplicatesMap.entries()) {
    if (locs.length <= 1) {
      duplicatesMap.delete(id);
    } else {
      // For cross-file identification, we need to know all involved file IDs
      locs.forEach(l => duplicateFileIds.add(l.fileId));
    }
  }

  const handleResolveKeep = (identity: string, keepLocation: { slotId: number, color: TapeColor, fileId: string }) => {
    editProject(prev => {
      const nextTapes = { ...prev.tapes };

      // Iterate all tapes to find occurrences that match this identity
      (Object.keys(nextTapes) as TapeColor[]).forEach(c => {
        nextTapes[c] = {
          ...nextTapes[c],
          slots: nextTapes[c].slots.map(s => {
            if (!s.fileId) return s;
            
            const file = prev.files[s.fileId];
            const version = file?.versions.find(v => v.id === file.currentVersionId);
            const slotIdentity = version?.hash || s.fileId;

            if (slotIdentity === identity) {
              // If this is the one to keep, leave it.
              if (c === keepLocation.color && s.id === keepLocation.slotId) {
                return s;
              }
              // Otherwise clear it
              return { ...s, fileId: null };
            }
            return s;
          })
        };
      });

      return { ...prev, tapes: nextTapes };
    });
  };

  const handleResolveUnique = (identity: string) => {
    editProject(prev => {
      const locations = duplicatesMap.get(identity);
      if (!locations || locations.length < 2) return prev;

      const nextFiles = { ...prev.files };
      const nextTapes = { ...prev.tapes };

      // Keep the first one as is, others get clones
      // Important: We clone the FileRecord so they have different IDs
      for (let i = 1; i < locations.length; i++) {
        const loc = locations[i];
        const sourceFile = prev.files[loc.fileId];
        if (!sourceFile) continue;

        const newFileId = generateId();
        const clonedVersions = sourceFile.versions.map(v => ({ ...v }));

        const newFile: FileRecord = {
          ...sourceFile,
          id: newFileId,
          name: `${sourceFile.name}_${i + 1}`, // Suffix to distinguish
          originalName: sourceFile.originalName,
          versions: clonedVersions,
          currentVersionId: clonedVersions.find(v => v.id === sourceFile.currentVersionId)?.id || clonedVersions[0].id,
          isParked: false,
          origin: sourceFile.origin,
          license: sourceFile.license
        };

        nextFiles[newFileId] = newFile;

        // Update the slot to point to the new unique file
        const tape = nextTapes[loc.color];
        nextTapes[loc.color] = {
          ...tape,
          slots: tape.slots.map(s => s.id === loc.slotId ? { ...s, fileId: newFileId } : s)
        };
      }

      return {
        ...prev,
        files: nextFiles,
        tapes: nextTapes
      };
    });
  };




  // ==========================================
  // WORKFLOW HANDLERS
  // ==========================================

  // ==========================================
  // STORAGE HANDLERS
  // ==========================================

  /** A folder from the picker, or null when none was picked. */
  const pickWorkFolder = async (): Promise<FileSystemDirectoryHandle | null> => {
    if (!('showDirectoryPicker' in window)) {
      alert("Your browser doesn't support direct file access. Please use Chrome or Edge.");
      return null;
    }
    try {
      return await window.showDirectoryPicker({ id: 'spotykach_work', mode: 'readwrite', startIn: 'documents' });
    } catch (e) {
      if (!(e instanceof Error && e.name === 'AbortError')) {
        console.error("Setup failed", e);
        showToast("Could not access folder.", 'error');
      }
      return null;
    }
  };

  const adoptWorkFolder = (handle: FileSystemDirectoryHandle) => {
    setWorkHandle(handle);
    saveDirectoryHandle('work', handle).catch(console.error);
  };

  /**
   * Connects a work folder and opens the Project Manager, or offers `then` instead. The
   * open project stays as it is until another one opens.
   */
  const connectWorkFolder = async (then?: { label: string; run: () => void }) => {
    const handle = await pickWorkFolder();
    if (!handle) return;

    adoptWorkFolder(handle);
    setCurrentProjectName(undefined);
    markSaved();
    showToast(`Work Folder Set: ${handle.name}`, 'success');
    await handleSmartScan(handle);

    if (then) {
      setConfirmAction({
        title: 'Work folder connected',
        message: <p>"{handle.name}" is your work folder now.</p>,
        confirmLabel: then.label,
        onConfirm: () => { setConfirmAction(null); then.run(); },
      });
    } else {
      setShowProjectManager(true);
    }
  };

  const handleSetWorkFolder = async () => {
    // Browser Cache Mode with work in it: connecting a folder would leave the work
    // behind, so the note offers to move it there first.
    if (!workHandle && !nothingToKeep()) {
      showBrowserOnlyNote('connect');
      return;
    }
    checkUnsavedChanges(() => { void connectWorkFolder(); });
  };

  /**
   * Browser Cache Mode to a work folder: the open project is saved in the chosen folder
   * as a project and opens from there (step 4 of the import/export plan). `then` is
   * offered afterwards, from a click of its own, as a file picker needs one.
   */
  const handleMoveToWorkFolder = async (then?: { label: string; run: () => void }) => {
    const handle = await pickWorkFolder();
    if (!handle) return;

    const taken = await projectFolderNames(handle);
    setProjectNameModal({
      isOpen: true,
      title: 'Move to a work folder',
      message: <p>The project is saved in "{handle.name}" and opens from there.</p>,
      confirmLabel: 'Move',
      initialValue: freeProjectName(sanitizeFilename(currentProjectName || '') || 'Untitled-project', taken),
      validate: newProjectNameError(taken),
      onConfirm: async (raw) => {
        const name = sanitizeFilename(raw);
        setIsProcessing(true);
        setProgressMsg(`Saving "${name}" in ${handle.name}...`);
        try {
          const { saveProjectToDirectory } = await import('./utils/exportUtils');
          await saveProjectToDirectory(state, handle, (msg) => setProgressMsg(msg || ''), name);
        } catch (e) {
          showToast('Move failed: ' + (e instanceof Error ? e.message : String(e)), 'error');
          setIsProcessing(false);
          setProgressMsg('');
          return;
        }

        adoptWorkFolder(handle);
        await handleLoadProject(name, handle);
        showToast(`"${name}" is saved in ${handle.name} now`, 'success');
        if (then) {
          setConfirmAction({
            title: 'Moved to your work folder',
            message: <p>"{name}" is saved in "{handle.name}" and open in the studio.</p>,
            confirmLabel: then.label,
            onConfirm: () => { setConfirmAction(null); then.run(); },
          });
        }
      },
    });
  };

  /**
   * Browser Cache Mode, said plainly where it matters (decision 4 of the import/export
   * plan): the work lives in this browser only, and a work folder keeps it.
   */
  const showBrowserOnlyNote = (reason: 'save' | 'import' | 'connect') => {
    const importNext = reason === 'import' ? { label: 'Import project file', run: () => { void handleImportZip(); } } : undefined;

    if (nothingToKeep()) {
      if (reason === 'save') { showToast('Nothing to save yet.', 'info'); return; }
      if (reason === 'connect') { void connectWorkFolder(); return; }
      setConfirmAction({
        title: 'A work folder first',
        message: <p>Importing needs a work folder: a folder on your computer, where the imported project is saved.</p>,
        confirmLabel: 'Choose a work folder',
        onConfirm: () => { setConfirmAction(null); void connectWorkFolder(importNext); },
      });
      return;
    }

    const why = {
      save: 'Move it to a work folder, a folder on your computer, to save it as a project. Or download a project file to import later.',
      import: 'Importing needs a work folder, where the imported project is saved. Move your work there first.',
      connect: "Move it into the work folder as a project, or connect the folder without it: it's replaced as soon as another project opens.",
    }[reason];

    setConfirmAction({
      title: 'Only in this browser',
      wide: true,
      message: (
        <>
          <p>Your work lives in this browser only. Clearing browser data deletes it.</p>
          <p>{why}</p>
        </>
      ),
      confirmLabel: 'Move to a work folder',
      onConfirm: () => { setConfirmAction(null); void handleMoveToWorkFolder(importNext); },
      ...(reason === 'save' && {
        discardLabel: 'Download project file',
        onDiscard: () => { setConfirmAction(null); void handleExportZip(); },
      }),
      ...(reason === 'connect' && {
        discardLabel: 'Connect without it',
        onDiscard: () => { setConfirmAction(null); void connectWorkFolder(); },
      }),
    });
  };

  const handleSetSDFolder = async () => {
    try {
      // @ts-ignore
      const handle = await window.showDirectoryPicker({
        mode: 'readwrite',
        startIn: 'documents'
      });
      if (!handle) return;

      setBackupHandle(handle);
      saveDirectoryHandle('sd', handle).catch(console.error);
      showToast(`Backup Folder Set: ${handle.name}`, 'success');
    } catch (e: any) {
      if (e.name !== 'AbortError') {
        showToast("Could not access folder.", 'error');
      }
    }
  };


  const scanProjects = async (localDir: FileSystemDirectoryHandle | null, sdDir: FileSystemDirectoryHandle | null) => {
    // Lazy load utils
    // Lazy load utils
    const { scanForProjects, getActiveSKProject } = await import('./utils/exportUtils');
    const { scanDeviceChanges } = await import('./utils/importUtils');

    let localProjects: import('./types').ProjectSummary[] = [];
    let sdProjects: import('./types').ProjectSummary[] = [];
    let activeSK: string | null = null;
    let diff: import('./utils/importUtils').DeviceDiff | null = null;

    if (localDir) {
      try {
        console.log(`[scanProjects] Scanning Local: ${localDir.name}`);
        localProjects = await scanForProjects(localDir);
      } catch (e) { console.error("Local Scan Error", e); }
    }

    if (sdDir) {
      try {
        console.log(`[scanProjects] Scanning Backup: ${sdDir.name}`);
        sdProjects = await scanForProjects(sdDir);
        activeSK = await getActiveSKProject(sdDir); // Get active project from SD

        // Scan for Device Changes (SK Folder)
        try {
          const { FolderBackend } = await import('./lib/card/folderBackend');
          diff = await scanDeviceChanges(new FolderBackend(sdDir));
          if (diff) {
            console.log("[DeviceDiff] Hardware state loaded:", diff);
          }
        } catch (e) { /* No SK folder or scan failed */ }

      } catch (e) { console.error("Backup Scan Error", e); }
    }

    console.log(`[scanProjects] Local: ${localProjects.length}, Backup: ${sdProjects.length}, ActiveSK: ${activeSK}`);
    setActiveSKProject(activeSK); // Update state
    setDeviceDiff(diff); // Update diff state

    // Merge Logic (Match by Name)
    const projectMap = new Map<string, import('./types').ProjectSummary & { local?: import('./types').ProjectSummary, backup?: import('./types').ProjectSummary }>();

    localProjects.forEach(p => {
      projectMap.set(p.name, { ...p, local: p });
    });

    sdProjects.forEach(p => {
      const existing = projectMap.get(p.name);
      if (existing) {
        projectMap.set(p.name, { ...existing, backup: p });
      } else {
        projectMap.set(p.name, { ...p, backup: p });
      }
    });

    const { quickCompareProjects } = await import('./utils/projectSyncUtils');

    const merged = Array.from(projectMap.values()).map(p => {
      let status: 'synced' | 'local' | 'backup' | 'modified' = 'local';

      if (p.local && p.backup) {
        // Content-based comparison: check if slot assignments, files, and notes match
        if (p.local._rawData && p.backup._rawData) {
          const contentMatch = quickCompareProjects(p.local._rawData, p.backup._rawData);
          status = contentMatch ? 'synced' : 'modified';
        } else {
          // Fallback to timestamp if raw data not available
          const localTime = p.local.lastModified || 0;
          const backupTime = p.backup.lastModified || 0;
          status = (Math.abs(localTime - backupTime) <= 2000) ? 'synced' : 'modified';
        }
      } else if (p.backup) {
        status = 'backup';
      }

      return { ...p, status };
    });

    console.log(`[scanProjects] Merged Total: ${merged.length}. Setting foundProjects.`);
    setFoundProjects(merged);
  };

  // Wrapper for compatibility
  const handleSmartScan = async (newWorkHandle?: FileSystemDirectoryHandle) => {
    // Use passed handle or fall back to state (state might be stale during setup)
    const effectiveWork = newWorkHandle || workHandle;
    await scanProjects(effectiveWork, sdHandle);
  };

  // Effect to rescan when handles change
  useEffect(() => {
    if (workHandle || sdHandle) {
      scanProjects(workHandle, sdHandle);
    }
  }, [workHandle, sdHandle]);

  // Rename File Handler
  const handleRenameFile = (fileId: string, newName: string) => {
    editProject(prev => {
      const file = prev.files[fileId];
      if (!file) return prev;
      return {
        ...prev,
        files: {
          ...prev.files,
          [fileId]: {
            ...file,
            name: newName
          }
        }
      };
    });
  };
  // Save File Version Handler (Bakes changes into existing file record)
  const handleSaveFile = (newBlob: Blob, duration: number, description?: string, isDirty: boolean = true, processing: ('normalized' | 'trimmed' | 'looped' | 'eq' | 'limited' | 'cut' | 'sliced' | 'denoised')[] = []) => {
    if (!activeFileId) return;

    if (!isDirty) {
      setIsEditorDirty(false);
      return;
    }

    const fileId = activeFileId;
    const versionId = generateId();
    const version: AudioVersion = {
      id: versionId,
      timestamp: Date.now(),
      description: description || 'Edited',
      blob: newBlob,
      duration,
      processing
    };

    editProject(prev => ({
      ...prev,
      files: {
        ...prev.files,
        [fileId]: {
          ...prev.files[fileId],
          currentVersionId: versionId,
          versions: [...prev.files[fileId].versions, version]
        }
      }
    }), editorVisit());
    setIsEditorDirty(false);
    showToast("Edit Saved", 'success');
  };

  // Save as Unique Handler (Creates a new file record and assigns it to the slot)
  const handleSaveUnique = (newBlob: Blob, duration: number, processing: ('normalized' | 'trimmed' | 'looped' | 'eq' | 'limited' | 'cut' | 'sliced' | 'denoised')[] = [], createdId: string) => {
    if (!activeSlotId || !activeFile) return;

    // 1. Generate IDs
    const newFileId = createdId;
    const newVersionId = generateId();

    // 2. Create Version
    const version: AudioVersion = {
      id: newVersionId,
      timestamp: Date.now(),
      description: 'Unique Version from ' + activeFile.name,
      blob: newBlob,
      duration,
      processing
    };

    // 3. Create New File Record
    const newFile: FileRecord = {
      id: newFileId,
      name: activeFile.name + " (Unique)",
      originalName: activeFile.originalName,
      versions: [version],
      currentVersionId: newVersionId,
      isParked: false // It will be assigned immediately
    };

    // 4. Update State
    editProject(prev => {
      // a. Add new file
      const updatedFiles = { ...prev.files, [newFileId]: newFile };

      // b. Update the Tape Slot to point to newFileId
      const updatedTapes = { ...prev.tapes };
      const tape = updatedTapes[currentTapeColor as TapeColor];
      if (tape) {
        updatedTapes[currentTapeColor as TapeColor] = {
          ...tape,
          slots: tape.slots.map(s => s.id === activeSlotId ? { ...s, fileId: newFileId } : s)
        };
      }

      return {
        ...prev,
        files: updatedFiles,
        tapes: updatedTapes
      };
    });

    setIsEditorDirty(false);
    showToast("Created Unique Copy", 'success');

    // 5. Close Editor (Since we switched file, keeping editor open might be tricky without full re-mount)
    setActiveSlotId(null);
  };
  // Save as Copy Handler (Saves edited version to pool without affecting current slot)
  const handleSaveAsCopy = (newBlob: Blob, duration: number, createdId: string) => {
    if (!activeFileId || !activeFile) return;

    const fileId = createdId;
    const versionId = generateId();
    const version: AudioVersion = {
      id: versionId,
      timestamp: Date.now(),
      description: 'Copy from ' + activeFile.name,
      blob: newBlob,
      duration
    };

    const newFile: FileRecord = {
      id: fileId,
      name: activeFile.name + "_COPY",
      originalName: activeFile.originalName,
      versions: [version],
      currentVersionId: versionId,
      isParked: true
    };

    /*
     * Note the copy in the source's history without changing the source.
     *
     * This used to push `newBlob` - the *copy*, trim and fades baked in - onto the
     * open file as its new current version, so asking for a copy silently applied the
     * pending edit to the file you were still editing. The note carries the source's
     * own current audio, so the history says what happened and the file is untouched.
     */
    editProject(prev => {
      const source = prev.files[activeFileId];
      if (!source) return prev;

      const sourceCurrent = source.versions.find(v => v.id === source.currentVersionId);
      const sourceNote: AudioVersion = {
        id: generateId(),
        timestamp: Date.now(),
        description: 'Copied to pool',
        blob: sourceCurrent?.blob ?? null,
        duration: sourceCurrent?.duration ?? 0
      };

      return {
        ...prev,
        files: {
          ...prev.files,
          [fileId]: newFile,
          [activeFileId]: {
            ...source,
            // Appended, not prepended: `versions[0]` is the original by contract
            // (see utils/versionHistory.ts), and the sidebar sorts by timestamp
            // anyway. Prepending here used to make the note the file's "original",
            // which is what the next save would have persisted.
            versions: [...source.versions, sourceNote],
            // currentVersionId stays where it was: nothing about this file changed.
          }
        }
      };
    });
    showToast("Saved copy to pool", 'success');
  };

  const handleDeleteVersion = (versionId: string) => {
    if (!activeFileId) return;

    editProject(prev => {
      const file = prev.files[activeFileId];
      if (!file) return prev;
      if (file.versions.length <= 1) return prev; // Keep at least one

      const newVersions = file.versions.filter(v => v.id !== versionId);
      let newCurrentId = file.currentVersionId;

      // If current version is deleted, switch to the newest available
      if (file.currentVersionId === versionId) {
        newCurrentId = newVersions[0].id;
      }

      return {
        ...prev,
        files: {
          ...prev.files,
          [activeFileId]: {
            ...file,
            versions: newVersions,
            currentVersionId: newCurrentId
          }
        }
      };
    }, editorVisit());
  };

  const handleAssignVersion = (versionId: string, quiet = false) => {
    if (!activeFileId) return;
    editProject(prev => ({
      ...prev,
      files: {
        ...prev.files,
        [activeFileId]: {
          ...prev.files[activeFileId],
          currentVersionId: versionId
        }
      }
    }), editorVisit());
    if (!quiet) showToast("Version Assigned to Slot 🫡", "success");
  };

  const handleMoveVersionToPool = (versionId: string) => {
    if (!activeFileId) return;
    const file = state.files[activeFileId];
    if (!file) return;
    const versionToMove = file.versions.find(v => v.id === versionId);
    if (!versionToMove) return;

    if (file.versions.length <= 1) {
      showToast("Cannot move the only version. Use 'Save Copy' instead.", "error");
      return;
    }

    // 1. Create New File from Version
    const newFileId = generateId();
    const newVersionId = generateId();

    const newVersion: AudioVersion = {
      ...versionToMove,
      id: newVersionId,
      timestamp: Date.now(),
      description: `Extracted from ${file.name}`
    };

    const newFile: FileRecord = {
      id: newFileId,
      name: `${file.name}_v${new Date(versionToMove.timestamp).getTime().toString().slice(-4)}`,
      originalName: file.name,
      versions: [newVersion],
      currentVersionId: newVersionId,
      isParked: true
    };

    editProject(prev => {
      const currentFile = prev.files[activeFileId];
      const newVersions = currentFile.versions.filter(v => v.id !== versionId);
      let newCurrentId = currentFile.currentVersionId;

      if (currentFile.currentVersionId === versionId) {
        newCurrentId = newVersions[0].id;
      }

      return {
        ...prev,
        files: {
          ...prev.files,
          [newFileId]: newFile,
          [activeFileId]: {
            ...currentFile,
            versions: newVersions,
            currentVersionId: newCurrentId
          }
        }
      };
    });
    showToast("Version moved to Unassigned Pool", "success");
  };

  // Save Project Handler
  /** Resolves true only when the project actually reached disk — see checkUnsavedChanges. */
  const handleSaveProject = async (): Promise<boolean> => {
    setIsProcessing(true);
    setProgressMsg("Checking files...");
    try {
      const { verifyProjectBlobs } = await import('./utils/exportUtils');
      const missing = await verifyProjectBlobs(state);

      if (missing.length > 0) {
        setMissingFilesWarning(missing);
        return false; // Pause save, wait for user resolution
      }
    } catch (e) {
      console.error("Verification failed", e);
    } finally {
      setIsProcessing(false);
      setProgressMsg('');
    }

    return await executeSaveProject();
  };

  const handleSmartRelocate = async () => {
    if (!missingFilesWarning) return;

    try {
      // @ts-ignore
      const rootFolder = await window.showDirectoryPicker({ mode: 'read' });
      if (!rootFolder) return;

      setIsProcessing(true);
      setProgressMsg("Scanning folder for matches...");

      const foundFiles = new Map<string, File>();

      const scan = async (handle: FileSystemDirectoryHandle) => {
        // @ts-ignore
        for await (const entry of handle.values()) {
          if (entry.kind === 'file') {
            if (entry.name.toLowerCase().endsWith('.wav') || entry.name.toLowerCase().endsWith('.mp3')) {
              const file = await (entry as FileSystemFileHandle).getFile();
              foundFiles.set(entry.name.toLowerCase(), file);
            }
          } else if (entry.kind === 'directory') {
            await scan(entry as FileSystemDirectoryHandle);
          }
        }
      };

      await scan(rootFolder);

      let resolvedCount = 0;
      const nextFiles = { ...state.files };

      missingFilesWarning.forEach(asset => {
        const fileName = asset.fileName.toLowerCase();
        const refParts = asset.blobRef.split('/');
        const refName = refParts[refParts.length - 1].toLowerCase();

        const match = foundFiles.get(fileName) || foundFiles.get(refName);

        if (match) {
          const fileRecord = nextFiles[asset.fileId];
          if (fileRecord) {
            const updatedVersions = fileRecord.versions.map(v => {
              if (v.id === asset.versionId) {
                return { ...v, blob: match };
              }
              return v;
            });
            nextFiles[asset.fileId] = { ...fileRecord, versions: updatedVersions };
            resolvedCount++;
          }
        }
      });

      if (resolvedCount > 0) {
        applySystemUpdate(prev => ({
          ...prev,
          files: nextFiles
        }));

        setMissingFilesWarning(prev => {
          if (!prev) return null;
          const remaining = prev.filter(asset => {
            const fileName = asset.fileName.toLowerCase();
            const refParts = asset.blobRef.split('/');
            const refName = refParts[refParts.length - 1].toLowerCase();
            return !foundFiles.has(fileName) && !foundFiles.has(refName);
          });
          return remaining.length > 0 ? remaining : null;
        });

        showToast(`Successfully relocated ${resolvedCount} file(s).`, 'success');
      } else {
        showToast("No matching files found in the selected folder.", 'info');
      }

    } catch (e: any) {
      if (e.name !== 'AbortError') {
        console.error("Smart relocate failed", e);
        showToast("Folder scan failed.", 'error');
      }
    } finally {
      setIsProcessing(false);
      setProgressMsg('');
    }
  };

  const handleRecoverProjectAssetFromCache = async (asset: MissingAsset) => {
    if (!workHandle || !currentProjectName) return;

    const fileRecord = state.files[asset.fileId];
    if (!fileRecord) return;

    const version = fileRecord.versions.find(v => v.id === asset.versionId);
    if (!version || !version.blob) {
      showToast("No audio data found in browser cache for this file.", 'error');
      return;
    }

    try {
      const projectsHandle = await workHandle.getDirectoryHandle('Projects', { create: true });
      const projectDirHandle = await projectsHandle.getDirectoryHandle(currentProjectName, { create: true });
      const assetsHandle = await projectDirHandle.getDirectoryHandle('Assets', { create: true });

      const parts = asset.blobRef.split('/');
      const technicalName = parts[parts.length - 1];
      const fileHandle = await assetsHandle.getFileHandle(technicalName, { create: true });
      // @ts-ignore
      const writable = await fileHandle.createWritable();
      await writable.write(version.blob);
      await writable.close();

      showToast(`Recovered ${asset.fileName} from cache.`, 'success');

      setMissingFilesWarning(prev => {
        if (!prev) return null;
        const next = prev.filter(a => a.versionId !== asset.versionId);
        return next.length > 0 ? next : null;
      });
    } catch (e: any) {
      console.error("Cache recovery failed", e);
      showToast("Failed to write file to disk: " + e.message, 'error');
    }
  };

  const handleRecoverAllMissingAssetsFromCache = async () => {
    if (!missingFilesWarning || !workHandle || !currentProjectName) return;

    setIsProcessing(true);
    setProgressMsg("Restoring files from cache...");

    let recoveredCount = 0;
    try {
      const projectsHandle = await workHandle.getDirectoryHandle('Projects', { create: true });
      const projectDirHandle = await projectsHandle.getDirectoryHandle(currentProjectName, { create: true });
      const assetsHandle = await projectDirHandle.getDirectoryHandle('Assets', { create: true });

      for (const asset of missingFilesWarning) {
        const fileRecord = state.files[asset.fileId];
        if (!fileRecord) continue;

        const version = fileRecord.versions.find(v => v.id === asset.versionId);
        if (version && version.blob) {
          try {
            const parts = asset.blobRef.split('/');
            const technicalName = parts[parts.length - 1];
            const fileHandle = await assetsHandle.getFileHandle(technicalName, { create: true });
            // @ts-ignore
            const writable = await fileHandle.createWritable();
            await writable.write(version.blob);
            await writable.close();
            recoveredCount++;
          } catch (err) {
            console.error(`Failed to recover ${asset.fileName}`, err);
          }
        }
      }

      if (recoveredCount > 0) {
        showToast(`Recovered ${recoveredCount} files from cache.`, 'success');
        setMissingFilesWarning(prev => {
          if (!prev) return null;
          const remaining = prev.filter(a => {
            const rec = state.files[a.fileId];
            const ver = rec?.versions.find(v => v.id === a.versionId);
            return !ver || !ver.blob;
          });
          return remaining.length > 0 ? remaining : null;
        });
      } else {
        showToast("No files could be recovered from cache.", 'info');
      }
    } catch (e: any) {
      console.error("Bulk recovery failed", e);
      showToast("Recovery error: " + e.message, 'error');
    } finally {
      setIsProcessing(false);
      setProgressMsg('');
    }
  };

  const handleRecoverProjectAssetFromSD = async (asset: MissingAsset) => {
    if (!workHandle || !sdHandle || !currentProjectName) return;

    try {
      const projectsHandle = await workHandle.getDirectoryHandle('Projects', { create: true });
      const projectDirHandle = await projectsHandle.getDirectoryHandle(currentProjectName, { create: true });
      const assetsHandle = await projectDirHandle.getDirectoryHandle('Assets', { create: true });

      // Resolve backup dir again (cleanest approach for standalone function)
      let backupProjectDir: FileSystemDirectoryHandle | null = null;
      try {
        const wb = await sdHandle.getDirectoryHandle('WAV_Builder', { create: false });
        const ps = await wb.getDirectoryHandle('Projects', { create: false });
        backupProjectDir = await ps.getDirectoryHandle(currentProjectName, { create: false });
      } catch {
        try {
          const ps = await sdHandle.getDirectoryHandle('Projects', { create: false });
          backupProjectDir = await ps.getDirectoryHandle(currentProjectName, { create: false });
        } catch { /* ignore */ }
      }

      if (!backupProjectDir) throw new Error("Could not find project on SD backup.");
      const backupAssets = await backupProjectDir.getDirectoryHandle('Assets', { create: false });

      const parts = asset.blobRef.split('/');
      const fileName = parts[parts.length - 1];
      const backupFileHandle = await backupAssets.getFileHandle(fileName, { create: false });
      const backupFile = await backupFileHandle.getFile();

      const targetFileHandle = await assetsHandle.getFileHandle(fileName, { create: true });
      // @ts-ignore
      const writable = await targetFileHandle.createWritable();
      await writable.write(backupFile);
      await writable.close();

      showToast(`Recovered ${asset.fileName} from SD backup.`, 'success');

      setMissingFilesWarning(prev => {
        if (!prev) return null;
        const next = prev.filter(a => a.versionId !== asset.versionId);
        return next.length > 0 ? next : null;
      });
    } catch (e: any) {
      console.error("SD recovery failed", e);
      showToast("Failed to recover from SD: " + e.message, 'error');
    }
  };

  const handleRecoverAllMissingAssetsFromSD = async () => {
    if (!missingFilesWarning || !workHandle || !sdHandle || !currentProjectName) return;

    setIsProcessing(true);
    setProgressMsg("Restoring files from SD backup...");

    const recoveredRefs = new Set<string>();
    try {
      let backupProjectDir: FileSystemDirectoryHandle | null = null;
      try {
        const wb = await sdHandle.getDirectoryHandle('WAV_Builder', { create: false });
        const ps = await wb.getDirectoryHandle('Projects', { create: false });
        backupProjectDir = await ps.getDirectoryHandle(currentProjectName, { create: false });
      } catch {
        try {
          const ps = await sdHandle.getDirectoryHandle('Projects', { create: false });
          backupProjectDir = await ps.getDirectoryHandle(currentProjectName, { create: false });
        } catch { /* ignore */ }
      }

      if (!backupProjectDir) throw new Error("Could not find project on SD backup.");
      const backupAssets = await backupProjectDir.getDirectoryHandle('Assets', { create: false });

      const projectsHandle = await workHandle.getDirectoryHandle('Projects', { create: true });
      const projectDirHandle = await projectsHandle.getDirectoryHandle(currentProjectName, { create: true });
      const assetsHandle = await projectDirHandle.getDirectoryHandle('Assets', { create: true });

      for (const asset of missingFilesWarning) {
        if (!asset.sdRecoverable) continue;

        try {
          const parts = asset.blobRef.split('/');
          const fileName = parts[parts.length - 1];
          const backupFileHandle = await backupAssets.getFileHandle(fileName, { create: false });
          const backupFile = await backupFileHandle.getFile();

          const targetFileHandle = await assetsHandle.getFileHandle(fileName, { create: true });
          // @ts-ignore
          const writable = await targetFileHandle.createWritable();
          await writable.write(backupFile);
          await writable.close();
          recoveredRefs.add(asset.versionId);
        } catch (err) {
          console.error(`Failed to recover ${asset.fileName} from SD`, err);
        }
      }

      if (recoveredRefs.size > 0) {
        showToast(`Recovered ${recoveredRefs.size} files from SD backup.`, 'success');
        setMissingFilesWarning(prev => {
          if (!prev) return null;
          const remaining = prev.filter(a => !recoveredRefs.has(a.versionId));
          return remaining.length > 0 ? remaining : null;
        });
      } else {
        showToast("No eligible files found locally on SD backup.", 'info');
      }
    } catch (e: any) {
      console.error("Bulk SD recovery failed", e);
      showToast("SD Recovery error: " + e.message, 'error');
    } finally {
      setIsProcessing(false);
      setProgressMsg('');
    }
  };

  const handleLibrarySmartScan = useCallback(async () => {
    if (missingLibraryFiles.length === 0) return;

    try {
      // @ts-ignore
      const rootFolder = await window.showDirectoryPicker({ mode: 'read' });
      if (!rootFolder) return;
      setIsProcessing(true);
      setProgressMsg("Scanning folder for library matches...");

      const foundFiles = new Map<string, File>();
      const scan = async (handle: FileSystemDirectoryHandle) => {
        // @ts-ignore
        for await (const entry of handle.values()) {
          // Skip temporary browser files and hidden files
          if (entry.name.startsWith('.') || entry.name.endsWith('.crswap') || entry.name.endsWith('.tmp')) {
            continue;
          }

          if (entry.kind === 'file') {
            const ext = entry.name.toLowerCase().split('.').pop();
            if (['wav', 'mp3', 'flac'].includes(ext || '')) {
              const file = await (entry as FileSystemFileHandle).getFile();
              foundFiles.set(entry.name.toLowerCase(), file);
            }
          } else if (entry.kind === 'directory') {
            await scan(entry as FileSystemDirectoryHandle);
          }
        }
      };

      await scan(rootFolder);

      let matchesCount = 0;
      let missingFromDisk: string[] = [];

      setUserLibrary(prev => {
        const nextFiles = { ...prev.files };
        missingFromDisk = [];

        Object.values(nextFiles).forEach(file => {
          const lowerName = file.name.toLowerCase();
          const diskFile = foundFiles.get(lowerName);

          if (diskFile) {
            const currentVer = file.versions.find(v => v.id === file.currentVersionId);
            if (currentVer) {
              currentVer.blob = diskFile;
              matchesCount++;
            }
          } else {
            missingFromDisk.push(file.id);
          }
        });

        return { ...prev, files: nextFiles };
      });

      setMissingLibraryFiles(missingFromDisk);
      if (matchesCount > 0) {
        showToast(`Smart Scan Complete: Linked ${matchesCount} samples.`, 'success');
      } else {
        showToast("No matching files found in the selected folder.", 'info');
      }
    } catch (e: any) {
      if (e.name !== 'AbortError') {
        console.error("Library smart scan failed", e);
        showToast('Scan failed: ' + e.message, 'error');
      }
    } finally {
      setIsProcessing(false);
      setProgressMsg('');
    }
  }, [userLibrary.files, missingLibraryFiles]);

  /** Resolves true only when the project actually reached disk — see checkUnsavedChanges. */
  const executeSaveProject = async (): Promise<boolean> => {
    // 1. If we have an active project handle (or Work Handle + Name), save
    if (workHandle && currentProjectName) {
      setIsProcessing(true);
      setProgressMsg("Saving Project...");
      try {
        const { saveProjectToDirectory } = await import('./utils/exportUtils');
        // Save using Root Handle + Project Name logic for robustness
        // @ts-ignore
        await saveProjectToDirectory(state, workHandle, (msg) => setProgressMsg(msg || ''), currentProjectName);

        // The save collapsed history to the two-version rule on its way to disk;
        // collapse the live state to match, or memory and the IDB autosave keep the
        // versions the disk no longer has. Applied to `prev` rather than to the
        // returned state so an edit made mid-save isn't rolled back. Appendix E.2.
        setState(prev => collapseVersionHistoryOnSave(prev));

        showToast("Project Saved Successfully", 'success');
        markSaved();
        return true;
      } catch (e: any) {
        console.error(e);
        showToast("Save Failed: " + e.message, 'error');
        return false;
      } finally {
        setIsProcessing(false);
        setProgressMsg('');
      }
    }

    // 2. A work folder but no project open, as after connecting one: save as a new
    // project, under a name no project there has.
    if (workHandle) {
      const taken = await projectFolderNames(workHandle);
      setProjectNameModal({
        isOpen: true,
        title: 'Save as a project',
        message: <p>Saved in "{workHandle.name}".</p>,
        confirmLabel: 'Save',
        initialValue: freeProjectName('Untitled-project', taken),
        validate: newProjectNameError(taken),
        onConfirm: (name) => { void handleSaveProjectAs(name); },
      });
      return false;
    }

    // 3. Browser Cache Mode: say so, and offer a work folder or a project file.
    showBrowserOnlyNote('save');
    return false;
  };



  const handleDuplicateProject = async (sourceName: string, rawNewName: string) => {
    if (!workHandle) return;
    const newName = sanitizeFilename(rawNewName);
    setIsProcessing(true);
    setProgressMsg(`Duplicating "${sourceName}" to "${newName}"...`);
    try {
      const { duplicateProject } = await import('./utils/exportUtils');
      await duplicateProject(workHandle, sourceName, newName);
      showToast("Project Duplicated Successfully", 'success');
      // Refresh list
      await handleSmartScan(workHandle);
    } catch (e: any) {
      console.error(e);
      showToast("Duplicate Failed: " + e.message, 'error');
    } finally {
      setIsProcessing(false);
      setProgressMsg('');
    }
  };

  /* Removed duplicate handlers */




  // ==========================================
  // UNIFIED SYNC FLOW
  // ==========================================



  // NOTE: TO PROPERLY IMPLEMENT ACTIONS, I NEED THE ROOT HANDLE.
  // I will store it in a Ref.
  // const sdRootHandleRef = useRef<any>(null);

  // Re-write handleSyncClick to store ref
  // REMOVED handleSyncClickWithRef - Unified Sync now uses Backup Folder logic.

  // REMOVED performSyncAction - Unified Sync now uses Backup Folder logic.


  // Export Progress Handler
  const handleExportProgress = async (
    actionName: string,
    action: (log: (msg: string | undefined, progress?: number) => void) => Promise<void>
  ) => {
    setShowExportProgress(true);
    setExportLogs([`Starting ${actionName}...`]);
    setIsExportComplete(false);
    setExportError(null);
    setExportProgress(0);

    const log = (msg: string | undefined, progress?: number) => {
      if (msg) {
        setExportLogs(prev => {
          // Debounce logs if same message? No, keep simple.
          // Don't log if message is just "..."?
          return [...prev, msg];
        });
      }
      if (progress !== undefined) {
        setExportProgress(progress);
      }
    };

    try {
      await action(log);
      setIsExportComplete(true);
      setExportProgress(100);
      log('Process finished successfully.');
    } catch (e: any) {
      console.error(e);
      setExportError(e.message || 'Unknown error occurred');
      setIsExportComplete(true);
      log(`Error: ${e.message}`);
    }
  };




  const currentTape = state.tapes[currentTapeColor];
  const activeSlot = activeSlotId ? currentTape.slots.find(s => s.id === activeSlotId) : null;
  const activeFileId = activeSlot?.fileId;
  const activeFile = activeFileId ? state.files[activeFileId] : null;
  const showEditor = activeFile !== null;

  useEffect(() => {
    if (showEditor) {
      stopGlobalPlayer();
    }
  }, [showEditor, stopGlobalPlayer]);

  // ─── Undo ───
  // The slots and the pool. The editor and the mangler have their own while they are open.
  const gesture = useGesture();
  /** The saves of one visit to the editor are one step here. */
  const editorVisits = useRef(0);
  useEffect(() => { editorVisits.current++; }, [activeFileId]);
  const editorVisit = () => `edit:${editorVisits.current}`;

  /** Something lies over the tapes. The sample browser and the project notes float beside them. */
  const tapesCovered = [
    showEditor, showMangler, recordFrom, isProcessing, transfer.job, isWelcomeActive && !workHandle,
    confirmAction, projectNameModal, syncModalState, bulkConflictState, missingFilesWarning, routeDialog,
    showBrowserChoiceModal, showDuplicateModal, showLibraryManager, showLibrarySyncModal, showProjectManager,
    showPresetsPanel, showConfigModal, showCleanupModal, showSettings, showWorkspaceBackup, showExport,
    showExportProgress, showNews, showAboutHelp, isLogModalOpen,
  ].some(Boolean);
  const { past: undoSteps, future: redoSteps } = projectSteps;
  const undoStep = undoSteps.at(-1);
  const redoStep = redoSteps[0];
  /** That many steps back (negative) or on: one by a key or a button, more from the list. */
  const goSteps = (count: number) => {
    const back = count < 0;
    const steps = back ? undoSteps.slice(count).reverse() : redoSteps.slice(0, count);
    const step = steps.at(-1);
    if (!step || tapesCovered) return;
    stepProject(count);
    // With one tape on screen, go to the one that changes.
    const slot = step.slots.find(s => back ? s.before : s.after) ?? step.slots[0];
    if (viewMode === 'single' && slot && !step.slots.some(s => s.color === currentTapeColor)) setCurrentTapeColor(slot.color);
    showToast(`${back ? 'Undone' : 'Redone'}: ${steps.length === 1 ? step.label : `${steps.length} steps`}`, 'info', 'undo');
  };
  useUndoKeys(() => goSteps(-1), () => goSteps(1), !tapesCovered);
  const [showUndoList, setShowUndoList] = useState(false);
  useEscapeKey(() => setShowUndoList(false), showUndoList && !tapesCovered);
  const savedTag = (id: number) => (id === projectSteps.saved ? 'saved' : undefined);

  // Helper for IDs (Safe for non-secure contexts like local network dev)
  const generateId = () => {
    if (typeof crypto !== 'undefined' && crypto.randomUUID) {
      try {
        return crypto.randomUUID();
      } catch (e) {
        // Fallback if randomUUID fails
      }
    }
    return Math.random().toString(36).substring(2, 15) + Math.random().toString(36).substring(2, 15);
  };

  // Handle external file drop (New Upload)
  const handleSlotDrop = async (slotId: number, files: FileList, targetColor: TapeColor = currentTapeColor) => {
    if (files.length === 0) return;
    const file = files[0];

    if (!file.type.includes('audio') && !file.name.toLowerCase().endsWith('.wav')) {
      alert('Please upload an audio file.');
      return;
    }

    setIsProcessing(true);
    setProgressMsg('Processing audio...');
    try {
      const { buffer, blob } = await audioEngine.loadAndProcessAudio(file);
      // A card file is named 1.wav; its INAM holds the name it had.
      const { readWavMetadata } = await import('./utils/importUtils');
      const sourceName = (await readWavMetadata(file))?.name;

      const fileId = generateId();
      const versionId = generateId();

      const version: AudioVersion = {
        id: versionId,
        timestamp: Date.now(),
        description: 'Original Upload',
        blob,
        duration: buffer.duration
      };

      const givenName = sourceName || file.name;
      const safeName = sanitizeFilename(givenName);

      if (safeName !== givenName) {
        showToast(`Renamed "${givenName}" to "${safeName}"`, 'info');
      }

      const newFile: FileRecord = {
        id: fileId,
        name: safeName.toUpperCase().replace(/\.[^/.]+$/, ""),
        originalName: givenName,
        versions: [version],
        currentVersionId: versionId,
        isParked: false // It's assigned immediately
      };

      editProject(prev => ({
        ...prev,
        files: { ...prev.files, [fileId]: newFile },
        tapes: {
          ...prev.tapes,
          [targetColor]: {
            ...prev.tapes[targetColor],
            slots: prev.tapes[targetColor].slots.map(s =>
              s.id === slotId ? { ...s, fileId: fileId } : s
            )
          }
        }
      }));

    } catch (e) {
      console.error(e);
      alert('Error processing audio.');
    } finally {
      setIsProcessing(false);
      setProgressMsg('');
    }
  };

  // Handle internal drag drop (Move/Swap/Assign)
  // Handle internal drag drop (Move/Swap/Assign)
  // Handle internal drag drop (Move/Swap/Assign)
  const handleSlotDropInternal = (targetSlotId: number, fileId: string, source: string, isDuplicate: boolean = false, targetColor: TapeColor = currentTapeColor, sourceSlotId?: number, sourceSlotColor?: TapeColor) => {
    // source is 'browser' or 'slot'

    editProject(prev => {
      const nextFiles = { ...prev.files };
      const nextTapes = { ...prev.tapes };

      // 1. If coming from Browser, unpark it
      if (source === 'browser') {
        nextFiles[fileId] = { ...nextFiles[fileId], isParked: false };
      }

      // 2. Assign to new slot
      // We need to check if target slot is occupied
      const targetTape = nextTapes[targetColor];
      const targetSlot = targetTape.slots.find(s => s.id === targetSlotId);
      const previousFileId = targetSlot?.fileId;

      // Swap Logic: If source is 'slot' AND target is occupied AND we have sourceSlotId/Color
      if (source === 'slot' && previousFileId && sourceSlotId !== undefined && sourceSlotColor && !isDuplicate) {
        const sourceTape = nextTapes[sourceSlotColor];
        const sourceSlotIndex = sourceTape.slots.findIndex(s => s.id === sourceSlotId);

        if (sourceSlotIndex !== -1) {
          // Perform Swap

          // Update Target Tape (Assign new file)
          // We need to be careful: if targetColor === sourceSlotColor, we are modifying the same tape object twice.
          // Best to retrieve the tape again or modify a shared reference?
          // Since we clone `nextTapes` at the top (shallow copy of the map), `nextTapes[targetColor]` is the tape object.
          // If we replace `nextTapes[targetColor] = ...`, we need to make sure we don't overwrite if we do it again for source.

          // Let's modify the slots arrays directly on the cloned tape objects?
          // But we need to clone the tape object first to respect immutability of `prev`.
          // `nextTapes` is { ...prev.tapes }. The values are still references to old tapes!
          // So we MUST clone the tape objects we modify.

          let targetTapeClone = nextTapes[targetColor];
          if (targetTapeClone === prev.tapes[targetColor]) {
            targetTapeClone = { ...targetTapeClone, slots: [...targetTapeClone.slots] };
            nextTapes[targetColor] = targetTapeClone;
          }

          let sourceTapeClone = nextTapes[sourceSlotColor];
          if (sourceTapeClone === prev.tapes[sourceSlotColor]) {
            sourceTapeClone = { ...sourceTapeClone, slots: [...sourceTapeClone.slots] };
            nextTapes[sourceSlotColor] = sourceTapeClone;
          }

          // Note: if targetColor === sourceSlotColor, targetTapeClone and sourceTapeClone should refer to the Same Object (if we assigned it back to nextTapes).
          // Wait, if `targetColor === sourceSlotColor`:
          // 1. We clone T. `nextTapes[T] = T_clone`.
          // 2. We fetch `nextTapes[T]`. It gets `T_clone`.
          // 3. We check `T_clone === prev.tapes[T]` -> False.
          // 4. We assign `sourceTapeClone = T_clone`.
          // So they are the same object reference. Good.

          // Now update slots.

          // Update Target Slot (in targetTapeClone)
          targetTapeClone.slots = targetTapeClone.slots.map(s => s.id === targetSlotId ? { ...s, fileId: fileId } : s);

          // Update Source Slot (in sourceTapeClone)
          // Careful: if same tape, `sourceTapeClone` is same ref as `targetTapeClone`. 
          // `targetTapeClone.slots` was just replaced with a new array.
          // `sourceTapeClone.slots` is ... the OLD array if we didn't re-read it?
          // No, `sourceTapeClone` refers to the object. `sourceTapeClone.slots` refers to the property.
          // BUT we just did `targetTapeClone.slots = ...`. 
          // If `sourceTapeClone === targetTapeClone`, then `sourceTapeClone.slots` is the NEW array.
          // So we are good.

          // However, `map` creates a new array.
          // So `targetTapeClone.slots` is now Array B.
          // If we then do `sourceTapeClone.slots = sourceTapeClone.slots.map(...)`, we are mapping over Array B.
          // This is correct.

          sourceTapeClone.slots = sourceTapeClone.slots.map(s => s.id === sourceSlotId ? { ...s, fileId: previousFileId } : s);

          // Don't park anyone. Swap complete.
          return { ...prev, files: nextFiles, tapes: nextTapes };
        }
      }

      // Fallback: Overwrite / Move without Swap
      if (previousFileId) {
        // Park the occupant
        nextFiles[previousFileId] = { ...nextFiles[previousFileId], isParked: true };
      }

      // Assign new file to target
      nextTapes[targetColor] = {
        ...nextTapes[targetColor],
        slots: nextTapes[targetColor].slots.map(s =>
          s.id === targetSlotId ? { ...s, fileId } : s
        )
      };

      // 3. Clear old slot (Move) if not duplicate
      if (!isDuplicate && source === 'slot') {
        Object.keys(nextTapes).forEach(color => {
          const c = color as TapeColor;
          // Clone tape if we are going to modify it
          // Wait, we are iterating. We only modify if we find the file.
          const tape = nextTapes[c];
          // We need to check if this tape contains the file we moved.
          // BUT NOT if it's the target slot we just assigned!

          const hasFile = tape.slots.some(s => {
            const isTarget = c === targetColor && s.id === targetSlotId;
            return s.fileId === fileId && !isTarget;
          });

          if (hasFile) {
            nextTapes[c] = {
              ...tape,
              slots: tape.slots.map(s => {
                const isTarget = c === targetColor && s.id === targetSlotId;
                if (s.fileId === fileId && !isTarget) {
                  return { ...s, fileId: null };
                }
                return s;
              })
            };
          }
        });
      }

      return { ...prev, files: nextFiles, tapes: nextTapes };
    });
  };

  const handleParkRequest = (fileId: string) => {
    // Park logic matching user request: "Remove from slots, move to unassigned"
    // Just reuse the unassign logic essentially
    onUnassignFile(fileId);
  };

  const onUnassignFile = (fileId: string) => {
    const file = state.files[fileId];
    if (!file) return;

    setConfirmAction({
      title: "Unassign File",
      message: `Remove "${file.name}" from all assigned slots? It will remain in the unassigned pool.`,
      onConfirm: () => {
        const newTapes = { ...state.tapes };
        let usedInSlots = false;

        (Object.keys(newTapes) as TapeColor[]).forEach(color => {
          const tape = newTapes[color];
          if (tape.slots.some(s => s.fileId === fileId)) {
            newTapes[color] = {
              ...tape,
              slots: tape.slots.map(s => s.fileId === fileId ? { ...s, fileId: null } : s)
            };
            usedInSlots = true;
          }
        });

        if (usedInSlots) {
          editProject(prev => ({
            ...prev,
            files: {
              ...prev.files,
              [fileId]: { ...prev.files[fileId], isParked: true }
            },
            tapes: newTapes
          }));
          showToast("File unassigned from all slots", "success");
        }
        setConfirmAction(null);
      }
    });
  };

  const handleBulkUnassign = (fileIds: string[]) => {
    // Filter out files that are actually assigned
    const assignedIds = fileIds.filter(id => !state.files[id]?.isParked);

    if (assignedIds.length === 0) return;

    setConfirmAction({
      title: "Unassign Multiple Files",
      message: `Remove ${assignedIds.length} files from all assigned slots? They will remain in the unassigned pool.`,
      onConfirm: () => {
        editProject(prev => {
          const newTapes = { ...prev.tapes };
          const newFiles = { ...prev.files };
          let count = 0;

          assignedIds.forEach(id => {
            let used = false;
            (Object.keys(newTapes) as TapeColor[]).forEach(color => {
              const tape = newTapes[color];
              // If file is in this tape, clear it
              if (tape.slots.some(s => s.fileId === id)) {
                newTapes[color] = {
                  ...tape,
                  slots: tape.slots.map(s => s.fileId === id ? { ...s, fileId: null } : s)
                };
                used = true;
              }
            });

            if (used) {
              newFiles[id] = { ...newFiles[id], isParked: true };
              count++;
            }
          });

          showToast(`Unassigned ${count} files`, "success");
          return { ...prev, tapes: newTapes, files: newFiles };
        });
        setConfirmAction(null);
      }
    });
  };

  const onDeleteFiles = (fileIds: string[]) => {
    const ids = new Set(fileIds.filter(id => state.files[id]));
    if (ids.size === 0) return;
    const what = ids.size === 1 ? `"${state.files[[...ids][0]].name}"` : `${ids.size} files`;
    const inSlots = Object.values(state.tapes).some(tape => tape.slots.some(s => s.fileId && ids.has(s.fileId)));

    setConfirmAction({
      title: `Delete ${what}?`,
      message: (
        <>
          <p>This removes {ids.size === 1 ? 'it' : 'them'} from the project{inSlots ? ' and its slots' : ''}.</p>
          <p className="text-sm text-gray-400">Undo (Ctrl+Z) brings {ids.size === 1 ? 'it' : 'them'} back while this project is open.</p>
        </>
      ),
      isDestructive: true,
      confirmLabel: 'Delete',
      onConfirm: () => {
        editProject(prev => ({
          ...prev,
          files: Object.fromEntries(Object.entries(prev.files).filter(([id]) => !ids.has(id))),
          tapes: Object.fromEntries(Object.entries(prev.tapes).map(([color, tape]) => [color, {
            ...tape, slots: tape.slots.map(s => s.fileId && ids.has(s.fileId) ? { ...s, fileId: null } : s),
          }])) as AppState['tapes'],
        }));
        // The editor closes when its file is deleted.
        if (activeFileId && ids.has(activeFileId)) setActiveSlotId(null);
        setConfirmAction(null);
        showToast(`Deleted ${what}`, 'success');
      }
    });
  };
  const onDeleteFile = (fileId: string) => onDeleteFiles([fileId]);

  const handleSlotClick = (id: number) => {
    const currentTape = state.tapes[currentTapeColor];
    const slot = currentTape.slots.find(s => s.id === id);

    if (slot && slot.fileId) {
      setActiveSlotId(id);
    } else {
      setTargetSlotForUpload(id);
      setShowBrowserChoiceModal(true);
    }
  };


  const handleTapeDrop = (color: TapeColor, fileId: string, source: string, isDuplicate: boolean) => {
    editProject(prev => {
      const nextFiles = { ...prev.files };
      const nextTapes = { ...prev.tapes };
      const targetTape = nextTapes[color];

      // 1. Check for free slot
      const freeSlot = targetTape.slots.find(s => s.fileId === null);

      if (!freeSlot) {
        alert(`Tape ${color} is full!`);
        return prev; // No change
      }

      // 2. Unpark if from browser
      if (source === 'browser') {
        nextFiles[fileId] = { ...nextFiles[fileId], isParked: false };
      }

      // 3. Handle Move (Clear old slot if not duplicate)
      if (!isDuplicate && source === 'slot') {
        Object.keys(nextTapes).forEach(cKey => {
          const c = cKey as TapeColor;
          nextTapes[c] = {
            ...nextTapes[c],
            slots: nextTapes[c].slots.map(s =>
              s.fileId === fileId ? { ...s, fileId: null } : s
            )
          }
        });
      }

      // 4. Assign to free slot
      // finding index of free slot
      const slotIndex = nextTapes[color].slots.findIndex(s => s.id === freeSlot.id);
      if (slotIndex >= 0) {
        nextTapes[color] = {
          ...nextTapes[color],
          slots: nextTapes[color].slots.map((s, idx) =>
            idx === slotIndex ? { ...s, fileId: fileId } : s
          )
        };
      }

      return { ...prev, files: nextFiles, tapes: nextTapes };
    });
  };

  // Handle Drop on "View All" Icon (Auto-Fill first free slot)
  const handleDropOnViewAll = (fileId: string, source: string, isDuplicate: boolean) => {
    editProject(prev => {
      const nextFiles = { ...prev.files };
      const nextTapes = { ...prev.tapes };

      // 1. Find First Free Slot across all tapes (Order: TAPE_COLORS)
      let targetSlotId: number | null = null;
      let targetColor: TapeColor | null = null;

      // Helper: get TAPE_COLORS from types (we need to import or re-declare if not available, but we can iterate keys or use the constant if imported)
      // TAPE_COLORS is imported from types in line 9
      // We need TAPE_COLORS array. It is imported in line 9? Let's check imports.
      // Yes line 9: import type { ... } from './types'. Wait, TAPE_COLORS is a const, not type.
      // Check imports first. If not imported, we need to add it to imports.

      // Assuming TAPE_COLORS is imported or we use Object.keys (but keys order is not guaranteed).
      // Let's assume we need to add it to imports or use a hardcoded list for order validity.
      const colors: TapeColor[] = ['Blue', 'Green', 'Pink', 'Red', 'Turquoise', 'Yellow'];

      for (const color of colors) {
        const tape = nextTapes[color];
        const freeSlot = tape.slots.find(s => s.fileId === null);
        if (freeSlot) {
          targetSlotId = freeSlot.id;
          targetColor = color;
          break;
        }
      }

      if (targetSlotId === null || !targetColor) {
        alert("All tapes are full!");
        return prev;
      }

      // 2. Unpark if from browser
      if (source === 'browser') {
        nextFiles[fileId] = { ...nextFiles[fileId], isParked: false };
      }

      // 3. Move Logic (Clear old slot if not duplicate)
      if (!isDuplicate && source === 'slot') {
        Object.keys(nextTapes).forEach(cKey => {
          const c = cKey as TapeColor;
          nextTapes[c] = {
            ...nextTapes[c],
            slots: nextTapes[c].slots.map(s =>
              s.fileId === fileId ? { ...s, fileId: null } : s
            )
          }
        });
      }

      // 4. Assign to new slot
      nextTapes[targetColor] = {
        ...nextTapes[targetColor],
        slots: nextTapes[targetColor].slots.map(s =>
          s.id === targetSlotId ? { ...s, fileId: fileId } : s
        )
      };

      return { ...prev, files: nextFiles, tapes: nextTapes };
    });
  };



  // Centralized Bulk Assign Logic
  // Centralized Bulk Assign Logic
  const processBulkAssign = (
    targetSlotId: number,
    fileIds: string[],
    mode: 'check' | 'overwrite' | 'fill',
    targetColorHint?: TapeColor,
    sourceSlotKeys?: string[]
  ): { conflicts: number } | void => {

    // For 'check' mode, we don't update state, just return conflict count.
    if (mode === 'check') {
      const tapes = state.tapes;
      let conflictCount = 0;

      // Find starting point
      let startColor: TapeColor | null = null;
      let startIdx = -1;

      if (targetColorHint) {
        const idx = tapes[targetColorHint].slots.findIndex(s => s.id === targetSlotId);
        if (idx !== -1) {
          startColor = targetColorHint;
          startIdx = idx;
        }
      } else {
        // Fallback (unsafe if IDs are not unique)
        for (const color of TAPE_COLORS) {
          const idx = tapes[color].slots.findIndex(s => s.id === targetSlotId);
          if (idx !== -1) {
            startColor = color;
            startIdx = idx;
            break;
          }
        }
      }
      if (!startColor || startIdx === -1) return { conflicts: 0 };

      let currentTapeIdx = TAPE_COLORS.indexOf(startColor);
      let currentSlotIdx = startIdx;

      // Simulate assignment
      for (const fileId of fileIds) {
        // Find slot
        let assigned = false;
        while (currentTapeIdx < TAPE_COLORS.length) {
          const tape = tapes[TAPE_COLORS[currentTapeIdx]];
          if (currentSlotIdx < tape.slots.length) {
            const slot = tape.slots[currentSlotIdx];
            if (slot.fileId && slot.fileId !== fileId) {
              conflictCount++;
            }
            assigned = true;
            currentSlotIdx++;
            break;
          }
          currentTapeIdx++;
          currentSlotIdx = 0;
        }
        if (!assigned) break; // Ran out of slots
      }
      return { conflicts: conflictCount };
    }

    // Execution Mode
    editProject(prev => {
      const nextFiles = { ...prev.files };
      const nextTapes = { ...prev.tapes };

      // Find starting point (re-find in prev state)
      let startColor: TapeColor | null = null;
      let startIdx = -1;

      if (targetColorHint) {
        const idx = nextTapes[targetColorHint].slots.findIndex(s => s.id === targetSlotId);
        if (idx !== -1) {
          startColor = targetColorHint;
          startIdx = idx;
        }
      } else {
        for (const color of TAPE_COLORS) {
          const idx = nextTapes[color].slots.findIndex(s => s.id === targetSlotId);
          if (idx !== -1) {
            startColor = color;
            startIdx = idx;
            break;
          }
        }
      }

      if (!startColor || startIdx === -1) return prev;

      let currentTapeIdx = TAPE_COLORS.indexOf(startColor);
      let currentSlotIdx = startIdx;
      const leftovers: string[] = [];
      let assignCount = 0;
      const assignedSlots = new Set<string>(); // Track assigned slots to avoid clearing them

      for (const fileId of fileIds) {
        let assigned = false;

        // Search for slot
        while (currentTapeIdx < TAPE_COLORS.length) {
          const color = TAPE_COLORS[currentTapeIdx];

          // Clone tape lazily
          let tape = nextTapes[color];
          if (tape === prev.tapes[color]) {
            tape = { ...tape, slots: [...tape.slots] };
            nextTapes[color] = tape;
          }

          while (currentSlotIdx < tape.slots.length) {
            const slot = tape.slots[currentSlotIdx];

            // Fill Mode: Skip occupied spots
            const isOccupied = slot.fileId !== null && slot.fileId !== fileId;

            if (mode === 'fill' && isOccupied) {
              // Skip this slot
              currentSlotIdx++;
              continue;
            }

            // Assign here
            // Park old if overwriting (only happens in overwrite mode or if logic forces it)
            if (slot.fileId && slot.fileId !== fileId) {
              nextFiles[slot.fileId] = { ...nextFiles[slot.fileId], isParked: true };
            }

            // Assign new
            tape.slots[currentSlotIdx] = { ...slot, fileId };
            nextFiles[fileId] = { ...nextFiles[fileId], isParked: false };

            // Track assignment
            assignedSlots.add(`${color}-${slot.id}`);

            assigned = true;
            assignCount++;
            currentSlotIdx++;
            break; // File assigned, move to next file
          }

          if (assigned) break; // Break tape loop, move to next file

          // Tape exhausted, move next
          currentTapeIdx++;
          currentSlotIdx = 0;
        }

        if (!assigned) leftovers.push(fileId);
      }

      // Cleanup Source Slots (Move Logic)
      if (sourceSlotKeys && sourceSlotKeys.length > 0) {
        sourceSlotKeys.forEach(key => {
          // Only clear if NOT in the set of newly assigned slots
          if (!assignedSlots.has(key)) {
            const [c, sIdStr] = key.split('-');
            const color = c as TapeColor;
            const sId = parseInt(sIdStr);

            let tape = nextTapes[color];
            // Clone if not already clone of prev (check referential equality)
            // Note: We might have cloned it in the loop above.
            // If nextTapes[color] === prev.tapes[color], we MUST clone before mutating.
            // But wait, if we are in this block, we might interact with a tape we haven't touched yet.
            if (tape === prev.tapes[color]) {
              tape = { ...tape, slots: [...tape.slots] };
              nextTapes[color] = tape;
            }

            // Clear the slot
            nextTapes[color].slots = nextTapes[color].slots.map(s => s.id === sId ? { ...s, fileId: null } : s);
          }
        });

        // Clear selection after successful move to remove visual borders
        setSelectedSlots(new Set());
      }

      if (leftovers.length > 0) {
        setConfirmAction({
          title: "Bulk Assignment Complete",
          message: `Assigned ${assignCount} files. ${leftovers.length} files could not create space.`,
          confirmLabel: "OK",
          showCancel: false,
          onConfirm: () => setConfirmAction(null)
        });
      } else {
        showToast(`Assigned ${assignCount} files (${mode})`, "success");
      }

      return { ...prev, files: nextFiles, tapes: nextTapes };
    });
  };

  const handleBulkAssign = (targetSlotId: number, fileIds: string[], targetColor?: TapeColor, sourceSlotKeys?: string[]) => {
    // 1. Check conflicts
    const result = processBulkAssign(targetSlotId, fileIds, 'check', targetColor);
    const conflicts = (result as { conflicts: number }).conflicts;

    if (conflicts > 0) {
      setBulkConflictState({
        targetSlotId,
        fileIds,
        conflicts,
        targetColor, // Save color for execution
        sourceSlotKeys
      });
    } else {
      processBulkAssign(targetSlotId, fileIds, 'overwrite', targetColor, sourceSlotKeys);
    }
  };

  const handleBulkOverwrite = () => {
    if (bulkConflictState) {
      processBulkAssign(bulkConflictState.targetSlotId, bulkConflictState.fileIds, 'overwrite', bulkConflictState.targetColor, bulkConflictState.sourceSlotKeys);
      setBulkConflictState(null);
    }
  };

  const handleBulkFillEmpty = () => {
    if (bulkConflictState) {
      processBulkAssign(bulkConflictState.targetSlotId, bulkConflictState.fileIds, 'fill', bulkConflictState.targetColor, bulkConflictState.sourceSlotKeys);
      setBulkConflictState(null);
    }
  };

  // Handle "Fill All Free Slots" from Unassigned
  const handleFillAllFreeSlots = (fileIds: string[]) => {
    // Current state from closure
    const nextFiles = { ...state.files };
    const nextTapes = { ...state.tapes };

    let currentTapeIdx = 0;
    let currentSlotIdx = 0;
    let assignedCount = 0;

    const assignNext = (fileId: string) => {
      while (currentTapeIdx < TAPE_COLORS.length) {
        const color = TAPE_COLORS[currentTapeIdx];

        // Clone tape/slots if not already cloned
        let tape = nextTapes[color];
        if (tape === state.tapes[color]) {
          tape = { ...tape, slots: [...tape.slots] };
          nextTapes[color] = tape;
        }

        while (currentSlotIdx < tape.slots.length) {
          const slot = tape.slots[currentSlotIdx];
          if (slot.fileId === null) {
            // Assign
            nextFiles[fileId] = { ...nextFiles[fileId], isParked: false };
            tape.slots[currentSlotIdx] = { ...slot, fileId: fileId };
            currentSlotIdx++;
            return true;
          }
          currentSlotIdx++;
        }
        currentTapeIdx++;
        currentSlotIdx = 0;
      }
      return false;
    };

    const leftovers: string[] = [];
    fileIds.forEach(id => {
      if (assignNext(id)) {
        assignedCount++;
      } else {
        leftovers.push(id);
      }
    });

    // Update State
    editProject(prev => ({ ...prev, files: nextFiles, tapes: nextTapes }));

    // Show Feedback
    if (leftovers.length > 0) {
      setConfirmAction({
        title: "Fill Slots Complete",
        message: `Filled all free slots. ${leftovers.length} file(s) could not be assigned.`,
        confirmLabel: "OK",
        showCancel: false,
        onConfirm: () => setConfirmAction(null)
      });
    } else {
      showToast(`Assigned ${assignedCount} files to slots`, 'success');
    }
  };




  const handleRemoveFromTape = (slotId: number, color?: TapeColor) => {
    editProject(prev => {
      const nextTapes = { ...prev.tapes };

      // Determine Target Tape (Use arg if provided, otherwise default to current or search?)
      // It's safer to rely on argument now.
      // But for backward compat (if called elsewhere), we can fallback to search or current?)
      // Given the bug, we should prioritize explicit color.

      let targetTapeColor: TapeColor | null = color || null;
      let targetSlot: typeof nextTapes.Blue.slots[0] | undefined;

      if (targetTapeColor) {
        targetSlot = nextTapes[targetTapeColor].slots.find(s => s.id === slotId);
      } else {
        // Fallback search (Legacy / Risk of bug)
        for (const c of TAPE_COLORS) {
          const s = nextTapes[c].slots.find(s => s.id === slotId);
          if (s) {
            targetTapeColor = c;
            targetSlot = s;
            break;
          }
        }
      }

      if (!targetTapeColor || !targetSlot) return prev; // Should not happen

      const fileId = targetSlot.fileId;

      nextTapes[targetTapeColor] = {
        ...nextTapes[targetTapeColor],
        slots: nextTapes[targetTapeColor].slots.map(s =>
          s.id === slotId ? { ...s, fileId: null } : s
        )
      };

      let nextFiles = prev.files;

      // If we removed a file, check if it's still used anywhere else
      if (fileId) {
        let stillUsed = false;
        (Object.keys(nextTapes) as TapeColor[]).forEach(color => {
          if (nextTapes[color].slots.some(s => s.fileId === fileId)) {
            stillUsed = true;
          }
        });

        if (!stillUsed && nextFiles[fileId]) {
          nextFiles = {
            ...prev.files,
            [fileId]: { ...prev.files[fileId], isParked: true }
          };
        }
      }

      return { ...prev, files: nextFiles, tapes: nextTapes };
    });
  };


  // --- Advanced Selection Logic (Slots) ---
  const handleSlotSelectionClick = (slotId: number, color: TapeColor, e: React.MouseEvent) => {
    e.stopPropagation();
    const slotKey = `${color}-${slotId}`;
    const newSet = new Set(selectedSlots);

    if (e.shiftKey && lastSelectedSlot) {
      // Range Selection (Cross-Tape or Single Tape?)
      // We need a linear list of all slots to determine range.
      // Order: TAPE_COLORS order, then 0-5.

      const allSlots: string[] = [];
      TAPE_COLORS.forEach(c => {
        for (let i = 0; i < 6; i++) allSlots.push(`${c}-${i}`);
      });

      const startIdx = allSlots.indexOf(lastSelectedSlot);
      const endIdx = allSlots.indexOf(slotKey);

      if (startIdx !== -1 && endIdx !== -1) {
        const low = Math.min(startIdx, endIdx);
        const high = Math.max(startIdx, endIdx);

        if (!e.ctrlKey && !e.metaKey) {
          newSet.clear();
        }

        for (let i = low; i <= high; i++) {
          newSet.add(allSlots[i]);
        }
      }
    } else if (e.ctrlKey || e.metaKey) {
      // Toggle
      if (newSet.has(slotKey)) {
        newSet.delete(slotKey);
      } else {
        newSet.add(slotKey);
        setLastSelectedSlot(slotKey);
        setAnchorSlot(slotKey);
      }
    } else {
      // Single Select
      newSet.clear();
      newSet.add(slotKey);
      setLastSelectedSlot(slotKey);
      setAnchorSlot(slotKey);
    }

    setSelectedSlots(newSet);
  };

  const toggleSlotSelection = (slotId: number, color: TapeColor) => {
    // Touch/Checkbox toggler
    const slotKey = `${color}-${slotId}`;
    const newSet = new Set(selectedSlots);
    if (newSet.has(slotKey)) newSet.delete(slotKey);
    else {
      newSet.add(slotKey);
      newSet.add(slotKey);
      setLastSelectedSlot(slotKey);
      setAnchorSlot(slotKey);
    }
    setSelectedSlots(newSet);
  };

  // Keyboard Navigation for Slots
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      // Ignore if input/teaxtarea or if focus is explicitly elsewhere (like FileBrowser)
      const active = document.activeElement as HTMLElement;
      if (active?.tagName === 'INPUT' || active?.tagName === 'TEXTAREA') return;
      if (active !== document.body && active?.getAttribute('tabindex') !== null) return;
      // The mangler covers the grid; its lists scroll with the arrows. So does the Record window.
      if (showMangler || recordFrom) return;

      if (!['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)) return;
      e.preventDefault();

      const allSlots: string[] = [];
      TAPE_COLORS.forEach(c => {
        for (let i = 0; i < 6; i++) allSlots.push(`${c}-${i}`);
      });

      let nextIndex = 0;
      if (lastSelectedSlot) {
        const currentIdx = allSlots.indexOf(lastSelectedSlot);
        if (currentIdx !== -1) {
          if (e.key === 'ArrowUp') nextIndex = Math.max(0, currentIdx - 6);
          else if (e.key === 'ArrowDown') nextIndex = Math.min(allSlots.length - 1, currentIdx + 6);
          else if (e.key === 'ArrowLeft') nextIndex = Math.max(0, currentIdx - 1);
          else if (e.key === 'ArrowRight') nextIndex = Math.min(allSlots.length - 1, currentIdx + 1);
        }
      } else {
        // Default to first slot if nothing selected
        nextIndex = 0;
      }

      const nextSlot = allSlots[nextIndex];
      const newSet = new Set(selectedSlots);

      if (e.shiftKey) {
        if (!anchorSlot) setAnchorSlot(lastSelectedSlot || nextSlot);
        const startId = anchorSlot || lastSelectedSlot || nextSlot;

        const startIdx = allSlots.indexOf(startId);
        const endIdx = nextIndex;

        const low = Math.min(startIdx, endIdx);
        const high = Math.max(startIdx, endIdx);

        if (!e.ctrlKey && !e.metaKey) newSet.clear();

        for (let i = low; i <= high; i++) newSet.add(allSlots[i]);

        setLastSelectedSlot(nextSlot);
      } else {
        newSet.clear();
        newSet.add(nextSlot);
        setLastSelectedSlot(nextSlot);
        setAnchorSlot(nextSlot);
      }

      setSelectedSlots(newSet);
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [selectedSlots, lastSelectedSlot, anchorSlot, showMangler, recordFrom]);

  const handleAllViewSlotClick = (slotId: number, color: TapeColor) => {
    // 1. Switch Context
    setCurrentTapeColor(color);

    // 2. Check content
    const tape = state.tapes[color];
    const slot = tape.slots.find(s => s.id === slotId);

    if (slot && slot.fileId) {
      // 3a. Open Editor
      setActiveSlotId(slotId);
      // We ALSO need to set viewMode to 'single' IF we want the spinning backdrop color to match immediately?
      // Or does Editor overlay everything? Editor is a modal.
      // However, user might expect to be in that tape's view if they close the editor?
      // Let's switch viewMode to 'single' so when they close the editor, they are on that tape.
      // Let's switch viewMode to 'single' so when they close the editor, they are on that tape.
      // USER REQUEST: Stay in All View (removed setViewMode)
      // setViewMode('single');
    } else {
      // 3b. Open Upload
      setTargetSlotForUpload(slotId);
      setShowBrowserChoiceModal(true);
    }
  };

  const handleSlotDragStart = (e: React.DragEvent, slotId: number, color: TapeColor) => {
    const slotKey = `${color}-${slotId}`;
    const tape = state.tapes[color];
    const slot = tape.slots.find(s => s.id === slotId);

    if (!slot || !slot.fileId) {
      e.preventDefault();
      return;
    }

    // Check if dragging a selected slot
    if (selectedSlots.has(slotKey)) {
      // Collect all file IDs and Slot Keys from selected slots
      const fileIds: string[] = [];
      const sourceKeys: string[] = [];

      selectedSlots.forEach(key => {
        const [c, sIdStr] = key.split('-');
        const sId = parseInt(sIdStr);
        const s = state.tapes[c as TapeColor]?.slots.find(sl => sl.id === sId);
        if (s && s.fileId) {
          fileIds.push(s.fileId);
          sourceKeys.push(key);
        }
      });

      if (fileIds.length > 0) {
        e.dataTransfer.setData('application/x-spotykach-bulk-ids', JSON.stringify(fileIds));
        e.dataTransfer.setData('application/x-spotykach-bulk-source-slots', JSON.stringify(sourceKeys));
      }
    }

    // Standard Single File Data
    e.dataTransfer.setData('application/x-spotykach-file-id', slot.fileId);
    e.dataTransfer.setData('application/x-spotykach-source', 'slot');
    e.dataTransfer.setData('application/x-spotykach-slot-id', slot.id.toString());
    e.dataTransfer.setData('application/x-spotykach-slot-color', color);
    e.dataTransfer.effectAllowed = 'copyMove';

    // Polyfill Fallback: Serialize ALL data to JSON
    // Note: We include bulk info here too if it exists, so the receiver handles it.
    const fileIds = selectedSlots.has(slotKey) ? (() => {
      const ids: string[] = [];
      const keys: string[] = [];
      selectedSlots.forEach(key => {
        const [c, sIdStr] = key.split('-');
        const sId = parseInt(sIdStr);
        const s = state.tapes[c as TapeColor]?.slots.find(sl => sl.id === sId);
        if (s && s.fileId) {
          ids.push(s.fileId);
          keys.push(key);
        }
      });
      return ids.length > 0 ? { ids, keys } : null;
    })() : null;

    e.dataTransfer.setData('text/plain', JSON.stringify({
      id: slot.fileId,
      source: 'slot',
      slotId: slot.id,
      slotColor: color,
      bulkIds: fileIds?.ids,
      bulkSourceKeys: fileIds?.keys
    }));
  };

  const handleSampleImport = async (url: string, name: string, origin?: string, license?: string) => {
    const slotTarget = targetSlotForUpload;
    const slotTargetTapeColor = currentTapeColor;
    if (slotTarget !== null) {
      if (isSlotSampleImportInFlightRef.current) return;
      isSlotSampleImportInFlightRef.current = true;
      setShowSampleBrowser(false);
      setTargetSlotForUpload(null);
    }

    setIsProcessing(true);
    setProgressMsg(`Downloading ${name}...`);
    try {
      // Use CORS mode for remote R2 assets to satisfy COEP requirements
      const response = await fetch(url, { mode: 'cors' });
      if (!response.ok) throw new Error("Network response was not ok");
      const blob = await response.blob();

      const { buffer, blob: processedBlob } = await audioEngine.loadAndProcessAudio(blob);

      const fileId = generateId();
      const versionId = generateId();

      const version: AudioVersion = {
        id: versionId,
        timestamp: Date.now(),
        description: 'Imported Sample',
        blob: processedBlob,
        duration: buffer.duration
      };

      const safeName = sanitizeFilename(name);

      if (safeName !== name) {
        showToast(`Renamed "${name}" to "${safeName}"`, 'info');
      }

      const newFile: FileRecord = {
        id: fileId,
        name: safeName.toUpperCase().replace(/\.[^/.]+$/, ""),
        originalName: name,
        versions: [version],
        currentVersionId: versionId,
        isParked: slotTarget === null, // Unassigned by default if not targeting a slot
        origin,
        license,
        sourceSamplePath: url
      };

      editProject(prev => {
        const nextFiles = { ...prev.files, [fileId]: newFile };

        if (slotTarget !== null) {
          const nextTapes = { ...prev.tapes };
          const tape = { ...nextTapes[slotTargetTapeColor] };
          const slots = [...tape.slots];
          const slotIndex = slots.findIndex(s => s.id === slotTarget);
          if (slotIndex >= 0) {
            slots[slotIndex] = { ...slots[slotIndex], fileId };
            tape.slots = slots;
            nextTapes[slotTargetTapeColor] = tape;
          }
          return { ...prev, files: nextFiles, tapes: nextTapes };
        }

        return { ...prev, files: nextFiles };
      });

      // Feedback toast
      showToast(`Imported ${name}`, 'success');

    } catch (e) {
      console.error(e);
      showToast("Error importing sample", 'error');
    } finally {
      if (slotTarget !== null) {
        isSlotSampleImportInFlightRef.current = false;
      }
      setIsProcessing(false);
      setProgressMsg('');
    }
  };

  // Generalized Bulk Import Handler for both Remote (URL) and Local (File) samples
  const handleBulkSampleImport = async (
    items: { url?: string; file?: File; name: string; origin?: string; license?: string }[],
    target: 'pool' | 'slots' | TapeColor,
    origin?: string,
    license?: string
  ) => {
    setIsProcessing(true);
    setProgressMsg(`Preparing to import ${items.length} sample(s)...`);

    try {
      const nextFiles = { ...state.files };
      const newFileIds: string[] = [];

      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        try {
          setProgressMsg(`Processing ${i + 1}/${items.length}: ${item.name}...`);
          
          let blob: Blob;
          if (item.file) {
            blob = item.file;
          } else if (item.url) {
            const response = await fetch(item.url, { mode: 'cors' });
            if (!response.ok) throw new Error("Download failed");
            blob = await response.blob();
          } else {
            continue;
          }

          const { buffer, blob: processedBlob } = await audioEngine.loadAndProcessAudio(blob);
          const fileId = generateId();
          const versionId = generateId();
          const safeName = sanitizeFilename(item.name);

          const version: AudioVersion = {
            id: versionId,
            timestamp: Date.now(),
            description: 'Bulk Imported Sample',
            blob: processedBlob,
            duration: buffer.duration
          };

          const newFile: FileRecord = {
            id: fileId,
            name: safeName.toUpperCase().replace(/\.[^/.]+$/, ""),
            originalName: item.name,
            versions: [version],
            currentVersionId: versionId,
            isParked: true, // Start as parked, will unpark if assigned to slot
            origin: item.origin || origin || (item.file ? 'Local Folder' : 'Sample Pack'),
            license: item.license ?? license,
            sourceSamplePath: item.url
          };

          nextFiles[fileId] = newFile;
          newFileIds.push(fileId);
        } catch (err) {
          console.error(`Failed to import ${item.name}:`, err);
          showToast(`Failed to import ${item.name}`, 'error');
        }
      }

      if (newFileIds.length === 0) {
        showToast("No samples were successfully imported.", 'error');
        return;
      }

      // ─── Phase 2: Assignment ───
      if (target === 'pool') {
        editProject(prev => ({ ...prev, files: nextFiles }));
        showToast(`Added ${newFileIds.length} sample(s) to pool`, 'success');
      } else {
        const nextTapes = { ...state.tapes };
        const targetTapeColor = target === 'slots' ? null : target as TapeColor;
        
        let assignedCount = 0;
        let currentTapeIdx = targetTapeColor ? TAPE_COLORS.indexOf(targetTapeColor) : 0;
        let currentSlotIdx = 0;
        const maxTapes = targetTapeColor ? currentTapeIdx + 1 : TAPE_COLORS.length;

        for (const fileId of newFileIds) {
          let assigned = false;
          while (currentTapeIdx < maxTapes) {
            const color = TAPE_COLORS[currentTapeIdx];
            let tape = nextTapes[color];
            
            // Clone tape lazily
            if (tape === state.tapes[color]) {
              tape = { ...tape, slots: [...tape.slots] };
              nextTapes[color] = tape;
            }

            while (currentSlotIdx < tape.slots.length) {
              if (tape.slots[currentSlotIdx].fileId === null) {
                tape.slots[currentSlotIdx] = { ...tape.slots[currentSlotIdx], fileId };
                nextFiles[fileId] = { ...nextFiles[fileId], isParked: false };
                assigned = true;
                assignedCount++;
                currentSlotIdx++;
                break;
              }
              currentSlotIdx++;
            }

            if (assigned) break;
            currentTapeIdx++;
            currentSlotIdx = 0;
          }
        }

        editProject(prev => ({ ...prev, files: nextFiles, tapes: nextTapes }));
        showToast(`Imported ${newFileIds.length} sample(s). Assigned ${assignedCount} to slots.`, 'success');
      }

    } catch (e: any) {
      console.error(e);
      showToast('Bulk import failed: ' + e.message, 'error');
    } finally {
      setIsProcessing(false);
      setProgressMsg('');
    }
  };

  // ─── Sample Mangler ───
  // Runs over the project: its source pool is filled from the slots and the pool,
  // and its results come back as project files.

  const openMangler = (slotId: number | null) => {
    setManglerTarget(slotId !== null ? { color: currentTapeColor, slotId } : null);
    setShowSampleBrowser(false);
    setShowBrowserChoiceModal(false);
    setTargetSlotForUpload(null);
    setShowMangler(true);
  };

  const closeMangler = () => {
    setShowMangler(false);
    setManglerTarget(null);
  };

  /** Slot files first, in tape order, then the rest of the pool. Only versions with audio. */
  const manglerFiles = useMemo<StudioSourceFile[]>(() => {
    if (!showMangler) return [];
    const ids: string[] = [];
    const seen = new Set<string>();
    for (const color of TAPE_COLORS) {
      for (const slot of state.tapes[color].slots) {
        if (slot.fileId && !seen.has(slot.fileId)) { seen.add(slot.fileId); ids.push(slot.fileId); }
      }
    }
    for (const id of Object.keys(state.files)) if (!seen.has(id)) ids.push(id);
    return ids.flatMap(id => {
      const file = state.files[id];
      const version = file?.versions.find(v => v.id === file.currentVersionId);
      if (!file || !version?.blob) return [];
      return [{
        fileId: file.id, versionId: version.id, name: file.name, blob: version.blob,
        duration: version.duration, origin: file.origin, license: file.license,
      }];
    });
  }, [showMangler, state.files, state.tapes]);

  /** The first file fills the slot the mangler was opened from, if it is still empty; the rest are parked. */
  const handleManglerAdd = (files: FileRecord[]) => {
    if (files.length === 0) return;
    const target = manglerTarget;
    editProject(prev => {
      const nextFiles = { ...prev.files };
      for (const f of files) nextFiles[f.id] = f;
      if (!target) return { ...prev, files: nextFiles };
      const tape = prev.tapes[target.color];
      const index = tape.slots.findIndex(s => s.id === target.slotId);
      if (index < 0 || tape.slots[index].fileId) return { ...prev, files: nextFiles };
      const slots = [...tape.slots];
      slots[index] = { ...slots[index], fileId: files[0].id };
      nextFiles[files[0].id] = { ...files[0], isParked: false };
      return { ...prev, files: nextFiles, tapes: { ...prev.tapes, [target.color]: { ...tape, slots } } };
    });
    setManglerTarget(null);
  };

  // ─── Recording ───
  // The Record window from an empty slot, the Project Pool, the editor or the user
  // library. Each cut comes back as a new project file, or a new user library file.

  const openRecorder = (from: RecordFrom) => {
    setRecordFrom(from);
    setKeepReplacedFile(true);
    recordClaimed.current.clear();
    // The empty slot's chooser hands over to the window. The library and the
    // editor stay open under it, so the browser keeps its target slot.
    if (from.kind === 'slot' || from.kind === 'pool') {
      setShowBrowserChoiceModal(false);
      setTargetSlotForUpload(null);
    }
  };

  /** The tape cuts go to, and the first empty slot on it from `fromId` on, then before it. */
  const recordTape = recordFrom?.kind === 'slot' || recordFrom?.kind === 'editor' ? recordFrom.color : currentTapeColor;
  const nextEmptySlot = (fromId = 1): number | null => {
    const empty = state.tapes[recordTape].slots
      .filter(s => !s.fileId && !recordClaimed.current.has(`${recordTape}:${s.id}`)).map(s => s.id);
    return empty.find(id => id >= fromId) ?? empty[0] ?? null;
  };
  const recordFromSlotId = recordFrom?.kind === 'slot' ? recordFrom.slotId : undefined;

  const recordTargets: RecordTarget[] = (() => {
    if (!recordFrom) return [];
    const library: RecordTarget = { id: 'library', label: 'Save to User Library', keepsOpen: true, library: true };
    if (recordFrom.kind === 'library') {
      return [{ ...library, primary: true }, { id: 'pool', label: 'Add to Project Pool', keepsOpen: true }];
    }
    if (recordFrom.kind === 'editor') {
      return [
        { id: 'replace', label: "Replace this slot's file", primary: true, slot: true },
        { id: 'pool', label: 'Send to Project Pool', keepsOpen: true },
        library,
      ];
    }
    const next: RecordTarget = {
      id: 'next', label: 'Assign to next empty slot', keepsOpen: true, slot: true,
      disabledReason: nextEmptySlot(recordFromSlotId) === null ? `No empty slot on the ${recordTape} tape.` : undefined,
    };
    if (recordFrom.kind === 'pool') return [{ id: 'pool', label: 'Add to Project Pool', primary: true, keepsOpen: true }, next, library];
    const filled = !!state.tapes[recordFrom.color].slots.find(s => s.id === recordFrom.slotId)?.fileId;
    return [
      { id: 'slot', label: 'Assign to this slot', primary: true, slot: true, disabledReason: filled ? 'This slot has a file now.' : undefined },
      next,
      { id: 'pool', label: 'Send to Project Pool', keepsOpen: true },
      library,
    ];
  })();

  /** What the editor's Replace takes out of the slot, for the window's banner. */
  const replacedFile = recordFrom?.kind === 'editor' ? state.files[recordFrom.fileId] : undefined;
  const recordBanner = recordFrom?.kind === 'editor' && replacedFile ? (
    <ReplaceNotice
      action="Replace this slot's file"
      fileName={replacedFile.name}
      place={`${recordFrom.color} slot ${recordFrom.slotId}`}
      pool="the Project Pool"
      versions={replacedFile.versions.length}
      scope="the project"
      stays={usedInAnotherSlot(state.tapes, recordFrom) ? `${replacedFile.name} stays in the project: another slot uses it.` : undefined}
      editsLost={isEditorDirty}
      keep={keepReplacedFile}
      onKeepChange={setKeepReplacedFile}
    />
  ) : undefined;

  /** Names a cut must not take: the project's files and the user library's. */
  const recordTakenNames = useMemo(() => recordFrom ? [
    ...Object.values(state.files).map(f => `${f.name.replace(/\.[^/.]+$/, '')}.wav`),
    ...Object.values(userLibrary.files).map(f => f.name),
  ] : [], [recordFrom, state.files, userLibrary.files]);

  /**
   * The editor's Replace: the cut becomes a new file with a new id, and the slot
   * points to it. The old file keeps its history and goes to the pool, or leaves
   * the project with the box cleared. A file another slot uses stays as it is.
   */
  const replaceSlotFile = (from: Extract<RecordFrom, { kind: 'editor' }>, cut: RecordedCut): string => {
    // A rejection keeps the take in the window, so the cut can still go to the pool.
    if (state.tapes[from.color].slots.find(s => s.id === from.slotId)?.fileId !== from.fileId) {
      throw new Error('the slot holds another file now');
    }
    const file = fileFromCut(cut, 'project', false);
    const keep = keepReplacedFile;
    editProject(prev => {
      const files = { ...prev.files, [file.id]: file };
      if (files[from.fileId] && !usedInAnotherSlot(prev.tapes, from)) {
        if (keep) files[from.fileId] = { ...files[from.fileId], isParked: true };
        else delete files[from.fileId];
      }
      const tape = prev.tapes[from.color];
      return {
        ...prev,
        files,
        tapes: { ...prev.tapes, [from.color]: { ...tape, slots: tape.slots.map(s => s.id === from.slotId ? { ...s, fileId: file.id } : s) } },
      };
    }, `cut:${gesture.current}`);
    return `${from.color} tape, slot ${from.slotId}`;
  };

  const handleRecordedCut = async (targetId: string, cut: RecordedCut): Promise<string> => {
    if (targetId === 'replace' && recordFrom?.kind === 'editor') return replaceSlotFile(recordFrom, cut);
    if (targetId === 'library') {
      const folder = matchFolderCase(cut.folder ?? '', Object.values(userLibrary.files));
      const file = fileFromCut({ ...cut, folder }, 'library', true);
      setUserLibrary(prev => ({ ...prev, files: { ...prev.files, [file.id]: file } }));
      return 'User Library';
    }
    if (targetId === 'pool') {
      const file = fileFromCut(cut, 'project', true);
      editProject(prev => ({ ...prev, files: { ...prev.files, [file.id]: file } }), `cut:${gesture.current}`);
      return 'Project Pool';
    }
    const slotId = targetId === 'slot' ? recordFromSlotId : nextEmptySlot(recordFromSlotId);
    if (slotId === undefined || slotId === null) throw new Error(`no empty slot on the ${recordTape} tape`);
    const file = fileFromCut(cut, 'project', false);
    const color = recordTape;
    recordClaimed.current.add(`${color}:${slotId}`);
    editProject(prev => {
      const tape = prev.tapes[color];
      // Filled since the click: keep the cut in the pool rather than replace a file.
      if (tape.slots.find(s => s.id === slotId)?.fileId) {
        return { ...prev, files: { ...prev.files, [file.id]: { ...file, isParked: true } } };
      }
      return {
        ...prev,
        files: { ...prev.files, [file.id]: file },
        tapes: { ...prev.tapes, [color]: { ...tape, slots: tape.slots.map(s => s.id === slotId ? { ...s, fileId: file.id } : s) } },
      };
    }, `cut:${gesture.current}`);
    return `${color} tape, slot ${slotId}`;
  };

  const handleOpenSyncModal = async (
    mode: 'push' | 'import' = 'push',
    /** Another project than the open one (just created), and the preset to start on. */
    open: { state?: AppState; projectName?: string; preset?: import('./components/ExportPreviewModal').QuickPreset; source?: CardSource } = {},
  ) => {
    // With USB on, the chosen route opens even without a card folder: the modal
    // says so and offers Change SD or USB.
    const source = open.source ?? cardSource;
    if (source === 'reader' && !sdHandle && !usbEnabled) return;
    if (source === 'usb') preloadUsb();
    setIsProcessing(true);
    setProgressMsg(mode === 'push' ? 'Scanning SK slot differences...' : 'Scanning SK folder on SD...');
    try {
      const diff = await scanSyncDiff(open.state ?? state, source);
      setSyncModalState({
        isOpen: true, projectName: open.projectName ?? currentProjectName ?? '', diff,
        defaultMode: mode, defaultPreset: open.preset,
      });
    } catch (e: any) {
      showToast('SK scan failed: ' + e.message, 'error');
    } finally {
      setIsProcessing(false);
      setProgressMsg('');
    }
  };

  /**
   * Applies a sync: pulls (downloads over USB) and pools card files, then builds
   * the card, in the transfer window. `baseState` is the project the imports land
   * in: the open one, or a project created a moment ago, before React re-renders.
   */
  const runSync = async (
    projectName: string | undefined,
    syncDiff: import('./utils/importUtils').SyncDiff | null | undefined,
    decisions: Record<string, import('./components/ExportPreviewModal').LegacyDecision>,
    options: ExportOptions,
    importDecisions: Record<string, import('./components/ExportPreviewModal').ImportDecision>,
    baseState: AppState = state,
    source: CardSource = cardSource,
  ) => {

    if (!workHandle || !projectName) return;

    setIsProcessing(true);
    setProgressMsg(`Syncing ${projectName}...`);

    // Every slot this sync moves, for the transfer window.
    const MB = (n: number) => `${(n / 1024 / 1024).toFixed(1)} MB`;
    const slotText = (slot: string) => slot.replace(/^([A-Za-z]+)(\d+)$/, '$1 $2');
    const localName = (slot: string) => syncDiff?.slots[slot]?.localFile?.name ?? slot;
    /** The device holds 42 s; a longer version goes to the card cut there, and the project keeps it whole. */
    const cutNote = (slot: string, cut: { fromFrames: number; toFrames: number }) =>
      `  ${slotText(slot)}: ${(cut.fromFrames / 48000).toFixed(1)} s, cut to ${(cut.toFrames / 48000).toFixed(1)} s on the card (the device plays no more). The project keeps the whole file.`;
    const localSize = (slot: string) => {
      const lf = syncDiff?.slots[slot]?.localFile;
      return lf?.versions.find(v => v.id === lf.currentVersionId)?.blob?.size ?? 0;
    };
    const cardName = (slot: string) => {
      const sd = syncDiff?.slots[slot];
      return sd?.remoteMeta?.name ?? sd?.remote?.name ?? sd?.remote?.fileName ?? slot;
    };
    const signal = transfer.start(`Syncing ${projectName}`, source, [
      ...Object.entries(importDecisions).map(([slot, dec]) => ({
        slot, direction: 'down' as const, name: cardName(slot),
        bytes: syncDiff?.slots[slot]?.remote?.size ?? dec.file?.size ?? 0,
      })),
      ...Object.entries(decisions).filter(([slot, d]) => slot !== 'config' && slot !== 'notes' && d !== 'skip').map(([slot, d]) => ({
        slot, direction: d === 'delete' ? 'delete' as const : 'up' as const,
        name: d === 'delete' ? cardName(slot) : localName(slot),
        bytes: d === 'delete' ? 0 : localSize(slot),
      })),
    ]);
    const started = new Map<string, number>();
    const rate = (slot: string, bytes: number) => {
      const seconds = (Date.now() - (started.get(slot) ?? Date.now())) / 1000;
      return seconds >= 0.5 ? ` in ${seconds.toFixed(1)} s (${Math.round(bytes / 1024 / seconds)} KB/s)` : '';
    };

      try {
        const { loadProjectFromDirectory, verifyProjectBlobs } = await import('./utils/exportUtils');
        const projectState = await loadProjectFromDirectory(projectName, workHandle, (msg) => setProgressMsg(msg || 'Loading...'));

        // 1. Verify Blobs (Pre-sync check for NotReadableError)
        const unreadable = await verifyProjectBlobs(projectState);
        if (unreadable.length > 0) {
          const fileList = unreadable.map(u => u.fileName).slice(0, 3).join(', ') + (unreadable.length > 3 ? '...' : '');
          showToast(`Unreadable files detected: ${fileList}. Please refresh or re-link project folder.`, 'error');
          transfer.close();
          setIsProcessing(false);
          setProgressMsg('');
          return;
        }

        // 2. Prepare decisions and state
        const finalDecisions = { ...decisions };
        if (options.includeConfig && options.configDecision === 'push_to_sk') {
          finalDecisions['config'] = 'export';
        }

        const TAPE_COLORS_ORDERED = ['Blue', 'Green', 'Pink', 'Red', 'Turquoise', 'Yellow'] as const;
        // Deep-clone state to mutate safely for imports
        const newState = JSON.parse(JSON.stringify(baseState)) as typeof baseState;
        for (const [id, fr] of Object.entries(baseState.files)) {
          if (newState.files[id]) newState.files[id].versions = fr.versions;
        }

        // Slots the diff found already holding what the project would write (over USB,
        // by building the file): record them, so the next diff ties them by the snapshot.
        const adopted = Object.values(syncDiff?.slots ?? {}).filter(sd =>
          sd.adopt && newState.tapes[sd.color]?.slots[sd.index]?.fileId === sd.adopt.fileId);
        if (adopted.length > 0) {
          newState.cardSnapshot = {
            updatedAt: new Date().toISOString(),
            totalKiB: syncDiff?.cardTotalKiB ?? newState.cardSnapshot?.totalKiB,
            slots: { ...(newState.cardSnapshot?.slots ?? {}), ...Object.fromEntries(adopted.map(sd => [sd.slotId, sd.adopt!])) },
          };
          setState(prev => ({ ...prev, cardSnapshot: newState.cardSnapshot }));
        }

        // ─── PHASE A: IMPORT / POOL (Read from SD) ───
        const importEntries = Object.entries(importDecisions);
        if (importEntries.length > 0) {
          setProgressMsg('Preserving & Importing SK files...');

          // Verification check for import files
          for (const [slotId, dec] of importEntries) {
            if (!dec.file) continue;
            try {
              await dec.file.slice(0, 1).arrayBuffer();
            } catch (e: any) {
              throw new Error(`SD file unreadable: ${dec.file.name || slotId}. Hardware connection may have been interrupted.`);
            }
          }

          const { v4: uuidv4 } = await import('uuid');
          const { readWavMetadata } = await import('./utils/importUtils');
          // Over USB the card files aren't at hand: download each one now.
          const usbCard = source === 'usb' ? await cardFor('usb') : null;
          if (source === 'usb' && !usbCard) throw new Error('Spotykach is not connected. Connect it and try again.');

          for (const [slotId, dec] of importEntries) {
            signal.throwIfAborted();
            started.set(slotId, Date.now());
            transfer.update(slotId, 'down', { status: 'active', fraction: 0 });
            let cardFile = dec.file;
            if (!cardFile && usbCard) {
              cardFile = await usbCard.readFile(dec.color as TapeColor, dec.slotIndex,
                (fraction) => transfer.update(slotId, 'down', { fraction }), signal);
            }
            if (!cardFile) {
              transfer.update(slotId, 'down', { status: 'skipped' });
              continue;
            }
            transfer.update(slotId, 'down', { status: 'done', fraction: 1, bytes: cardFile.size });
            transfer.log(`↓ ${slotText(slotId)}  ${cardName(slotId)}  ${MB(cardFile.size)}${usbCard ? rate(slotId, cardFile.size) : ''}`);
            const arrayBuffer = await cardFile.arrayBuffer();
            const blob = new Blob([arrayBuffer], { type: cardFile.type || 'audio/wav' });
            // The original name (INAM) when the card file has one, not `1.WAV`.
            const fileName = (await readWavMetadata(blob))?.name || cardFile.name || `${slotId}.wav`;

            const versionId = uuidv4();
            const fileId = uuidv4();
            const version = {
              id: versionId,
              timestamp: Date.now(),
              description: `Imported from SK (${slotId})`,
              blob,
              duration: 0,
              processing: [] as ('normalized' | 'trimmed' | 'looped')[],
            };
            const fileRecord = {
              id: fileId,
              name: fileName,
              originalName: fileName,
              versions: [version],
              currentVersionId: versionId,
              isParked: true,
              origin: 'SK Import',
            };
            newState.files[fileId] = fileRecord;

            if (dec.pullToSlot) {
              const color = dec.color as typeof TAPE_COLORS_ORDERED[number];
              const slotIdx = dec.slotIndex - 1;
              if (newState.tapes[color]?.slots[slotIdx] != null) {
                newState.tapes[color].slots[slotIdx].fileId = fileId;
                fileRecord.isParked = false;
                // The slot now holds what the project has: record it like a write, so the
                // next diff recognises it instead of offering to overwrite and pool it.
                const imported = await importedSnapshotSlot(fileId, blob, syncDiff?.slots[slotId]?.remote, source === 'usb' ? 'usb' : 'reader');
                if (imported) {
                  newState.cardSnapshot = {
                    updatedAt: imported.writtenAt,
                    totalKiB: newState.cardSnapshot?.totalKiB,
                    slots: { ...(newState.cardSnapshot?.slots ?? {}), [slotId]: imported },
                  };
                }
              }
            }
          }
        }

        // The card's settings into the project, with or without a slot to import.
        const cardConfigText = options.includeConfig && options.configDecision === 'pull_to_slot'
          ? syncDiff?.config?.remoteConfigText : undefined;
        if (cardConfigText) {
          const { parseConfigText } = await import('./utils/exportUtils');
          const parsedConfig = parseConfigText(cardConfigText);
          if (parsedConfig) {
            newState.projectConfig = parsedConfig;
            transfer.log('↓ config.txt  settings taken into the project');
          } else {
            transfer.log("config.txt on the card can't be read. The project keeps its settings.", 'warn');
          }
        }

        if (importEntries.length > 0 || cardConfigText) {
          // Commit state change early so export reflects the new slots if needed
          // Though exportSDStructure uses projectState (shallow clone of current state), 
          // we'll update it here to be sure. Counts as an unsaved change: the project on
          // disk doesn't have what came from the card yet.
          editProject(() => newState);
        }

        // ─── PHASE B: EXPORT / BUILD (Write to SD) ───
        const hasPushDecisions = Object.values(decisions).some(d => d !== 'skip');
        if (hasPushDecisions || (options.includeConfig && options.configDecision === 'push_to_sk')) {
          const card = await cardFor(source);
          if (!card) throw new Error(source === 'usb'
            ? 'Spotykach is not connected. Connect it and try again.'
            : "Hardware folder access lost. Please re-select SD folder.");

          const { exportSDStructure } = await import('./utils/exportUtils');
          const cardSnapshot = await exportSDStructure(newState, { // Use newState which includes pooled files
            card,
            directWrite: true,
            smartSync: options.skMode === 'overwrite',
            skMode: options.skMode,
            userLibrary: userLibrary,
            mirrorProjectToSD: getDurabilityPrefs().mirrorProjectsToSD,
            destinationHandle: sdHandle ?? undefined,
            workHandle: workHandle,
            projectName: projectName,
            syncDecisions: finalDecisions,
            includeConfig: options.includeConfig,
            forceOverwrite: options.forceOverwrite,
            onConvert: convertAudioToWav,
            signal,
            onSlot: (e) => {
              if (e.phase === 'start') {
                started.set(e.slot, Date.now());
                transfer.update(e.slot, 'up', { status: 'active', fraction: 0 });
              } else if (e.phase === 'progress') {
                transfer.update(e.slot, 'up', { fraction: e.fraction ?? 0 });
              } else if (e.phase === 'done') {
                transfer.update(e.slot, 'up', { status: 'done', fraction: 1, bytes: e.bytes });
                transfer.log(`↑ ${slotText(e.slot)}  ${localName(e.slot)}  ${MB(e.bytes ?? 0)}${rate(e.slot, e.bytes ?? 0)}`);
                if (e.cut) transfer.log(cutNote(e.slot, e.cut));
              } else if (e.phase === 'skipped') {
                transfer.update(e.slot, 'up', { status: 'skipped', bytes: e.bytes });
                transfer.log(`= ${slotText(e.slot)}  ${localName(e.slot)}  already on the card`);
                if (e.cut) transfer.log(cutNote(e.slot, e.cut));
              } else if (e.phase === 'deleted') {
                transfer.update(e.slot, 'delete', { status: 'done' });
                transfer.log(`× ${slotText(e.slot)}  removed from the card`);
              }
            },
          }, (msg, _p) => setProgressMsg(msg || 'Pushing to SK...'));
          // Project data like any other: left unsaved so the next save keeps it.
          if (cardSnapshot) setState(prev => ({ ...prev, cardSnapshot }));
        }

        transfer.log('Sync complete.', 'ok');
        transfer.finish();
        scanProjects(workHandle, sdHandle);
        if (source === 'usb') void usbSession.refreshInfo();
        // ── Background SK snapshot (non-blocking, opt-in per build) ──
        if (options.skSnapshot && source === 'reader' && workHandle && sdHandle && projectName) {
          createSKBackup(projectName, workHandle, sdHandle)
            .then(() => {
              if (currentProjectName === projectName) {
                scanSKBackups(projectName, workHandle!);
              }
            })
            .catch(e => console.warn('SK backup error (non-fatal):', e));
        }
      } catch (e: any) {
        if (signal.aborted) {
          transfer.log('Cancelled. Slots already written stay on the card; the slot being written keeps its old file.', 'warn');
          transfer.finish();
        } else {
          console.error(e);
          transfer.log(`Error: ${e.message}`, 'error');
          transfer.finish(e.message);
        }
      } finally {
        setIsProcessing(false);
        setProgressMsg('');
      }
  };

  /**
   * Every card slot into its place in an empty project, without the review: there
   * is nothing in the project to weigh it against.
   */
  const importWholeCard = async (source: CardSource, projectState: AppState, projectName: string) => {
    setIsProcessing(true);
    setProgressMsg('Reading the card...');
    let diff: import('./utils/importUtils').SyncDiff;
    try {
      diff = await scanSyncDiff(projectState, source);
    } catch (e) {
      showToast('Could not read the card: ' + (e instanceof Error ? e.message : String(e)), 'error');
      setIsProcessing(false);
      setProgressMsg('');
      return;
    }
    const importDecisions: Record<string, import('./components/ExportPreviewModal').ImportDecision> = {};
    const decisions: Record<string, import('./components/ExportPreviewModal').LegacyDecision> = {};
    for (const sd of Object.values(diff.slots)) {
      decisions[sd.slotId] = 'skip';
      if (sd.status === 'REMOTE_ONLY') {
        importDecisions[sd.slotId] = { pullToSlot: true, toPool: false, file: sd.remoteFile ?? null, color: sd.color, slotIndex: sd.index + 1 };
      }
    }
    if (!Object.keys(importDecisions).length) {
      setIsProcessing(false);
      setProgressMsg('');
      showToast('The card has no slots in use.', 'neutral');
      return;
    }
    // Over USB the diff only has a card config.txt when the firmware reaches it.
    const takeConfig = diff.config?.status === 'REMOTE_ONLY';
    const options: ExportOptions = {
      preset: 'merge',
      moveDisplacedToPool: false,
      conflictMode: 'manual',
      skMode: 'overwrite',
      configDecision: takeConfig ? 'pull_to_slot' : 'skip',
      includeConfig: takeConfig,
      forceOverwrite: false,
      skSnapshot: false,
    };
    await runSync(projectName, diff, decisions, options, importDecisions, projectState, source);
  };

  const missingFileIds = useMemo(() => new Set((missingFilesWarning || []).map(a => a.fileId)), [missingFilesWarning]);

  const showSetupWizard = isWelcomeActive && !workHandle && !isAutoRestoring;

  return (
    <ErrorBoundary>
      {/* Deciding whether a restore is possible. Neither screen is correct yet. */}
      {isWelcomeActive && !workHandle && isAutoRestoring && (
        <div className="h-screen w-full flex items-center justify-center bg-synthux-main text-gray-500">
          <Loader size={20} className="animate-spin" />
        </div>
      )}

      {showSetupWizard && (
        <SetupWizard
          onComplete={async (work, backup, projectName) => {
            setWorkHandle(work);
            setBackupHandle(backup || null);
            setIsWelcomeActive(false);
            showToast("Workspace Configured!", 'success');

            // Save handles
            saveDirectoryHandle('work', work);
            if (backup) saveDirectoryHandle('sd', backup);

            // Auto-scan projects
            await handleSmartScan(work);

            if (projectName) {
              await handleCreateEmptyProject(projectName, work);
            } else {
              setShowProjectManager(true);
            }
          }}
          // The wizard said what working in the browser means on its own screen.
          onSkip={() => setIsWelcomeActive(false)}
          restorableHandles={restorableHandles}
          onRestore={handleRestoreSession}
        />
      )}

      {/* The wizard covers everything, so the way back to the hub has to sit above it. */}
      {showSetupWizard && onExitToHub && (
        <button
          onClick={onExitToHub}
          className="fixed top-4 left-4 z-[110] flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-white/15 bg-black/50 backdrop-blur text-[11px] font-bold uppercase tracking-wider text-gray-300 hover:text-white hover:bg-white/10 transition-all"
        >
          <ChevronLeft size={14} strokeWidth={2.5} />
          Hub
        </button>
      )}

      {(!isWelcomeActive || workHandle) && (
        <div className="flex h-screen bg-synthux-main text-white font-sans overflow-hidden noise-texture">

          {/* Sidebar Tape Selector */}
          <TapeSelector
            currentTape={currentTapeColor}
            isAllView={viewMode === 'all'}
            onSelect={(color) => {
              setCurrentTapeColor(color);
              setViewMode('single');
            }}
            onToggleAllView={() => setViewMode('all')}
            onDropOnTape={handleTapeDrop}
            onDropOnViewAll={handleDropOnViewAll}
            onOpenLogs={() => setIsLogModalOpen(true)}
          />

          {/* Duplicates Banner */}


          {/* Main Content Area */}
          <div className="flex-1 flex flex-col min-h-0 relative">
            {/* DEBUGGER REMOVED - See docs/debugging/README.md */}

            {/* Header */}
            <header className="h-14 border-b border-gray-800 flex items-center justify-between px-4 bg-synthux-panel shrink-0 gap-4">

              {/* LEFT — Logo + Context (Now just Logo + Name) */}
              <div className="flex items-center gap-3 min-w-0 shrink-0">
                {onExitToHub && (
                  <button
                    // Leaving Studio unmounts it, so this is a real exit — it has to
                    // ask the same question every other project-losing action asks.
                    onClick={() => checkUnsavedChanges(onExitToHub, {
                      offerSave: true,
                      consequence: `Going back to the hub closes "${currentProjectName || 'the open project'}".`,
                      proceedLabel: 'Leave without saving',
                    })}
                    title="Back to the hub"
                    className="flex items-center px-1.5 py-1.5 rounded-md text-gray-500 hover:text-white hover:bg-white/5 transition-colors shrink-0"
                  >
                    <ChevronLeft size={16} strokeWidth={2.5} />
                  </button>
                )}
                <img src={logoImg} alt="Spotykach Logo" className="h-8 w-auto object-contain shrink-0" />
                <span className="text-lg font-bold tracking-tight bg-gradient-to-r from-synthux-orange to-synthux-yellow bg-clip-text text-transparent hidden min-[1180px]:block font-header leading-none">
                  Spotykach WAV.builder
                </span>
              </div>

              {/* HIDDEN INPUTS */}
              <input type="file" ref={singleFileInputRef} onChange={(e) => {
                if (e.target.files && targetSlotForUpload !== null) {
                  handleSlotDrop(targetSlotForUpload, e.target.files, currentTapeColor);
                }
                setTargetSlotForUpload(null);
                if (singleFileInputRef.current) singleFileInputRef.current.value = '';
              }} className="hidden" />

              {/* MIDDLE / RIGHT — Action buttons grouped */}
              <div className="flex items-center gap-1.5 shrink-0 ml-auto">

                {/* Project Notes — Prominent as requested */}
                <button
                  onClick={() => setShowProjectNotes(!showProjectNotes)}
                  title="Project Notes"
                  className={`flex items-center gap-2 px-3 py-1.5 rounded-lg border transition-all text-[11px] font-bold uppercase tracking-wider
                    ${showProjectNotes ? 'border-synthux-blue text-white bg-synthux-blue/10 shadow-[0_0_10px_rgba(71,113,249,0.2)]' : 'border-white/10 text-gray-400 hover:text-white hover:bg-white/5'}
                  `}
                >
                  <StickyNote size={14} strokeWidth={2.5} />
                  <span className="hidden lg:inline">Notes</span>
                </button>

                <div className="h-5 w-px bg-gray-800 mx-0.5" />

                {/* config.txt */}
                <button onClick={() => setShowConfigModal(true)} title="config.txt Settings"
                  className={`flex items-center gap-1.5 px-2 py-1.5 rounded-md transition-colors ${showConfigModal ? 'text-white bg-white/10' : 'text-gray-500 hover:text-white hover:bg-white/5'}`}>
                  <div className="w-4 h-4 shrink-0">
                    <img src={tapeIcon} alt="Config" className="w-full h-full opacity-60 invert group-hover:opacity-100" />
                  </div>
                  <span className="text-[10px] font-bold uppercase tracking-widest hidden lg:inline">config.txt</span>
                </button>

                <div className="h-5 w-px bg-gray-800 mx-0.5" />

                {/* Card: the route (USB on only) and Import / Build */}
                {usbEnabled ? (
                  <div className="flex items-stretch rounded-lg border border-orange-500/30 overflow-hidden">
                    <div role="group" aria-label="Reach the card through" className="flex items-center gap-0.5 p-0.5 bg-black/30">
                      <button
                        onClick={() => openCardRoute('reader')}
                        aria-pressed={cardSource === 'reader'}
                        title={sdHandle ? `Card reader: ${sdHandle.name}` : 'Card reader: the SD card in this computer'}
                        className={`flex items-center gap-1 px-2 py-1 rounded-md text-[10px] font-bold uppercase tracking-wider transition-colors ${cardSource === 'reader' ? 'bg-orange-500/20 text-orange-300' : 'text-gray-500 hover:text-white'}`}
                      >
                        <RiSdCardMiniLine size={13} />
                        <span className="hidden xl:inline">SD</span>
                      </button>
                      <button
                        onClick={() => openCardRoute('usb')}
                        aria-pressed={cardSource === 'usb'}
                        title={usb.backend ? 'USB: Spotykach connected' : 'USB: Spotykach through its rear USB port'}
                        className={`flex items-center gap-1 px-2 py-1 rounded-md text-[10px] font-bold uppercase tracking-wider transition-colors ${cardSource === 'usb' ? 'bg-orange-500/20 text-orange-300' : 'text-gray-500 hover:text-white'}`}
                      >
                        <Usb size={13} />
                        <span className="hidden xl:inline">USB</span>
                        {usb.backend && <span className="w-1.5 h-1.5 rounded-full bg-green-400" aria-label="connected" />}
                      </button>
                    </div>
                    <button
                      onClick={openImportBuild}
                      className="flex items-center gap-1.5 px-3 border-l border-orange-500/30 text-orange-400 hover:text-white hover:bg-orange-500/15 transition-all text-[11px] font-bold uppercase tracking-wider"
                      title={cardSource === 'usb' ? 'Import / Build over USB' : 'Import / Build with the card reader'}
                    >
                      <span className="hidden sm:inline">Import / Build</span>
                      <span className="sm:hidden">Sync</span>
                    </button>
                  </div>
                ) : sdHandle && (
                  <button
                    onClick={openImportBuild}
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-orange-500/30 text-orange-400 hover:text-white hover:bg-orange-500/15 hover:border-orange-500/50 transition-all text-[11px] font-bold uppercase tracking-wider"
                    title="Sync with SD Card (Import/Build)"
                  >
                    <RiSdCardMiniLine size={14} />
                    <span className="hidden sm:inline">Import / Build SD</span>
                  </button>
                )}
                <div className="h-5 w-px bg-gray-800 mx-0.5" />

                {/* Undo and redo of the slots and the pool */}
                <div className="relative flex items-center">
                  <button
                    onClick={() => goSteps(-1)}
                    disabled={!undoStep}
                    aria-label="Undo on the tapes"
                    title={undoStep ? `Undo: ${undoStep.label} (Ctrl+Z)` : 'Nothing to undo on the tapes'}
                    className="p-1.5 rounded-md text-gray-400 hover:text-white hover:bg-white/5 transition-colors disabled:opacity-30 disabled:hover:bg-transparent disabled:hover:text-gray-400"
                  >
                    <Undo2 size={15} />
                  </button>
                  <button
                    onClick={() => goSteps(1)}
                    disabled={!redoStep}
                    aria-label="Redo on the tapes"
                    title={redoStep ? `Redo: ${redoStep.label} (Ctrl+Shift+Z)` : 'Nothing to redo on the tapes'}
                    className="p-1.5 rounded-md text-gray-400 hover:text-white hover:bg-white/5 transition-colors disabled:opacity-30 disabled:hover:bg-transparent disabled:hover:text-gray-400"
                  >
                    <Redo2 size={15} />
                  </button>
                  <button
                    onClick={() => setShowUndoList(open => !open)}
                    aria-expanded={showUndoList}
                    aria-label="List of steps on the tapes"
                    title="All steps to undo and redo"
                    className={`py-2 px-0.5 rounded-md hover:text-white hover:bg-white/5 transition-colors ${showUndoList ? 'text-white bg-white/10' : 'text-gray-400'}`}
                  >
                    <ChevronDown size={11} className={showUndoList ? 'rotate-180' : ''} />
                  </button>
                  {/* Stays open and lets the slots shine through, to see what each step did. */}
                  {showUndoList && (
                    <div role="region" aria-label="Steps on the tapes"
                      className="absolute right-0 top-full mt-3 z-40 w-72 max-h-[60vh] flex flex-col rounded-xl border border-white/15 bg-black/65 shadow-2xl">
                      <div className="flex items-center justify-between pl-3.5 pr-2 py-1.5 border-b border-white/10">
                        <h3 className="text-[11px] font-bold uppercase tracking-wider text-gray-300">Steps</h3>
                        <button onClick={() => setShowUndoList(false)} aria-label="Close the list of steps" className="p-1 rounded-md text-gray-400 hover:text-white hover:bg-white/10 transition-colors">
                          <X size={14} />
                        </button>
                      </div>
                      <div className="min-h-0 overflow-y-auto custom-scrollbar p-1.5">
                        <UndoList
                          undo={undoSteps.map(s => ({ label: s.label, tag: savedTag(s.id) })).reverse()}
                          redo={redoSteps.map(s => ({ label: s.label, tag: savedTag(s.id) }))}
                          start={{ label: 'Before these steps', tag: savedTag(projectSteps.base) }}
                          onGo={goSteps}
                        />
                      </div>
                    </div>
                  )}
                </div>

                {/* Save */}
                <button
                  onClick={handleSaveProject}
                  title={hasUnsavedChanges || isEditorDirty ? `Save ${currentProjectName || 'Project'} (unsaved changes)` : `Save ${currentProjectName || 'Project'}`}
                  className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-[11px] font-bold uppercase tracking-wider transition-all ${hasUnsavedChanges || isEditorDirty
                    ? 'border-yellow-500/50 text-yellow-300 bg-yellow-500/10 hover:bg-yellow-500/20 shadow-[0_0_10px_rgba(234,179,8,0.1)]'
                    : 'border-white/10 text-gray-400 hover:text-white hover:bg-white/5'
                    } ${(hasUnsavedChanges || isEditorDirty) ? 'animate-[pulse_2s_cubic-bezier(0.4,0,0.6,1)_infinite]' : ''}`}
                >
                  <Save size={13} strokeWidth={2.5} />
                  <span className="hidden sm:inline">Save</span>
                  {(hasUnsavedChanges || isEditorDirty) && <span className="w-1.5 h-1.5 rounded-full bg-yellow-400 animate-pulse border border-yellow-500/50" />}
                </button>

                <div className="h-5 w-px bg-gray-800 mx-0.5" />

                {/* Project Dropdown */}
                <Dropdown
                  openOnHover
                  label={<span className="flex items-center gap-1.5 shrink-0"><Folder size={13} /> <span className="hidden lg:inline">Project</span></span>}
                  items={[
                    {
                      label: 'New Fresh Project',
                      icon: <FilePlus size={14} />,
                      onClick: async () => {
                        if (!workHandle) { handleSetWorkFolder(); return; }
                        // A fresh project replaces the open one, so it asks first — S1-6.
                        // Before the name, not after: nothing is typed for nothing.
                        checkUnsavedChanges(() => {
                          setProjectNameModal({
                            isOpen: true,
                            title: 'New Fresh Project',
                            confirmLabel: 'Create Project',
                            initialValue: 'New Project',
                            onConfirm: async (name) => {
                              await handleCreateEmptyProject(name);
                            }
                          });
                        }, {
                          offerSave: true,
                          consequence: `A new project replaces "${currentProjectName || 'the open project'}" in the studio.`,
                          proceedLabel: 'New project without saving',
                        });
                      }
                    },
                    {
                      label: 'Clone Project',
                      icon: <Copy size={14} />,
                      onClick: async () => {
                        if (!workHandle) { handleSetWorkFolder(); return; }
                        setProjectNameModal({
                          isOpen: true,
                          title: 'Clone Project',
                          confirmLabel: 'Clone Project',
                          initialValue: currentProjectName ? `${currentProjectName}_copy` : "New Project",
                          onConfirm: async (name) => {
                            await handleSaveProjectAs(name);
                          }
                        });
                      }
                    },
                    {
                      label: 'Project Manager',
                      icon: <Folder size={14} />,
                      onClick: () => {
                        if (!workHandle) handleSetWorkFolder();
                        else handleScanProjects();
                      }
                    },
                    { type: 'divider' },
                    {
                      // The same importer as the Project Manager's button.
                      label: 'Import project file…',
                      icon: <Upload size={14} />,
                      onClick: () => { void handleImportZip(); }
                    },
                    {
                      label: 'Export…',
                      icon: <Download size={14} />,
                      onClick: () => setShowExport(true)
                    },
                    { type: 'divider' },
                    {
                      label: 'Presets',
                      icon: <Package size={14} />,
                      // The whole list, so no card is singled out.
                      onClick: () => { setFocusPresetId(null); setShowPresetsPanel(true); }
                    },
                    { type: 'divider' },
                    {
                      label: 'Advanced',
                      type: 'header'
                    },
                    {
                      // Cleanup's own entry point. It used to hang off the editor's
                      // history sidebar, where a project-wide destructive action sat
                      // inside a single file's panel (UX_Overhaul.md, "Other UX
                      // thoughts"). Phase 6 moved it out here beside the other
                      // project-level actions.
                      label: 'Clean Up Project',
                      icon: <Trash2 size={14} />,
                      onClick: handleCleanupProject
                    }
                  ]}
                />

                {/* System/Info Dropdown */}
                <Dropdown
                  iconOnly
                  openOnHover
                  title="News, settings and help"
                  label={<Settings size={16} />}
                  items={[
                    {
                      label: "What's New",
                      icon: <Newspaper size={14} />,
                      onClick: () => setShowNews(true)
                    },
                    { type: 'divider' },
                    {
                      label: 'Settings',
                      icon: <Settings size={14} />,
                      onClick: () => setShowSettings(true)
                    },
                    {
                      label: 'About & Help',
                      icon: <HelpCircle size={14} />,
                      onClick: () => { setAboutHelpTab('about'); setShowAboutHelp(true); }
                    }
                  ]}
                />

              </div>
            </header>



            <div className="flex flex-1 overflow-hidden">
              <FileBrowser
                files={Object.values(state.files)}
                tapes={state.tapes}
                currentProjectName={currentProjectName}
                workFolderName={workHandle?.name}
                onParkRequest={handleParkRequest}
                onOpenSampleBrowser={() => setShowSampleBrowser(true)}
                duplicates={duplicateFileIds}
                onOpenDuplicateModal={() => setShowDuplicateModal(true)}
                onUnassignFile={onUnassignFile}
                onBulkUnassign={handleBulkUnassign}
                onDeleteFile={onDeleteFile}
                onBulkDeleteFiles={onDeleteFiles}
                onFillFreeSlots={handleFillAllFreeSlots}
                onRenameFile={handleRenameFile}
                onRecord={() => openRecorder({ kind: 'pool' })}
              />

              {/* Grid Area */}
              <main className="flex-1 overflow-y-auto p-4 flex flex-col items-center relative">

                {/* Background Decoration */}
                <div
                  className="absolute right-0 bottom-0 pointer-events-none z-0 overflow-hidden w-full h-full"
                  style={{
                    // Ensure it doesn't block clicks
                    zIndex: 0
                  }}
                >
                  <div
                    className="absolute right-0 bottom-0 animate-slow-spin opacity-15"
                    style={{
                      width: '120%',
                      aspectRatio: '1/1',
                      transform: 'translate(50%, 50%)', // Center on bottom-right corner
                      maskImage: `url(${tapeIcon})`,
                      maskSize: 'contain',
                      maskPosition: 'center',
                      maskRepeat: 'no-repeat',
                      WebkitMaskImage: `url(${tapeIcon})`,
                      WebkitMaskSize: 'contain',
                      WebkitMaskPosition: 'center',
                      WebkitMaskRepeat: 'no-repeat',
                      backgroundColor: viewMode === 'all' ? '#ffffff' : `var(--color-synthux-${
                        // Helper to map Color to Var Name (Need to duplicate logic or import?)
                        // Simple inline map for now to avoid refactor overhead
                        (currentTapeColor === 'Red' ? 'red' :
                          currentTapeColor === 'Blue' ? 'blue' :
                            currentTapeColor === 'Green' ? 'green' :
                              currentTapeColor === 'Pink' ? 'pink' :
                                currentTapeColor === 'Yellow' ? 'yellow' :
                                  currentTapeColor === 'Turquoise' ? 'turquoise' : 'blue')
                        })`,
                      opacity: viewMode === 'all' ? 0.05 : undefined
                    }}
                  />
                </div>

                <div className="w-full max-w-5xl py-8 relative z-10">
                  {viewMode === 'single' ? (
                    <>
                      <div className="flex items-center gap-4 mb-6 w-full">
                        {/* Tape Icon */}
                        <div className="flex items-center justify-center">
                          <TapeIcon color={`var(--color-synthux-${currentTapeColor.toLowerCase()})`} size={40} />
                        </div>
                        {/* Title and Notes Teaser */}
                        <div className="flex-1 flex items-center gap-4 min-w-0 pr-4">
                          <h2
                            style={{ color: `var(--color-synthux-${currentTapeColor.toLowerCase()})` }}
                            className="text-4xl font-bold font-header tracking-tight uppercase drop-shadow-md shrink-0 flex items-center gap-3"
                          >
                            Tape {currentTapeColor}
                            {/* Download Tape Button (Next to Title) */}
                            <button
                              onClick={async () => {
                                const { exportSingleTape } = await import('./utils/exportUtils');
                                exportSingleTape(currentTapeColor, currentTape, state.files, currentProjectName || 'Untitled-project');
                              }}
                              className="p-1.5 rounded-full bg-gray-800 hover:bg-white/10 text-gray-400 hover:text-white transition-colors border border-gray-700 hover:border-gray-500"
                              title={`Download ${currentTapeColor} Tape (Zip)`}
                            >
                              <Download size={16} />
                            </button>
                          </h2>

                          {/* Notes Teaser */}
                          {currentTape.notes && currentTape.notes.trim() !== '' && (
                            <div
                              className="flex items-center gap-2 cursor-pointer group px-3 py-1.5 rounded-lg bg-gray-800/50 hover:bg-gray-800 border border-gray-700/50 hover:border-gray-600 transition-all max-w-[300px] md:max-w-[400px] hidden sm:flex shrink-0 min-w-0"
                              onClick={() => {
                                document.getElementById('tape-notes-section')?.scrollIntoView({ behavior: 'smooth' });
                              }}
                              title="Scroll to Tape Notes"
                            >
                              <FileText size={16} className="text-gray-400 group-hover:text-synthux-yellow transition-colors shrink-0" />
                              <span className="text-xs text-gray-400 group-hover:text-gray-200 transition-colors font-mono truncate">
                                {(() => {
                                  const firstLine = currentTape.notes.split('\n').map(l => l.trim()).filter(l => l.length > 0)[0]?.replace(/^#+\s*/, '').replace(/\*\*/g, '').replace(/-\s*/, '');
                                  if (!firstLine) return 'Notes...';
                                  return firstLine;
                                })()}
                              </span>
                            </div>
                          )}
                        </div>

                        {/* Single View Duplicate Notification (Left Aligned next to title) */}
                        {duplicateFileIds.size > 0 && (
                          <div className="flex items-center gap-4 bg-[#1a1a1a]/80 border border-orange-500/20 rounded-lg px-4 py-2 backdrop-blur-sm">
                            <div className="flex items-center gap-2">
                              <div className="p-1 bg-orange-500/10 rounded-full">
                                <AlertTriangle className="text-orange-900" size={14} />
                              </div>
                              <span className="text-xs font-medium text-gray-400">
                                {duplicateFileIds.size} file{duplicateFileIds.size !== 1 ? 's' : ''} assigned to multiple slots.
                              </span>
                            </div>
                            <button
                              onClick={() => setShowDuplicateModal(true)}
                              className="text-[10px] font-bold uppercase text-orange-600 hover:text-orange-400 hover:bg-orange-500/10 px-2 py-1 rounded transition-all"
                            >
                              Resolve
                            </button>
                          </div>
                        )}
                      </div>

                      <SlotGrid
                        slots={currentTape.slots}
                        files={state.files}
                        tapeColor={currentTapeColor}
                        activeSlotId={activeSlotId}
                        onSlotClick={handleSlotClick}
                        onSlotDrop={(id, files) => handleSlotDrop(id, files, currentTapeColor)}
                        onSlotDropInternal={(slotId, fileId, source, isDuplicate, sourceSlotId, sourceSlotColor) => {
                          handleSlotDropInternal(slotId, fileId, source, isDuplicate, currentTapeColor, sourceSlotId, sourceSlotColor);
                        }}
                        onRemoveSlot={handleRemoveFromTape}
                        duplicates={duplicateFileIds}
                        onDeleteFile={onDeleteFile}
                        onBulkAssign={handleBulkAssign}
                        selectedSlots={selectedSlots}
                        onSlotSelectionClick={(color, id, e) => handleSlotSelectionClick(id, color, e)}
                        onToggleSlotSelection={(color, id) => toggleSlotSelection(id, color)}
                        onSlotDragStart={handleSlotDragStart}
                        onRenameFile={handleRenameFile}
                        missingFileIds={missingFileIds}
                      />

                      {/* Tape Notes */}
                      <div id="tape-notes-section" className="mt-8 border-t border-white/10 pt-6 px-6 relative z-10">
                        <NotesEditor
                          title={
                            <span
                              className="flex items-center gap-2 drop-shadow-sm"
                              style={{ color: `var(--color-synthux-${currentTapeColor.toLowerCase()})` }}
                            >
                              <StickyNote size={14} /> Tape {currentTapeColor} Notes
                            </span>
                          }
                          value={currentTape.notes || ''}
                          onChange={(val) => {
                            setState((prev: AppState) => ({
                              ...prev,
                              tapes: {
                                ...prev.tapes,
                                [currentTapeColor]: {
                                  ...prev.tapes[currentTapeColor],
                                  notes: val
                                }
                              }
                            }));
                          }}
                          minHeight="150px"
                        />
                      </div>

                      {/* Global Player Bar - All Tapes keeps its own inside the grid card.
                          Here it rides the bottom of the scroll column, which pins it to the
                          foot of the window without having to know how wide the browser panel
                          has been dragged. */}
                      <GlobalPlayerBar
                        files={state.files}
                        className="sticky bottom-4 md:bottom-6 z-[60] mt-8"
                      />
                    </>
                  ) : (
                    <div className="bg-black/40 rounded-3xl p-4 border border-white/5 backdrop-blur-md">
                      <div className="flex items-center justify-between gap-3 mb-6 px-4">
                        <div className="flex items-center gap-4">
                          <h2 className="text-4xl font-bold font-header tracking-tight uppercase text-white drop-shadow-md">
                            All Tapes
                          </h2>
                          <button
                            onClick={toggleAllNotes}
                            className="flex items-center gap-1.5 px-3 py-1.5 bg-gray-800 hover:bg-gray-700 text-gray-300 rounded-lg text-xs font-bold transition-colors uppercase tracking-wider"
                            title="Toggle All Notes"
                          >
                            <ScrollText size={14} /> Toggle All Notes
                          </button>
                        </div>

                        {/* All View Duplicate Notification */}
                        {duplicateFileIds.size > 0 && (
                          <div className="flex items-center gap-4 bg-[#1a1a1a]/80 border border-orange-500/20 rounded-lg px-4 py-2 backdrop-blur-sm">
                            <div className="flex items-center gap-2">
                              <div className="p-1 bg-orange-500/10 rounded-full">
                                <AlertTriangle className="text-orange-900" size={14} />
                              </div>
                              <span className="text-xs font-medium text-gray-400">
                                {duplicateFileIds.size} Conflict{duplicateFileIds.size !== 1 ? 's' : ''}
                              </span>
                            </div>
                            <button
                              onClick={() => setShowDuplicateModal(true)}
                              className="text-[10px] font-bold uppercase text-orange-600 hover:text-orange-400 hover:bg-orange-500/10 px-2 py-1 rounded transition-all"
                            >
                              Resolve
                            </button>
                          </div>
                        )}


                      </div>

                      <AllViewGrid
                        tapes={state.tapes}
                        files={state.files}
                        onRemoveSlot={(slotId, color) => handleRemoveFromTape(slotId, color)}
                        onSlotDrop={handleSlotDrop} // AllViewGrid will pass color
                        onSlotDropInternal={handleSlotDropInternal} // AllViewGrid will pass color
                        onSlotClick={handleAllViewSlotClick}
                        onTapeHeaderClick={(color) => {
                          setCurrentTapeColor(color);
                          setViewMode('single');
                        }}
                        duplicates={duplicateFileIds}
                        onDeleteFile={onDeleteFile}
                        onBulkAssign={handleBulkAssign}
                        selectedSlots={selectedSlots}
                        onSlotSelectionClick={handleSlotSelectionClick}
                        onToggleSlotSelection={(id, color) => toggleSlotSelection(id, color)}
                        onSlotDragStart={handleSlotDragStart}
                        noteStates={allViewNoteStates}
                        setNoteStates={setAllViewNoteStates}
                        onTapeNoteChange={(color, note) => {
                          setState(prev => ({
                            ...prev,
                            tapes: {
                              ...prev.tapes,
                              [color]: { ...prev.tapes[color], notes: note }
                            }
                          }));
                        }}
                        onRenameFile={handleRenameFile}
                        missingFileIds={missingFileIds}
                      />
                    </div>
                  )}
                </div>

                {/* Duplicates Notification (Calm & Below Tapes) */}



              </main>
            </div>

            {/* Editor Modal */}
            {
              showEditor && activeFile && (
                <ErrorBoundary>
                  <Suspense fallback={<div className="fixed inset-0 bg-black/60 flex items-center justify-center z-[100] backdrop-blur-sm"><Loader className="animate-spin text-synthux-turquoise" size={48} /></div>}>
                    {(() => {
                      const currentVersion = activeFile.versions.find(v => v.id === activeFile.currentVersionId);
                      const blob = currentVersion?.blob;

                      // Defensive Check for valid Blob
                      if (!blob || !(blob instanceof Blob)) {
                        return (
                          <div className="fixed inset-0 bg-black/80 flex items-center justify-center z-50">
                            <div className="bg-gray-900 p-6 rounded-lg text-center max-w-sm border border-red-900">
                              <h3 className="text-red-500 font-bold mb-2">Audio Data Missing</h3>
                              <p className="text-sm text-gray-400 mb-4">
                                The audio file for "{activeFile.name}" could not be loaded.
                                This usually happens if the data cache was cleared or corrupted.
                              </p>
                              <button
                                onClick={() => setActiveSlotId(null)}
                                className="px-4 py-2 bg-gray-800 hover:bg-gray-700 rounded text-sm"
                              >
                                Close
                              </button>
                            </div>
                          </div>
                        );
                      }

                      return (
                        <WaveformEditor
                          // A recording that replaces the slot's file opens fresh on the new one.
                          key={activeFile.id}
                          slot={{ ...activeSlot!, name: activeFile.name, blob } as any}
                          versions={activeFile.versions}
                          activeVersionId={activeFile.currentVersionId}
                          tapeColor={currentTapeColor}
                          isDuplicate={duplicateFileIds.has(activeFile.id)}
                          metadata={activeFile.metadata}
                          onClose={() => {
                            setActiveSlotId(null);
                          }}
                          onRenameFile={handleRenameFile}
                          onDirtyStateChange={(dirty) => {
                            setIsEditorDirty(dirty);
                          }}
                          onSaveUnique={handleSaveUnique}
                          onSave={handleSaveFile}
                          onSaveAsCopy={handleSaveAsCopy}
                          onDeleteVersion={handleDeleteVersion}
                          onAssignVersion={handleAssignVersion}
                          onMoveVersionToPool={handleMoveVersionToPool}
                          showToast={showToast}
                          onOpenFullMangler={() => openMangler(null)}
                          isCovered={showMangler || recordFrom !== null}
                          onReplaceWithRecording={() => openRecorder({ kind: 'editor', color: currentTapeColor, slotId: activeSlotId!, fileId: activeFile.id })}
                          onCleanUpProject={() => { setActiveSlotId(null); void handleCleanupProject(); }}
                        />
                      );
                    })()}
                  </Suspense>
                </ErrorBoundary>
              )
            }

            {
              bulkConflictState && (
                <BulkConflictModal
                  count={bulkConflictState.conflicts}
                  onOverwrite={handleBulkOverwrite}
                  onFillEmpty={handleBulkFillEmpty}
                  onCancel={() => setBulkConflictState(null)}
                />
              )
            }

            <BrowserChoiceModal
              isOpen={showBrowserChoiceModal}
              onClose={() => {
                setShowBrowserChoiceModal(false);
                setTargetSlotForUpload(null);
              }}
              onChoice={(choice) => {
                setShowBrowserChoiceModal(false);
                if (choice === 'os') {
                  singleFileInputRef.current?.click();
                } else {
                  setShowSampleBrowser(true);
                }
              }}
              onMangler={() => openMangler(targetSlotForUpload)}
              onRecord={() => openRecorder(targetSlotForUpload !== null
                ? { kind: 'slot', color: currentTapeColor, slotId: targetSlotForUpload }
                : { kind: 'pool' })}
            />

            {recordFrom && (
              <Suspense fallback={null}>
                <RecordModal
                  isOpen
                  onClose={() => setRecordFrom(null)}
                  targets={recordTargets}
                  onCut={handleRecordedCut}
                  takenNames={recordTakenNames}
                  banner={recordBanner}
                />
              </Suspense>
            )}

            {
              showDuplicateModal && (
                <DuplicateResolveModal
                  duplicates={duplicatesMap}
                  files={state.files}
                  onClose={() => setShowDuplicateModal(false)}
                  onKeep={handleResolveKeep}
                  onMakeUnique={handleResolveUnique}
                />
              )
            }



            {showAboutHelp && <AboutHelpModal initialTab={aboutHelpTab} initialSection={aboutHelpSection} onClose={() => { setShowAboutHelp(false); setAboutHelpSection(undefined); }} onReset={handleReset} />}
            {showNews && <NewsModal onClose={() => setShowNews(false)} />}
            <SettingsModal
              isOpen={showSettings}
              onClose={() => setShowSettings(false)}
              onResetApp={handleReset}
              onCleanupProject={handleCleanupProject}
              currentProjectName={currentProjectName}
              visualFilters={visualFilters}
              onUpdateVisualFilters={setVisualFilters}
              onSaveVisualSettings={handleSaveVisualSettings}
              workHandle={workHandle}
              sdHandle={sdHandle}
              onChangeWorkFolder={handleSetWorkFolder}
              onChangeSDFolder={handleSetSDFolder}
              onOpenWorkspaceBackup={() => { setShowSettings(false); setShowWorkspaceBackup(true); }}
            />
            {showWorkspaceBackup && (
              <Suspense fallback={null}>
                <WorkspaceBackupModal
                  isOpen={showWorkspaceBackup}
                  onClose={() => setShowWorkspaceBackup(false)}
                  workHandle={workHandle}
                  sdHandle={sdHandle}
                  userLibrary={userLibrary}
                />
              </Suspense>
            )}
            {showExport && (
              <Suspense fallback={null}>
                <ExportModal
                  files={state.files}
                  projectCopyOnCard={!!(workHandle && currentProjectName && getDurabilityPrefs().mirrorProjectsToSD)}
                  onMoveToWorkFolder={!workHandle && !nothingToKeep() ? () => { setShowExport(false); void handleMoveToWorkFolder(); } : undefined}
                  onClose={() => setShowExport(false)}
                  onExportSD={async (opts) => {
                    setShowExport(false); // Close settings modal
                    await handleExportProgress('SD Card Export', async (log) => {
                      const { exportSDStructure } = await import('./utils/exportUtils');
                      const cardSnapshot = await exportSDStructure(state, {
                        ...opts,
                        projectName: currentProjectName || 'Untitled-project',
                        onConvert: convertAudioToWav,
                        // The saved project, as a card reader build mirrors it.
                        mirrorProjectToSD: !!currentProjectName && getDurabilityPrefs().mirrorProjectsToSD,
                        workHandle,
                      }, log);
                      // Project data like any other: left unsaved so the next save keeps it.
                      if (cardSnapshot) setState(prev => ({ ...prev, cardSnapshot }));
                    });
                  }}
                  onExportFiles={async (opts) => {
                    setShowExport(false);
                    await handleExportProgress('File Export', async (log: (msg: string | undefined, progress?: number) => void) => {
                      const { exportFilesOnly } = await import('./utils/exportUtils');
                      await exportFilesOnly(state, { ...opts, projectName: currentProjectName || 'Untitled-project', onConvert: convertAudioToWav }, log);
                    });
                  }}
                  onExportProject={async (opts) => {
                    setShowExport(false);
                    await handleExportZip(undefined, opts);
                  }}
                  onPrepareSubmission={async () => {
                    setShowExport(false);
                    try {
                      // The parcel goes through IndexedDB and the hash change unmounts
                      // this whole shell, so nothing is passed across — the tool reads
                      // it on arrival. `hashForMode` rather than a literal so the one
                      // definition of a mode's URL stays in `useAppMode`.
                      const { handoffFromAppState, sendToSubmissionTool } = await import('./submission/handoff');
                      const { hashForMode } = await import('./shell/useAppMode');
                      await sendToSubmissionTool(
                        await handoffFromAppState(state, currentProjectName || 'Untitled Project')
                      );
                      window.location.hash = hashForMode('submit');
                    } catch (e) {
                      console.error('[Studio] Could not open the submission tool', e);
                      showToast('The submission tool could not be opened.', 'error');
                    }
                  }}
                />
              </Suspense>
            )}

            <ExportProgressModal
              isOpen={showExportProgress}
              onClose={() => setShowExportProgress(false)}
              logs={exportLogs}
              isComplete={isExportComplete}
              error={exportError}
              progress={exportProgress !== null ? exportProgress : undefined}
            />

            <Suspense fallback={null}>
              <PresetsPanel
                isOpen={showPresetsPanel}
                onClose={() => { setShowPresetsPanel(false); setFocusPresetId(null); }}
                presets={presets}
                focusPresetId={focusPresetId}
                onLoadPreset={handleLoadPreset}
                onWriteToSD={handleWritePresetToSD}
                knownCard={sdHandle}
                writeHint={sdHandle
                  ? 'Confirms the card, then writes SK/ · The open project is untouched'
                  : 'Asks for your card, then writes SK/ · The open project is untouched'}
              />
            </Suspense>

            <Suspense fallback={null}>
              <ProjectManager
                isOpen={showProjectManager}
                onClose={() => setShowProjectManager(false)}
                projects={foundProjects}
                onLoadProject={(name) => {
                  checkUnsavedChanges(() => handleLoadProject(name), {
                    offerSave: true,
                    consequence: name === currentProjectName
                      ? `Opening "${name}" again reloads it from the project folder.`
                      : `"${name}" replaces "${currentProjectName || 'the open project'}" in the studio.`,
                    proceedLabel: 'Open without saving',
                  });
                }}
                onSaveProject={handleSaveProjectAs}
                onCreateEmptyProject={(name) => {
                  checkUnsavedChanges(() => handleCreateEmptyProject(name), {
                    offerSave: true,
                    consequence: `"${name}" replaces "${currentProjectName || 'the open project'}" in the studio.`,
                    proceedLabel: 'Create without saving',
                  });
                }}
                onImportBackupProject={handleImportBackupProject}
                currentProjectName={currentProjectName}
                hasUnsavedChanges={hasUnsavedChanges}
                onCleanupProject={handleCleanupProject}
                onDeleteProject={handleDeleteProject}
                onRenameProject={handleRenameProject}
                onDuplicateProject={handleDuplicateProject}
                onScan={async () => {
                  if (isProcessing) return;
                  setIsProcessing(true);
                  try {
                    const startTime = Date.now();
                    await scanProjects(workHandle, sdHandle);

                    // Ensure spinner shows for at least 500ms
                    const elapsed = Date.now() - startTime;
                    if (elapsed < 500) {
                      await new Promise(r => setTimeout(r, 500 - elapsed));
                    }

                    showToast("Project scan complete", "success");
                  } catch (e) {
                    console.error("Scan failed", e);
                    showToast("Scan failed", "error");
                  } finally {
                    setIsProcessing(false);
                  }
                }}
                isScanning={isProcessing}
                onOpenHelp={() => { setAboutHelpTab('help'); setShowAboutHelp(true); }}
                deviceDiff={deviceDiff || undefined}
                workHandle={workHandle}
                sdHandle={sdHandle}
                onChangeWorkFolder={handleSetWorkFolder}
                onChangeSDFolder={handleSetSDFolder}
                onImportZip={handleImportZip}
                onExportZip={handleExportZip}
                onBuildProject={async (projectName) => {
                  if (!workHandle || (cardSource === 'reader' && !sdHandle)) {
                    showToast("Both Project Folder and SD Card must be connected.", 'error');
                    return;
                  }

                  setIsProcessing(true);
                  setProgressMsg(`Analyzing ${projectName}...`);

                  try {
                    const { loadProjectFromDirectory } = await import('./utils/exportUtils');
                    // 1. Load Project State Headless
                    const projectState = await loadProjectFromDirectory(projectName, workHandle, (msg) => setProgressMsg(msg || 'Loading project...'));

                    // 2. Scan the card and calculate the diff
                    setProgressMsg('Scanning SD Card...');
                    const diff = await scanSyncDiff(projectState);

                    setSyncModalState({ isOpen: true, projectName, diff, defaultMode: 'push' });

                  } catch (e: any) {
                    console.error(e);
                    showToast("Failed to build diff: " + e.message, 'error');
                  } finally {
                    setIsProcessing(false);
                    setProgressMsg('');
                  }
                }}
                onImportSK={async () => {
                  if (cardSource === 'reader' && !sdHandle) {
                    showToast("SD card not connected.", 'error');
                    return;
                  }
                  setIsProcessing(true);
                  setProgressMsg('Scanning SK folder on SD...');
                  try {
                    const diff = await scanSyncDiff(state);
                    setSyncModalState({ isOpen: true, projectName: currentProjectName || '', diff, defaultMode: 'import' });
                  } catch (e: any) {
                    console.error(e);
                    showToast("SK scan failed: " + e.message, 'error');
                  } finally {
                    setIsProcessing(false);
                    setProgressMsg('');
                  }
                }}
                activeSKProject={activeSKProject || undefined}
              />
            </Suspense>

            {syncModalState?.diff && (
              <ExportPreviewModal
                isOpen={!!syncModalState?.isOpen}
                projectName={syncModalState?.projectName || ''}
                diff={syncModalState.diff}
                defaultMode={syncModalState.defaultMode ?? 'push'}
                defaultPreset={syncModalState.defaultPreset}
                onChangeSDCard={cardSource === 'reader' ? handleSetSDFolder : undefined}
                onRefresh={() => handleSKRefresh()}
                isRefreshing={isProcessing}
                // With USB on, the source bar says the card is missing and leaves the switch reachable.
                cardMissing={!usbEnabled && sdCardMissing}
                usbMode={cardSource === 'usb'}
                usbReach={usb.backend ? { config: !!usb.backend.writeConfig, files: !!usb.backend.files } : undefined}
                blockedReason={cardSource === 'usb'
                  ? (usb.backend ? undefined : 'Connect Spotykach first')
                  : (sdCardMissing ? 'SD card not found' : undefined)}
                sourceBar={usbEnabled ? (() => {
                  const reachable = cardSource === 'usb' ? !!usb.backend : !sdCardMissing;
                  const check = syncModalState.diff.cardCheck;
                  return (
                    <CardSourceBar
                      source={cardSource}
                      onSourceChange={handleCardSourceChange}
                      readerLabel={sdHandle?.name}
                      readerSlots={Object.values(syncModalState.diff.slots).filter(s => s.remote).length}
                      readerMissing={sdCardMissing}
                      usb={usb}
                      onConnect={() => { void usbSession.connect(); }}
                      onAuthorize={() => { void usbSession.authorize(); }}
                      onDisconnect={() => { void usbSession.disconnect(); }}
                      cardNote={reachable && check ? describeSnapshotCheck(check) : null}
                      cardNoteIsWarning={check?.verdict === 'different-card'}
                      disabled={isProcessing}
                    />
                  );
                })() : undefined}
                onImportIntoNewProject={importCardIntoNewProject}
                onClose={() => setSyncModalState(null)}
                onConfirm={(decisions, options: ExportOptions, importDecisions) => {
                  const { projectName, diff } = syncModalState;
                  setSyncModalState(null); // Close modal
                  void runSync(projectName, diff, decisions, options, importDecisions);
                }}
              />
            )}

            {showSampleBrowser && (
              <Rnd
                position={{ x: sampleBrowserPos.x, y: sampleBrowserPos.y }}
                onDragStop={(_e, d) => setSampleBrowserPos({ x: d.x, y: d.y })}
                onResizeStop={(_e, _direction, ref, _delta, position) => {
                  setSampleBrowserSize({
                    width: parseInt(ref.style.width, 10),
                    height: parseInt(ref.style.height, 10)
                  });
                  setSampleBrowserPos(position);
                }}
                size={{ width: sampleBrowserSize.width, height: sampleBrowserSize.height }}
                minWidth={600}
                minHeight={400}
                bounds="window"
                dragHandleClassName="sample-browser-drag-handle"
                className="z-[70] !fixed"
                resizeHandleStyles={{
                  top: { top: '0', height: '10px' },
                  bottom: { bottom: '0', height: '10px' },
                  left: { left: '0', width: '10px' },
                  right: { right: '0', width: '10px' },
                  topRight: { top: '0', right: '0', width: '15px', height: '15px' },
                  bottomRight: { bottom: '0', right: '0', width: '15px', height: '15px' },
                  bottomLeft: { bottom: '0', left: '0', width: '15px', height: '15px' },
                  topLeft: { top: '0', left: '0', width: '15px', height: '15px' },
                }}
              >
              <Suspense fallback={null}>
                <SampleBrowser
                  isOpen={showSampleBrowser}
                  onClose={() => {
                    setShowSampleBrowser(false);
                    setTargetSlotForUpload(null);
                  }}
                  onImport={handleSampleImport}
                  userLibrary={userLibrary}
                  projects={foundProjects}
                  currentFiles={state.files}
                  workHandle={workHandle}
                  mode="project"
                  selectionMode={targetSlotForUpload !== null ? "slot-selection" : "global"}
                  onOpenLibraryManager={handleOpenLibraryManager}
                  currentProjectName={currentProjectName}
                  onImportToPool={(files) => handleBulkSampleImport(files.map(f => ({ file: f.file, name: f.file.name })), 'pool')}
                  onImportToTape={(files, color) => handleBulkSampleImport(files.map(f => ({ file: f.file, name: f.file.name })), color)}
                  onRemoteBulkImport={(samples, target) => handleBulkSampleImport(samples, target)}
                  // The presets modal renders under this window (z-50 against the
                  // browser's z-[70]), so the browser gets out of the way rather than
                  // opening a panel nobody can see.
                  onOpenPreset={(preset) => {
                    setShowSampleBrowser(false);
                    setTargetSlotForUpload(null);
                    setFocusPresetId(preset.id);
                    setShowPresetsPanel(true);
                  }}
                  forceStop={showEditor}
                  onOpenMangler={() => openMangler(targetSlotForUpload)}
                  onRecord={() => openRecorder({ kind: 'library' })}
                />
              </Suspense>
              </Rnd>
            )}

            {showMangler && (
              <div className="fixed inset-0 z-[90]">
                <Suspense fallback={null}>
                  <MangleMode
                    onExitToHub={closeMangler}
                    studio={{
                      projectName: currentProjectName,
                      files: manglerFiles,
                      targetLabel: manglerTarget ? `${manglerTarget.color} ${manglerTarget.slotId}` : undefined,
                      onAddToProject: handleManglerAdd,
                    }}
                  />
                </Suspense>
              </div>
            )}

            <Suspense fallback={null}>
              <LibraryManager
                isOpen={showLibraryManager}
                onClose={() => {
                  setShowLibraryManager(false);
                  setLibraryManagerInitialTab('upload');
                  setLibraryManagerHighlightFileId(null);
                  setShowSampleBrowser(true);
                }}
                userLibrary={userLibrary}
                setUserLibrary={setUserLibrary}
                projectFiles={state.files}
                projectName={currentProjectName}
                workHandle={workHandle}
                missingLibraryFiles={missingLibraryFiles}
                onSmartScan={handleLibrarySmartScan}
                onRefreshLibrary={handleRefreshLibrary}
                onDeleteLibraryFile={handleRemoveLibraryFile}
                onOpenLibrarySync={() => setShowLibrarySyncModal(true)}
                onDownloadZip={handleDownloadLibraryZip}
                initialTab={libraryManagerInitialTab}
                initialHighlightFileId={libraryManagerHighlightFileId}
                onRecord={() => openRecorder({ kind: 'library' })}
              />
            </Suspense>





            {/* VIDEO TEXTURE OVERLAY */}
            {visualFilters.textureImage === 'wavbuilderfullscreen_1.mp4' && (
              <video
                autoPlay
                loop
                muted
                playsInline
                className="fixed inset-0 w-full h-full object-cover pointer-events-none z-[1]"
                style={{
                  opacity: visualFilters.textureOpacity,
                  mixBlendMode: 'overlay',
                }}
              >
                {/* S1-14: every other asset goes through resolveAssetPath, including the
                    --master-texture-image line in the same feature. This one did not, so on
                    Pages — where the app is served under a base path — it resolved off the
                    site root and 404d, and texture 8 was dead there and only there. */}
                <source src={resolveAssetPath("/vid/wavbuilderfullscreen_1.mp4")} type="video/mp4" />
              </video>
            )}
          </div>
        </div>
      )}
      <Suspense fallback={null}>
        <ConfigModal
          isOpen={showConfigModal}
          onClose={() => setShowConfigModal(false)}
          config={state.projectConfig || { ...DEFAULT_PROJECT_CONFIG }}
          onChange={(config) => {
            setState(prev => ({ ...prev, projectConfig: config }));
          }}
          projects={foundProjects}
          currentProjectName={currentProjectName}
          workHandle={workHandle}
          sdHandle={sdHandle}
        />
      </Suspense>


      {showProjectNotes && (
        <Rnd
          position={{ x: projectNotesPos.x, y: projectNotesPos.y }}
          onDragStop={(_e, d) => {
            setProjectNotesPos({ x: d.x, y: d.y });
            if (!isProjectNotesMinimized) {
              setProjectNotesPreMinPos({ x: d.x, y: d.y });
            }
          }}
          onResizeStop={(_e, _direction, ref, _delta, position) => {
            setProjectNotesSize({
              width: parseInt(ref.style.width, 10),
              height: parseInt(ref.style.height, 10)
            });
            setProjectNotesPos(position);
          }}
          size={{ width: isProjectNotesMinimized ? 300 : projectNotesSize.width, height: isProjectNotesMinimized ? 44 : projectNotesSize.height }}
          enableResizing={!isProjectNotesMinimized}
          minWidth={300}
          bounds="window"
          dragHandleClassName="notes-drag-handle"
          className="z-[75] !fixed" // Removed transition-all duration-300 here to fix drag lag
          resizeHandleStyles={{
            top: { top: '0', height: '10px' },
            bottom: { bottom: '0', height: '10px' },
            left: { left: '0', width: '10px' },
            right: { right: '0', width: '10px' },
            topRight: { top: '0', right: '0', width: '15px', height: '15px' },
            bottomRight: { bottom: '0', right: '0', width: '15px', height: '15px' },
            bottomLeft: { bottom: '0', left: '0', width: '15px', height: '15px' },
            topLeft: { top: '0', left: '0', width: '15px', height: '15px' },
          }}
          resizeHandleComponent={
            !isProjectNotesMinimized ? {
              bottom: (
                <div className="absolute bottom-0 left-0 right-0 h-4 flex items-center justify-center hover:bg-white/5 transition-colors rounded-b-xl z-10 w-full">
                  <div className="w-8 h-1 bg-gray-600 rounded-full opacity-50 block pointer-events-none" />
                </div>
              )
            } : undefined
          }
          resizeHandleClasses={{
            bottom: "cursor-ns-resize"
          }}
        >
          <div className="w-full flex flex-col border border-gray-700/80 rounded-xl bg-[#0f0f11] shadow-2xl overflow-hidden" style={{ height: isProjectNotesMinimized ? 44 : '100%' }}>
            <div className="flex-1 flex flex-col min-h-0">
              {/* FIXED HEADER / DRAG HANDLE */}
              <div className="notes-drag-handle flex items-center justify-between px-3 py-2 bg-black border-b border-gray-800 cursor-move shrink-0">
                <div className="flex items-center gap-2">
                  <StickyNote size={14} className="text-synthux-yellow" />
                  <span className="text-xs font-bold uppercase tracking-wider text-gray-300 select-none">Project Notes</span>
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      if (!isProjectNotesMinimized) {
                        setProjectNotesPreMinPos({ ...projectNotesPos });
                        setProjectNotesPos({ x: 20, y: window.innerHeight - 60 });
                      } else {
                        setProjectNotesPos({ ...projectNotesPreMinPos });
                      }
                      setIsProjectNotesMinimized(!isProjectNotesMinimized);
                    }}
                    className="p-1 text-gray-400 hover:text-white hover:bg-white/10 rounded transition-colors"
                    title={isProjectNotesMinimized ? "Expand" : "Minimize"}
                  >
                    <ChevronDown size={14} className={`transition-transform duration-300 ${isProjectNotesMinimized ? 'rotate-180' : ''}`} />
                  </button>
                  <button
                    onClick={(e) => { e.stopPropagation(); setShowProjectNotes(false); setIsProjectNotesMinimized(false); }}
                    className="p-1 text-gray-400 hover:text-red-400 hover:bg-white/10 rounded transition-colors"
                    title="Close Notes"
                  >
                    <X size={14} />
                  </button>
                </div>
              </div>

              {/* SCROLLABLE CONTENT */}
              {!isProjectNotesMinimized && (
                <div className="flex-1 min-h-0 overflow-y-auto custom-scrollbar p-1 text-left">
                  <NotesEditor
                    value={state.projectNotes || ''}
                    onChange={(val) => {
                      setState((prev: AppState) => ({ ...prev, projectNotes: val }));
                    }}
                    minHeight="200px"
                    placeholder="Add main project notes here..."
                  />

                  <div className="mt-4 border-t border-gray-800 pt-4 flex flex-col gap-2 pb-4">
                    {TAPE_COLORS.map(color => {
                      const isExpanded = expandedProjectTapeNotes[color];
                      const tape = state.tapes[color];
                      const hasNotes = !!tape.notes && tape.notes.trim() !== '';

                      return (
                        <div key={color} className="border border-gray-800/50 rounded-lg overflow-hidden bg-black/20 mx-1">
                          <button
                            onClick={() => setExpandedProjectTapeNotes(prev => ({ ...prev, [color]: !prev[color] }))}
                            className="w-full flex items-center justify-between px-3 py-2 hover:bg-white/5 transition-colors group"
                          >
                            <div className="flex items-center gap-2 flex-1 min-w-0 justify-start">
                              <div className="w-28 shrink-0 flex items-center gap-2">
                                <div className="w-5 h-5 group-hover:scale-110 transition-transform shrink-0">
                                  <TapeIcon color={`var(--color-synthux-${color.toLowerCase()})`} className="w-full h-full" />
                                </div>
                                <span className="text-[10px] font-bold uppercase tracking-widest truncate text-left" style={{ color: `var(--color-synthux-${color.toLowerCase()})` }}>
                                  {color}
                                </span>
                              </div>
                              {!isExpanded && hasNotes && (
                                <span className="text-[10px] text-gray-500 font-medium truncate flex-1 opacity-60 group-hover:opacity-100 transition-opacity text-left">
                                  {getNotePreview(tape.notes)}
                                </span>
                              )}
                              {hasNotes && !isExpanded && (
                                <div className="w-1.5 h-1.5 rounded-full bg-synthux-yellow animate-pulse shrink-0" />
                              )}
                            </div>
                            <ChevronDown size={14} className={`text-gray-500 transition-transform duration-300 ${isExpanded ? 'rotate-180' : ''}`} />
                          </button>

                          {isExpanded && (
                            <div className="p-2 border-t border-gray-800/50">
                              <NotesEditor
                                value={tape.notes || ''}
                                onChange={(val) => {
                                  setState(prev => ({
                                    ...prev,
                                    tapes: {
                                      ...prev.tapes,
                                      [color]: { ...prev.tapes[color], notes: val }
                                    }
                                  }));
                                }}
                                minHeight="100px"
                                placeholder={`Add notes for ${color} tape...`}
                              />
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          </div>
        </Rnd>
      )}

      {/* GLOBAL MODALS */}
      {
        confirmAction && (
          <ConfirmModal
            isOpen={true}
            onClose={() => setConfirmAction(null)}
            onConfirm={confirmAction.onConfirm}
            onDiscard={confirmAction.onDiscard}
            discardLabel={confirmAction.discardLabel}
            title={confirmAction.title}
            message={confirmAction.message}
            isDestructive={confirmAction.isDestructive}
            confirmLabel={confirmAction.confirmLabel}
            showCancel={confirmAction.showCancel}
            wide={confirmAction.wide}
          />
        )
      }

      <CleanupModal
        isOpen={showCleanupModal}
        onClose={() => setShowCleanupModal(false)}
        files={state.files}
        tapes={state.tapes}
        currentProjectName={currentProjectName}
        orphanedAssets={orphanedAssets}
        onConfirm={executeProjectCleanup}
        skBackups={skBackups}
        onDeleteSKBackup={handleDeleteSKBackup}
        skBackupLimit={SK_BACKUP_LIMIT}
        // Read at render rather than held in state: opening the modal is a render, so
        // a toggle flipped in Settings beforehand is always the one shown here.
        collapseHistoryOnSave={getDurabilityPref('collapseHistoryOnSave')}
      />

      <Toast
        toasts={toasts}
        onRemove={removeToast}
      />



      {/* MISSING FILES RESOLVER */}
      <MissingFilesResolver
        isOpen={!!missingFilesWarning}
        missingAssets={missingFilesWarning || []}
        projectName={currentProjectName}
        onResolve={(action, ids) => {
          if (action === 'remove') {
            editProject((prev: AppState) => {
              const next = { ...prev, files: { ...prev.files } };
              ids.forEach(id => delete next.files[id]);
              // Also clear from tapes
              const nextTapes = { ...prev.tapes };
              TAPE_COLORS.forEach(c => {
                nextTapes[c] = {
                  ...nextTapes[c],
                  slots: nextTapes[c].slots.map(s => (s.fileId && ids.includes(s.fileId)) ? { ...s, fileId: null } : s)
                };
              });
              return { ...prev, files: next.files, tapes: nextTapes };
            });
          }
          setMissingFilesWarning(null);
        }}
        onRelocate={async (asset) => {
          try {
            // @ts-ignore
            const [handle] = await window.showOpenFilePicker({
              multiple: false,
              types: [{
                description: 'Audio Files',
                accept: { 'audio/*': ['.wav', '.mp3', '.flac'] }
              }]
            });
            const file = await handle.getFile();
            setState((prev: AppState) => {
              const next = { ...prev, files: { ...prev.files } };
              const fileRecord = next.files[asset.fileId];
              if (fileRecord) {
                const updatedVersions = fileRecord.versions.map(v =>
                  v.id === asset.versionId ? { ...v, blob: file } : v
                );
                next.files[asset.fileId] = { ...fileRecord, versions: updatedVersions };
              }
              return next;
            });

            setMissingFilesWarning(prev => {
              if (!prev) return null;
              const next = prev.filter(a => a.versionId !== asset.versionId);
              return next.length > 0 ? next : null;
            });
          } catch (e: any) {
            if (e.name !== 'AbortError') {
              console.error("Relocation failed", e);
              showToast('Failed to relocate file: ' + e.message, 'error');
            }
          }
        }}
        onRecover={handleRecoverProjectAssetFromCache}
        onRecoverAll={handleRecoverAllMissingAssetsFromCache}
        onSmartRelocate={handleSmartRelocate}
        onRecoverSD={handleRecoverProjectAssetFromSD}
        onRecoverAllSD={handleRecoverAllMissingAssetsFromSD}
      />

      {/* PROCESSING OVERLAY */}
      {
        isProcessing && !transfer.job && (
          <div className="fixed inset-0 bg-black/50 backdrop-blur-sm z-[100] flex items-center justify-center animate-in fade-in duration-200">
            <div className="bg-[#1a1a1a] border border-white/10 p-8 rounded-2xl shadow-2xl flex flex-col items-center gap-4 min-w-[300px]">
              <Loader className="animate-spin text-indigo-500" size={32} />
              <div className="text-white font-medium text-lg">{progressMsg || "Processing..."}</div>
            </div>
          </div>
        )
      }

      {routeDialog && (
        <CardRouteInfoDialog
          route={routeDialog}
          usb={usb}
          usbSlots={usbSlots}
          reader={readerCheck}
          onConnect={() => { void usbSession.connect(); }}
          onAuthorize={() => { void usbSession.authorize(); }}
          onDisconnect={() => { void usbSession.disconnect(); }}
          onPickFolder={handleSetSDFolder}
          onOpenFormatting={() => { setRouteDialog(null); setAboutHelpTab('help'); setAboutHelpSection('formatting'); setShowAboutHelp(true); }}
          onOpenImportBuild={() => { setRouteDialog(null); openImportBuild(); }}
          onClose={() => setRouteDialog(null)}
        />
      )}

      {/* SYNC TRANSFER WINDOW (replaces the overlay while a sync runs) */}
      {transfer.job && (
        <TransferProgressModal job={transfer.job} onCancel={transfer.cancel} onClose={transfer.close} />
      )}


      <LogModal 
        isOpen={isLogModalOpen} 
        onClose={() => setIsLogModalOpen(false)} 
      />
      <Toast toasts={toasts} onRemove={removeToast} />
      <Suspense fallback={null}>
        <LibrarySyncModal
          isOpen={showLibrarySyncModal}
          onClose={() => setShowLibrarySyncModal(false)}
          userLibrary={userLibrary}
          sdHandle={sdHandle}
          onSetBackupFolder={handleSetSDFolder}
          onOpenProjectManager={() => {
            setShowLibrarySyncModal(false);
            setShowLibraryManager(false);
            setShowProjectManager(true);
          }}
          onDownloadZip={handleDownloadLibraryZip}
          onSyncComplete={() => handleRefreshLibrary()}
        />
      </Suspense>

      {projectNameModal && (
        <ProjectNameModal
          isOpen={projectNameModal.isOpen}
          onClose={() => setProjectNameModal(null)}
          onConfirm={projectNameModal.onConfirm}
          title={projectNameModal.title}
          confirmLabel={projectNameModal.confirmLabel}
          initialValue={projectNameModal.initialValue}
          message={projectNameModal.message}
          validate={projectNameModal.validate}
        />
      )}
    </ErrorBoundary>
  );
}

export default App;


