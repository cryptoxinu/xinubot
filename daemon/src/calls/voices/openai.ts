import { NO_PRICE } from '../../models/prices.ts';
import type { Lent } from '../lines/carrier.ts';
import { RATE, Resampler, msOf } from '../lines/pcm.ts';
import type { OpenWire } from '../lines/wire.ts';
import {
  type Counts,
  MOST_ASKED,
  type OneTurn,
  type VoiceMaker,
  asObject,
  countOf,
  parsed,
  turnsIn,
} from './port.ts';
import { isUpdated, realtimeTurn } from './realtime.ts';
import { VOICE_RATE, ready } from './turn.ts';

const SPEAKER = 'gpt-realtime-2.1';
const SPEAKER_TEXT = `${SPEAKER}:text`;
const WRITER = 'gpt-live-transcribe';
const PROVIDER = 'openai-live';
const VOICE = 'marin';
const URL_SPEAKS = `wss://api.openai.com/v1/realtime?model=${SPEAKER}`;
const URL_WRITES = 'wss://api.openai.com/v1/realtime?intent=transcription';
/** So many tokens stand for a second of what it speaks (developers.openai.com, realtime costs). */
const SPOKEN_PER_SECOND = 20;
const DOLLAR = 1_000_000;
const none = { cachedRead: 0, cacheWrite: 0, units: {} };

/** OpenAI's voice (developers.openai.com, read 2026-12-28). */
export function openai(open: OpenWire): VoiceMaker {
  const opens = (l: Lent, counts: Counts): Promise<OneTurn> =>
    realtimeTurn(open, l, { url: URL_SPEAKS, voice: VOICE, counted }, counts);
  return {
    ...{ id: 'openai', name: 'OpenAI', provider: PROVIDER, model: SPEAKER },
    prices: {
      [SPEAKER]: { ...NO_PRICE, input: 4 * DOLLAR, write: 4 * DOLLAR, output: 64 * DOLLAR },
      [SPEAKER_TEXT]: { ...NO_PRICE, input: 4 * DOLLAR, write: 4 * DOLLAR, output: 24 * DOLLAR },
      // 0.017 dollars a minute.
      [WRITER]: { ...NO_PRICE, units: { second: 284 } },
    },
    keyPage: 'https://platform.openai.com/api-keys',
    note: 'It needs a key with credit. What is said in a call is not used to train models unless you have switched that on there.',
    async isGood(l) {
      const turn = await opens(l, () => undefined).catch(() => null);
      turn?.close();
      return turn !== null;
    },
    opens,
    async listens(l, o, counts) {
      const wire = await open({
        ...{ url: new URL(URL_WRITES), credentialId: 'voice', signal: l.signal },
        headers: { authorization: `Bearer ${await l.c.token()}` },
      });
      const isReady = ready(wire, (m) => isUpdated(parsed(m)), l.signal);
      wire.send(
        JSON.stringify({
          type: 'session.update',
          session: {
            type: 'transcription',
            audio: {
              input: {
                format: { type: 'audio/pcm', rate: VOICE_RATE },
                transcription: { model: WRITER, language: 'en' },
                turn_detection: null,
              },
            },
          },
        }),
      );
      await isReady;
      const up = new Resampler(RATE, VOICE_RATE);
      /** What is known of each sentence, by the service's own name for it. */
      const known = new Map<string, string>();
      let ms = 0;
      wire.onClose(() => o.lost());
      wire.onMessage((text) => {
        const m = parsed(text);
        const { delta } = m;
        const id = String(m['item_id']);
        if (m['type'] === 'conversation.item.input_audio_transcription.delta') {
          known.set(id, `${known.get(id) ?? ''}${typeof delta === 'string' ? delta : ''}`);
          const now = (known.get(id) ?? '').trim();
          if (now !== '') o.heard(now, false);
        } else if (m['type'] === 'conversation.item.input_audio_transcription.completed') {
          known.delete(id);
          const { transcript } = m;
          if (typeof transcript === 'string' && transcript.trim() !== '') o.heard(transcript.trim(), true);
        }
      });
      return {
        begins: () => undefined,
        hears(pcm) {
          ms += msOf(pcm.length);
          const seconds = Math.floor(ms / 1000);
          ms -= seconds * 1000;
          if (seconds > 0)
            counts({ model: WRITER, usage: { ...none, input: 0, output: 0, units: { second: seconds } } });
          const audio = Buffer.from(up.take(pcm)).toString('base64');
          if (audio !== '') wire.send(JSON.stringify({ type: 'input_audio_buffer.append', audio }));
        },
        ends: () => wire.send(JSON.stringify({ type: 'input_audio_buffer.commit' })),
        close: () => wire.close(),
      };
    },
    most: (seconds) => [
      {
        model: SPEAKER,
        use: {
          ...{ requestBytes: turnsIn(seconds) * MOST_ASKED, ratio: 1 },
          maxOutputTokens: 1.5 * seconds * SPOKEN_PER_SECOND,
        },
      },
      {
        model: SPEAKER_TEXT,
        use: { requestBytes: 0, ratio: 1, maxOutputTokens: turnsIn(seconds) * 150 },
      },
      {
        model: WRITER,
        use: { requestBytes: 0, ratio: null, maxOutputTokens: 0, units: { second: 2 * seconds } },
      },
    ],
  };
}

function counted(usage: Record<string, unknown>, counts: Counts): void {
  const out = asObject(usage['output_token_details']);
  const [sound, text] = [countOf(out['audio_tokens']), countOf(out['text_tokens'])];
  const spoken = sound + text === 0 ? countOf(usage['output_tokens']) : sound;
  counts({ model: SPEAKER, usage: { ...none, input: countOf(usage['input_tokens']), output: spoken } });
  if (text > 0) counts({ model: SPEAKER_TEXT, usage: { ...none, input: 0, output: text } });
}
