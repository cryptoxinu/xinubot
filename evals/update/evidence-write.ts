/** How the evidence of a release is written down: one file for each requirement, with the build that it is about. */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { systemClock } from '../../daemon/src/clock.ts';
import { isVersion } from '../../daemon/src/update/versions.ts';
import { sha256 } from '../../tools/src/host-contents.ts';
import type { Fields } from './evidence-record.ts';

export const IMAGES = { host: 'Xinu-Host.dmg', client: 'Xinu-Bot.dmg' } as const;

/** What went wrong, for a log that everybody can read: no path, no address and one line. */
const plain = (e: unknown): string =>
  (e instanceof Error ? e.message : String(e))
    .split('\n', 1)
    .join('')
    .replace(/\S*[/\\]\S*/g, '…')
    .slice(0, 200);

/** Writes each piece by itself, so that one that cannot be made leaves the others. Its answer: the ids that are missing. */
export async function writeAll(
  o: { release: string; evidence: string; tag: string; commit: string },
  makers: Readonly<Record<string, () => Fields | Promise<Fields>>>,
): Promise<string[]> {
  mkdirSync(o.evidence, { recursive: true });
  const images = {
    host: sha256(join(o.release, IMAGES.host)),
    client: sha256(join(o.release, IMAGES.client)),
  };
  const missing: string[] = [];
  for (const [id, make] of Object.entries(makers)) {
    try {
      const seen = await make();
      const made = new Date(systemClock.now()).toISOString();
      const head = { v: 1, tag: o.tag, commit: o.commit, made, images };
      writeFileSync(join(o.evidence, `${id}.json`), `${JSON.stringify({ ...head, ...seen })}\n`);
      console.log(`written   ${id}`);
    } catch (e) {
      missing.push(id);
      console.error(`NOT MADE  ${id}: ${plain(e)}`);
    }
  }
  return missing;
}

/** The folders, the tag and the commit that both programs are started with. */
export function aboutOf(args: readonly string[], usage: string) {
  const [release, evidence, tag, commit, ...more] = args;
  const isRight =
    (tag ?? '').startsWith('mac-v') &&
    isVersion((tag ?? '').slice('mac-v'.length)) &&
    /^[0-9a-f]{40}$/.test(commit ?? '');
  if (!isRight || !release || !evidence || tag === undefined || commit === undefined) throw new Error(usage);
  return { about: { release, evidence, tag, commit }, more };
}
