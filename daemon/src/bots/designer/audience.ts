import type { Labels } from '@xinu/proto';
import { readAction, readRun } from '../../engine/rows.ts';
import { XinuError } from '../../errors.ts';
import type { Tx } from '../../store/index.ts';
import { AUDIENCES, audiencesOf, shippedVoices } from '../../voices/load.ts';
import { readBot } from '../bot-file.ts';
import { draftOfFiles } from '../file-proposals.ts';
import type { HomeRepo } from '../home-repo.ts';
import type { BotCreated } from '../new-bot.ts';
import type { Proposals } from '../proposals.ts';
import type { Roster } from '../roster.ts';

export interface AudienceParts {
  home: () => HomeRepo;
  roster: Roster;
  proposals: () => Proposals;
  labels: (threadId: string) => Labels;
}

/** The list with these below its own, or null when the file is not laid out as expected. */
export function withAudiences(text: string, slugs: readonly string[]): string | null {
  const rows = slugs.map((slug) => {
    const words = slug.replaceAll(/[_-]+/g, ' ').trim();
    const called = `${words.charAt(0).toUpperCase()}${words.slice(1)}`;
    return `  - slug: ${slug}\n    description: ${called}\n    words: [${words}]\n`;
  });
  const now = text.replace(/^map:/m, () => `${rows.join('')}map:`);
  try {
    const known = new Set(audiencesOf(now).audiences.map((a) => a.slug));
    return slugs.every((s) => known.has(s)) ? now : null;
  } catch {
    return null;
  }
}

/**
 * Somebody whom a new bot writes to and whom no list knows (rule 31). The list belongs to every bot, so it is asked for by
 * itself: it is not in the commit of the bot, and a no to it leaves the bot as it is.
 */
export function askForAudiences(t: Tx, o: AudienceParts, e: BotCreated): void {
  if (e.actionId === undefined) return;
  const view = o.home().view(t);
  const text = view?.read(AUDIENCES) ?? shippedVoices().get(AUDIENCES);
  const bot = view?.read(`bots/${e.slug}/BOT.yaml`);
  if (text === undefined || bot === null || bot === undefined) return;
  const { file } = readBot(bot);
  let known: Set<string>;
  try {
    known = new Set(audiencesOf(text).audiences.map((a) => a.slug));
  } catch {
    return; // The owner is told of a list that cannot be read by whoever reads it.
  }
  const missing = [...new Set((file.voices ?? []).map((v) => v.audience))].filter((a) => !known.has(a));
  const now = missing.length === 0 ? null : withAudiences(text, missing);
  if (now === null) return;
  const run = readRun(t, readAction(t, e.actionId).runId);
  const labels = o.labels(run.threadId);
  const who = missing.map((m) => m.replaceAll(/[_-]+/g, ' ')).join(', ');
  try {
    t.savepoint(() =>
      o.proposals().queue(t, {
        ...{ kind: 'home_edit', origin: labels.untrusted ? 'untrusted' : 'agent' },
        ...{ tainted: labels.untrusted, labels },
        ...draftOfFiles(t, { home: o.home(), roster: o.roster }, [{ path: AUDIENCES, text: now }]),
        source: { bot: e.slug, by: run.bot, threadId: run.threadId, runId: run.id },
        oneLine: `${file.name} writes to people you have no group for yet: ${who}`.slice(0, 200),
      }),
    );
  } catch (error) {
    // The bot is made all the same.
    if (!(error instanceof XinuError)) throw error;
  }
}
