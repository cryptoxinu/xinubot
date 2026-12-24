/** What we use of `sax` 1.8.1, which brings no types. */
declare module 'sax' {
  export interface Tag {
    name: string;
    attributes: Record<string, string>;
    isSelfClosing: boolean;
  }
  export interface Parser {
    onopentag: (tag: Tag) => void;
    onclosetag: (name: string) => void;
    ontext: (text: string) => void;
    oncdata: (text: string) => void;
    ondoctype: (text: string) => void;
    onerror: (e: Error) => void;
    write(chunk: string): Parser;
    close(): Parser;
  }
  export function parser(
    strict: boolean,
    o: { position?: boolean; strictEntities?: boolean; maxTagDepth?: number },
  ): Parser;
  const sax: { parser: typeof parser };
  export default sax;
}
