import type { DocumentWork } from '../documents/module.ts';
import type { NewSlide } from '../documents/make/spec.ts';
import { XinuError } from '../errors.ts';
import { type Checked, textsOf } from './build.ts';
import { type Finding, type Wanted, figures, placeholders } from './checks.ts';
import { dense, lineIn, partsOf } from './print.ts';
import type { Printed } from './template.ts';
import type { Block } from './tree.ts';

/** What a deck is made of: a heading begins a slide, and what follows stands on it. A text is what is said to it. */
const wrong = (id: string, why: string): never => {
  throw new XinuError('invalid_argument', `the block ${id} ${why}`, { field: 'tree' });
};
/** The slides of a tree, each with the number of its own blocks. */
function slidesOf({ printed, values }: Wanted): { slides: NewSlide[]; at: number[] } {
  const slides: NewSlide[] = [];
  const at: number[] = [];
  for (const { block } of printed) {
    if (block.t === 'heading') slides.push({ title: lineIn(block.text, values) });
    const slide =
      slides.at(-1) ?? wrong(block.id, 'stands before the first heading, and a heading begins a slide');
    at.push(slides.length);
    switch (block.t) {
      case 'heading':
        break;
      case 'list':
        slide.bullets = [...(slide.bullets ?? []), ...block.items.map((item) => lineIn(item, values))];
        break;
      case 'para':
        slide.notes = [...(slide.notes === undefined ? [] : [slide.notes]), lineIn(block.text, values)].join(
          '\n',
        );
        break;
      case 'table':
        if (slide.table !== undefined)
          wrong(block.id, 'is a second table on one slide. Begin another slide for it');
        slide.table = [block.head, ...block.rows].map((row) => row.map((cell) => lineIn(cell, values)));
        break;
      case 'page_break':
      case 'picture':
      case 'sign_here':
        wrong(block.id, 'is nothing for a deck. It takes headings, lists, tables, and texts as notes');
    }
  }
  return { slides, at };
}
/** Whether a tree is one of a deck, before anything is made of it. */
export const requireSlides = (tree: readonly Block[]): void => {
  const printed = tree.map((b): Printed =>
    b.t === 'fixed' ? wrong(b.id, 'has no template') : { block: b, isFixed: false },
  );
  slidesOf({ kind: 'deck', printed, values: {}, said: '' });
};

/** A deck with titles, bullets and notes, and no design (rule 29). Each text is looked for on its own slide. */
export async function deck(
  documents: DocumentWork,
  wanted: Wanted,
  o: { isUntrusted: boolean; signal: AbortSignal },
): Promise<Checked> {
  const { slides, at } = slidesOf(wanted);
  const { bytes } = await documents.editor.build({ kind: 'pptx', slides }, o);
  const pages = await textsOf(documents, bytes, o.signal, 'document.pptx');
  const own = pages.map(dense);
  const standing = partsOf(wanted.printed, wanted.values).flatMap((part, i): Finding[] => {
    const page = at[i] ?? 1;
    const text = own[page - 1] ?? '';
    // The sign of a list is drawn by the app.
    const lost = part.texts
      .map((t) => (part.t === 'list' ? t.replace(/^(?:•|\d+\.)/, '') : t))
      .find((t) => !text.includes(t));
    if (lost === undefined) return [];
    const check = part.values.length > 0 ? 'field_place' : 'text_cut';
    return [{ check, page, block: part.id, detail: 'this text is not whole on its slide' }];
  });
  const count =
    pages.length === slides.length
      ? []
      : [{ check: 'text_cut' as const, detail: 'it has another number of slides' }];
  return {
    bytes,
    pages,
    findings: [...placeholders(wanted), ...standing, ...count, ...figures(wanted)],
    told: {},
  };
}
