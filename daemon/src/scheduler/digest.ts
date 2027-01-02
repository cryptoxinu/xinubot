import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AutomationRef, Json } from '@xinu/proto';
import { canonicalJson, sha256Hex } from '@xinu/proto/signing';
import type { Reader } from '../engine/rows.ts';
import { modeOf, toolsOf } from '../policy/settings.ts';
import { type Automation, type AutomationId, accountsOf, fileOf, parseAutomation } from './automation.ts';

/** What a bot has: the part of a digest that no file of the automation holds. */
export interface Rights {
  /** Null: any. */
  tools: readonly string[] | null;
  mode: string;
}
export const rightsOf = (r: Reader, bot: string): Rights => ({
  ...{ tools: toolsOf(r, bot), mode: modeOf(r, bot) },
});

/**
 * All that decides what a version does: the file, the tools and the mode of its bot, and the sign-in behind each account
 * it names. The owner signs this, and it is worked out anew before each firing (rule 4).
 */
export function digestOf(r: Reader, bot: string, a: Automation, rights = rightsOf(r, bot)): string {
  const accounts = accountsOf(a).map((id): [string, Json] => {
    const row = r.prepare('SELECT binding FROM accounts WHERE id = ?').get([id]);
    return [id, row === undefined ? null : Number(row['binding'])];
  });
  return sha256Hex(
    canonicalJson({
      ...{ file: a as unknown as Json, mode: rights.mode, accounts: Object.fromEntries(accounts) },
      tools: rights.tools === null ? ['*'] : [...rights.tools].sort(),
    }),
  );
}
export const refOf = (id: AutomationId, version: number, digest: string): AutomationRef => ({
  ...{ bot: id.bot, slug: id.slug, version, digest },
});

/** The files of automations as they lie in `home/`: an edit by any program shows here at once. */
export class AutomationFiles {
  readonly #home: string;

  constructor(home: string) {
    this.#home = home;
  }

  text(id: AutomationId): string | null {
    try {
      return readFileSync(join(this.#home, fileOf(id)), 'utf8');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw e;
    }
  }
  /** Null for one that is gone or that nobody can read as an automation. */
  read(id: AutomationId): Automation | null {
    const text = this.text(id);
    if (text === null) return null;
    try {
      const a = parseAutomation(text);
      return a.slug === id.slug ? a : null;
    } catch {
      return null;
    }
  }
}
