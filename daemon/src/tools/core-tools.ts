import { realpathSync } from 'node:fs';
import { join } from 'node:path';
import type { FilePlace, Json, Operation } from '@xinu/proto';
import { Downloads } from '../engine/downloads.ts';
import { onArchive, registerSystemJob } from '../engine/module.ts';
import { onRunOver } from '../engine/registry.ts';
import { ACTIVE, type Reader, readRun } from '../engine/rows.ts';
import { RunWorkspaces, type Workspace } from '../engine/workspace.ts';
import { XinuError } from '../errors.ts';
import type { Helper } from '../helper/client.ts';
import type { DaemonModule } from '../host.ts';
import { onNoticeAction } from '../gateway/mount.ts';
import { mountWishes } from '../gateway/routes/wishes.ts';
import { registerLinks } from '../web/address-record.ts';
import {
  onPolicyConfirm,
  registerFacts,
  registerFolderPlace,
  registerStoreAccess,
  registerSubjectRule,
} from '../policy/index.ts';
import { askOwnerTool, closeQuestions } from './cards/ask-owner.ts';
import { askSecretTool } from './cards/ask-secret.ts';
import { registerOwnKinds } from './cards/own-kinds.ts';
import { sendCardTool } from './cards/send-card.ts';
import type { StoreAccess } from '../policy/facts.ts';
import { type RouteInput, mount } from '../routes.ts';
import { mountFolderFiles } from './files/choices.ts';
import { filesWriteTool, folderSubjects, touchedBy } from './files/files-write.ts';
import { fileLinks, filesTool } from './files/files.ts';
import { CHANGED, KeptFiles } from './files/kept.ts';
import { type VolumeReader, WITHOUT_MODES, macVolumes } from './files/local-volume.ts';
import {
  type MarkOf,
  type MarkOutside,
  OutsideFiles,
  type Quarantined,
  macQuarantine,
} from './files/outside.ts';
import type { FileParts } from './files/parts.ts';
import { accessAt, noFolder, placeFinder } from './files/place.ts';
import { rescueCopies } from './files/rescue.ts';
import type { ToTrash } from './files/trash.ts';
import { type Folders, StoredFolders } from './paths/folders.ts';
import { mandateTool } from './mandate/mandate.ts';
import { FileGuard, type PathGuard, isIn } from './paths/guard.ts';
import { wishTool } from './wish/index.ts';
import { wishesIn } from './wish/rows.ts';

export { registerDigestCheck, registerDigestGaps, registerDigestThread } from './cards/digest.ts';
export { registerCardKind } from './cards/kinds.ts';
export { registerFilePreview } from './files/previews.ts';

declare module '../host.ts' {
  interface PortMap {
    workspace: Workspace;
    /** What a run may bring in from outside, from a page and from the bot's own Mac together. */
    downloads: Downloads;
    pathGuard: PathGuard;
    folders: Folders;
    /** What the file tools have in common, for the shell. */
    fileParts: FileParts;
  }
}

const AGE_MS = 7 * 24 * 60 * 60_000;

