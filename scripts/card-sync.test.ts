/* eslint-disable @typescript-eslint/no-explicit-any -- stand-in device link and folder handles */
/**
 * End-to-end: exportSDStructure and calculateSyncDiff over both routes, with slot
 * files from 4.2 (the package's encodeWav, identity in the card snapshot).
 *
 * Run through scripts/check-card-sync.mjs (it bundles this file). USB is the real
 * UsbBackend over a stand-in SkLink that keeps files in memory and checks uploads
 * with the package's own checkUploadable; the card reader is the real FolderBackend
 * over a folder on disk.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { checkUploadable, encodeWav, inspectWav, isFileName, MAX_FILE_SIZE, SLOT_LOADABLE, SLOT_OCCUPIED } from '@synthuxacademy/spotykach-transfer';
import { UsbBackend } from '../src/lib/usb/usbBackend';
import { FolderBackend } from '../src/lib/card/folderBackend';
import { exportSDStructure } from '../src/utils/exportUtils';
import { calculateSyncDiff, scanDeviceChanges } from '../src/utils/importUtils';
import { importedSnapshotSlot } from '../src/lib/card/cardSnapshot';
import { getInitialState } from '../src/utils/initialState';
import { assembleWav } from '../src/lib/audio/wavHeader';
import { completeProjectConfig, generateConfigText, parseConfigText, sameProjectConfig } from '../src/utils/configText';
import { DEFAULT_PROJECT_CONFIG, type AppState, type FileRecord, type ProjectConfig } from '../src/types';
import { DirH } from './testFolder';

let failures = 0;
const check = (ok: boolean, label: string, detail = '') => {
    console.log(`${ok ? '  ok ' : 'FAIL '} ${label}${detail ? `  (${detail})` : ''}`);
    if (!ok) failures++;
};
(globalThis as any).window = { addEventListener() {}, removeEventListener() {} };

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const pcm = (seconds: number, hz: number) => {
    const frames = Math.round(seconds * 48000);
    const f = new Float32Array(frames * 2);
    for (let i = 0; i < frames; i++) { f[i * 2] = Math.sin(2 * Math.PI * hz * i / 48000) * 0.4; f[i * 2 + 1] = f[i * 2]; }
    return new Uint8Array(f.buffer);
};
let n = 0;
const record = (id: string, name: string, seconds: number, hz: number, slicePoints?: number[]): FileRecord => {
    const v = `${id}-v${++n}`;
    return {
        id, name: `${name.toLowerCase()}.wav`, originalName: `${name.toLowerCase()}.wav`, isParked: false, currentVersionId: v,
        versions: [{ id: v, timestamp: n, description: 'Original', blob: assembleWav(pcm(seconds, hz), { id, slicePoints }), duration: seconds }],
    } as FileRecord;
};
const project = (): AppState => {
    const s: any = getInitialState();
    s.files = {
        kick: record('kick', 'KICK', 1, 60, [0, 0.5]),
        pad: record('pad', 'PAD', 2, 220),
        long: record('long', 'LONG', 43, 110, [0, 20, 42.5]),
    };
    s.tapes.Blue.slots[0].fileId = 'kick';
    s.tapes.Blue.slots[1].fileId = 'pad';
    s.tapes.Blue.slots[2].fileId = 'long';
    return s;
};

const sliced = (wav: { cues: number[]; frames: number } | null) => {
    const kept = (wav?.cues ?? []).reduce<number[]>((k, c) =>
        c + 48 > wav!.frames || (k.length && c - k[k.length - 1] < 48) ? k : [...k, c], []);
    return kept.length < 2 ? 0 : kept.length;
};
const info = {
    protoMajor: 1, protoMinor: 0, tapes: 6, slots: 6, tapeNames: 'BGPRTY', maxChunk: 4096,
    maxFrames: 2016000, maxCues: 255, totalKiB: 16_000_000, freeKiB: 15_000_000, firmware: '1.3.1',
};
/**
 * `protoMinor: 1` is firmware with the settings commands (1.4.0.b4 and later), `2`
 * with the small-file commands (1.4.0.b5 and later). `slicedCues` lists cues as
 * firmware 1.4.2 does (`finalize_cue_points`): only the ones it slices by.
 */
