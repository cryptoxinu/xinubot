import type { Json } from '@xinu/proto';
import type { Answer } from '../fixture-web.ts';
import type { Person } from '../fake-auth/server.ts';

/** A mail as a provider holds it. The lines of people are written as they stand in a mail: `Dana Reed <dana@…>`. */
export interface Mail {
  id: string;
  thread: string;
  at: number;
  from: string;
  to: string[];
  cc: string[];
  replyTo?: string;
  subject: string;
  text?: string;
  html?: string;
  /** The bytes of the text, for one that is written in an encoding of old. */
  bytes?: { data: Uint8Array; charset: string; type?: 'text/plain' | 'text/html' };
  /** More lines above it, those of the receiving server first. */
  headers: [name: string, value: string][];
  files: MailFile[];
  folder: Folder;
  labels: string[];
  /** For a mail server: marked as deleted in the folder where it lies, until some program clears that up. */
  marked?: true;
  /** For a mail server: the name of a folder that the owner has made, in which it lies in the place of `folder`. */
  inside?: string;
}
export interface MailFile {
  name: string;
  /** The name as it stands in the lines of the part, where that is another form of it. */
  line?: string;
  type: string;
  data: Uint8Array;
  /** A picture inside of the text. */
  inline?: boolean;
  contentId?: string;
  /** Microsoft: only a link to where the file lies. */
  link?: boolean;
}
export type Folder = 'inbox' | 'archive' | 'sent' | 'drafts' | 'bin' | 'spam';

/** What one person has at one provider. */
export class MailBox {
  readonly person: Person;
  readonly mails: Mail[] = [];
  /** Further addresses from which this person sends. */
  aliases: string[] = [];
  /** HTML, where the provider keeps one for programs to read. */
  signature = '';
  /** What the provider writes before the address of this person. */
  name = '';
  /** From which this person sends, when it is another one than that of the sign-in. */
  address: string | null = null;
  /** Every change has the next number, as the history of Google does. */
  now = 1000;
  readonly came: { n: number; id: string }[] = [];
  /** The labels that this person has made, by their names. Each has its place in the list for an id. */
  readonly labels: string[] = [];
  readonly gone: { n: number; id: string }[] = [];
  /** Positions before this one are forgotten there. */
  knownFrom = 0;
  /** Mails on one page at the most, and an empty page before the first one. */
  page = 100;
  emptyFirst = false;

  constructor(person: Person) {
    this.person = person;
  }

  /** A mail that comes in, or is there already. What is left out is one from Dana in the inbox. */
  put(m: Partial<Mail> = {}): Mail {
    const n = (this.now += 1);
    const id = m.id ?? `mail-${this.person.id}-${n}`;
    const mail: Mail = {
      ...{ id, thread: id, at: Date.UTC(2026, 11, 1) + n * 60_000, from: 'Dana Reed <dana@firm.example>' },
      ...{ to: [this.person.email], cc: [], subject: 'The offer', headers: [], files: [], labels: [] },
      folder: 'inbox',
      ...m,
    };
    if (mail.text === undefined && mail.html === undefined && mail.bytes === undefined)
      mail.text = 'Words of a mail.';
    this.mails.push(mail);
    this.came.push({ n, id });
    for (const l of mail.labels) this.#knows(l);
    return mail;
  }
  /** One that this person has sent. */
  sent(m: Partial<Mail> = {}): Mail {
    return this.put({
      ...{ from: `Sam <${this.person.email}>`, to: ['Dana Reed <dana@firm.example>'], folder: 'sent' },
      ...m,
    });
  }
  #knows(label: string): void {
    if (!this.labels.includes(label)) this.labels.push(label);
  }
  /** Moved by the owner in another program, or by this one. A mail server gives it a new number there. */
  move(m: Mail, folder: Folder, inside?: string): void {
    m.folder = folder;
    delete m.inside;
    if (inside !== undefined) m.inside = inside;
    this.came.push({ n: (this.now += 1), id: m.id });
  }
  /** As a program does that cannot move a mail: it makes the same one elsewhere, and marks the first one as deleted. */
  copy(m: Mail, folder: Folder, inside?: string): Mail {
    const id = `${m.id}-copy-${this.now}`;
    // What a program would read as its id stays, whatever this box calls it.
    const headers = hasId(m) ? m.headers : [...m.headers, ['Message-ID', ownId(m)] as [string, string]];
    const made = this.put({ ...m, id, thread: id, headers, folder });
    if (inside !== undefined) made.inside = inside;
    m.marked = true;
    return made;
  }
  /** Deleted for good, by the owner in another program. */
  remove(id: string): void {
    this.mails.splice(
      this.mails.findIndex((m) => m.id === id),
      1,
    );
    this.gone.push({ n: (this.now += 1), id });
  }
  find(id: string): Mail | undefined {
    return this.mails.find((m) => m.id === id);
  }
  /** Newest first. */
  list(of: (m: Mail) => boolean): Mail[] {
    return this.mails.filter(of).toSorted((a, b) => b.at - a.at);
  }
}

export const json = (body: Json, status = 200, headers: Record<string, string> = {}): Answer => ({
  ...{ status, type: 'application/json; charset=utf-8', headers, body: JSON.stringify(body) },
});

/** The line that every mail has, for one that names none of its own. */
export const ownId = (m: Mail): string => `<${m.id}@mail.example>`;
export const hasId = (m: Mail): boolean => m.headers.some(([n]) => n.toLowerCase() === 'message-id');

/** `Dana Reed <dana@firm.example>` in its two parts, as a program of the provider reads it. */
export function personIn(line: string): { name: string; address: string } {
  const m = /^\s*(?:"(.*)"|(.*?))\s*<([^<>]*)>\s*$/.exec(line);
  return { name: m?.[1] ?? m?.[2] ?? '', address: m?.[3] ?? line.trim() };
}
/** The text of a mail as somebody who searches finds it. */
export const wordsOf = (m: Mail): string =>
  [m.subject, m.text ?? '', (m.html ?? '').replaceAll(/<[^>]*>/g, ' '), m.from, ...m.to, ...m.cc]
    .join('\n')
    .toLowerCase();
/** Whether a file of it has this in its name. */
export const isNamed = (m: Mail, part: string): boolean =>
  m.files.some((f) => f.inline !== true && f.name.toLowerCase().includes(part));
export const hasFile = (m: Mail): boolean => m.files.some((f) => f.inline !== true);
export const previewOf = (m: Mail): string =>
  (m.text ?? (m.html ?? '').replaceAll(/<style[\s\S]*?<\/style>|<[^>]*>/g, ' '))
    .replaceAll(/\s+/g, ' ')
    .trim()
    .slice(0, 200);
export type Query = URLSearchParams;
