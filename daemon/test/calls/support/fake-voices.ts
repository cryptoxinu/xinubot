import type { WebSocket } from 'ws';
import type { FixtureWeb } from '../../support/fixture-web.ts';

/** What the voice says to a question that is no reading. `notes`: what it gives into its function before. */
export interface Says {
  say?: string;
  notes?: Record<string, unknown>;
}
export interface FakeVoices {
  /** What it hears in the next sentences, one after the other. */
  hears: string[];
  answers: (asked: string) => Says;
  /** All that it was asked, but for what it had to read out. */
  asked: string[];
  read: string[];
  /** Runs before words are read out. */
  onRead: () => void;
  /** It reads other words than those that it was given. */
  misreads: number;
  /** The keys that came, and to which service. */
  keys: Set<string>;
  sessions: number;
  /** So many bytes of sound were written down. */
  heardBytes: number;
}
const READ = 'Read these words out';
/** 40 ms of sound for each word, in 24,000 samples a second. */
const soundOf = (words: string): string => Buffer.alloc(words.split(' ').length * 1920, 1).toString('base64');
type M = Record<string, unknown>;
const sub = (m: unknown, ...names: string[]): unknown =>
  names.reduce<unknown>((x, n) => (typeof x === 'object' && x !== null ? (x as M)[n] : undefined), m);

/** The three services by their documents, as far as a call uses them. */
export function fakeVoices(web: FixtureWeb): FakeVoices {
  const x: FakeVoices = {
    ...{ hears: [], answers: () => ({ say: 'All right.' }), asked: [], read: [], misreads: 0 },
    onRead: () => undefined,
    ...{ keys: new Set(), sessions: 0, heardBytes: 0 },
  };
  const saysTo = (text: string): Says => {
    if (!text.startsWith(READ)) {
      x.asked.push(text);
      return x.answers(text);
    }
    const words = text.slice(text.indexOf('\n\n') + 2);
    x.read.push(words);
    x.onRead();
    if (x.misreads === 0) return { say: words };
    x.misreads -= 1;
    return { say: `Sure. ${words}` };
  };
  const next = (): string => x.hears.shift() ?? 'Hello.';
  const socket = (ws: WebSocket, on: (m: M, send: (m: unknown) => void) => void): void => {
    x.sessions += 1;
    const send = (m: unknown): void => void (ws.readyState === ws.OPEN && ws.send(JSON.stringify(m)));
    ws.on('message', (data: Buffer, isBinary: boolean) => {
      if (isBinary) x.heardBytes += data.length;
      else on(JSON.parse(data.toString()) as M, send);
    });
  };

  web.onSocket('generativelanguage.googleapis.com', (ws, path) => {
    x.keys.add(`gemini ${new URL(path, 'https://example.com').searchParams.get('key') ?? ''}`);
    let speaks: Says = {};
    const finish = (send: (m: unknown) => void): void => {
      const text = speaks.say ?? '';
      if (text !== '')
        send({
          serverContent: {
            modelTurn: { parts: [{ inlineData: { mimeType: 'audio/pcm;rate=24000', data: soundOf(text) } }] },
            outputTranscription: { text },
          },
        });
      const responseTokensDetails = [{ modality: 'AUDIO', tokenCount: 50 }];
      send({
        serverContent: { turnComplete: true },
        usageMetadata: { promptTokenCount: 1000, responseTokenCount: 50, responseTokensDetails },
      });
    };
    socket(ws, (m, send) => {
      if (m['setup'] !== undefined) return send({ setupComplete: {} });
      const text = sub((sub(m, 'clientContent', 'turns') as unknown[] | undefined)?.[0], 'parts');
      if (Array.isArray(text)) {
        speaks = saysTo(String(sub(text[0], 'text')));
        if (speaks.notes === undefined) return finish(send);
        return send({ toolCall: { functionCalls: [{ id: 'f1', name: 'notes', args: speaks.notes }] } });
      }
      if (m['toolResponse'] !== undefined) return finish(send);
      const data = sub(m, 'realtimeInput', 'audio', 'data');
      if (typeof data === 'string') x.heardBytes += Buffer.from(data, 'base64').length;
      if (sub(m, 'realtimeInput', 'activityEnd') === undefined) return;
      const said = next();
      send({ serverContent: { interimInputTranscription: { text: said.slice(0, 5) } } });
      send({ serverContent: { inputTranscription: { text: said } } });
    });
  });

  /** The protocol of OpenAI, which xAI speaks too. */
  const realtime = (ws: WebSocket): void => {
    let speaks: Says = {};
    let isNoted = false;
    let item = 0;
    socket(ws, (m, send) => {
      switch (m['type']) {
        case 'session.update':
          return send({ type: 'session.updated' });
        case 'conversation.item.create': {
          const content = sub(m, 'item', 'content');
          if (Array.isArray(content)) speaks = saysTo(String(sub(content[0], 'text')));
          return;
        }
        case 'response.create': {
          const usage = {
            ...{ input_tokens: 1000, output_tokens: 60 },
            output_token_details: { audio_tokens: 50, text_tokens: 10 },
          };
          if (speaks.notes !== undefined && !isNoted) {
            isNoted = true;
            const args = JSON.stringify(speaks.notes);
            send({ type: 'response.function_call_arguments.done', call_id: 'f1', arguments: args });
          } else if (speaks.say !== undefined) {
            send({ type: 'response.output_audio.delta', delta: soundOf(speaks.say) });
            send({ type: 'response.output_audio_transcript.delta', delta: speaks.say });
          }
          return send({ type: 'response.done', response: { status: 'completed', usage } });
        }
        case 'input_audio_buffer.append':
          x.heardBytes += Buffer.from(String(m['audio']), 'base64').length;
          return;
        case 'input_audio_buffer.commit': {
          item += 1;
          const [item_id, transcript] = [`item-${String(item)}`, next()];
          const type = 'conversation.item.input_audio_transcription';
          send({ type: `${type}.delta`, item_id, delta: transcript.slice(0, 5) });
          return send({ type: `${type}.completed`, item_id, transcript });
        }
        default:
          return;
      }
    });
  };
  web.onSocket('api.openai.com', (ws, _path, heads) => {
    x.keys.add(`openai ${String(heads.authorization)}`);
    realtime(ws);
  });
  web.onSocket('api.grok.com', (ws, path, heads) => {
    x.keys.add(`grok ${String(heads.authorization)}`);
    if (path.startsWith('/v1/realtime')) return realtime(ws);
    socket(ws, (m, send) => {
      if (m['type'] !== 'finalize') return;
      const text = next();
      send({ type: 'transcript.partial', text: text.slice(0, 5), is_final: false, speech_final: false });
      send({ type: 'transcript.partial', text, is_final: true, speech_final: true });
    });
    ws.send(JSON.stringify({ type: 'transcript.created' }));
  });
  return x;
}
