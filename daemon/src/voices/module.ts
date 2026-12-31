import { onActionState, onRunOver, registerSystemJob } from '../engine/registry.ts';
import { ownerStopped } from '../engine/links.ts';
import { putNotice } from '../engine/health.ts';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import { onCardAnswer } from '../gateway/mount.ts';
import type { DaemonModule, Host, Try } from '../host.ts';
import { idMaker } from '../ids.ts';
import { onSent } from '../outbound/senders.ts';
import { registerFacts } from '../policy/index.ts';
import { setOwnerName } from '../policy/registries.ts';
import { modelPicker, modelResolver } from '../runtime/resolve-models.ts';
import type { EventRow, Store } from '../store/index.ts';
import { draftAnswers } from './answers.ts';
import { voiceAppliers } from './appliers.ts';
import { VoiceBook } from './book.ts';
import { FIGURES } from './claims.ts';
import { StoredDrafts } from './drafts.ts';
import { draftEditor } from './editing.ts';
import { askForThemselves, closeAnswered, figuresAgain, isAsSaid, onFigureAnswer } from './figures.ts';
import { learn, offerMeasured } from './learning.ts';
import { CHECKS } from './load.ts';
import { peopleImporter } from './people.ts';
import { Pipeline } from './pipeline.ts';
import { Placing } from './placing.ts';
import { sendAnswer } from './ports.ts';
import { contextPlace } from './purge-place.ts';
import { audiencesIn } from './resolve.ts';
import { importSamples, samplesImporter } from './samples.ts';
import { StoredStyleEvents } from './style-events.ts';
import { draftTool } from './tool.ts';
import { ownerName } from './who.ts';
import { answersDue, askNoMore, giveBack, onWhoAnswer } from './who-asks.ts';

/** Writes to other people as the owner would (L13a). What it makes are drafts: no way leads from here to a send. */
export function voicesModule(): DaemonModule {
  let parts: ReturnType<typeof build> | null = null;
  return {
    name: 'voices',
    core: false,
    requires: [
      'homeRepo',
      'roster',
      'spaceContext',
      'proposals',
      'importers',
      'budget',
      'promptSources',
      'toolRegistry',
      'labels',
      'purger',
    ],
    wants: ['modelClient', 'allowedChain'],
    wire(h) {
      parts = build(h);
    },
    work: async (h, attempt) => parts?.work(h.store, attempt),
    stop: async () => parts?.stop(),
  };
}

