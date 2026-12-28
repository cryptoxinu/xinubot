import type { OpenWire, Wire } from '../lines/wire.ts';
import { RATE } from '../lines/pcm.ts';
import type { Lent } from '../lines/carrier.ts';
import { NO_PRICE } from '../../models/prices.ts';
import {
  type Counts,
  type EarOrder,
  MOST_ASKED,
  NOTES,
  type VoiceMaker,
  asObject,
  countOf,
  isSilent,
  parsed,
  turnsIn,
} from './port.ts';
import { Collects, VOICE_RATE, oneTurn, ready } from './turn.ts';

const LIVE =
  'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent';
const SPEAKER = 'gemini-live-1';
const WRITER = 'gemini-transcribe-live-1';
/** What the speaker writes beside the sound has a price of its own. */
const SPEAKER_TEXT = `${SPEAKER}:text`;
const PROVIDER = 'google-live';
/** One of the voices of the service. It is made after nobody. */
const VOICE = 'Kore';
/** So many tokens stand for a second of sound (ai.google.dev, tokens). */
const HEARD_PER_SECOND = 32;
const SPOKEN_PER_SECOND = 25;
const DOLLAR = 1_000_000;

const tokens = (all: unknown, kind: string): number =>
  (Array.isArray(all) ? all : []).reduce(
    (n: number, x) => (asObject(x)['modality'] === kind ? n + countOf(asObject(x)['tokenCount']) : n),
    0,
  );
const none = { cachedRead: 0, cacheWrite: 0, units: {} };

/** Gemini Live, the voice that calls begin with (ai.google.dev, read 2026-12-28). */
export function gemini(open: OpenWire): VoiceMaker {
  const begin = async (l: Lent, setup: Record<string, unknown>): Promise<Wire> => {
    const url = new URL(LIVE);
    url.searchParams.set('key', await l.c.token());
    const wire = await open({ url, headers: {}, credentialId: 'voice', signal: l.signal });
    const isReady = ready(wire, (m) => 'setupComplete' in parsed(m), l.signal);
    wire.send(JSON.stringify({ setup }));
    await isReady;
    return wire;
  };

  return {
    ...{ id: 'gemini', name: 'Gemini', provider: PROVIDER, model: SPEAKER },
    prices: {
      [SPEAKER]: { ...NO_PRICE, input: 0.75 * DOLLAR, write: 0.75 * DOLLAR, output: 12 * DOLLAR },
      [SPEAKER_TEXT]: { ...NO_PRICE, input: 0.75 * DOLLAR, write: 0.75 * DOLLAR, output: 4.5 * DOLLAR },
      [WRITER]: { ...NO_PRICE, input: 2.5 * DOLLAR, write: 2.5 * DOLLAR, output: 15 * DOLLAR },
    },
    keyPage: 'https://aistudio.google.com/apikey',
    note: 'Use a key of a project with billing. Without billing Google may use what is said in a call to better its products, and people may read it.',

    async isGood(l) {
      const wire = await begin(l, speaker()).catch(() => null);
      wire?.close();
      return wire !== null;
    },

    async opens(l, counts) {
      const wire = await begin(l, speaker());
      const all = new Collects(VOICE_RATE, RATE);
      return oneTurn(
        wire,
        {
          begins: (text) =>
            wire.send(
              JSON.stringify({
                clientContent: { turns: [{ role: 'user', parts: [{ text }] }], turnComplete: true },
              }),
            ),
          reads(m) {
            count(m, counts);
            const { functionCalls } = asObject(m['toolCall']);
            if (Array.isArray(functionCalls)) {
              for (const c of functionCalls) all.more = { ...all.more, ...asObject(asObject(c)['args']) };
              if (isSilent(all.more)) return all.done();
              const answers = functionCalls.map((c) => {
                const { id, name } = asObject(c);
                return { id, name, response: { noted: true } };
              });
              wire.send(JSON.stringify({ toolResponse: { functionResponses: answers } }));
            }
            const content = asObject(m['serverContent']);
            const { parts } = asObject(content['modelTurn']);
            for (const p of Array.isArray(parts) ? parts : [])
              all.sound(asObject(asObject(p)['inlineData'])['data']);
            all.words(asObject(content['outputTranscription'])['text']);
            return content['turnComplete'] === true ? all.done() : null;
          },
        },
        parsed,
      );
    },

    async listens(l, o, counts) {
      const wire = await begin(l, {
        model: `models/${WRITER}`,
        generationConfig: { responseModalities: ['TEXT'] },
        inputAudioTranscription: { languageCodes: ['en-US'], customVocabulary: [...o.names] },
        realtimeInputConfig: { automaticActivityDetection: { disabled: true } },
      });
      return ear(wire, o, counts);
    },

    most: (seconds) => [
      {
        model: SPEAKER,
        use: { ...use(turnsIn(seconds) * MOST_ASKED), maxOutputTokens: 1.5 * seconds * SPOKEN_PER_SECOND },
      },
      { model: SPEAKER_TEXT, use: { ...use(0), maxOutputTokens: turnsIn(seconds) * 100 } },
      { model: WRITER, use: { ...use(2 * seconds * HEARD_PER_SECOND), maxOutputTokens: 2 * seconds * 6 } },
    ],
  };
}
const use = (asked: number): { requestBytes: number; ratio: number } => ({ requestBytes: asked, ratio: 1 });

