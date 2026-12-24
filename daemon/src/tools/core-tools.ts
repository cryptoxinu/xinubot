import { onArchive, registerSystemJob } from '../engine/module.ts';
import { ACTIVE, type Reader, readRun } from '../engine/rows.ts';
import { RunWorkspaces, type Workspace } from '../engine/workspace.ts';
import { XinuError } from '../errors.ts';
import type { DaemonModule } from '../host.ts';
import { onNoticeAction } from '../gateway/mount.ts';
import { onPolicyConfirm, registerFacts, registerStoreAccess, registerSubjectRule } from '../policy/index.ts';
import { askOwnerTool, closeQuestions } from './cards/ask-owner.ts';
import { registerOwnKinds } from './cards/own-kinds.ts';
import { sendCardTool } from './cards/send-card.ts';
import { filesWriteTool, folderSubjects } from './files/files-write.ts';
import { filesTool } from './files/files.ts';
import { CHANGED, KeptFiles } from './files/kept.ts';
import { type IsLocal, fileAccess, macVolumes } from './files/local-volume.ts';
import { type FileParts, textAt } from './files/parts.ts';
import { type ToTrash, macTrash } from './files/trash.ts';
import { type Folders, StoredFolders } from './paths/folders.ts';
import { FileGuard, type PathGuard } from './paths/guard.ts';

export { registerDigestGaps } from './cards/digest.ts';
export { registerCardKind } from './cards/kinds.ts';
export { registerFilePreview } from './files/previews.ts';

declare module '../host.ts' {
  interface PortMap {
    workspace: Workspace;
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
  toTrash?: ToTrash;
  /** For tests: whether a file lies on a disk of this Mac. */
  isLocal?: IsLocal;
}): DaemonModule {
  let kept: KeptFiles | null = null;
  return {
    name: 'core-tools',
    core: false,
    requires: ['toolRegistry', 'labels', 'quotas', 'policy'],
    wire(h) {
      const read = <T>(fn: (r: Reader) => T): T => h.store.readTx(fn);
      const folders = new StoredFolders({ read, clock: h.clock, dataRoot: o.folder });
      const workspaces = new RunWorkspaces({
        ...{ dataRoot: o.folder, blobs: () => h.port('blobs'), store: () => h.store },
      });
      const guard = new FileGuard({
        ...{ dataRoot: o.folder, layers: (space) => folders.layers(space) },
        spaceOf: (runId) => read((r) => readRun(r, runId).space),
      });
      const toTrash = o.toTrash ?? macTrash();
      const keeper = new KeptFiles({
        ...{ store: () => h.store, blobs: () => h.port('blobs'), clock: h.clock, log: h.log },
        ...{ folders, guard, toTrash },
      });
      kept = keeper;
      const parts: FileParts = {
        ...{ guard, folders, workspaces, toTrash, kept: keeper, store: () => h.store },
        labels: (threadId) => h.port('labels').read(threadId).labels,
        room: () => h.port('quotas').assertRoom('files'),
      };
      h.provide('workspace', workspaces);
      h.provide('pathGuard', guard);
      h.provide('folders', folders);
      h.provide('fileParts', parts);

      const tools = [askOwnerTool({ store: () => h.store }), filesTool(parts), filesWriteTool(parts)];
      registerOwnKinds(parts);
      h.extend('toolRegistry', (r) => {
        tools.forEach((t) => r.register(t));
        // Every module has registered its cards by now.
        r.register(sendCardTool());
      });
      for (const name of [...tools.map((t) => t.name), 'send_card']) registerFacts(name, '*', []);

      registerSubjectRule('files_write', '*', null, folderSubjects);
      const isLocal = o.isLocal ?? macVolumes();
      registerStoreAccess('files_write', (target) => {
        const folder = folders.list().find((f) => f.id === textAt(target, 'folderId'));
        if (folder === undefined) throw new XinuError('not_found', 'the folder is not open');
        return fileAccess(textAt(target, 'path'), folder.label, isLocal);
      });
      onNoticeAction(CHANGED, (t, card, action) => {
        if (action !== 'undo') throw new XinuError('unsupported', 'this notice has no such button');
        keeper.undo(t, card.id);
      });
      onPolicyConfirm('folder', '', (t, item) => folders.confirm(t, item));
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
          return keeper.resume();
        }),
      );
    },
    work() {
      // Not waited for: many files to put back must not keep the tools from their start.
      void kept?.resume();
      return Promise.resolve();
    },
    stop: () => kept?.stop() ?? Promise.resolve(),
  };
}

/** A run that may still go on keeps its workspace, however long it waits. A folder that no run names is left over. */
function isKept(read: <T>(fn: (r: Reader) => T) => T, now: number, runId: string): boolean {
  const row = read((r) => r.prepare('SELECT state, ended_at FROM runs WHERE id = ?').get([runId]));
  if (row === undefined) return false;
  if ((ACTIVE as readonly string[]).includes(String(row['state']))) return true;
  return Number(row['ended_at'] ?? now) > now - AGE_MS;
}
