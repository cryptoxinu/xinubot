import type {
  ImportAnswer,
  ImportKeepRequest,
  ImportKept,
  ImportList,
  ImportListQuery,
  ImportRequest,
  ImportStarted,
} from '@xinu/proto';
import type { Folder, ImportLists } from '../../bots/import/list.ts';
import type { Imports, Prepared } from '../../bots/import/registry.ts';
import { XinuError } from '../../errors.ts';
import { type RouteInput, mount } from '../../routes.ts';

const ok = <R>(response: R): { status: number; response: R } => ({ status: 200, response });

/** What the owner hands over is kept and answered at once. The report says what became of it. */
export function mountImports(o: { imports: Imports; lists: ImportLists }): void {
  mount<RouteInput<ImportRequest>, ImportStarted>('POST /imports', {
    prepare: ({ body }) => o.imports.prepare(body.kind, body.input),
    undo: (prepared) => (prepared as Prepared | null | undefined)?.undo(),
    handle: (t, { body }, c, prepared) => ({
      status: 202,
      response: {
        importId: o.imports.add(t, body.kind, body.input, c.deviceId, {
          prepared: prepared as Prepared | null,
        }),
      },
    }),
    after({ importId }) {
      void o.imports.go(importId);
    },
  });
  mount<RouteInput, ImportAnswer>('GET /imports/{id}', {
    handle: (t, { params }) => ok(o.imports.read(t, params['id'] ?? '')),
  });
  mount<RouteInput<unknown, ImportListQuery>, ImportList>('GET /imports/{id}/list', {
    handle: (t, { params, query }) => ok(o.lists.read(t, params['id'] ?? '', query)),
  });
  mount<RouteInput<ImportKeepRequest>, ImportKept>('POST /imports/{id}/keep', {
    prepare: async ({ params, body }) => {
      o.imports.requireFolder();
      return body.conversations === true ? await o.lists.folderOf(params['id'] ?? '') : null;
    },
    handle(t, { params, body: { proposalIds, conversations } }, c, folder) {
      const id = params['id'] ?? '';
      if (proposalIds.length === 0 && conversations !== true)
        throw new XinuError('invalid_argument', 'nothing is ticked', { field: 'proposalIds' });
      const { kept } = o.lists.keep(t, id, proposalIds, c);
      return ok({
        kept,
        ...(conversations === true ? { importId: o.lists.keepChats(t, id, folder as Folder) } : {}),
      });
    },
    after({ importId }) {
      if (importId !== undefined) void o.imports.go(importId);
    },
  });
  mount<RouteInput, ImportStarted>('POST /imports/{id}/stop', {
    // The word is kept with the answer, so it holds also when the program ends right after it.
    handle(t, { params }) {
      const { id: importId } = o.imports.read(t, params['id'] ?? '');
      o.imports.stop(t, importId);
      return ok({ importId });
    },
    after({ importId }) {
      o.imports.stopped(importId);
    },
  });
}
