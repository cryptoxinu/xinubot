import { randomUUID } from 'node:crypto';
import type { MessageBlock } from '@xinu/proto';
import { withDeadline } from '../clock.ts';
import { XinuError } from '../errors.ts';
import type { Host } from '../host.ts';
import { judge } from '../pictures/secrets.ts';
import { textOf } from '../tools/files/read.ts';
import type { Typed } from './left-out.ts';
import { withoutSecrets } from './left-out.ts';
import { sortScan } from './scan.ts';
import { type SealedFile, sealFile } from './sealed-file.ts';
import { fileNameInShort } from './short.ts';

/*
 * What the owner attaches is looked at before its message is stored (L84a, rules 3 to 6). A file with a secret in it goes
 * into the vault as a whole, sealed, and its message has the chip of the item. Nothing here is written down.
 */

export type Attached = Extract<MessageBlock, { type: 'attachment' }>;
/** A file with a secret in it: what it is, and its bytes as they are kept. */
export interface FileThing {
  typed: Typed;
  file: SealedFile;
}

/** After that the file goes on as it is. A picture is then read late, as every other one (L48). */
const LOOK_MS = 5_000;
/** One thing on one paper. A longer text is a document, whatever stands somewhere in it. */
const ONE_PAPER = 1_500;
const LONGEST_NAME = 200;
const PICTURE = /^image\//;
const NAMED_PICTURE = /\.(?:png|jpe?g|heic|heif|webp|gif|tiff?|bmp)$/i;
const DOCUMENT = /\.(?:pdf|docx|pptx|xlsx|xlsm|csv|tsv)$/i;

/** What a file is called in the vault: a name can hold a value itself. */
export const nameOfFile = (name: string): string => fileNameInShort(name, LONGEST_NAME);

/** What a paper or a document is to the vault, by the text on it. Null: there is no secret in it. */
export function thingOn(text: string, name: string, redactor: Parameters<typeof judge>[1]): Typed | null {
  if (text.trim() === '') return null;
  const { hides } = judge(text, redactor);
  const lasts = hides.some((kind) => kind !== 'one_time_code');
  const paper = text.length <= ONE_PAPER ? sortScan(text) : null;
  if (paper !== null && paper.kind !== 'note' && (paper.isChecked || lasts)) {
    const { kind, title, fields } = withoutSecrets(paper);
    return { kind, title, fields };
  }
  return lasts ? { kind: 'note', title: nameOfFile(name), fields: [] } : null;
}

export class AttachmentLook {
  readonly #h: () => Host;

  constructor(h: () => Host) {
    this.#h = h;
  }

  /** Null: nobody found a secret in it in time, so it goes on as an ordinary file. */
  async look(b: Attached): Promise<FileThing | null> {
    const h = this.#h();
    const cut = new AbortController();
    try {
      const text = await withDeadline(h.clock, LOOK_MS, this.#text(b, cut.signal), () => {
        cut.abort();
        return new XinuError('timeout', 'the file was not read in time');
      });
      const typed = thingOn(text, b.name, h.port('redactor'));
      if (typed === null) return null;
      const data = await this.#bytes(b.blob);
      return { typed, file: sealFile(data, { name: nameOfFile(b.name), type: b.mediaType }) };
    } catch (e) {
      // A file that nobody can read here is no reason to lose the message with it.
      h.log.error('vault.attachment', e);
      return null;
    }
  }

  async #text({ blob, name, mediaType }: Attached, signal: AbortSignal): Promise<string> {
    const h = this.#h();
    if (PICTURE.test(mediaType) || NAMED_PICTURE.test(name))
      return (await h.port('helper').call('media.text', { blob })).text;
    const data = await this.#bytes(blob);
    if (!DOCUMENT.test(name) && data.subarray(0, 5).toString('latin1') !== '%PDF-') return textOf(data) ?? '';
    const words = await h.port('documentWork').words({ name, bytes: data }, signal);
    // A paper that was scanned into a PDF has no text of its own.
    return words.trim() !== '' || !data.subarray(0, 1024).includes('%PDF-')
      ? words
      : (await h.port('helper').call('media.text', { blob, page: 1 })).text;
  }
  async #bytes(blob: string): Promise<Buffer> {
    return Buffer.concat(await Array.fromAsync(this.#h().port('blobs').open(blob)));
  }
}

/** Nothing that was sealed for a try before it answers this one, as its file has another key. */
export const newOp = (): string => `file-${randomUUID()}`;
