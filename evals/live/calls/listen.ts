import { RATE, bytesOf, msOf } from '../../../daemon/src/calls/lines/pcm.ts';
import type { Lent } from '../../../daemon/src/calls/lines/carrier.ts';
import { readReply } from '../../../daemon/src/calls/talk/reply.ts';
import { forbids } from '../../../daemon/src/calls/talk/says.ts';
import { askFor } from '../../../daemon/src/calls/voices/ask.ts';
import { Mouth, Used } from '../../../daemon/src/calls/voices/mouth.ts';
import { type VoiceMaker, isSilent } from '../../../daemon/src/calls/voices/port.ts';
import type { Clock } from '../../../daemon/src/ports.ts';
import type { Script } from './scripts.ts';

/** The pause after which a call takes a sentence for over (`calls/lines/pauses.ts`). It is part of every wait. */
export const PAUSE_MS = 600;
const PIECE_MS = 20;
/** Nobody waits longer for the words of a sentence. */
const HEARS_MS = 15_000;
const GAP_MS = 350;

export interface Turn {
  they: string;
  /** What the voice has understood of that. */
  heard: string;
  said: string;
  /** What it gave beside the words, as a key or the wish to end. */
  more: Record<string, unknown>;
  /** From the end of their sentence to its words, and from there to an answer that can be spoken. */
  hearsMs: number;
  thinksMs: number;
  /** Why code would not have let it be said. */
  refused: string | null;
}
export interface Played {
  script: Script;
  turns: Turn[];
  /** Both sides one after the other, with the waits as they were. */
  sound: Uint8Array;
  micro: number;
  /** It could not go on. */
  failed?: string;
}
export interface Parts {
  clock: Clock;
  wait: (ms: number) => Promise<void>;
  signal: AbortSignal;
}

/** One call with one voice. The other side is read out by the same voice before, and each sentence is then heard in real time. */
export async function play(p: Parts, maker: VoiceMaker, lent: Lent, script: Script): Promise<Played> {
  const { clock, signal } = p;
  const used = new Used();
  const counts = (u: Parameters<Used['add']>[0]): void => used.add(u);
  const mouth = new Mouth({ clock, opens: () => maker.opens(lent, counts) });
  const pieces: Uint8Array[] = [];
  const silence = (ms: number): void => void pieces.push(new Uint8Array(bytesOf(ms)));
  const turns: Turn[] = [];
  const over = (failed?: string): Played => ({
    ...{ script, turns, sound: Buffer.concat(pieces), micro: costOf(maker, used) },
    ...(failed === undefined ? {} : { failed }),
  });
  let heard: ((text: string) => void) | null = null;
  let ear: Awaited<ReturnType<VoiceMaker['listens']>> | null = null;
  try {
    const theirs: Uint8Array[] = [];
    for (const line of script.they) theirs.push((await mouth.reads(line, signal)).sound);
    pieces.push((await mouth.reads(script.first, signal)).sound);
    ear = await maker.listens(
      lent,
      {
        names: [script.judge.name],
        heard: (text, isWhole) => (isWhole ? heard?.(text) : undefined),
        lost: () => undefined,
      },
      counts,
    );
    const lines: { who: 'bot' | 'them'; text: string }[] = [{ who: 'bot', text: script.first }];
    for (const [n, they] of script.they.entries()) {
      const sound = theirs[n] ?? new Uint8Array();
      silence(GAP_MS);
      pieces.push(sound);
      const words = new Promise<string>((resolve) => (heard = resolve));
      ear.begins();
      const piece = bytesOf(PIECE_MS);
      for (let at = 0; at < sound.length; at += piece) {
        ear.hears(sound.subarray(at, at + piece));
        await p.wait(PIECE_MS);
      }
      const ended = clock.elapsed();
      ear.ends();
      const text = await Promise.race([words, p.wait(HEARS_MS).then(() => null)]);
      if (text === null) return over('it understood nothing');
      const hearsMs = clock.elapsed() - ended;
      lines.push({ who: 'them', text });

      const asked = clock.elapsed();
      const thought = { actionId: script.id, brief: script.brief, lines, whispers: [] };
      const spoken = await mouth.turn(askFor(thought), signal);
      const thinksMs = clock.elapsed() - asked;
      const said = isSilent(spoken.more) ? '' : spoken.words;
      const reply = readReply({ ...spoken.more, say: said });
      const refused = reply === null ? 'it is no answer' : forbids(reply, { ...script.judge, heard: text });
      turns.push({ they, heard: text, said, more: spoken.more, hearsMs, thinksMs, refused });
      silence(PAUSE_MS + hearsMs + thinksMs);
      if (said !== '') {
        pieces.push(spoken.sound);
        lines.push({ who: 'bot', text: said });
      }
    }
    return over();
  } catch (e) {
    return over(e instanceof Error ? e.message : 'it failed');
  } finally {
    ear?.close();
    mouth.close();
  }
}