/** Files, cards and questions: what every bot can do without leaving its conversation. The shell is a module of its own. */
export function coreToolsModule(o: {
  folder: string;
  /** Not given by itself: `main.ts` hands over the one of the Mac, and a test has to say which it means. */
  toTrash: ToTrash;
  /** For tests, which mount nothing and have no Xinu Host. */
  volumes?: VolumeReader;
  quarantined?: Quarantined;
  /** Only a test gives it: what marks a file from outside. */
  markOutside?: MarkOutside;
  /** Only a test gives it: which mark a file bears. */
  markOf?: MarkOf;
  helper?: Pick<Helper, 'call'>;
}): DaemonModule {
  let kept: KeptFiles | null = null;
  let given: Folders | null = null;
  let unhook: (() => void) | null = null;
  return {
    name: 'core-tools',
    core: false,
    requires: ['toolRegistry', 'labels', 'quotas', 'policy'],
    wire(h) {
      const read = <T>(fn: (r: Reader) => T): T => h.store.readTx(fn);
      const folders = new StoredFolders({
        ask: async () => (await host().call('files.list', {})).folders ?? [],
        ...{ read, clock: h.clock, dataRoot: o.folder },
        tell: () => h.optional('hostRules')?.tell(),
      });
      const workspaces = new RunWorkspaces({
        ...{ dataRoot: o.folder, blobs: () => h.port('blobs'), store: () => h.store },
        rescue: (runId, copies) => rescueCopies({ store: h.store, kept: keeper, toTrash }, runId, copies),
      });
      const guard = new FileGuard({
        ...{ dataRoot: o.folder, layers: (space) => folders.layers(space) },
        spaceOf: (runId) => read((r) => readRun(r, runId).space),
      });
      const { toTrash } = o;
      const diskOf = macVolumes(o.volumes);
      const host = (): Pick<Helper, 'call'> => o.helper ?? h.port('helper');
      const outside = new OutsideFiles({
        ...{ store: () => h.store, clock: h.clock, quarantined: o.quarantined ?? macQuarantine },
        log: h.log,
        ...(o.markOutside === undefined ? {} : { mark: o.markOutside }),
        ...(o.markOf === undefined ? {} : { markOf: o.markOf }),
      });
      const keeper = new KeptFiles({
        carry: (from, to) => outside.carry(from, to),
        ...{ store: () => h.store, blobs: () => h.port('blobs'), clock: h.clock, log: h.log },
        ...{ host, folders, guard, toTrash, folder: join(o.folder, 'kept') },
        async publish(p) {
          try {
            await host().call('system.file_publish', { ...p });
          } catch (e) {
            // Xinu Host of another version says the same as a disk that has no such step.
            if (
              e instanceof XinuError &&
              e.code === 'unsupported' &&
              !WITHOUT_MODES.has((await diskOf(p.path)) ?? '')
            )
              throw new XinuError('tool_failed', `${e.message}. Nothing was changed`);
            throw e;
          }
        },
      });
      kept = keeper;
      const ask = (path: string): Promise<FilePlace> => host().call('system.file_place', { path });
      const placeOf = placeFinder({ diskOf, ask });
      const parts: FileParts = {
        ...(o.volumes && { deviceOf: o.volumes.deviceOf }),
        host,
        ...{ guard, folders, workspaces, toTrash, kept: keeper, diskOf, placeOf, store: () => h.store },
        labels: (threadId) => h.port('labels').read(threadId).labels,
        addresses: (threadId) =>
          h.optional('addressRecord')?.addresses(threadId) ?? Promise.resolve(new Set<string>()),
        room: () => h.port('quotas').assertRoom('files'),
        outside,
      };
      h.provide('workspace', workspaces);
      h.provide('downloads', new Downloads(join(o.folder, 'quarantine')));
      h.provide('pathGuard', guard);
      mountFolderFiles(folders, host, o.folder);
      h.provide('folders', folders);
      given = folders;
      h.provide('fileParts', parts);
      h.extend('devices', (d) => d.onDisowned((t, { devices }) => folders.close(t, devices)));
      mount<RouteInput<Operation>, Json>('POST /folders/{id}/close', {
        handle(t, { params }, { deviceId }) {
          const folderId = params['id'] ?? '';
          if (folders.takeBack(t, folderId))
            h.port('audit').append(t, { kind: 'policy', body: { folderId, closed: true, deviceId } });
          return { status: 200, response: { folderId } };
        },
        after: () => h.optional('hostRules')?.heard() ?? Promise.resolve(),
      });

      const tools = [
        askOwnerTool({
          ...{ store: () => h.store, tasks: () => h.optional('tasks') },
          computers: () => h.optional('computers'),
        }),
        askSecretTool({ store: () => h.store, labels: parts.labels }),
        ...[filesTool(parts), filesWriteTool(parts)],
        wishTool({ store: () => h.store, tools: () => h.port('toolRegistry').all() }),
        mandateTool({
          ...{ store: () => h.store, mandates: () => h.port('mandates'), labels: () => h.port('labels') },
        }),
      ];
      mountWishes((t, isShown) => wishesIn(t, h.port('toolRegistry').all(), isShown));
      registerOwnKinds(parts);
      // An address in a file of the owner may stand in another one. It opens no page.
      registerLinks('files', fileLinks, { opens: false });
      h.extend('toolRegistry', (r) => {
        tools.forEach((t) => r.register(t));
        // Every module has registered its cards by now.
        r.register(sendCardTool());
      });
      for (const name of [...tools.map((t) => t.name), 'send_card']) registerFacts(name, '*', []);

      registerSubjectRule('files_write', '*', null, folderSubjects);
      registerStoreAccess('files_write', async (target) => {
        const found: StoreAccess[] = [];
        const all = folders.list().sort((a, b) => b.path.length - a.path.length);
        // A workspace is nobody's but the bot's, and what leaves it for a folder is judged by the folder.
        const isOutside = (path: string): boolean => !isIn(path, join(realpathSync(o.folder), 'workspaces'));
        for (const path of touchedBy(target).filter(isOutside)) {
          const folder = all.find((f) => isIn(path, f.path)) ?? noFolder(path);
          found.push(accessAt(await placeOf(path), folder));
        }
        const [first] = found;
        if (first === undefined) throw new XinuError('invalid_argument', 'it names no file');
        return found.find((x) => x.access !== 'only_owner') ?? first;
      });
      registerFolderPlace(async (path, choice, verified) => {
        const picked = (await folders.choices()).find(
          (c) => c.path === path && (choice === undefined || c.folderId === choice),
        );
        if (picked) verified?.(picked.folderId);
        // The folder itself counts, too: what it is called, and what a service left in it.
        const place = await placeOf(join(path, 'a file'));
        return {
          ...(picked && { hostChoice: picked.folderId }),
          place: place.state,
          ...(place.state === 'copied' ? { copiedBy: place.by } : {}),
        };
      });
      onNoticeAction(
        CHANGED,
        (t, card, action) => {
          if (action !== 'undo' && action !== 'undo_all')
            throw new XinuError('unsupported', 'this notice has no such button');
          return keeper.undo(t, card.id, action === 'undo_all');
        },
        { alsoSettled: true },
      );
      onPolicyConfirm('folder', '', (t, item) => folders.confirm(t, item));
      // A stop must close the questions in the same transaction. The periodic sweep also covers older runs.
      onRunOver((t, runId, end) => {
        if (end.state === 'cancelled' || end.state === 'outcome_unknown')
          closeQuestions(t, runId, end.waitRef);
      }, 'after');
      onArchive((runId) => workspaces.remove(runId));
      registerSystemJob('workspace-sweep', 'daily@04:20', () =>
        workspaces.sweep((id) => isKept(read, h.clock.now(), id)),
      );
      registerSystemJob('core-tools.upkeep', 'every@10m', () =>
        Promise.try(() => {
          h.store.tx((t) => {
            closeQuestions(t);
            folders.tellMoved(t);
            keeper.expire(t);
          });
          // One may have another name since a program was given it.
          folders.changed();
          return keeper.resume();
        }),
      );
    },
    async work(h) {
      await given?.refresh?.();
      // The end of a device or of its key takes its signature from the folders that it opened.
      unhook ??= h.store.onCommit((events) => {
        if (events.some((e) => e.type === 'device.changed')) given?.changed();
      });
      // Not waited for: many files to put back must not keep the tools from their start.
      void kept?.resume();
      void h
        .port('downloads')
        .begin()
        .catch((e: unknown) => h.log.error('downloads.begin', e));
      return Promise.resolve();
    },
    stop() {
      unhook?.();
      return kept?.stop() ?? Promise.resolve();
    },
  };
}

/** A run that may still go on keeps its workspace, however long it waits. A folder that no run names is left over. */
function isKept(read: <T>(fn: (r: Reader) => T) => T, now: number, runId: string): boolean {
  const row = read((r) => r.prepare('SELECT state, ended_at FROM runs WHERE id = ?').get([runId]));
  if (row === undefined) return false;
  if ((ACTIVE as readonly string[]).includes(String(row['state']))) return true;
  return Number(row['ended_at'] ?? now) > now - AGE_MS;
}
