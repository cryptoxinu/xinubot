import type { PictureRefusal, PictureShape } from '../types.ts';
import type { Adapter, WireCall, WireEvent } from '../wire.ts';
import { askFor, askedIn, bytesOf, count, listedIn, usageOf } from './pictures.ts';
import { listOf, objOf } from './usage.ts';

// aistudio.google.com/docs/image-generation, …/interactions-overview and …/api-errors, read on 2026-12-27.

const REVISION = '2026-05-20';
const RATIOS: Readonly<Record<PictureShape, string>> = { square: '1:1', wide: '3:2', tall: '2:3' };
/** What the page of errors names when the words are in the way, and when the picture is. */
const OF_WORDS: ReadonlySet<string> = new Set([
  ...['safety', 'recitation', 'prohibited_content', 'spii', 'blocklist', 'content_blocked', 'jailbreak'],
  'language',
]);
const OF_PICTURE: ReadonlySet<string> = new Set([
  ...['image_safety', 'image_prohibited_content', 'image_recitation', 'image_other', 'no_image'],
]);

function refusalIn(code: unknown): PictureRefusal | null {
  const word = String(code).toLowerCase();
  const [words, picture] = [listedIn(OF_WORDS, word), listedIn(OF_PICTURE, word)];
  if (words.length > 0) return { stage: 'prompt', about: words };
  return picture.length > 0 ? { stage: 'picture', about: picture } : null;
}

async function* stream(c: WireCall): AsyncGenerator<WireEvent> {
  const { prompt, source } = askedIn(c);
  const shape = c.picture?.shape ?? (source === null ? 'square' : undefined);
  const { ok, answer } = await askFor(
    c,
    'interactions',
    { 'x-goog-api-key': c.key ?? 'none', 'api-revision': REVISION },
    {
      model: c.model,
      input: [
        { type: 'text', text: prompt },
        ...(source === null ? [] : [{ type: 'image', mime_type: source.mediaType, data: source.base64 }]),
      ],
      response_format: {
        ...{ type: 'image', image_size: '1K' },
        // A change keeps the shape of what it changes unless another one is asked for.
        ...(shape === undefined ? {} : { aspect_ratio: RATIOS[shape] }),
      },
      generation_config: { thinking_level: 'minimal' },
      store: false,
    },
  );
  const used = objOf(answer['usage']);
  const [out, thought] = [count(used['total_output_tokens']), count(used['total_thought_tokens'])];
  const drawn = listOf(used['output_tokens_by_modality']).filter((m) => m['modality'] === 'image');
  // Without a count of the picture alone all that came out is taken to be the picture.
  const picture = drawn.length === 0 ? out : Math.min(out, count(drawn[0]?.['tokens']));
  const usage = usageOf(
    { all: count(used['total_input_tokens']), words: 0 },
    { all: out + thought, words: out - picture + thought },
  );
  const refusal = refusalIn(objOf(answer['error'])['code']);
  if (refusal !== null) {
    yield { type: 'declined', refusal, usage };
    return;
  }
  if (!ok) throw new Error('the request was refused');
  // A picture on the way to the last one stands in a step of its thoughts, and is not what was asked for.
  const made = listOf(answer['steps'])
    .filter((s) => s['type'] === 'model_output')
    .flatMap((s) => listOf(s['content']))
    .findLast((b) => b['type'] === 'image');
  const bytes = bytesOf(made?.['data']);
  if (bytes === null) {
    yield { type: 'declined', refusal: { stage: 'unknown', about: ['no_image'] }, usage };
    return;
  }
  const mediaType = made?.['mime_type'];
  yield { type: 'picture', mediaType: typeof mediaType === 'string' ? mediaType : 'image/png', bytes };
  yield { type: 'finish', reason: 'end', usage };
}
export const adapter: Adapter = { stream };
