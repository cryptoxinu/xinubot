/** Same last nonempty component as ShownFile in FileModule.swift. The argument is the JSON name. */
export function shownFileName(json: unknown): string {
  const name: unknown = typeof json === 'string' ? JSON.parse(json) : null;
  if (typeof name !== 'string') return 'File';
  const last = name
    .replaceAll('\0', '/')
    .split(/[/\\:]+/)
    .filter(Boolean)
    .at(-1);
  return last === undefined || last.startsWith('.') ? 'File' : last.normalize('NFC');
}
