import type { NotRead, TextMessage } from '@xinu/proto';
import type { Reader } from '../../engine/rows.ts';
import { outsideName } from '../../policy/outside-name.ts';
import { peopleOf } from '../../voices/relations.ts';
import type { MaskSecrets } from '../shared/mask.ts';
import { normal } from './members.ts';

/** The people of a space by their numbers and addresses. One that two of them have is nobody's here. */
export function namesIn(r: Reader, space: string): ReadonlyMap<string, string> {
  const names = new Map<string, string>();
  const shared = new Set<string>();
  for (const p of peopleOf(r, space))
    for (const handle of new Set(p.handles.map(normal))) {
      if (names.has(handle)) shared.add(handle);
      names.set(handle, p.name);
    }
  for (const handle of shared) names.delete(handle);
  return names;
}

const KINDS: Record<NotRead['kind'], string> = {
  ...{ voice_note: 'voice note', image: 'photo', video: 'video', file: 'file' },
};
/** What a text says, without secrets, and what came with it in its place: named, and never opened (R-122). */
export function wordsOf(m: Pick<TextMessage, 'text' | 'notRead'>, mask: MaskSecrets): string {
  const files = m.notRead.map(({ kind, name }) => {
    const called = name === undefined || kind === 'voice_note' ? '' : ` "${outsideName(name)}"`;
    return `[${KINDS[kind]}${called}, not read]`;
  });
  return [
    ...(m.text === '' ? [] : [mask(m.text).text]),
    ...(files.length === 0 ? [] : [mask(files.join(' ')).text]),
  ].join('\n');
}
