import type { ExtensionsAnswer, Operation } from '@xinu/proto';
import type { PlugIns } from '../../mcp/extensions/plug-ins.ts';
import { shownPlugIns } from '../../mcp/extensions/shown.ts';
import type { HomeRepo } from '../../bots/home-repo.ts';
import type { Proposals } from '../../bots/proposals.ts';
import { type RouteInput, mount } from '../../routes.ts';

/** The plug-ins that are here, and the end of one. They come with `POST /imports`, and a signature installs them. */
export function mountExtensions(o: {
  plugIns: PlugIns;
  proposals: () => Proposals | null;
  home: () => HomeRepo | null;
}): void {
  mount<RouteInput, ExtensionsAnswer>('GET /extensions', {
    // One whose files were changed a moment ago is not shown as one that works.
    prepare: () => o.plugIns.look(),
    handle: (t, _, { deviceId }) => ({
      status: 200,
      response: {
        extensions: shownPlugIns(t, o.proposals(), (r, p) => o.plugIns.foundOf(r, p), {
          ...{ deviceId, home: o.home() },
        }),
      },
    }),
  });
  mount<RouteInput<Operation>, { id: string }>('DELETE /extensions/{id}', {
    handle(t, { params }, c) {
      const id = params['id'] ?? '';
      o.plugIns.remove(t, id, c.deviceId);
      return { status: 200, response: { id } };
    },
    after: ({ id }) => o.plugIns.removed(id),
  });
}
