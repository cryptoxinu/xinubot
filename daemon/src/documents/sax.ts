// @ts-expect-error The package brings no types. What we use of it is said below.
import untyped from 'sax';

interface Tag {
  name: string;
  attributes: Record<string, string>;
  isSelfClosing: boolean;
}
interface Parser {
  /** Where it stands; `STATE.TEXT` between two tags. */
  readonly state: number;
  /** The open elements, the outermost first. */
  readonly tags: readonly Tag[];
  onopentag: (tag: Tag) => void;
  onclosetag: (name: string) => void;
  ontext: (text: string) => void;
  oncdata: (text: string) => void;
  ondoctype: (text: string) => void;
  onerror: (e: Error) => void;
  /** The last fault. Whoever takes it away in `onerror` goes on behind it. */
  error: Error | null;
  write(chunk: string): Parser;
  close(): Parser;
}

/** `sax` 1.8.1. */
export const sax = untyped as {
  readonly STATE: { readonly TEXT: number };
  parser(strict: boolean, o: { position?: boolean; strictEntities?: boolean; maxTagDepth?: number }): Parser;
};