const device = ({ protoMinor = 0, slicedCues = false } = {}) => {
    const files = new Map<string, Uint8Array>();
    const calls = { upload: 0, readSlot: 0, download: 0, configWrite: 0, fileWrite: 0 };
    const config = { text: null as string | null };
    const texts = new Map<string, string>();
    const link: any = {
        closed: false, onclose: null, info: { ...info, protoMinor },
        async hello() { return this.info; },
        hasConfig() { return protoMinor >= 1; },
        async readConfig() { return config.text; },
        async writeConfig(text: string) { calls.configWrite++; config.text = text; },
        hasFiles() { return protoMinor >= 2; },
        async readFile(name: string) { return texts.get(name) ?? null; },
        async writeFile(name: string, text: string) {
            if (!isFileName(name)) throw new Error(`bad name ${name}`);
            if (new TextEncoder().encode(text).length > MAX_FILE_SIZE) throw new Error(`${name} too big`);
            calls.fileWrite++;
            texts.set(name, text);
        },
        async list() {
            const out = [];
            for (let t = 0; t < 6; t++) for (let s = 0; s < 6; s++) {
                const f = files.get(`${t}:${s}`);
                const i = f ? inspectWav(f) : null;
                out.push({ tape: t, slot: s, flags: f ? SLOT_OCCUPIED | SLOT_LOADABLE : 0, fileSize: f?.length ?? 0,
                    frames: i?.frames ?? 0, sampleRate: i?.sampleRate ?? 0, cues: (slicedCues ? sliced(i) : i?.cues.length) ?? 0, channels: 2, bits: 32, name: i?.name ?? '' });
            }
            return out;
        },
        async readSlot(t: number, s: number, work: any) {
            calls.readSlot++;
            const f = files.get(`${t}:${s}`)!;
            return work(f.length, async (o: number, l: number) => f.slice(o, o + l));
        },
        async upload(t: number, s: number, bytes: Uint8Array) {
            const problems = checkUploadable(bytes, info);
            if (problems.length) throw new Error(problems.join(' '));
            calls.upload++;
            files.set(`${t}:${s}`, bytes);
        },
        async download(t: number, s: number) { calls.download++; return files.get(`${t}:${s}`)!; },
        async remove(t: number, s: number) { files.delete(`${t}:${s}`); },
        async request() { return new Uint8Array([0]); },
        async exit() {},
    };
    return { files, calls, config, texts, backend: new UsbBackend({ link, info: link.info } as any) };
};

const build = async (state: AppState, card: any, events: any[] = []) =>
    exportSDStructure(state, { card, directWrite: true, skMode: 'overwrite', includeConfig: false, onSlot: e => events.push(e) });

// ---------------------------------------------------------------------------

