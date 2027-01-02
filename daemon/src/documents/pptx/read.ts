import type { Package } from '../package.ts';
import { Lost } from '../lost.ts';
import { ABOVE, LEFT, joinedNote } from '../spans.ts';
import { plural } from '../telling.ts';
import type { Doc, Remark, Unit } from '../text.ts';
import { Gathered } from '../xml.ts';

interface Slide {
  title: string;
  text: string;
  isHidden: boolean;
  /** Places in tables that belong to a joined cell. */
  joined: number;
  lost: Lost;
}

const isOn = (v: string | undefined): boolean => v === '1' || v === 'true';

/** The texts of one slide or of its notes, box by box in the order of the file. */
async function readSlide(p: Package, part: string, isNotes: boolean): Promise<Slide> {
  const slide: Slide = { title: '', text: '', isHidden: false, joined: 0, lost: new Lost() };
  const lines: string[] = [];
  const text = new Gathered();
  let [kind, box, line, inText, fallback]: [string, string[], string, boolean, number] = [
    '',
    [],
    '',
    false,
    0,
  ];
  let [row, cell, goesOn]: [string[] | null, string[], string] = [null, [], ''];
  await p.xml(part, {
    open: (tag, a) => {
      if (tag === 'Fallback') fallback++;
      if (fallback > 0) return;
      if (tag === 'sld') slide.isHidden = a['show'] === '0' || a['show'] === 'false';
      else if (tag === 'sp') [kind, box] = ['', []];
      else if (tag === 'ph') kind = a['type'] ?? 'body';
      else if (tag === 'tr') row = [];
      else if (tag === 'tc') [cell, goesOn] = [[], isOn(a['vMerge']) ? ABOVE : isOn(a['hMerge']) ? LEFT : ''];
      else if (tag === 'blip') slide.lost.add('picture');
      else if (tag === 'chart' || tag === 'relIds') slide.lost.add('chart');
      else if (tag === 'oMath') slide.lost.add('equation');
      else if (tag === 't') inText = true;
      else if (tag === 'br') line += ' ';
    },
    text: (t) => {
      if (inText && fallback === 0) text.add(t);
    },
    close: (tag) => {
      if (tag === 'Fallback') fallback--;
      if (fallback > 0) return;
      if (tag === 't') {
        line += text.take();
        inText = false;
      } else if (tag === 'p') {
        const said = line.trim();
        line = '';
        if (said !== '') (row === null ? box : cell).push(said);
      } else if (tag === 'tc') {
        // The file has a cell of its own for each place that a joined one takes.
        if (goesOn !== '') slide.joined++;
        row?.push(goesOn === '' ? cell.join(' ') : goesOn);
      } else if (tag === 'tr') {
        if (row !== null) lines.push(`| ${row.join(' | ')} |`);
        row = null;
      } else if (tag === 'sp') {
        if (kind === 'title' || kind === 'ctrTitle') slide.title ||= box.join(' ');
        // The number, date and foot of a page of notes say nothing of the slide.
        else if (!isNotes || kind === 'body') lines.push(...box);
        box = [];
      }
    },
  });
  // Texts outside a box, as in a drawing made of parts.
  lines.push(...box);
  return { ...slide, text: lines.join('\n') };
}

async function readRemarks(
  p: Package,
  part: string,
  at: string,
  authors: ReadonlyMap<string, string>,
): Promise<Remark[]> {
  const all: Remark[] = [];
  const text = new Gathered();
  let [now, inText]: [Remark | null, boolean] = [null, false];
  await p.xml(part, {
    open: (tag, a) => {
      if (tag === 'cm') all.push((now = { at, by: authors.get(a['authorId'] ?? '') ?? '', text: '' }));
      else if (tag === 'text' || tag === 't') inText = true;
    },
    text: (t) => {
      if (inText) text.add(t);
    },
    close: (tag) => {
      if (tag !== 'text' && tag !== 't') return;
      inText = false;
      if (now !== null) now.text += text.take();
    },
  });
  return all;
}

export async function openSlides(p: Package, main: string): Promise<Doc> {
  const order: string[] = [];
  await p.xml(main, {
    open: (tag, a) => {
      if (tag === 'sldId') order.push(a[':id'] ?? a['id'] ?? '');
    },
  });
  const relations = p.relations(main);
  const authors = new Map<string, string>();
  for (const type of ['commentAuthors', 'authors']) {
    const part = p.related(main, type);
    if (part !== null && p.has(part))
      await p.xml(part, {
        open: (tag, a) => {
          if (tag === 'cmAuthor' || tag === 'author') authors.set(a['id'] ?? '', a['name'] ?? '');
        },
      });
  }
  const [units, titles, comments]: [Unit[], Unit[], Remark[]] = [[], [], []];
  let [hidden, joined, missing] = [0, 0, 0];
  const lost = new Lost();
  for (const id of order) {
    const part = relations.find((r) => r.id === id)?.part;
    if (part == null || !p.has(part)) {
      missing++;
      continue;
    }
    const at = `slide ${units.length + 1}`;
    const slide = await readSlide(p, part, false);
    const notes = p.related(part, 'notesSlide');
    const said = notes === null || !p.has(notes) ? '' : (await readSlide(p, notes, true)).text;
    for (const r of p.relations(part))
      if (r.type === 'comments' && r.part !== null && p.has(r.part))
        comments.push(...(await readRemarks(p, r.part, at, authors)));
    if (slide.isHidden) hidden++;
    joined += slide.joined;
    lost.addAll(slide.lost);
    units.push({
      at,
      text: [
        `${slide.title === '' ? '(no title)' : slide.title}${slide.isHidden ? ' (hidden slide)' : ''}`,
        ...(slide.text === '' ? [] : [slide.text]),
        ...(said === '' ? [] : [`Notes: ${said}`]),
      ].join('\n'),
    });
    titles.push({ at, level: 1, text: slide.title === '' ? '(no title)' : slide.title });
  }
  return {
    ...{ kind: 'pptx', count: units.length, numbered: 'slide' },
    unit: (i) => Promise.resolve(units[i] ?? { at: '', text: '' }),
    outline: () => Promise.resolve(titles),
    comments,
    doubts: [
      ...lost.lines,
      ...(missing > 0 ? [`${plural(missing, 'slide is', 'slides are')} missing in the file.`] : []),
    ],
    notes: [
      ...(joined > 0 ? [joinedNote(joined)] : []),
      ...(hidden > 0 ? [`${plural(hidden, 'slide is', 'slides are')} hidden in the show.`] : []),
    ],
  };
}
