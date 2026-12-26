import { nameIn } from '../../vault/replaced.ts';
import type { ReadStatement } from '../route/read.ts';
import { tasksAt } from '../route/read.ts';
import { STAND_IN, spokenPlainly } from '../route/spoken.ts';
import type { TaskJson, TaskSource } from '../schema/types.ts';
import type { KeptItem, Said } from './said.ts';
import { meant } from './words.ts';

/** What says that an item is to be used, and not only that it is there: "my Hertz code is ..." teaches nothing. */
const USED =
  /(?<!\p{L})(?:use|enter|give them|type|put in|apply|with|sign in|log ?in|quote|show them|book|benutz\p{L}*|nimm|usa|utilise)(?!\p{L})/u;
const THERE =
  /(?<!\p{L})(?:there|then|for (?:it|this|that|these|those)|with (?:it|them)|in (?:this|that) (?:task|search))(?!\p{L})/u;
const CREDENTIAL =
  'when whenever if use used using enter sign log login code number company corporate password user name account member membership book there always please from now then with my the at for in on it that this into to';
/** The names of the places of a task, as the owner says them. */
export const placesOf = (t: Pick<TaskJson, 'sources'>): string[] =>
  t.sources.flatMap((s) => [
    ...[s.label, ...(s.label.match(/\p{Lu}[\p{L}\p{N}&]*(?: \p{Lu}[\p{L}\p{N}&]*)*/gu) ?? [])],
    ...(s.origin === undefined ? [] : [new URL(s.origin).host]),
  ]);

/**
 * The tasks that a statement gives an item of the vault to, beside what the vault did with it. One sentence has two
 * results there: the value is in the vault, and the task has a reference. Empty: it is only a thing to keep.
 */
export function takersOf(
  words: string,
  s: Pick<ReadStatement, 'home'>,
  tasks: readonly TaskJson[],
  recent: string | null,
): TaskJson[] {
  const plain = spokenPlainly(withoutStandIns(words));
  if (s.home !== 'vault' || !USED.test(plain)) return [];
  const known = tasks.map((t) => ({ name: t.name, title: t.title, places: [t.title, ...placesOf(t)] }));
  const at = new Set(tasksAt(plain, known).map((t) => t.name));
  const now = tasks.filter((t) => t.name === recent);
  if (at.size === 0) return THERE.test(plain) ? now : [];
  return now.some((t) => at.has(t.name)) ? now : tasks.filter((t) => at.has(t.name));
}
const withoutStandIns = (words: string): string => words.replace(STAND_IN, ' ');
/** Whether a sentence says more of an item than where it is used: "only for trips longer than a week". */
export const saysMore = (words: string, task: TaskJson, items: readonly KeptItem[]): boolean =>
  leftOver(words, [task], items) >= 2;
/** How many of its words speak of something else than the item, the tasks and their places. */
export function leftOver(words: string, tasks: readonly TaskJson[], items: readonly KeptItem[]): number {
  const names = tasks.flatMap((t) => [t.title, ...placesOf(t)]);
  const known = meant([CREDENTIAL, ...names, ...items.map((i) => i.title)].join(' '));
  return [...meant(withoutStandIns(words))].filter((w) => !known.has(w)).length;
}

/** Whether a sentence only gives a value: "the password is ...", with the stand-in where the value stood. */
export const saysNothingElse = (words: string, items: readonly KeptItem[]): boolean => {
  const known = meant([CREDENTIAL, 'new changed change now', ...items.map((i) => i.title)].join(' '));
  const left = [...meant(withoutStandIns(words))].filter((w) => !known.has(w));
  return left.length === 0 && !USED.test(spokenPlainly(withoutStandIns(words)));
};

/** The sentence in which an item stands. */
function sentenceOf(said: readonly Said[], messageId: string, item: KeptItem): string {
  const words = said.find((s) => s.messageId === messageId)?.words ?? '';
  const start = Math.max(words.lastIndexOf('. ', item.start), words.lastIndexOf('\n', item.start)) + 1;
  const ends = [words.indexOf('. ', item.end), words.indexOf('\n', item.end)].filter((n) => n >= 0);
  return words.slice(start, Math.min(words.length, ...ends));
}
/** What an item is called that has no name of its own. */
const NO_NAME = new Set(
  `login log sign in password passcode passphrase pin code codes key card number account user username name id company
  corporate corp member membership loyalty customer reward rewards bonus discount employee identity bank licence license
  recovery note address the my our your i ok passwort kennwort benutzername benutzer zugang zugangsdaten nummer konto
  schlüssel contraseña clave usuario mot de passe`.split(/\s+/),
);
const letters = (s: string): string => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
/**
 * Whether an item is said to be of something that is none of these places: by its name, or by a name in its sentence. "The
 * password is ..." names nothing.
 */
export function isOfAnother(
  said: readonly Said[],
  messageId: string,
  item: KeptItem,
  sources: readonly TaskSource[],
): boolean {
  const own = placesOf({ sources: [...sources] }).map(letters);
  const isOurs = (name: string): boolean => {
    const is = letters(name);
    return is === '' || own.some((p) => p.length > 2 && (p.includes(is) || is.includes(p)));
  };
  const title = nameIn(item.title.replace(/ ending \S+$/u, ''));
  const isNamed = title
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .some((w) => w !== '' && !NO_NAME.has(w));
  if (isNamed) return !isOurs(title);
  // Every sentence begins with a capital, so its first word tells nothing.
  const rest = withoutStandIns(sentenceOf(said, messageId, item)).replace(/^\s*[\p{L}\p{N}'’]+/u, '');
  const names =
    rest.match(/(?<![\p{L}\p{N}])(?:\p{Lu}[\p{L}\p{N}&]*|[\p{L}\p{N}.-]+\.\p{L}{2,})(?!\p{L})/gu) ?? [];
  // Beside the name of a thing its title holds who signs in.
  const isUser = (n: string): boolean => letters(item.title).includes(letters(n));
  return names.some((n) => !NO_NAME.has(n.toLowerCase()) && !isUser(n) && !isOurs(n));
}

/**
 * An item of the vault goes to the place that it is said of: by its name, or beside it in the same sentence. The only
 * place of a task gets it without either, unless it is of something else.
 */
export function giveItem(
  said: readonly Said[],
  messageId: string,
  item: KeptItem,
  sources: TaskSource[],
  isOther = false,
): boolean {
  const give = (s: TaskSource): void => {
    s.items = [...new Set([...(s.items ?? []), item.item])];
  };
  const title = item.title.toLowerCase();
  const named = sources.filter((s) => {
    const words = s.label
      .toLowerCase()
      .split(/[^\p{L}\p{N}.]+/u)
      .filter((w) => w.length > 3);
    return words.some((w) => title.includes(w));
  });
  if (named.length > 0) {
    named.forEach(give);
    return true;
  }
  const sentence = sentenceOf(said, messageId, item).toLowerCase();
  const beside = sources.filter((s) => sentence.includes(s.label.toLowerCase()));
  const only = beside.length > 0 ? beside : sources.length === 1 && !isOther ? sources : [];
  only.forEach(give);
  return only.length > 0;
}