const run = async () => {
    console.log('\nUSB: write, recognise, skip');
    let state = project();
    const usb = device();
    const events: any[] = [];
    const snapshot = (await build(state, usb.backend, events))!;
    check(usb.calls.upload === 3, 'first build uploads all three', String(usb.calls.upload));
    const stored = [...usb.files.values()].map(b => inspectWav(b)!);
    check(stored.every(w => w.dataOffset % 4 === 0 && w.sampleRate === 48000), 'slot files on the device are aligned 48 kHz float');
    check(stored.some(w => w.name === 'kick.wav' && w.cues.length === 2), 'KICK carries its name and 2 slices');
    const longEvent = events.find(e => e.slot === 'Blue3' && e.phase === 'done');
    check(longEvent?.cut?.fromFrames === 43 * 48000 && longEvent.cut.toFrames === 2016000, 'LONG (43 s) is cut to 2,016,000 frames, and the event says so', JSON.stringify(longEvent?.cut));
    check(stored.some(w => w.frames === 2016000 && w.cues.length === 2), "LONG's slice at 42.5 s is dropped");
    check(!!snapshot.slots.Blue1?.audioHash && snapshot.slots.Blue1.size !== undefined && snapshot.slots.Blue1.name === 'kick.wav', 'the snapshot records audio hash and fingerprint');
    state = { ...state, cardSnapshot: snapshot };

    usb.calls.readSlot = 0;
    let diff = await calculateSyncDiff(state, usb.backend);
    const m = (slot: string) => diff.slots[slot];
    check(['Blue1', 'Blue2', 'Blue3'].every(s => m(s).status === 'MATCH' && m(s).match === 'snapshot' && !m(s).staleHeader), 'the diff recognises all three by the snapshot', ['Blue1', 'Blue2', 'Blue3'].map(s => `${m(s).status}/${m(s).match}`).join(' '));
    check(usb.calls.readSlot === 0, 'without a single header read over USB', String(usb.calls.readSlot));

    usb.calls.upload = 0;
    await build(state, usb.backend);
    check(usb.calls.upload === 0, 'a second build skips all three (nothing sent)', String(usb.calls.upload));

    console.log('\nUSB: rename and edit');
    const renamed: AppState = { ...state, files: { ...state.files, pad: { ...state.files.pad, name: 'pad two.wav' } } };
    diff = await calculateSyncDiff(renamed, usb.backend);
    check(diff.slots.Blue2.status === 'MATCH' && diff.slots.Blue2.staleHeader === true && diff.slots.Blue2.match === 'snapshot',
        'renamed PAD: in sync, header update (not a conflict, nothing pooled)', `${diff.slots.Blue2.status} stale=${diff.slots.Blue2.staleHeader}`);
    const edited = record('kick', 'KICK', 1, 80, [0, 0.5]);
    const changed: AppState = { ...state, files: { ...state.files, kick: edited } };
    diff = await calculateSyncDiff(changed, usb.backend);
    check(diff.slots.Blue1.status === 'CONFLICT' && diff.slots.Blue1.ownOlderVersion === true && diff.slots.Blue1.match === 'snapshot', 'edited KICK audio: Changed, matched by snapshot');
    usb.calls.upload = 0;
    const snap2 = (await build(changed, usb.backend))!;
    check(usb.calls.upload === 1 && snap2.slots.Blue1.audioHash !== snapshot.slots.Blue1.audioHash, 'the build re-uploads only KICK, and the snapshot follows', String(usb.calls.upload));
    const renamedNow: AppState = { ...changed, files: { ...changed.files, pad: renamed.files.pad }, cardSnapshot: snap2 };
    usb.calls.upload = 0;
    const renamedSnap = (await build(renamedNow, usb.backend))!;
    check(usb.calls.upload === 1 && inspectWav(usb.files.get('0:1')!)?.name === 'pad two.wav', 'the build rewrites PAD under its new name', String(usb.calls.upload));
    diff = await calculateSyncDiff({ ...renamedNow, cardSnapshot: renamedSnap }, usb.backend);
    check(diff.slots.Blue2.status === 'MATCH' && !diff.slots.Blue2.staleHeader, 'and then it is in sync');

    console.log('\nUSB: a source that is not 48 kHz float (FLAC, 44.1 kHz)');
    {
        const dev = device();
        const flac = (bytes: number[]) => {
            const v = `flac-v${++n}`;
            return { id: 'flac', name: 'loop.flac', originalName: 'loop.flac', isParked: false, currentVersionId: v,
                versions: [{ id: v, timestamp: n, description: 'Original', blob: new Blob([new Uint8Array(bytes)], { type: 'audio/flac' }), duration: 1 }] } as FileRecord;
        };
        // Stands in for ffmpeg: the same "decoded" audio whatever the bytes.
        const onConvert = async () => assembleWav(pcm(1, 500));
        const fstate: AppState = { ...project(), files: { flac: flac([1, 2, 3]) }, cardSnapshot: undefined };
        fstate.tapes.Blue.slots = fstate.tapes.Blue.slots.map(s => ({ ...s, fileId: s.id === 1 ? 'flac' : null }));
        const fsnap = (await exportSDStructure(fstate, { card: dev.backend, directWrite: true, skMode: 'overwrite', includeConfig: false, onConvert }))!;
        check(!!fsnap.slots.Blue1?.hash, 'the snapshot records the source hash');
        diff = await calculateSyncDiff({ ...fstate, cardSnapshot: fsnap }, dev.backend);
        check(diff.slots.Blue1.status === 'MATCH' && diff.slots.Blue1.match === 'snapshot',
            'unchanged: in sync by the snapshot, not Changed', `${diff.slots.Blue1.status}/${diff.slots.Blue1.match}`);
        const fedited: AppState = { ...fstate, files: { flac: flac([4, 5, 6]) }, cardSnapshot: fsnap };
        diff = await calculateSyncDiff(fedited, dev.backend);
        check(diff.slots.Blue1.status === 'CONFLICT' && diff.slots.Blue1.ownOlderVersion === true, 'a new version: Changed');
    }

    console.log('\nUSB: another project with the same files (no snapshot, other ids)');
    {
        const dev = device();
        await build(project(), dev.backend);
        const other: any = { ...project(), cardSnapshot: undefined };
        other.files = {
            k2: record('k2', 'KICK', 1, 60, [0, 0.5]),
            p2: record('p2', 'PAD', 2, 220, [0, 1]),     // slices added in this project
            l2: record('l2', 'LONG', 43, 110, [0, 20, 42.5]),
        };
        ['k2', 'p2', 'l2'].forEach((id, i) => { other.tapes.Blue.slots[i].fileId = id; });
        dev.calls.download = 0;
        diff = await calculateSyncDiff(other, dev.backend);
        const s = (slot: string) => `${diff.slots[slot].status}/${diff.slots[slot].match}${diff.slots[slot].staleHeader ? '/stale' : ''}`;
        check(['Blue1', 'Blue3'].every(k => diff.slots[k].status === 'MATCH' && diff.slots[k].match === 'predicted' && !diff.slots[k].staleHeader && !!diff.slots[k].adopt),
            'same name and audio: in sync by prediction, nothing to write (LONG too, as cut)', `${s('Blue1')} ${s('Blue3')}`);
        check(diff.slots.Blue2.status === 'MATCH' && diff.slots.Blue2.match === 'predicted' && diff.slots.Blue2.staleHeader === true && !diff.slots.Blue2.adopt,
            'same audio, other slices: a header update, nothing pooled', s('Blue2'));
        check(dev.calls.download === 0, 'without downloading a slot', String(dev.calls.download));

        const adopted: AppState = { ...other, cardSnapshot: { updatedAt: '', slots: { Blue1: diff.slots.Blue1.adopt!, Blue3: diff.slots.Blue3.adopt! } } };
        dev.calls.readSlot = 0;
        diff = await calculateSyncDiff(adopted, dev.backend);
        check(diff.slots.Blue1.match === 'snapshot' && diff.slots.Blue3.match === 'snapshot' && diff.slots.Blue1.status === 'MATCH',
            'recorded: the next diff ties them by the snapshot', `${s('Blue1')} ${s('Blue3')}`);
        dev.calls.upload = 0;
        await build(adopted, dev.backend);
        check(dev.files.size === 3 && dev.calls.upload === 1, 'a build after it uploads only PAD (its slices)', String(dev.calls.upload));

        const imposter: any = { ...project(), cardSnapshot: undefined, files: { k3: record('k3', 'KICK', 1, 61, [0, 0.5]) } };
        imposter.tapes.Blue.slots = imposter.tapes.Blue.slots.map((x: any) => ({ ...x, fileId: x.id === 1 ? 'k3' : null }));
        diff = await calculateSyncDiff(imposter, dev.backend);
        check(diff.slots.Blue1.status === 'CONFLICT' && diff.slots.Blue1.match === 'name', 'same name and length, other audio: still "Same name?"', s('Blue1'));
    }
    {
        const dev = device();
        const flacRecord = (id: string) => ({ id, name: 'loop.flac', originalName: 'loop.flac', isParked: false, currentVersionId: `${id}-v`,
            versions: [{ id: `${id}-v`, timestamp: 0, description: 'Original', blob: new Blob([new Uint8Array([9, 9, 9])], { type: 'audio/flac' }), duration: 1 }] } as FileRecord);
        const onConvert = async () => assembleWav(pcm(1, 700));
        const a: any = { ...project(), files: { fa: flacRecord('fa') }, cardSnapshot: undefined };
        a.tapes.Blue.slots = a.tapes.Blue.slots.map((x: any) => ({ ...x, fileId: x.id === 1 ? 'fa' : null }));
        await exportSDStructure(a, { card: dev.backend, directWrite: true, skMode: 'overwrite', includeConfig: false, onConvert });
        const b: any = { ...a, files: { fb: flacRecord('fb') } };
        b.tapes.Blue.slots = b.tapes.Blue.slots.map((x: any) => ({ ...x, fileId: x.id === 1 ? 'fb' : null }));
        diff = await calculateSyncDiff(b, dev.backend, { convert: onConvert });
        check(diff.slots.Blue1.status === 'MATCH' && diff.slots.Blue1.match === 'predicted', 'a FLAC in another project: converted the way a build does, in sync',
            `${diff.slots.Blue1.status}/${diff.slots.Blue1.match}`);
    }

    console.log('\nUSB: a slot recorded on the device, imported into its slot');
    {
        const dev = device();
        dev.files.set('1:0', new Uint8Array(await assembleWav(pcm(1.5, 330)).arrayBuffer()));
        const empty: AppState = { ...project(), cardSnapshot: undefined };
        diff = await calculateSyncDiff(empty, dev.backend);
        const listed = diff.slots.Green1.remote;
        const file = await dev.backend.readFile('Green', 1);
        const recorded: FileRecord = { id: 'rec', name: '1.wav', originalName: '1.wav', isParked: false, currentVersionId: 'rec-v',
            versions: [{ id: 'rec-v', timestamp: 0, description: 'Imported', blob: file, duration: 1.5 }] } as FileRecord;
        const withRec: AppState = {
            ...empty,
            files: { ...empty.files, rec: recorded },
            cardSnapshot: { updatedAt: '', slots: { Green1: (await importedSnapshotSlot('rec', file, listed, 'usb'))! } },
        };
        withRec.tapes.Green.slots[0].fileId = 'rec';
        dev.calls.readSlot = 0;
        diff = await calculateSyncDiff(withRec, dev.backend);
        check(diff.slots.Green1.status === 'MATCH' && diff.slots.Green1.match === 'snapshot',
            'the import is recorded: the next diff ties it by the snapshot (no conflict, nothing pooled)', `${diff.slots.Green1.status}/${diff.slots.Green1.match}`);
        check(dev.calls.readSlot === 0, 'without a header read', String(dev.calls.readSlot));
        check(!diff.slots.Green1.staleHeader, 'no header update just to add the name "1.wav"');
        const named: AppState = { ...withRec, files: { ...withRec.files, rec: { ...recorded, name: 'field recording' } } };
        diff = await calculateSyncDiff(named, dev.backend);
        check(diff.slots.Green1.status === 'MATCH' && diff.slots.Green1.staleHeader === true, 'renamed in the app: a header update writes the name');
    }

    console.log('\nUSB: firmware 1.4.2 lists only the cues it slices by');
    {
        const only = (files: Record<string, FileRecord>): AppState => {
            const s: any = { ...project(), files, cardSnapshot: undefined };
            const ids = Object.keys(files);
            s.tapes.Blue.slots = s.tapes.Blue.slots.map((x: any, i: number) => ({ ...x, fileId: ids[i] ?? null }));
            return s;
        };
        const marked = only({
            lone: record('lone', 'LONE', 1, 200, [0]),
            // 48,019 frames, so the marker at 1 s is 19 before the end. Slice points are read
            // back rounded to 1 ms, so two of them are never closer than the device's 1 ms.
            tail: record('tail', 'TAIL', 1.0004, 300, [0, 0.5, 1]),
        });
        const both = ['Blue1', 'Blue2'];
        const says = () => both.map(k => `${diff.slots[k].status}/${diff.slots[k].match}${diff.slots[k].staleHeader ? '/stale' : ''}`).join(' ');
        const inSync = () => both.every(k => diff.slots[k].status === 'MATCH' && diff.slots[k].match === 'snapshot' && !diff.slots[k].staleHeader);
        for (const slicedCues of [false, true]) {
            const dev = device({ slicedCues });
            const snap = (await build(marked, dev.backend))!;
            await dev.backend.listSlots();
            const after = { ...marked, cardSnapshot: snap };
            diff = await calculateSyncDiff(after, dev.backend);
            check(inSync(), `a lone marker, and one under 1 ms from the end: in sync on ${slicedCues ? '1.4.2' : '1.4.1'}`, says());
            dev.calls.upload = 0;
            await build(after, dev.backend);
            check(dev.calls.upload === 0, 'and a second build sends nothing', String(dev.calls.upload));
        }

        // A card and snapshot from before `slotCueFrames`, with every marker in the file and counted.
        const dev = device({ slicedCues: true });
        const slots: any = {};
        const written: [string, string, number, number, number, number[]][] = [['lone', '0:0', 1, 200, 1, [0]], ['tail', '0:1', 1.0004, 300, 2, [0, 24000, 48000]]];
        for (const [id, at, seconds, hz, slot, cues] of written) {
            const f = new Float32Array(pcm(seconds, hz).buffer).filter((_, i) => i % 2 === 0);
            const file = encodeWav({ left: f, right: f, cues, name: `${id}.wav` });
            dev.files.set(at, file);
            slots[`Blue${slot}`] = { ...(await importedSnapshotSlot(id, new Blob([file as BlobPart]) as File, undefined, 'usb'))!, cues: cues.length };
        }
        const before: AppState = { ...marked, cardSnapshot: { updatedAt: '', slots } };
        diff = await calculateSyncDiff(before, dev.backend);
        check(both.every(k => diff.slots[k].status === 'MATCH' && diff.slots[k].staleHeader), 'a card from before: a header update, no conflict', says());
        dev.calls.upload = 0;
        const now = { ...before, cardSnapshot: (await build(before, dev.backend))! };
        await dev.backend.listSlots();
        diff = await calculateSyncDiff(now, dev.backend);
        check(dev.calls.upload === 2 && inSync(), 'written once, then in sync', `${dev.calls.upload} ${says()}`);
    }

    console.log('\nUSB: a preset write leaves the slots it does not fill');
    {
        const dev = device();
        const own = new Uint8Array(await assembleWav(pcm(1, 440)).arrayBuffer());
        dev.files.set('2:0', own);   // Pink 1, recorded on the device
        dev.files.set('0:0', own);   // Blue 1, which the preset fills
        await exportSDStructure({ ...project(), cardSnapshot: undefined }, { card: dev.backend, directWrite: true, skMode: 'overwrite', includeProject: false, includeConfig: false });
        check(dev.files.get('2:0') === own, 'Pink 1, not in the preset, is untouched');
        check(dev.files.get('0:0') !== own && dev.files.size === 4, 'Blue 1 is replaced, nothing else removed', String(dev.files.size));
    }

    console.log('\nconfig.txt: record right away');
    {
        const parsed = parseConfigText('rec_nw_a\n0\n\nrec_nw_b\n1\n')!;
        check(!parsed.rec_nw_a && parsed.rec_nw_b && !parsed.unknown, 'rec_nw_a and rec_nw_b are read per deck');
        check(/rec_nw_a\n0\n\nrec_nw_b\n1\n/.test(generateConfigText(parsed)), 'and written back');
        const older: Partial<ProjectConfig> = { ...DEFAULT_PROJECT_CONFIG };
        delete older.rec_nw_a;
        delete older.rec_nw_b;
        check(/rec_nw_a\n0\n/.test(generateConfigText(completeProjectConfig(older))), 'a project from before the setting gets 0');
        const kept = completeProjectConfig({ ...older, unknown: [{ key: 'rec_nw_a', value: '1' }] });
        check(kept.rec_nw_a && !kept.unknown, 'a value kept while the key was unknown becomes the setting');
        check(sameProjectConfig(older, DEFAULT_PROJECT_CONFIG), 'an older copy matches a newer one with the default');
        check(!sameProjectConfig(older, { ...DEFAULT_PROJECT_CONFIG, rec_nw_a: true }), 'but not one that switched it on');
    }

    console.log('\nUSB: config.txt');
    {
        const settings = { ...project(), cardSnapshot: undefined, projectConfig: { ...project().projectConfig!, mid_ch_a: 7 } };
        const opts = { directWrite: true, skMode: 'overwrite', includeProject: false, includeConfig: true } as const;

        const old = device();
        check(!old.backend.readConfig && !old.backend.writeConfig, 'protocol 1.0 firmware: no config over USB, as before');
        await exportSDStructure(settings, { ...opts, card: old.backend });
        check(old.calls.configWrite === 0, 'and a build writes no config.txt there');

        const dev = device({ protoMinor: 1 });
        await exportSDStructure(settings, { ...opts, card: dev.backend });
        check(dev.calls.configWrite === 1 && /mid_ch_a\n7/.test(dev.config.text ?? ''), 'protocol 1.1: a build writes config.txt', dev.config.text ?? 'none');
        await exportSDStructure(settings, { ...opts, card: dev.backend });
        check(dev.calls.configWrite === 1, 'an unchanged config.txt is not written again', String(dev.calls.configWrite));
        const configDiff = await calculateSyncDiff(settings, dev.backend);
        check(configDiff.config?.status === 'MATCH' && configDiff.config.location === 'sk', 'the diff reads it back: MATCH', `${configDiff.config?.status}`);
        dev.config.text = 'mid_ch_a\n3\n';
        check((await calculateSyncDiff(settings, dev.backend)).config?.status === 'CONFLICT', 'a different config.txt on the device is a conflict');
    }

    console.log('\nUSB: README.md and SK/project.json');
    {
        const opts = { directWrite: true, skMode: 'overwrite', includeConfig: false, projectName: 'demo' } as const;

        const old = device({ protoMinor: 1 });
        check(!old.backend.files, 'protocol 1.1 firmware: no files store');
        await exportSDStructure({ ...project(), cardSnapshot: undefined }, { ...opts, card: old.backend });
        check(old.calls.fileWrite === 0 && old.files.size === 3, 'and a build still writes the slots, no README or project.json', `${old.calls.fileWrite} files, ${old.files.size} slots`);

        const dev = device({ protoMinor: 2 });
        const snap = (await exportSDStructure({ ...project(), cardSnapshot: undefined }, { ...opts, card: dev.backend }))!;
        check(dev.texts.has('README.md'), 'protocol 1.2: a build writes README.md');
        const identity = JSON.parse(dev.texts.get('SK/project.json') ?? 'null');
        check(identity?.metadata?.projectName === 'demo' && identity.tapes.Blue.slots[0].fileId === 'kick', 'and SK/project.json, with the tapes');
        check(!dev.texts.get('SK/project.json')!.includes('\n'), 'written compact over USB');
        check(!!(await dev.backend.files!.read('SK/project.json')), 'read back through the files store');
        let refused = '';
        try { await dev.backend.files!.write('WAV_Builder/Projects/demo/project.json', new Blob(['{}'])); } catch (e) { refused = (e as Error).message; }
        check(/card reader/.test(refused), 'other paths are refused (the project copy stays card reader only)', refused);

        // A big library: 400 files, three in slots.
        const big = { ...project(), cardSnapshot: undefined };
        for (let i = 0; i < 400; i++) big.files[`extra-${i}`] = { ...big.files.pad, id: `extra-${i}`, name: `a fairly long sample name number ${i}.wav`, originalName: `a fairly long sample name number ${i}.wav` };
        await exportSDStructure(big, { ...opts, card: dev.backend });
        const trimmed = JSON.parse(dev.texts.get('SK/project.json')!);
        check(Object.keys(trimmed.files).sort().join() === 'kick,long,pad', 'too big for one frame: only the files in slots', `${Object.keys(trimmed.files).length} files`);

        const refusing = device({ protoMinor: 2 });
        refusing.backend.link.writeFile = async () => { throw new Error('unknown command'); };
        await exportSDStructure({ ...project(), cardSnapshot: undefined }, { ...opts, card: refusing.backend });
        check(refusing.files.size === 3 && refusing.texts.size === 0, 'a device that refuses the files still gets the slots', `${refusing.files.size} slots`);

        const noted = { ...project(), cardSnapshot: undefined, projectNotes: 'first take' };
        const fresh = device({ protoMinor: 2 });
        check((await calculateSyncDiff(noted, fresh.backend)).notes?.status === 'LOCAL_ONLY', 'no SK/project.json yet: the notes are local only');
        await exportSDStructure(noted, { ...opts, card: fresh.backend });
        check((await calculateSyncDiff(noted, fresh.backend)).notes?.status === 'MATCH', 'after a build the notes match');
        const edited = { ...noted, projectNotes: 'second take' };
        check((await calculateSyncDiff(edited, fresh.backend)).notes?.status === 'CONFLICT', 'changed project notes differ from the card');
        const tapeEdited = { ...noted, tapes: { ...noted.tapes, Blue: { ...noted.tapes.Blue, notes: 'loops' } } };
        check((await calculateSyncDiff(tapeEdited, fresh.backend)).notes?.status === 'CONFLICT', 'so do changed tape notes');
        check((await calculateSyncDiff(noted, old.backend)).notes === undefined, 'protocol 1.1: no notes comparison');

        dev.calls.download = 0;
        const changes = await scanDeviceChanges(dev.backend, { snapshot: snap, projectName: 'demo' });
        check(!!changes && dev.calls.download === 0, 'device changes over USB still come from the snapshot, no downloads', String(dev.calls.download));
    }

    console.log('\nUSB: a slot file from before 4.2');
    const legacy: AppState = { ...state, cardSnapshot: undefined };
    const oldKick = assembleWav(pcm(1, 60), { id: 'kick', hash: 'x', name: 'kick.wav', slicePoints: [0, 0.5] });
    usb.files.set('0:0', new Uint8Array(await oldKick.arrayBuffer()));
    usb.calls.readSlot = 0;
    diff = await calculateSyncDiff(legacy, usb.backend);
    check(diff.slots.Blue1.match === 'id' && usb.calls.readSlot > 0, 'without a snapshot, an ICMT slot file is matched by its id (header read)', `${diff.slots.Blue1.status}/${diff.slots.Blue1.match}`);

    console.log('\nCard reader');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cardsync-'));
    try {
        const reader = new FolderBackend(new DirH('card', dir) as any);
        let rstate = project();
        const rsnap = (await build(rstate, reader))!;
        rstate = { ...rstate, cardSnapshot: rsnap };
        const blue1 = fs.readFileSync(path.join(dir, 'SK', 'B', fs.readdirSync(path.join(dir, 'SK', 'B')).find(f => /^1\./i.test(f))!));
        check(inspectWav(new Uint8Array(blue1))?.name === 'kick.wav', 'the card reader writes the same slot files');
        diff = await calculateSyncDiff(rstate, reader);
        check(['Blue1', 'Blue2', 'Blue3'].every(s => diff.slots[s].status === 'MATCH' && diff.slots[s].match === 'snapshot'), 'the diff recognises them by the snapshot', ['Blue1', 'Blue2', 'Blue3'].map(s => `${diff.slots[s].status}/${diff.slots[s].match}`).join(' '));
        const again: any[] = [];
        await build(rstate, reader, again);
        check(again.filter(e => e.phase === 'skipped').length === 3 && !again.some(e => e.phase === 'done'), 'a second card-reader build skips all three', again.map(e => e.phase).join(','));

        // The device-test case: an older project against a card it wrote. Different id,
        // old header, same audio.
        const other = { ...project(), cardSnapshot: undefined };
        const reimported = record('new-id-for-pad', 'PAD', 2, 220);
        other.files = { ...other.files, 'new-id-for-pad': reimported };
        other.tapes.Blue.slots[1].fileId = 'new-id-for-pad';
        const oldPad = assembleWav(pcm(2, 220), { id: 'some-old-id', hash: 'old-whole-file-hash', name: 'pad.wav' });
        const bdir = path.join(dir, 'SK', 'B');
        const pad = fs.readdirSync(bdir).find(f => /^2\./i.test(f))!;
        fs.writeFileSync(path.join(bdir, pad), Buffer.from(await oldPad.arrayBuffer()));
        diff = await calculateSyncDiff(other, new FolderBackend(new DirH('card', dir) as any));
        check(diff.slots.Blue2.status === 'MATCH' && diff.slots.Blue2.match === 'audio' && diff.slots.Blue2.staleHeader === true,
            'same audio under an old header and another id: MATCH by audio, rewritten once (no conflict, no pool)', `${diff.slots.Blue2.status}/${diff.slots.Blue2.match}`);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }

    console.log(failures ? `\n${failures} failed` : '\nAll good');
    process.exit(failures ? 1 : 0);
};
run().catch(e => { console.error(e); process.exit(1); });
