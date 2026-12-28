import type { Lent } from '../lines/carrier.ts';
import { RATE } from '../lines/pcm.ts';
import type { OpenWire } from '../lines/wire.ts';
import { type Counts, NOTES, type OneTurn, asObject, isSilent, parsed } from './port.ts';
import { Collects, VOICE_RATE, oneTurn, ready } from './turn.ts';

export interface RealtimeOrder {
  url: string;
  voice: string;
  /** What is counted of an answer, from `usage` of its last message. */
  counted: (usage: Record<string, unknown>, counts: Counts) => void;
}

/** One question by the protocol that OpenAI has made and xAI speaks too. */
export async function realtimeTurn(
  open: OpenWire,
  l: Lent,
  o: RealtimeOrder,
  counts: Counts,
): Promise<OneTurn> {
  const wire = await open({
    ...{ url: new URL(o.url), credentialId: 'voice', signal: l.signal },
    headers: { authorization: `Bearer ${await l.c.token()}` },
  });
  const isReady = ready(wire, (m) => isUpdated(parsed(m)), l.signal);
  const format = { type: 'audio/pcm', rate: VOICE_RATE };
  wire.send(
    JSON.stringify({
      type: 'session.update',
      session: {
        ...{ type: 'realtime', voice: o.voice, output_modalities: ['audio'] },
        audio: { input: { format, turn_detection: null }, output: { format, voice: o.voice } },
        tools: [{ type: 'function', ...NOTES }],
      },
    }),
  );
  await isReady;
  const all = new Collects(VOICE_RATE, RATE);
  const goes = (item: Record<string, unknown>): void => {
    wire.send(JSON.stringify({ type: 'conversation.item.create', item }));
    wire.send(JSON.stringify({ type: 'response.create' }));
  };
  /** The call of the function that waits for its answer. */
  let noted: string | null = null;
  return oneTurn(
    wire,
    {
      begins: (text) => goes({ type: 'message', role: 'user', content: [{ type: 'input_text', text }] }),
      reads(m) {
        switch (m['type']) {
          case 'response.output_audio.delta':
            all.sound(m['delta']);
            return null;
          case 'response.output_audio_transcript.delta':
            all.words(m['delta']);
            return null;
          case 'response.function_call_arguments.done':
            all.more = { ...all.more, ...parsed(m['arguments']) };
            noted = String(m['call_id']);
            return null;
          case 'response.done': {
            const { usage, status } = asObject(m['response']);
            o.counted(asObject(usage), counts);
            if (status === 'failed' || status === 'incomplete') throw new Error('the voice gave no answer');
            if (noted === null || all.isSpoken || isSilent(all.more)) return all.done();
            const id = noted;
            noted = null;
            goes({ type: 'function_call_output', call_id: id, output: '{"noted":true}' });
            return null;
          }
          case 'error':
            throw new Error('the voice refused');
          default:
            return null;
        }
      },
    },
    parsed,
  );
}
export function isUpdated(m: Record<string, unknown>): boolean {
  if (m['type'] === 'error') throw new Error('the voice refused');
  return m['type'] === 'session.updated';
}
