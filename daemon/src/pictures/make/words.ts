import type { PictureRefusal } from '../../models/types.ts';

// What is said of a picture that was not made. The names are those that the vendors publish; no word of an answer is here.

const REASONS: Readonly<Record<string, string>> = {
  ...{ harassment: 'harassment', 'self-harm': 'self-harm', sexual: 'sexual content', violence: 'violence' },
  ...{ safety: 'its safety rules', image_safety: 'its safety rules', content_blocked: 'its safety rules' },
  ...{ prohibited_content: 'content that it forbids', image_prohibited_content: 'content that it forbids' },
  ...{ recitation: 'too close to a work that exists', image_recitation: 'too close to a work that exists' },
  ...{ spii: 'personal details of somebody', blocklist: 'a word on its list' },
  ...{
    jailbreak: 'words that it takes for a way around its rules',
    language: 'a language that it does not know',
  },
};

/** "OpenAI refused the words of it: violence." */
export function refusalWords(vendor: string, { stage, about }: PictureRefusal): string {
  if (about.includes('no_image') || about.includes('image_other'))
    return `${vendor} answered without a picture and gave no reason.`;
  const what =
    stage === 'prompt'
      ? 'the words for it'
      : stage === 'picture'
        ? 'the picture that came of it'
        : 'to make it';
  const why = [...new Set(about.flatMap((a) => REASONS[a] ?? []))].join(' and ');
  return `${vendor} refused ${what}${why === '' ? ', and gave no reason' : `: ${why}`}.`;
}

const MOST_WORDS = 7;
const MOST_CHARS = 60;
const ENDINGS: Readonly<Record<string, string>> = {
  ...{ 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' },
};
/** What the file is called: the first words that it was asked for with. */
export function fileName(prompt: string, mediaType: string): string {
  let name = '';
  for (const word of (prompt.match(/[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*/gu) ?? []).slice(0, MOST_WORDS)) {
    if (`${name} ${word}`.length > MOST_CHARS) break;
    name = `${name} ${word}`.trim();
  }
  const [first = 'P', ...rest] = name === '' ? 'Picture' : name;
  return `${first.toUpperCase()}${rest.join('')}.${ENDINGS[mediaType] ?? 'png'}`;
}
