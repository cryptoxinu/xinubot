import type { ImportAnswer, ImportRequest, ImportStarted } from '@xinu/proto';
import type { Imports } from '../../bots/import/registry.ts';
import { type RouteInput, mount } from '../../routes.ts';

/** What the owner hands over is kept and answered at once. The report says what became of it. */
export function mountImports(o: { imports: Imports }): void {
  mount<RouteInput<ImportRequest>, ImportStarted>('POST /imports', {
    handle: (t, { body }, c) => ({
      status: 202,
      response: { importId: o.imports.add(t, body.kind, body.input, c.deviceId) },
    }),
    after({ importId }) {
      void o.imports.go(importId);
    },
  });
  mount<RouteInput, ImportAnswer>('GET /imports/{id}', {
    handle: (t, { params }) => ({ status: 200, response: o.imports.read(t, params['id'] ?? '') }),
  });
}