function build(h: Host) {
  const { clock } = h;
  const store = (): Store => h.store;
  const newId = idMaker(clock);
  const blobs = () => h.port('blobs');
  const home = () => h.port('homeRepo');
  const roster = () => h.port('roster');
  const proposals = () => h.port('proposals');
  const metricClaims = () => h.optional('metricClaims');
  const people = () => h.optional('people');

  const book = new VoiceBook(home);
  const styles = new StoredStyleEvents({ clock, newId, store, blobs });
  const placing = new Placing({ clock, book, roster });
  const drafts = new StoredDrafts({
    ...{ clock, newId, store, blobs, styles },
    nameOf: (r, bot) => roster().find(r, bot)?.file?.name ?? bot,
    choices: (space) => store().readTx((r) => audiencesIn(book.voices(r), space)),
  });
  onRunOver((t, runId, end) => {
    if (ownerStopped({ state: end.state, reason: end.reason })) drafts.stopped(t, runId);
  });
  const chain = modelResolver(
    modelPicker({
      ...{ store, sources: () => h.port('promptSources') },
      ...{ control: () => h.optional('modelControl'), choice: () => h.optional('modelChoice') },
    }),
  );
  const pipeline = new Pipeline({
    ...{ clock, store, home, book, styles, chain, metricClaims, drafts, placing, roster },
    ...{ redactor: () => h.port('redactor'), client: () => h.port('modelClient'), log: () => h.log },
    ...{ allowed: () => h.port('allowedChain'), budget: () => h.port('budget') },
    contextOf: (runId) => h.port('spaceContext').of(runId),
    labels: (threadId) => h.port('labels').read(threadId).labels,
    choice: () => h.optional('modelChoice'),
    pointsToAddress: ({ runId, stepId }) => h.port('ownerOrder').pointsToAddress(runId, stepId),
    answersSeen: (threadId) => h.port('addressRecord').answers(threadId),
  });

  // -- What follows an answer: nobody waits for it, and a stop cuts it off

  const stopping = new AbortController();
  const under = new Set<Promise<void>>();
  const later = (what: string, work: () => Promise<void>): void =>
    void clock.setTimer(0, () => {
      if (stopping.signal.aborted) return;
      const job = work()
        .catch((e: unknown) => {
          if (!stopping.signal.aborted) h.log.error(`voices.${what}`, e);
        })
        .finally(() => under.delete(job));
      under.add(job);
    });
  const catchUp = (id: string): void =>
    later('again', async () => {
      await pipeline.look(id, 'place');
      await pipeline.again(id, stopping.signal);
    });
  const follow = (events: readonly EventRow[]): void => {
    for (const e of events) {
      const { card } = e.payload as { card?: { id: string; kind: string; state: string } };
      if (e.type !== 'card.seen' || card?.kind !== 'draft' || card.state !== 'open') continue;
      const id = store().readTx((r) => draftOn(r, card.id));
      if (id !== null) later('look', () => pipeline.look(id));
    }
    if (events.some((e) => e.type === 'home.changed')) sayWhatIsWrong();
    if (events.some(isOfFigures)) lookAtFigures();
    // A draft with another text, or at its end, may leave a question that nobody needs any more.
    else if (events.some((e) => e.type === 'draft.changed')) store().tx((t) => closeAnswered(t, figures));
    if (events.some(isUnanswered)) store().tx((t) => askForThemselves(t, figures));
  };
  const figures = { drafts, metricClaims };
  onFigureAnswer(figures);
  function lookAtFigures(): void {
    try {
      store().tx((t) => figuresAgain(t, figures));
    } catch (e) {
      h.log.error('voices.figures', e);
    }
  }
  // The last look before a message leaves, in the transaction that lets it go: whatever has changed a figure without a word
  // of it, and whatever keeps it from being read, stops here (rule 31).
  onActionState('draft_message', 'send', (t, a) => {
    if (a.state !== 'dispatched') return;
    const d = drafts.ofAction(t, a.id);
    if (d === null || isAsSaid(t, figures, d)) return;
    clock.setTimer(0, () => {
      if (!stopping.signal.aborted) lookAtFigures();
    });
    throw new XinuError('conflict', 'a figure in this message is not the approved one any more');
  });
  /** A file that cannot be used is told once for each reason. */
  function sayWhatIsWrong(): void {
    store().tx((t) => {
      for (const { path, why } of book.wrong(t)) {
        const text = `${path} cannot be used: ${why}. What was there before stays in use.`;
        const told = t
          .prepare("SELECT 1 FROM cards WHERE kind = 'notice' AND body ->> 'text' = ?")
          .get([text]);
        if (told === undefined) putNotice(t, { code: 'voice_file', text });
      }
    });
  }

  const edit = draftEditor({ clock, drafts, styles, placing, book, metricClaims });
  const answer = (id: string): void => later('answer', async () => sendAnswer()?.(id));
  onWhoAnswer({ clock, drafts, edit, send: answer });
  // While they ask who writes, or in a talk that the owner has taken over, nobody but the owner can have sent it.
  onSent((t, d) => {
    if (d.context.asksWho !== undefined) askNoMore(t, d.context);
    giveBack(t, d);
  });
  h.provide('drafts', drafts);
  h.provide('styleEvents', styles);
  h.provide('voices', {
    importSamples: (batch) => store().tx((t) => importSamples(t, samples, batch)),
    audiences: (r, space) => audiencesIn(book.voices(r), space),
    has(r, space, voice) {
      const found = book.voices(r).voices.get(voice);
      return found !== undefined && (found.space ?? space) === space;
    },
    neutral: (r, space) => book.voices(r).audiences.defaults[space] ?? '',
    edit,
    look: (id) => pipeline.look(id, 'people'),
  });
  onCardAnswer(
    'draft',
    draftAnswers({ clock, newId, drafts, styles, placing, book, edit, people, later: catchUp }),
  );
  h.extend('toolRegistry', (r) => r.register(draftTool({ store, pipeline: () => pipeline })));
  registerFacts('draft_message', '*', []);
  setOwnerName((r) => ownerName(r, home().view(r)?.read('owner/PROFILE.md') ?? null, clock.now()));
  h.extend('homeRepo', (repo) => {
    for (const [path, check] of CHECKS) repo.addCheck(path, check);
  });
  h.extend('purger', (p) => p.place(contextPlace({ store, drafts })));

  const samples = { clock, store, blobs, book, proposals };
  const learning = { clock, store, book, styles, proposals };
  h.extend('proposals', (q) => {
    const grown = (t: Parameters<typeof offerMeasured>[0], voice: string) =>
      void offerMeasured(t, learning, voice);
    for (const a of voiceAppliers({ clock, newId, people, home, book, grown })) q.addApplier(a);
  });
  h.extend('importers', (i) => {
    i.register(samplesImporter(samples));
    i.register(peopleImporter({ clock, store, book, proposals }));
  });
  registerSystemJob('drafts-expire', 'every@15m', () =>
    Promise.try(() => void store().tx((t) => drafts.expire(t))),
  );
  registerSystemJob('voices-learn', 'weekly@mon@07:30', async () => void (await learn(learning)));

  let unfollow: (() => void) | null = null;
  return {
    work(s: Store, attempt: Try): Promise<void> {
      unfollow ??= s.onCommit((events) => {
        try {
          follow(events);
        } catch (e) {
          h.log.error('voices.follow', e);
        }
      });
      sayWhatIsWrong();
      lookAtFigures();
      // What the owner said of somebody just before a stop is still written.
      const due = s.readTx((r) =>
        r.prepare("SELECT id FROM drafts WHERE state = 'open' AND context ->> 'stale' = 1").all(),
      );
      if (attempt.live()) for (const { id } of due) catchUp(String(id));
      if (attempt.live()) for (const id of s.readTx(answersDue)) answer(id);
      return Promise.resolve();
    },
    async stop(): Promise<void> {
      stopping.abort();
      unfollow?.();
      unfollow = null;
      await Promise.all(under);
    },
  };
}
/** A question has closed and nobody has answered it. */
const isUnanswered = ({ type, payload }: EventRow): boolean => {
  const { card } = payload as { card?: { kind: string; state: string } };
  return (
    type === 'card.updated' && card?.kind === 'question' && card.state !== 'open' && card.state !== 'resolved'
  );
};
/** After these an approved figure can be another one, or none. A change of the home can be one of the tracker itself. */
const isOfFigures = ({ type, payload }: EventRow): boolean =>
  type === 'purge.applied' ||
  type === 'home.changed' ||
  ((type === 'proposal.created' || type === 'proposal.resolved') &&
    (payload as { proposal?: { target?: string } }).proposal?.target?.endsWith(`/${FIGURES}`) === true) ||
  (type === 'record.changed' && (payload as { collection?: string }).collection === FIGURES);
const draftOn = (r: Reader, cardId: string): string | null => {
  const row = r.prepare('SELECT id FROM drafts WHERE card_id = ?').get([cardId]);
  return row === undefined ? null : String(row['id']);
};
