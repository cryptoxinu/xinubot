import type { Json, JsonObject, Labels, ProposedProgram, ProposedTask } from '@xinu/proto';
import { draftOfFiles } from '../bots/file-proposals.ts';
import { spacesOfName } from '../bots/file-spaces.ts';
import type { HomeFile, HomeRepo } from '../bots/home-repo.ts';
import { isLong } from '../bots/long-diff.ts';
import type { Accepted, Proposal, ProposalDraft, Proposals, Taken } from '../bots/proposals.ts';
import type { Roster } from '../bots/roster.ts';
import { shownIn, spacesOfSkillText } from '../bots/skill-front.ts';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import type { Clock } from '../ports.ts';
import { outsideName } from '../policy/outside-name.ts';
import { switchSkillOff } from '../policy/skill-items.ts';
import type { Store, Tx } from '../store/index.ts';
import { unionLabels } from '../store/tx.ts';
import type { LabelStore } from '../tools/types.ts';
import {
  type PlannedChange,
  type SkillProposal,
  type Switched,
  isUsedMore,
  linesFor,
  planned,
  refused,
  wholeChange,
} from './change.ts';
import { SKILL_FILE, digestOf, plainLine } from './folder.ts';
import type { Library } from './library.ts';
import type { Doubted, Sceptic } from './learn/challenge.ts';
import { loopRunOf, requireNarrow } from './learn/limits.ts';
import { type Pattern, patternOf } from './learn/refused.ts';
import { lineFromName, listed } from './listed.ts';
import { allowing } from './scripts.ts';
import { carrySetting, isSignedOn, settingsOf, whyOff } from './settings.ts';
import type { Trials } from './trial.ts';
import type { SkillFiles } from './types.ts';
import { draftOfSkill, filesAt } from './vouch.ts';

/** So many of one bot wait for the owner at once (rule 19). */
export const MAX_OPEN = 10;
const MOST_IN_LINE = 200;
const MOST_OF_FROM = 200;

/** Who asks, and in which chat. */
export interface Asking {
  bot: string;
  space: string;
  threadId: string;
  runId: string;
  signal: AbortSignal;
}
export interface ProposingParts {
  store: () => Store;
  clock: Clock;
  home: () => HomeRepo;
  roster: () => Roster;
  labels: () => Pick<LabelStore, 'read'>;
  proposals: () => Pick<Proposals, 'queue' | 'open' | 'lapse'>;
  library: Library;
  trials: Trials;
  /** Of the weekly look back alone: argues against each change before the owner sees it. */
  sceptic: Sceptic;
  /** The owner said no to what rests on these cases. */
  refused: (t: Tx, evidence: readonly string[], pattern: Pattern) => void;
}
/** A change that may be asked for, with whose words it is made of and the weekly look back that wants it, if one does. */
interface Plan extends PlannedChange {
  folder: string;
  key: string;
  labels: Labels;
  loop: string | null;
}
/** `dropped`: the reason that was found against it. Nothing is on a card then. */
export type Proposed = { proposalId: string; tried?: ProposedProgram[] } | { dropped: string };

declare module '../host.ts' {
  interface PortMap {
    /** What the owner takes on the card of such a proposal. Null: its files are still to be written. */
    skillApplier: Pick<SkillProposals, 'accept' | 'refused'>;
  }
}

/** What accepting needs beside the files. */
interface OfSkill {
  folder: string;
  key: string;
  /** Of all its files, as they were when it was proposed; null: there was none. */
  base: string | null;
  retire?: true;
  /** The card said that it stays switched on with this text, by the setting that the owner has signed. */
  staysOn?: true;
  /** What its cases have in common, for a no. */
  pattern?: Pattern;
}
const skillIn = (p: Pick<Proposal, 'change'>): OfSkill | null =>
  (p.change as { skill?: OfSkill } | null)?.skill ?? null;
const digestOrNone = (files: SkillFiles): string | null => (files.size === 0 ? null : digestOf(files));

/** Proposals of a bot to do something in another way. Nothing of `home/` changes before the owner has said yes. */
export class SkillProposals {
  readonly #o: ProposingParts;

  constructor(o: ProposingParts) {
    this.#o = o;
  }