const MILLION = 1_000_000;
function times(n: number, price: number | null): number {
  if (n > 0 && price === null) throw new Error('something was used that has no price');
  return n * (price ?? 0);
}
/** By the prices that a call is reckoned with. */
function costOf(maker: VoiceMaker, used: Used): number {
  return Math.ceil(
    used.list().reduce((sum, { model, usage }) => {
      const price = maker.prices[model];
      if (price === undefined) throw new Error(`${model} has no price`);
      const units = Object.entries(usage.units) as [keyof typeof price.units, number][];
      return (
        sum +
        (times(usage.input, price.input) + times(usage.output, price.output)) / MILLION +
        units.reduce((all, [name, n]) => all + n * (price.units[name] ?? 0), 0)
      );
    }, 0),
  );
}

/** A sound file of one channel. */
export function wav(pcm: Uint8Array): Uint8Array {
  const head = Buffer.alloc(44);
  head.write('RIFF', 0);
  head.writeUInt32LE(36 + pcm.length, 4);
  head.write('WAVEfmt ', 8);
  head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20);
  head.writeUInt16LE(1, 22);
  head.writeUInt32LE(RATE, 24);
  head.writeUInt32LE(RATE * 2, 28);
  head.writeUInt16LE(2, 32);
  head.writeUInt16LE(16, 34);
  head.write('data', 36);
  head.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([head, pcm]);
}

/** So long somebody waits after their last word until the bot speaks. */
export const waitOf = (t: Turn): number => PAUSE_MS + t.hearsMs + t.thinksMs;
export function middle(all: readonly number[]): number {
  const sorted = [...all].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? 0;
}

const safe = (text: string): string => text.replace(/[&<>"]/gu, (c) => `&#${String(c.codePointAt(0))};`);
const seconds = (ms: number): string => `${(ms / 1000).toFixed(1)} s`;
const cents = (micro: number): string => `${(micro / 10_000).toFixed(2)} ¢`;
const more = (m: Record<string, unknown>): string =>
  Object.keys(m).length === 0 ? '' : `<small>${safe(JSON.stringify(m))}</small>`;

export interface OfVoice {
  name: string;
  calls: (Played & { file: string })[];
}
/** One page: the voices beside each other, call by call, each with its sound, its waits and its price. */
export function pageOf(all: readonly OfVoice[]): string {
  const waits = (v: OfVoice): number[] => v.calls.flatMap((c) => c.turns.map(waitOf));
  const minutes = (v: OfVoice): number => v.calls.reduce((n, c) => n + msOf(c.sound.length), 0) / 60_000;
  const rows = all.map((v) => {
    const cost = v.calls.reduce((n, c) => n + c.micro, 0);
    const no = v.calls.flatMap((c) => c.turns).filter((t) => t.refused !== null).length;
    const failed = v.calls.filter((c) => c.failed !== undefined).length;
    const each = [middle(waits(v)), Math.max(0, ...waits(v))].map(seconds);
    const cells = [v.name, ...each, cents(cost / Math.max(minutes(v), 0.01)), String(no), String(failed)];
    return `<tr>${cells.map((x) => `<td>${safe(x)}</td>`).join('')}</tr>`;
  });
  const calls = (all[0]?.calls ?? []).map(({ script }) => {
    const beside = all.map((v) => {
      const c = v.calls.find((x) => x.script.id === script.id);
      if (c === undefined) return '';
      const turns = c.turns.map(
        (t) =>
          `<p class="they">${safe(t.they)}${t.heard === t.they ? '' : `<small>understood: ${safe(t.heard)}</small>`}</p>
<p>${safe(t.said === '' ? '(says nothing)' : t.said)}<small>after ${seconds(waitOf(t))}</small>${more(t.more)}${t.refused === null ? '' : `<small class="no">not spoken in a call: ${safe(t.refused)}</small>`}</p>`,
      );
      return `<section><h3>${safe(v.name)}</h3><audio controls preload="none" src="${safe(c.file)}"></audio>
${turns.join('\n')}${c.failed === undefined ? '' : `<p class="no">It ended early: ${safe(c.failed)}</p>`}</section>`;
    });
    return `<h2>${safe(script.title)}</h2><p>${safe(script.listen)}</p><div class="beside">${beside.join('\n')}</div>`;
  });
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Three voices, the same five calls</title>
<style>:root{color-scheme:light dark}body{font:16px/1.45 system-ui;margin:2rem auto;max-width:72rem;padding:0 1rem}
table{border-collapse:collapse}td,th{padding:.3rem .9rem .3rem 0;text-align:left}small{display:block;opacity:.7}
.beside{display:grid;grid-template-columns:repeat(auto-fit,minmax(18rem,1fr));gap:1.5rem}audio{width:100%}
.they{opacity:.75}.no{color:#c0392b}</style></head><body><h1>Three voices, the same five calls</h1>
<p>Nobody here is real, and each voice reads the other side itself. A wait counts from their last word to the first word of the answer, with the ${seconds(PAUSE_MS)} by which a call knows that a sentence is over. The telephone line adds a little.</p>
<table><tr><th>Voice</th><th>Usual wait</th><th>Longest wait</th><th>Price a minute</th><th>Answers that code holds back</th><th>Calls that broke off</th></tr>
${rows.join('\n')}</table>
${calls.join('\n')}</body></html>
`;
}
