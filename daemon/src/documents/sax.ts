// @ts-expect-error The package brings no types. What we use of it is said below.
import untyped from 'sax';

interface Tag {
  name: string;
  attributes: Record<string, string>;
  isSelfClosing: boolean;
}
interface Parser {
  onopentag: (tag: Tag) => void;
  onclosetag: (name: string) => void;
  ontext: (text: string) => void;
  oncdata: (text: string) => void;
  ondoctype: (text: string) => void;
  onerror: (e: Error) => void;
  write(chunk: string): Parser;
  close(): Parser;
}

/** `sax` 1.8.1. */
export const sax = untyped as {
  parser(strict: boolean, o: { position?: boolean; strictEntities?: boolean; maxTagDepth?: number }): Parser;
};
