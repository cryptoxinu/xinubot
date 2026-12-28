import type { PictureRefusal, PictureShape } from '../types.ts';
import type { Adapter, WireCall, WireEvent } from '../wire.ts';
import { askFor, askedIn, bytesOf, count, listedIn, usageOf } from './pictures.ts';
import { listOf, objOf } from './usage.ts';

// developers.openai.com/api/docs/guides/image-generation and …/reference/resources/images, read on 2026-12-27.

const SIZES: Readonly<Record<PictureShape, string>> = {
  ...{ square: '1024x1024', wide: '1536x1024', tall: '1024x1536' },
};
/** The categories that the guide names, and nothing else that stands in their place. */
const ABOUT: ReadonlySet<string> = new Set(['harassment', 'self-harm', 'sexual', 'violence']);
const STAGES: Readonly<Record<string, PictureRefusal['stage']>> = { input: 'prompt', output: 'picture' };

async function* stream(c: WireCall): AsyncGenerator<WireEvent> {
  const { prompt, source } = askedIn(c);
  const shape = c.picture?.shape;
  const body = {
    ...{ model: c.model, prompt, quality: 'medium', output_format: 'png' },
    // A change keeps the shape of what it changes unless another one is asked for.
    size: shape === undefined ? (source === null ? SIZES.square : 'auto') : SIZES[shape],
    ...(source === null
      ? {}
      : { images: [{ image_url: `data:${source.mediaType};base64,${source.base64}` }], store: false }),
  };
  const headers = { authorization: `Bearer ${c.key ?? 'none'}` };
  const path = source === null ? 'images/generations' : 'images/edits';
  const { ok, answer } = await askFor(c, path, headers, body);
  const used = objOf(answer['usage']);
  const usage = usageOf(
    {
      all: count(used['input_tokens']),
      words: count(objOf(used['input_tokens_details'])['text_tokens']),
    },
    // The price list has no price for words that come out, so they count as the picture does.
    { all: count(used['output_tokens']), words: 0 },
  );
  if (!ok) {
    const error = objOf(answer['error']);
    if (error['code'] !== 'moderation_blocked') throw new Error('the request was refused');
    const { moderation_stage: stage, categories } = objOf(error['moderation_details']);
    const refusal = { stage: STAGES[String(stage)] ?? 'unknown', about: listedIn(ABOUT, categories) };
    yield { type: 'declined', refusal, usage };
    return;
  }
  const bytes = bytesOf(listOf(answer['data'])[0]?.['b64_json']);
  if (bytes === null) throw new Error('the answer has no picture');
  yield { type: 'picture', mediaType: 'image/png', bytes };
  yield { type: 'finish', reason: 'end', usage };
}
export const adapter: Adapter = { stream };
