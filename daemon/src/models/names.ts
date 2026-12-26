const VENDORS: Readonly<Record<string, string>> = {
  ...{ anthropic: 'Anthropic', openai: 'OpenAI', google: 'Google' },
};

export const vendorName = (slug: string): string =>
  VENDORS[slug] ?? slug.replaceAll(/[-_]/g, ' ').replace(/^./, (c) => c.toUpperCase());

/** The name of a model as its maker writes it, with a dot in its version (`a-model-5-6` is "A Model 5.6"). The apps say it in the same way. */
export function modelName(id: string): string {
  const words: string[] = [];
  for (const part of (id.split('/').at(-1) ?? id).split(/[-_ ]/).filter((p) => p !== '')) {
    const before = words.at(-1);
    if (/^\d{1,2}$/.test(part) && before !== undefined && before.length <= 4 && /\d$/.test(before))
      words[words.length - 1] = `${before}.${part}`;
    else words.push(part === 'gpt' ? 'GPT' : part.replace(/^./, (c) => c.toUpperCase()));
  }
  return words.join(' ') || id;
}
