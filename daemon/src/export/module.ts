import type {
  ExportAnswer,
  ExportList,
  ExportPreview,
  ExportQuery,
  ExportRequest,
  ExportSavedRequest,
  ExportState,
  Operation,
} from '@xinu/proto';
import { freeAt } from '../backup/service.ts';
import { XinuError } from '../errors.ts';
import type { DaemonModule } from '../host.ts';
import { idMaker } from '../ids.ts';
import { type RouteInput, mount } from '../routes.ts';
import type { DataDir } from '../store/datadir.ts';
import { worksOf } from './notes.ts';
import { type ExportFile, Exports } from './service.ts';

declare module '../host.ts' {
  interface PortMap {
    /** What the gateway sends to the device that signed. */
    exportFiles: { file(id: string, deviceId: string): ExportFile };
  }
}

/** The owner takes a space along (rules E1 to E12). It works while everything else is paused. */
export function exportModule(o: { dir: DataDir }): DaemonModule {
  let exports: Exports | null = null;
  return {
    name: 'export',
    core: false,
    requires: ['homeRepo'],
    wants: ['copyTurns'],
    wire(h) {
      const made = new Exports({
        ...{ clock: h.clock, log: h.log, newId: idMaker(h.clock), dir: o.dir, store: () => h.store },
        runner: () => h.port('copyTurns'),
        works: (r) => worksOf(r, h.port('homeRepo').view(r)),
        waitsAfterRestore: () => h.optional('restoreSteps')?.waitsForOwner() ?? false,
        ledgerLacks: () => h.optional('ledgerCopy')?.lacks() ?? false,
        free: () => freeAt(o.dir.root),
      });
      exports = made;
      h.provide('exportFiles', made);
      mountExports(made);
    },
    work() {
      exports?.start();
      return Promise.resolve();
    },
    async stop() {
      await exports?.close();
    },
  };
}

const ok = <T>(response: T): { status: number; response: T } => ({ status: 200, response });
const idOf = (q: RouteInput): string => q.params['id'] ?? '';

function mountExports(e: Exports): void {
  mount<RouteInput<unknown, ExportQuery>, ExportPreview>('GET /exports/preview', {
    prepare: ({ query }, c) => e.preview(query.space, c.deviceId),
    handle: (_t, _q, _c, found) => ok(found as ExportPreview),
  });

  mount<RouteInput, ExportList>('GET /exports', {
    handle: (t, _q, c) => ok({ exports: e.list(t, c.deviceId) }),
  });
  mount<RouteInput<ExportRequest>, ExportAnswer>('POST /exports', {
    handle(t, { body: { space, recipients } }, c) {
      const { signed } = c;
      const isThis =
        signed?.kind === 'export' &&
        signed.space === space &&
        signed.recipients.key === recipients.key &&
        signed.recipients.recovery === recipients.recovery;
      if (!isThis)
        throw new XinuError('approval_mismatch', 'the signature is for another space or other locks');
      return ok({ exportId: e.begin(t, { space, recipients }, c.deviceId) });
    },
  });

  mount<RouteInput, ExportState>('GET /exports/{id}', {
    handle: (t, q, c) => ok(e.state(t, idOf(q), c.deviceId)),
  });
  mount<RouteInput<ExportSavedRequest>, ExportState>('POST /exports/{id}/saved', {
    handle: (t, q, c) => ok(e.saved(t, idOf(q), c.deviceId, q.body.sha256)),
  });
  mount<RouteInput<Operation>, ExportState>('DELETE /exports/{id}', {
    handle: (t, q, c) => ok(e.end(t, idOf(q), c.deviceId)),
  });
}
