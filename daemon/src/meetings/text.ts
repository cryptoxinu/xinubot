import type { MeetingLine, MeetingNotes, MeetingSound } from '@xinu/proto';

/** `1:02:05`, as the app shows it beside each line. */
export function clockOf(ms: number): string {
  const s = Math.floor(ms / 1000);
  const two = (n: number): string => String(n).padStart(2, '0');
  const [h, m] = [Math.floor(s / 3600), Math.floor(s / 60) % 60];
  return h === 0 ? `${m}:${two(s % 60)}` : `${h}:${two(m)}:${two(s % 60)}`;
}

/** Two sources are told apart only where there are two. */
export const lineText = (
  l: MeetingLine,
  sound: MeetingSound,
  who: Record<MeetingLine['who'], string>,
): string => `${clockOf(l.at)}${sound === 'both' ? ` (${who[l.who]})` : ''} ${l.text}`;

/** A meeting as a page of its own, for the owner to take along: the notes with the time of each point, then all that was said. */
export function pageOf(o: {
  title: string;
  began: string;
  sound: MeetingSound;
  notes?: MeetingNotes;
  lines: readonly MeetingLine[];
}): string {
  const at = new Map(o.lines.map((l) => [l.n, l.at]));
  const places = (lines: readonly number[]): string => {
    const times = lines.flatMap((n) => at.get(n) ?? []).map(clockOf);
    return times.length === 0 ? '' : ` (${times.join(', ')})`;
  };
  const part = (title: string, rows: readonly string[]): string[] =>
    rows.length === 0 ? [] : [`## ${title}`, rows.map((r) => `- ${r}`).join('\n')];
  const { notes } = o;
  const said = o.lines.map((l) => lineText(l, o.sound, { room: 'in the room', mac: 'on the Mac' }));
  return [
    `# ${o.title === '' ? 'Meeting' : o.title}`,
    o.began,
    ...(notes === undefined
      ? []
      : [
          notes.summary,
          ...part(
            'Decisions',
            notes.decisions.map((d) => d.text + places(d.lines)),
          ),
          ...part(
            'Tasks',
            notes.tasks.map(
              (k) => [k.who, k.text, k.due].filter((x) => x !== undefined).join(' · ') + places(k.lines),
            ),
          ),
          ...part(
            'Open questions',
            notes.questions.map((q) => q.text + places(q.lines)),
          ),
        ]),
    ...(said.length === 0 ? [] : ['## What was said', said.join('\n\n')]),
  ].join('\n\n');
}
