import { type Document, type ErrorCode, LineCounter, type Node, parseDocument, visit } from 'yaml';

/** What the owner can put right, for the mistakes that a person makes in an editor. */
const MISTAKES: Partial<Record<ErrorCode, string>> = {
  BAD_INDENT: 'the spaces at its beginning do not fit the lines around it',
  DUPLICATE_KEY: 'a name is there twice',
  MISSING_CHAR: 'a sign is missing, such as a quote, a bracket or a colon',
  TAB_AS_INDENT: 'a tab stands where only spaces may',
  TAG_RESOLVE_FAILED: 'a tag is not allowed here',
};

/** Why a file is no plain data, with its line. It repeats nothing that the file says. */
export class NotPlain extends Error {
  readonly line: number;
  readonly why: string;
  constructor(line: number, why: string) {
    super(`line ${line}: ${why}`);
    this.line = line;
    this.why = why;
  }
}

/** YAML 1.2 with plain data only: no references, no merging, no tags and no key twice. */
export function plainDocument(text: string): { doc: Document; lineOf: (node: unknown) => number } {
  const lineCounter = new LineCounter();
  const lineAt = (offset: number | undefined): number => lineCounter.linePos(offset ?? 0).line || 1;
  const lineOf = (node: unknown): number => lineAt((node as Node | null)?.range?.[0]);
  const doc = parseDocument(text, { schema: 'core', uniqueKeys: true, version: '1.2', lineCounter });
  const [first] = [...doc.errors, ...doc.warnings].sort((a, b) => a.pos[0] - b.pos[0]);
  if (first !== undefined)
    throw new NotPlain(lineAt(first.pos[0]), MISTAKES[first.code] ?? 'this is no plain YAML');
  visit(doc, {
    Alias: (_, node) => {
      throw new NotPlain(lineOf(node), 'a word that begins with "*" needs quotes');
    },
  });
  return { doc, lineOf };
}
