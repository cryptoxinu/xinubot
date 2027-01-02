import { foldedName } from './home-paths.ts';

/** Letters that are drawn as one of ours, or as one with a stroke, a hook or a tail. After folding, so small ones alone. */
const LIKE: Readonly<Record<string, string>> = {
  ...{ a: 'аαɑᴀɐ', b: 'вьβʙƀɓƃ', c: 'сϲᴄƈȼ', d: 'ԁᴅđðɖɗƌ', e: 'еεᴇɇɛǝə', f: 'ꜰƒ', g: 'ɡɢǥɠ' },
  ...{ h: 'нһʜħɦⱨ', j: 'јϳᴊɉȷ', k: 'кκᴋƙⱪĸ', m: 'мᴍɱ', n: 'ηոɴɲƞŋɳ', o: 'оοᴏøɵ0', p: 'рρᴘƥᵽ' },
  ...{ l: 'іӏιıɪɨɩʟłƚɫɬɭⱡ1i|', q: 'ԛꞯʠɋ', r: 'ʀɍɽɾ', s: 'ѕꜱʂȿ', t: 'тτᴛŧƭʈⱦ', u: 'υμᴜʉ', v: 'νѵᴠʋ' },
  ...{ w: 'ԝωᴡⱳ', x: 'хχ', y: 'уγʏɏƴ', z: 'ᴢƶȥɀʐⱬ', '3': 'з', ae: 'æᴁ', oe: 'œɶ' },
};
const DRAWN_AS: ReadonlyMap<string, string> = new Map(
  Object.entries(LIKE).flatMap(([ours, others]) => [...others].map((c) => [c, ours] as const)),
);

/** What is left of a name when all goes that the eye may miss. Two names with the same rest pass for each other. */
export function likeness(name: string): string {
  const drawn = [
    ...foldedName(name)
      .normalize('NFD')
      .replaceAll(/[\p{M}\p{Default_Ignorable_Code_Point}]/gu, ''),
  ]
    .map((c) => DRAWN_AS.get(c) ?? c)
    .join('');
  const rest = drawn
    .replaceAll(/[^\p{L}\p{N}]/gu, '')
    .replaceAll('rn', 'm')
    .replaceAll('vv', 'w');
  // A name of signs alone is compared as it is.
  return rest === '' ? foldedName(name) : rest;
}
