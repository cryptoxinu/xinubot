import type { Host } from '../../src/host.ts';
import { folderOf } from '../../src/bots/recipe.ts';
import type { Tx } from '../../src/store/index.ts';
import { RECIPE } from './bots-start.ts';
import { signed } from './engine-start.ts';

/** A bot with its folder and the owner's word for its spaces, as a finished setup leaves them. */
export function putBot(
  h: Pick<Host, 'port'>,
  tx: Tx,
  o: { slug: string; name?: string; spaces: string[]; soul: string; at: number },
): void {
  const { slug, spaces, soul, at } = o;
  const name = o.name ?? slug.charAt(0).toUpperCase() + slug.slice(1);
  const recipe = { ...RECIPE, profile: { name, soul } };
  const { bot } = folderOf(recipe, { slug, spaces, check: () => undefined });
  h.port('homeRepo').commitIn(tx, {
    ...{ verb: 'create', files: bot.files, origin: 'owner', actor: { kind: 'system', job: 'test' } },
  });
  signed(tx, { kind: 'bot_permission', key: `${slug}.spaces`, value: spaces, at });
}

export interface PlantedFact {
  id: string;
  /** Such as `space:work` or `bot:ada@work`. */
  scope: string;
  space: string | null;
  subject: string;
  /** `note` without it. */
  predicate?: string;
  value: string;
  /** Since when it holds. */
  since: number;
  /** Something sensitive, that only these bots were told. */
  told?: string[];
}

/** Something that memory knows, as if the owner had said it at that time. */
export function putFact(tx: Tx, f: PlantedFact): void {
  const labels = {
    ...{ spaces: f.space === null ? [] : [f.space], private: true, untrusted: false, privateSources: [] },
  };
  tx.prepare(
    `INSERT INTO facts (id, kind, scope, space, subject, predicate, value, origin, labels, sensitivity, valid_from,
       known_to, known_by, unsure, confidence, search_terms, created_at)
     VALUES (?, 'fact', ?, ?, ?, ?, ?, 'owner', ?, ?, ?, ?, 'rule', 0, 1, '', ?)`,
  ).run([
    ...[f.id, f.scope, f.space, f.subject, f.predicate ?? 'note', f.value, JSON.stringify(labels)],
    ...[f.told === undefined ? 'normal' : 'sensitive', f.since],
    ...[f.told === undefined ? null : JSON.stringify(f.told), f.since],
  ]);
}
