const LOOK = 2048;

/** The text of these bytes, in the encoding that a browser would choose: the mark, the header, the page, and UTF-8. */
export function decoded(bytes: Uint8Array, charset?: string): string {
  const start = Buffer.from(bytes.subarray(0, LOOK)).toString('latin1');
  const mark = start.startsWith('\xef\xbb\xbf')
    ? 'utf-8'
    : start.startsWith('\xfe\xff')
      ? 'utf-16be'
      : start.startsWith('\xff\xfe')
        ? 'utf-16le'
        : undefined;
  const said =
    /<meta[^>]+charset\s*=\s*["']?([\w:.-]{2,40})/i.exec(start)?.[1] ??
    /^<\?xml[^>]+encoding\s*=\s*["']([\w:.-]{2,40})/i.exec(start)?.[1];
  // What says of itself in plain letters that it is UTF-16 is not.
  const page = said !== undefined && /^utf-?16/i.test(said) ? 'utf-8' : said;
  for (const label of [mark, charset, page]) {
    if (label === undefined) continue;
    try {
      return new TextDecoder(label).decode(bytes);
    } catch {
      // No encoding that a browser knows, as UTF-7: it is read as if nothing had been said.
    }
  }
  return new TextDecoder().decode(bytes);
}
