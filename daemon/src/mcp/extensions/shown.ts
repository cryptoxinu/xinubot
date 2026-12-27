import type { Json, JsonObject } from '@xinu/proto';
import type { Proposals } from '../../bots/proposals.ts';
import type { Reader } from '../../engine/rows.ts';
import { settingsOf } from '../../skills/settings.ts';
import { type PlugIn, allPlugIns, isCurrent, reportOf } from './rows.ts';
import { CONTAINERS } from './types.ts';

/** `GET /extensions`: each plug-in once, as it is installed, or as it waits for the owner. */
export function shownPlugIns(r: Reader, proposals: Proposals | null): JsonObject[] {
  const all = allPlugIns(r);
  const settings = settingsOf(r);
  const open = new Map(
    (proposals?.open(r, 'extension') ?? []).map((p) => [(p.change as { id: string }).id, p] as const),
  );
  return [...new Set(all.map((p) => p.id))].flatMap((id) => {
    const mine = all.filter((p) => p.id === id);
    const one = mine.find(isCurrent) ?? mine[0];
    if (one === undefined) return [];
    const asked = open.get(id);
    const previous = mine.find((p) => p.state === 'previous');
    return [
      {
        ...{ id, digest: one.digest, state: one.state, importId: one.importId, since: one.createdAt },
        ...wordsOf(r, one, (key, digest) => {
          const item = settings.get(key);
          return item?.trust === 'in_force' && item.value?.enabled === true && item.value.digest === digest;
        }),
        ...(previous === undefined ? {} : { previousDigest: previous.digest }),
        ...(asked === undefined ? {} : { proposalId: asked.id }),
      },
    ];
  });
}

function wordsOf(r: Reader, p: PlugIn, isOn: (key: string, digest: string) => boolean): JsonObject {
  const report = reportOf(r, p.importId);
  if (report === null) return { name: p.id, items: [], unsupported: [], skipped: [] };
  const { name, files, items, unsupported, skipped, git } = report;
  const { version, description, author, homepage, license, variables } = report;
  const some = { version, description, author, homepage, license, variables, git: git as Json | undefined };
  return {
    ...{ name, files },
    ...Object.fromEntries(Object.entries(some).filter(([, v]) => v !== undefined)),
    items: items.map((i) => ({
      ...i,
      ...(i.kind === 'skill' ? { enabled: p.state === 'installed' && isOn(i.key, i.digest) } : {}),
      // What the apps say in the place of a switch.
      ...(i.state === 'needs_container' ? { unsupported: { kind: 'not_built', lane: CONTAINERS } } : {}),
    })),
    ...{ unsupported: unsupported as unknown as Json, skipped: skipped as unknown as Json },
  };
}