const speaker = (): Record<string, unknown> => ({
  model: `models/${SPEAKER}`,
  generationConfig: {
    responseModalities: ['AUDIO'],
    speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: VOICE } } },
  },
  outputAudioTranscription: {},
  tools: [{ functionDeclarations: [NOTES] }],
});

function count(m: Record<string, unknown>, counts: Counts): void {
  const u = asObject(m['usageMetadata']);
  if (Object.keys(u).length === 0) return;
  const details = u['responseTokensDetails'];
  const [sound, text] = [tokens(details, 'AUDIO'), tokens(details, 'TEXT')];
  // Where it does not say which is which, all of it counts as the dearer one.
  const spoken = sound + text === 0 ? countOf(u['responseTokenCount']) : sound;
  counts({ model: SPEAKER, usage: { ...none, input: countOf(u['promptTokenCount']), output: spoken } });
  if (text > 0) counts({ model: SPEAKER_TEXT, usage: { ...none, input: 0, output: text } });
}

function ear(
  wire: Wire,
  o: EarOrder,
  counts: Counts,
): ReturnType<VoiceMaker['listens']> extends Promise<infer E> ? E : never {
  /** What is certain of the sentence under way. */
  let sure = '';
  let isEnded = false;
  let bytes = 0;
  wire.onClose(() => o.lost());
  wire.onMessage((text) => {
    const m = parsed(text);
    const content = asObject(m['serverContent']);
    const [interim, final] = [content['interimInputTranscription'], content['inputTranscription']].map(
      (x) => asObject(x)['text'],
    );
    if (typeof final === 'string') sure += final;
    const all = `${sure}${typeof interim === 'string' ? interim : ''}`.trim();
    const isWhole = isEnded && typeof final === 'string';
    if (isWhole) {
      // Written tokens are reckoned from the letters, as each sentence is told in pieces: never too few.
      counts({ model: WRITER, usage: { ...none, input: 0, output: Math.ceil(all.length / 2) } });
      [sure, isEnded] = ['', false];
    }
    if (all !== '' && (typeof final === 'string' || typeof interim === 'string')) o.heard(all, isWhole);
  });
  return {
    begins() {
      [sure, isEnded] = ['', false];
      wire.send(JSON.stringify({ realtimeInput: { activityStart: {} } }));
    },
    hears(pcm) {
      bytes += pcm.length;
      const tenth = RATE * 2;
      if (bytes >= tenth) {
        const seconds = Math.floor(bytes / tenth);
        bytes -= seconds * tenth;
        counts({ model: WRITER, usage: { ...none, input: seconds * HEARD_PER_SECOND, output: 0 } });
      }
      const data = Buffer.from(pcm).toString('base64');
      wire.send(
        JSON.stringify({ realtimeInput: { audio: { data, mimeType: `audio/pcm;rate=${String(RATE)}` } } }),
      );
    },
    ends() {
      isEnded = true;
      wire.send(JSON.stringify({ realtimeInput: { activityEnd: {} } }));
    },
    close: () => wire.close(),
  };
}
