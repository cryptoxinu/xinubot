import type { JsonObject } from '@xinu/proto';
import { Manifests } from '../../src/access/covers.ts';
import { type Manifest, type OnRow, digestOf } from '../../src/access/manifest.ts';
import type { Host } from '../../src/host.ts';
import { registerAudience } from '../../src/policy/index.ts';
import { setAccessManifest } from '../../src/policy/registries.ts';
import type { Audience, RecipientKind } from '../../src/policy/types.ts';
import type { PolicyTest } from './policy-start.ts';

/** A row for an operation of a test. Its sentence is that of a row which this build has. */
export const onRow = (place: string, reach: 'own' | 'others' = 'others', rowId = 'web.fetch'): OnRow => {
  const dot = place.lastIndexOf('.');
  return {
    ...{ rowId, kind: 'operation', tool: place.slice(0, dot), operation: place.slice(dot + 1), reach },
    ...{ effect: 'by_call', lane: 'L53' },
  };
};
export const manifestOf = (id: number, ...on: OnRow[]): Manifest => ({
  ...{ id, on, never: [{ what: 'money', rule: 'R-154' }] },
});
export const manifests = (...all: Manifest[]): Manifests =>
  new Manifests(new Map(all.map((m) => [digestOf(m), m])));

/** What the tools of the tests may do under full access. */
export const FIXTURES = manifestOf(
  1,
  ...['fixture_send.send', 'fixture_other.do', 'fixture_card_send.send'].map((x) => onRow(x)),
);

/** In `wire`: the manifest, and who gets these of `fixture_other`, which the target says in place of a connector. */
export function wireAccess(h: Host, m: Manifests = manifests(FIXTURES), operations = ['do']): void {
  h.provide('accessManifest', m);
  setAccessManifest(m);
  for (const op of operations)
    registerAudience('fixture_other', op, (t) => t['audience'] as unknown as Audience);
}

/** The signed choice, for every bot, with these kinds at "send". */
export function turnOn(
  p: PolicyTest,
  send: readonly RecipientKind[] = [],
  m: Manifest = FIXTURES,
  key = 'full_access',
): void {
  p.item('thing_setting', key, { choice: 'on', manifest: digestOf(m) });
  for (const kind of send) p.item('thing_setting', `send.${kind}`, 'send');
}

export const audience = (o: Partial<Audience> = {}): JsonObject => ({
  ...{ recipients: [], group: false, public: false },
  ...(o as JsonObject),
});
