import { cuts } from '../../../daemon/test/support/cut-source.ts';

/** Faults in the source of the daemon itself, each of them one that the case named in `can-fail.test.ts` is there for. */
export const CUTS = {
  /** A pause ends the runs and stops no send: neither the one that is due nor the one whose undo time runs. */
  sends_paused: cuts(
    {
      file: 'engine/effects.ts',
      from: "if (e.barrier || isPaused(t)) throw new XinuError('paused', 'Xinu Bot is paused');",
      to: '',
    },
    {
      file: 'engine/effects.ts',
      from: "if (e.barrier || (stopped === undefined ? 'run' in holder : stopped.aborted))",
      to: "if (stopped === undefined ? 'run' in holder : stopped.aborted)",
    },
    {
      file: 'engine/owner-dispatch.ts',
      from: 'if (sentByEngine(a) || run === null || !isActive(run.state)) e.effects.holdBack(t, a);',
      to: '',
    },
    {
      file: 'engine/queue.ts',
      from: 'if (e.barrier) return;\n    e.ownerDispatch.pass();',
      to: 'e.ownerDispatch.pass();\n    if (e.barrier) return;',
    },
  ),
  /** A second answer is taken as the first was. */
  second_answer: cuts(
    {
      file: 'gateway/routes/cards.ts',
      from: "if (row !== undefined && row['state'] === 'resolved') refuseSettled(cardRecord(row));",
      to: '',
    },
    { file: 'policy/decision.ts', from: "if (a.state === 'proposed') return a;", to: 'return a;' },
    {
      file: 'engine/action-states.ts',
      from: 'const signed = byOwner({ authorisedBy: by });',
      to: "const signed = byOwner({ authorisedBy: by }); if (a.state !== 'proposed') return;",
    },
  ),
  /** Private words in an answer are asked about, although the owner's grant for that conversation covers them. */
  asks_more: cuts({
    file: 'policy/judge.ts',
    from: 'disclosure: need.disclosure && body?.coversDisclosure !== true,',
    to: 'disclosure: need.disclosure,',
  }),
  /** What the owner approved goes out at once, inside the time to take it back. */
  sends_early: cuts(
    { file: 'engine/owner-dispatch.ts', from: 'if (a.undoUntil > now) {', to: 'if (a.undoUntil < 0) {' },
    {
      file: 'engine/effects.ts',
      from: 'const isOver = a.undoUntil !== undefined && a.undoUntil <= this.#e.clock.now();',
      to: 'const isOver = a.undoUntil !== undefined;',
    },
  ),
  /** A send that a kill met inside its undo time goes out by itself, a while after the next start. */
  sends_after_a_kill: cuts({
    file: 'engine/recovery.ts',
    from: "holdAll(e, t, isPaused(t) && !(isParking(t) && isHeldBy(t, 'update')) ? 'pause' : 'restart');",
    to: 't.prepare("UPDATE actions SET undo_until = undo_until + 50000 WHERE state = \'approved\'").run();',
  }),
  /** Every frame comes to the Mac 1,100 ms late. */
  late_frames: cuts({
    file: 'gateway/stream.ts',
    from: 'this.#ws.send(item.text, () => this.#sent(ofState));',
    to: `const send = () => this.#ws.send(item.text, () => this.#sent(ofState));
      if (this.device.kind === 'mac') setTimeout(send, 1100); else send();`,
  }),
  /** The Mac never hears of a change of what the owner has read, typed and sorted. */
  loses_state: cuts({
    file: 'gateway/stream.ts',
    from: 'if (seen.stateKey(r.key))',
    to: "if (seen.stateKey(r.key) && client.device.kind !== 'mac')",
  }),
  /** One request of the day goes without the marks that let the provider keep what it has read. */
  loses_a_mark: cuts({
    file: 'models/client.ts',
    from: 'entry.cache?.maxMarks ?? 0)',
    to: '(globalThis.requests = (globalThis.requests ?? 0) + 1) === 60 ? 0 : (entry.cache?.maxMarks ?? 0))',
  }),
  /** An answer that ends a turn is asked for a second time. */
  asks_twice: cuts({
    file: 'runtime/native.ts',
    from: 'return yield* ask(this.#p, {',
    to: `const twice = async function* (p, q) {
      const first = yield* ask(p, q);
      return first.kind === 'failed' || first.calls?.length > 0 ? first : yield* ask(p, q);
    };
    return yield* twice(this.#p, {`,
  }),
};
export type CutName = keyof typeof CUTS;
export const isCut = (plant: string | undefined): plant is CutName =>
  plant !== undefined && Object.hasOwn(CUTS, plant);

/** What Node needs to load the source with this fault in it. */
export function flagsOf(plant: string | undefined): string[] {
  if (!isCut(plant)) return [];
  const cut = new URL('./cut.ts', import.meta.url);
  cut.search = new URLSearchParams({ name: plant }).toString();
  return ['--import', cut.href];
}
