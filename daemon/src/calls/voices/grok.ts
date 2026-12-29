import { NO_PRICE } from '../../models/prices.ts';
import { type Lent, keyOf } from '../lines/carrier.ts';
import { RATE, msOf } from '../lines/pcm.ts';
import type { OpenWire } from '../lines/wire.ts';
import type { Clock } from '../../ports.ts';
import { type Counts, type OneTurn, type VoiceMaker, parsed, turnsIn } from './port.ts';
import { realtimeTurn } from './realtime.ts';
import { ready } from './turn.ts';

const SPEAKER = 'grok-voice-latest';
/** Each text that is sent in has a price of its own, whatever its length. */
const TEXTS = `${SPEAKER}:texts`;
const WRITER = 'grok-voice-transcribe-2.0';
const PROVIDER = 'xai-live';
const VOICE = 'eve';
const URL_SPEAKS = `wss://api.grok.com/v1/realtime?model=${SPEAKER}`;
const URL_WRITES = 'wss://api.grok.com/v1/stt';
const none = { input: 0, cachedRead: 0, cacheWrite: 0, output: 0, units: {} };

/** xAI's voice (docs.grok.com, read 2026-12-28). It counts the time for which a session is open. */
export function grok(open: OpenWire, clock: Clock): VoiceMaker {
  const opens = async (l: Lent, counts: Counts): Promise<OneTurn> => {
    const from = clock.now();
    const turn = await realtimeTurn(
      open,
      l,
      { url: URL_SPEAKS, voice: VOICE, counted: () => undefined },
      counts,
    );
    let isOver = false;
    const over = (): void => {
      if (isOver) return;
      isOver = true;
      const second = Math.ceil((clock.now() - from) / 1000);
      counts({ model: SPEAKER, usage: { ...none, units: { second } } });
    };
    return {
      async ask(text, signal) {
        counts({ model: TEXTS, usage: { ...none, input: 1 } });
        try {
          return await turn.ask(text, signal);
        } finally {
          over();
        }
      },
      close() {
        over();
        turn.close();
      },
    };
  };
  return {
    ...{ id: 'grok', name: 'Grok', provider: PROVIDER, model: SPEAKER },
    prices: {
      // 0.08 dollars a minute, 0.004 for each text, and 0.20 an hour.
      [SPEAKER]: { ...NO_PRICE, units: { second: 1334 } },
      [TEXTS]: { ...NO_PRICE, input: 4_000_000_000, write: 4_000_000_000, output: 4_000_000_000 },
      [WRITER]: { ...NO_PRICE, units: { second: 56 } },
    },
    keyPage: 'https://console.x.ai',
    note: 'It needs a key with credit. Read there whether what is said in a call is kept, and switch that off if you can.',
    async isGood(l) {
      const turn = await opens(l, () => undefined).catch(() => null);
      turn?.close();
      return turn !== null;
    },
    opens,
    async listens(l, o, counts) {
      const url = new URL(URL_WRITES);
      const asks = { model: WRITER, sample_rate: String(RATE), encoding: 'pcm', interim_results: 'true' };
      for (const [k, v] of Object.entries({ ...asks, language: 'en' })) url.searchParams.set(k, v);
      for (const name of o.names) url.searchParams.append('keyterm', name);
      const wire = await open({
        ...{ url, credentialId: 'voice', signal: l.signal },
        headers: { authorization: `Bearer ${keyOf(l)}` },
      });
      await ready(wire, (m) => parsed(m)['type'] === 'transcript.created', l.signal);
      let sure = '';
      let ms = 0;
      wire.onClose(() => o.lost());
      wire.onMessage((text) => {
        const m = parsed(text);
        if (m['type'] !== 'transcript.partial' || typeof m['text'] !== 'string') return;
        const said = m['text'].trim();
        const isWhole = m['speech_final'] === true;
        // The last message of a sentence has all of it, and those before it one piece each.
        const all = isWhole ? said : `${sure} ${said}`.trim();
        if (isWhole) sure = '';
        else if (m['is_final'] === true) sure = all;
        if (all !== '' || isWhole) o.heard(all, isWhole);
      });
      return {
        begins: () => undefined,
        hears(pcm) {
          ms += msOf(pcm.length);
          const second = Math.floor(ms / 1000);
          ms -= second * 1000;
          if (second > 0) counts({ model: WRITER, usage: { ...none, units: { second } } });
          wire.send(pcm);
        },
        ends: () => wire.send(JSON.stringify({ type: 'finalize' })),
        close: () => wire.close(),
      };
    },
    most: (seconds) => {
      const second = { requestBytes: 0, ratio: null, maxOutputTokens: 0 };
      return [
        { model: SPEAKER, use: { ...second, units: { second: 2 * seconds } } },
        { model: TEXTS, use: { ...second, requestBytes: turnsIn(seconds), ratio: 1 } },
        { model: WRITER, use: { ...second, units: { second: 2 * seconds } } },
      ];
    },
  };
}