  /**
   * Puts the change on a card. The scripts in it are tried first, and what they did stands there too. Where something from
   * outside was read, nothing of them runs before the owner has signed, not even as a trial (R-700, R-709).
   */
  async propose(ask: SkillProposal, by: Asking): Promise<Proposed> {
    const { store, library } = this.#o;
    // A name that ships, or that came with an extension, is never taken over by one that a bot has written.
    const others = (await library.states(by.bot, by.space)).filter(
      (s) => s.qualifiedName.split(':')[1] === ask.name && s.qualifiedName !== `${ask.scope}:${ask.name}`,
    );
    const isOthers = others.some((s) => !/^(?:bot|shared):/.test(s.qualifiedName));
    const plan = store().readTx((r) => this.#plan(r, ask, by, { isTaken: others.length > 0, isOthers }));
    const tried: ProposedProgram[] = [];
    for (const path of plan.labels.untrusted ? [] : plan.scripts)
      tried.push(await this.#o.trials.run(plan.after, path, ask.example?.input ?? '', by.signal));
    if (plan.loop !== null) {
      const verdict = await this.#o.sceptic(this.#doubted(plan, ask, by), by.signal);
      if (!verdict.keep) return { dropped: verdict.why };
    }
    const proposalId = store().tx((t) => {
      // What it is made of may have changed while the scripts were tried.
      const now = this.#plan(t, ask, by, { isTaken: others.length > 0, isOthers });
      if (digestOf(now.after) !== digestOf(plan.after)) throw changed();
      return this.#o.proposals().queue(t, this.#draft(t, ask, by, { plan: now, tried }));
    });
    return tried.length === 0 ? { proposalId } : { proposalId, tried };
  }

  #plan(r: Reader, ask: SkillProposal, by: Asking, o: { isTaken: boolean; isOthers: boolean }): Plan {
    const { bot, space } = by;
    const { scope, name, change } = ask;
    const folder = scope === 'bot' ? `bots/${bot}/skills/${name}` : `skills/${name}`;
    const key = scope === 'bot' ? `skill:bot/${bot}:${name}` : `skill:shared:${name}`;
    const before = filesAt(this.#o.home().view(r), folder);
    const labels = this.#labels(r, ask, by);
    if (change === 'create') {
      if (before.size > 0 || o.isTaken)
        throw new XinuError('conflict', 'this name is taken; load that one first, or choose another name');
    } else {
      if (before.size === 0 && o.isOthers)
        refused('Only a skill of a bot, or one that the bots share, can be changed.');
      // One of the other space is not there for this chat.
      const works = this.#o.roster().find(r, bot)?.rights.spaces ?? [];
      const main = new TextDecoder().decode(before.get(SKILL_FILE) ?? new Uint8Array());
      if (before.size === 0 || shownIn(spacesOfSkillText(main), works)?.includes(space) !== true)
        throw new XinuError('not_found', `there is no skill ${name} of this scope`, { field: 'name' });
      if (ask.baseDigest === undefined)
        throw new XinuError('invalid_argument', 'say which one you have read, with its digest', {
          field: 'baseDigest',
        });
      if (ask.baseDigest !== digestOf(before)) throw changed();
    }
    const switched = switchedNow(r, { scope, name, key }, before);
    const plan = planned(ask, { folder, key, before, space, tainted: labels.untrusted, switched });
    const loop = loopRunOf(r, by.runId);
    if (loop !== null) requireNarrow(r, loop, ask, { plan, folder, bot, space, now: this.#o.clock.now() });
    const open = this.#o
      .proposals()
      .open(r, 'skill')
      .filter((p) => (p.source as JsonObject | null)?.['bot'] === bot);
    if (open.length >= MAX_OPEN)
      throw new XinuError(
        'invalid_argument',
        `${MAX_OPEN} of your proposals wait for the owner already. Propose this one when some of them have their answer.`,
      );
    if (change === 'create' && scope === 'bot') this.#o.library.requireSpare(r, bot, this.#o.home().view(r));
    return { ...plan, folder, key, labels, loop };
  }

  /** What the second opinion is given: the change, the example and the cases, and nothing of the talk about them. */
  #doubted(plan: Plan, ask: SkillProposal, by: Asking): Doubted {
    const { bot, space, threadId, runId } = by;
    const whole = wholeChange(plan);
    const change =
      ask.change === 'retire' ? `The skill ${ask.name} is switched off. It says:\n${whole}` : whole;
    return {
      ...{ of: { runId, bot, space, threadId }, change, reason: ask.reason, evidence: ask.evidence ?? [] },
      labels: plan.labels,
      ...(ask.example === undefined ? {} : { example: ask.example }),
    };
  }

  /** Of the chat, and of what is shown as the reason for it. */
  #labels(r: Reader, { evidence = [] }: SkillProposal, by: Asking): Labels {
    const read = (threadId: string): Labels => this.#o.labels().read(threadId).labels;
    const isPrivate = r.prepare('SELECT private_to FROM threads WHERE id = ?');
    const here = isPrivate.get([by.threadId])?.['private_to'] ?? null;
    const thread = r.prepare(
      `SELECT t.id, t.private_to FROM threads t WHERE t.bot = ?1 AND t.space = ?2 AND t.id IN (
         SELECT thread_id FROM runs WHERE id = ?3 UNION ALL SELECT thread_id FROM messages WHERE id = ?3)`,
    );
    return [...new Set(evidence)].reduce((labels, id) => {
      const found = thread.get([by.bot, by.space, id]);
      const only = found?.['private_to'] ?? null;
      if (found === undefined || (only !== null && only !== here))
        throw new XinuError('invalid_argument', 'evidence names a run or a message of your own chats here', {
          field: 'evidence',
        });
      return unionLabels(labels, read(String(found['id'])));
    }, read(by.threadId));
  }

  #draft(
    t: Tx,
    ask: SkillProposal,
    by: Asking,
    { plan, tried }: { plan: Plan; tried: ProposedProgram[] },
  ): ProposalDraft {
    const o = { home: this.#o.home(), roster: this.#o.roster() };
    const { folder, key, labels, scripts, tools, files, before } = plan;
    const isRetired = ask.change === 'retire';
    const skill: OfSkill = {
      ...{ folder, key, base: digestOrNone(before) },
      ...(isRetired ? { retire: true } : {}),
      ...(plan.staysOn ? { staysOn: true } : {}),
      ...(ask.evidence === undefined ? {} : { pattern: patternOf(t, by, ask.evidence, this.#o.clock.now()) }),
    };
    const title = lineFromName(ask.name);
    const reason = plainLine(ask.reason, 500);
    const drafted = isRetired
      ? {
          ...{ target: `${ask.scope}:${ask.name}`, change: { files: [] } },
          diff: `“${title}” is not used any more. Nothing is deleted, and you can switch it on again.\n`,
          spaces: spacesOfName(t, o, `${folder}/${SKILL_FILE}`),
        }
      : labels.untrusted
        ? draftOfSkill(t, o, files)
        : draftOfFiles(t, o, files);
    const asks = scripts.length > 0 || tools.length > 0 || plan.isWider;
    const change = {
      ...(drafted.change as JsonObject),
      ...{ skill: { ...skill } as unknown as JsonObject, ...(asks ? { asks: true } : {}) },
    };
    const isUntried = labels.untrusted && scripts.length > 0;
    const notes = [...plan.notes, ...(isUntried ? [UNTRIED] : [])].map((note) => `\n${note}\n`).join('');
    const diff = drafted.diff + notes + allowing(key, plan.after, scripts);
    // A signature lets run what stood on the card, and nothing that stood in a file beside it.
    if (scripts.length > 0 && isLong(diff))
      throw new XinuError('invalid_argument', 'the scripts are too long to be read on one card', {
        field: 'files',
      });
    const { sources } = this.#o.labels().read(by.threadId);
    const from = labels.untrusted ? sources.map((s) => ({ ...s })) : [];
    const named =
      ask.from === undefined ? [] : [`It names as its source: ${outsideName(ask.from, MOST_OF_FROM)}`];
    const pasted = labels.untrusted ? [...wordsOf(sources), ...named] : named;
    const works = this.#o.roster().find(t, by.bot)?.rights.spaces ?? [];
    const elsewhere = works.filter(
      (s) => s !== by.space && (plan.skill.spaces.length === 0 || plan.skill.spaces.includes(s)),
    );
    const bot = this.#o.roster().find(t, by.bot)?.file?.name ?? by.bot;
    const wish = { create: 'would like to keep how to do', edit: 'wants to do', retire: 'would stop using' };
    const how = ask.change === 'edit' ? ' differently' : '';
    const task: ProposedTask = {
      ...{ title, becomes: BECOMES[ask.change], sharedBy: ask.scope === 'bot' ? 'bot' : 'all' },
      ...linesFor(plan),
      ...(pasted.length === 0 ? {} : { pasted }),
      ...(tried.length === 0 ? {} : { programs: tried }),
      ...(tools.length === 0 ? {} : { wants: tools.map((x) => x.slice(0, 200)).slice(0, 50) }),
      ...(ask.example === undefined
        ? {}
        : { example: { given: ask.example.input, expected: ask.example.expected } }),
    };
    return {
      ...drafted,
      ...{ kind: 'skill', target: `${ask.scope}:${ask.name}`, diff, change, task },
      ...{ origin: 'agent', tainted: labels.untrusted, labels },
      same: { of: key, does: ask.change, wish: ('same' in drafted ? drafted.same : null) ?? null },
      oneLine: `${bot} ${wish[ask.change]} ${title}${how}: ${reason}`.slice(0, MOST_IN_LINE).toWellFormed(),
      source: {
        ...{ bot: by.bot, by: by.bot, threadId: by.threadId, runId: by.runId, reason: ask.reason },
        ...(ask.example === undefined ? {} : { example: { ...ask.example } }),
        ...(ask.evidence === undefined ? {} : { evidence: [...ask.evidence] }),
        ...(elsewhere.length === 0 ? {} : { alsoReadIn: elsewhere }),
        ...(from.length === 0 ? {} : { from }),
        ...(ask.from === undefined ? {} : { learntFrom: outsideName(ask.from, MOST_OF_FROM) }),
      },
    };
  }

  /**
   * In the transaction of the owner's yes, before the files are written. Null: they are to be written. A folder that has
   * changed since is not the one that they were shown, whichever file of it that was.
   */
  accept(t: Tx, p: Proposal, o: Accepted): Taken | null {
    const skill = skillIn(p);
    if (skill === null) return null;
    if (digestOrNone(filesAt(this.#o.home().view(t), skill.folder)) !== skill.base)
      throw new XinuError('conflict', 'it has changed since this was proposed', { reason: 'changed_since' });
    if (o.editedText !== undefined && (p.change as { files?: Json[] }).files?.length !== 1)
      throw new XinuError('invalid_argument', 'this proposal has no single text to change', {
        field: 'editedText',
      });
    if (skill.staysOn === true) this.#staysOn(t, p, skill, o.editedText);
    if (skill.retire !== true) return null;
    const item = settingsOf(t).get(skill.key);
    switchSkillOff(t, {
      ...{ id: `${p.id}:off`, key: skill.key, at: this.#o.clock.now(), deviceId: o.deviceId },
      value: {
        ...(item?.value ?? { digest: skill.base ?? '', scripts: {}, bots: [] }),
        enabled: false,
      } as unknown as JsonObject & { enabled: false },
    });
    return {};
  }

  /**
   * The setting holds for the new text too, in the transaction that writes it. Not where the owner has made it wider
   * themselves on the card, or has changed the setting since.
   */
  #staysOn(t: Tx, p: Proposal, { folder, key }: OfSkill, edited: string | undefined): void {
    const { files } = p.change as unknown as { files: HomeFile[] };
    const view = this.#o.home().view(t);
    const before = filesAt(view, folder);
    const after = filesAt(
      view,
      folder,
      files.map((f) => (edited === undefined ? f : { ...f, text: edited })),
    );
    const [was, now] = [before, after].map((x) => new TextDecoder().decode(x.get(SKILL_FILE)));
    const settings = settingsOf(t);
    if (!isSignedOn({ key, origin: 'bot', digest: digestOf(before) }, settings)) return;
    if (isUsedMore(was ?? '', now ?? '')) return;
    carrySetting(t, key, digestOf(after), this.#o.clock.now());
  }

  refused(t: Tx, p: Proposal): void {
    const { evidence = [] } = p.source as { evidence?: string[] };
    const skill = skillIn(p);
    if (skill === null || evidence.length === 0) return;
    this.#o.refused(t, evidence, skill.pattern ?? { keys: [], about: [] });
  }

  /** After a change of these folders: what was proposed for another state of one can be accepted no more. */
  lapseStale(t: Tx, folders: readonly string[], but: string | undefined): void {
    const view = this.#o.home().view(t);
    for (const p of this.#o.proposals().open(t, 'skill')) {
      const skill = skillIn(p);
      if (skill === null || p.id === but || !folders.includes(skill.folder)) continue;
      if (digestOrNone(filesAt(view, skill.folder)) !== skill.base) this.#o.proposals().lapse(t, p.id);
    }
  }
}

/** Whether a skill is used now. One that is not there yet is on, as a new one begins. */
function switchedNow(
  r: Reader,
  { scope, name, key }: Pick<SkillProposal, 'scope' | 'name'> & { key: string },
  files: SkillFiles,
): Switched {
  if (files.size === 0) return { isOn: true, isSigned: false };
  const settings = settingsOf(r);
  const now = {
    ...listed(files, { origin: scope, source: scope, key: '', folder: name, trusted: true }),
    key,
  };
  return { isOn: whyOff(now, settings) === null, isSigned: isSignedOn(now, settings) };
}

const UNTRIED =
  'Something from outside was read before this was written, so its scripts were not tried. They run only once you have signed.';
const BECOMES = { create: 'new', edit: 'changed', retire: 'off' } as const;
const changed = (): XinuError =>
  new XinuError('conflict', 'it has changed since you read it; load it again', { reason: 'changed_since' });

/** Where words came from that are not the bot's own, for the owner. */
function wordsOf(sources: readonly { tool: string; label: string }[]): string[] {
  const outside = sources.filter((s) => s.label === 'untrusted' || s.label === 'outside');
  const said = outside.map(({ tool }) => {
    if (tool === '') return 'Text that you pasted or sent along';
    if (/^web|^browser/.test(tool)) return 'A web page';
    if (/^mail/.test(tool)) return 'Mail';
    if (/^(?:files|doc|sheet)/.test(tool)) return 'A file';
    return tool.startsWith('mcp') ? 'A connected service' : 'Something from outside';
  });
  return said.length === 0 ? ['Something from outside'] : [...new Set(said)];
}
