import { type Kind, isSecretField } from './kinds.ts';

/** The fields of one thing, as they were typed into a form. */
export interface Typed {
  kind: Kind;
  title: string;
  /** An origin. */
  site?: string;
  fields: readonly { name: string; value: string }[];
}

/** Shorter ones stand in other words by chance: the three digits of a card, say. */
const SHORTEST = 4;

/** The value wherever it stands: in any case, and a number also with other gaps between its digits. */
function anywhere(value: string): RegExp {
  const digits = value.replace(/[\s-]/g, '');
  const isNumber = /^\d+$/.test(digits);
  const signs = [...(isNumber ? digits : value)].map((c) => RegExp.escape(c));
  return new RegExp(signs.join(isNumber ? '[\\s-]*' : ''), 'giu');
}

/**
 * What the owner typed, without a secret of it in an open place: a password that stands in the title too, or in the field
 * for the user name. An open place is listed and bots read it. The title keeps its other words; an open field with a
 * secret in it is left out whole, as what remains of it would be no user name. `leftOut` says where it stood.
 */
export function withoutSecrets(typed: Typed): Typed & { leftOut: string[] } {
  const isSecret = (f: Typed['fields'][number]): boolean => isSecretField(typed.kind, f.name);
  const secrets = typed.fields
    .filter(isSecret)
    .map((f) => f.value.trim())
    .filter((v) => v.length >= SHORTEST)
    // The longest first, so that no piece of it stays.
    .sort((a, b) => b.length - a.length)
    .map(anywhere);
  const cut = (text: string): string => secrets.reduce((rest, s) => rest.replace(s, ' '), text);
  const rest = cut(typed.title);
  const title = rest === typed.title ? rest : tidy(rest);
  const fields = typed.fields.filter((f) => isSecret(f) || cut(f.value) === f.value);
  return {
    ...{ ...typed, title, fields },
    leftOut: [
      ...(title === typed.title ? [] : ['title']),
      ...typed.fields.filter((f) => !fields.includes(f)).map((f) => f.name),
    ],
  };
}

/** The words that remain, without the signs that joined them to what is gone. */
const tidy = (text: string): string =>
  text
    .replace(/\s+/g, ' ')
    .replace(/^[\s:;,/|=–-]+|[\s:;,/|=–-]+$/gu, '')
    .replace(/\(\s*\)|"\s*"|'\s*'/g, '')
    .trim();
