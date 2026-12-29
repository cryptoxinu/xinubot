import { readFile } from 'node:fs/promises';
import type { JsonObject, Labels } from '@xinu/proto';
import type { DocFile } from '../documents/files.ts';
import type { DocumentWork } from '../documents/module.ts';
import type { Source } from '../documents/parser-process.ts';
import { XinuError } from '../errors.ts';
import type { Checked } from './build.ts';
import { textsOf } from './build.ts';
import type { Finding } from './checks.ts';
import { type Fields, notRead } from './sources.ts';

/** A place of a file that is filled in, by the name that a field has for it. */
export interface Place {
  /** As the file names it. */
  name: string;
  /** What is printed beside it. */
  beside: string;
  /** It is ticked, or it is not. */
  isBox?: true;
}
/** The file of the owner that a document is filled into (rules 27 and 29). All in it but its places stays as it is. */
export interface FormFile {
  /** How the file is called. */
  name: string;
  format: 'docx' | 'pdf';
  places: Record<string, Place>;
}
export interface PinnedForm {
  sha256: string;
  body: FormFile;
}

const MOST_PLACES = 100;
const LONGEST = 40;
/** `Client name` as `client_name`. A name in other letters gets a number, and the words beside it say what it is. */
function fieldOf(name: string, i: number): string {
  const plain = name
    .normalize('NFKD')
    .toLowerCase()
    .replaceAll(/[\u0300-\u036f]/g, '')
    .replaceAll(/[^a-z0-9]+/g, '_')
    .replaceAll(/^[^a-z]+|_+$/g, '')
    .slice(0, LONGEST);
  return plain === '' ? `place_${i + 1}` : plain;
}

/** Reads what there is to fill in, and refuses a file that would load something from outside (rule 28). */
export async function formOf(
  documents: DocumentWork,
  file: DocFile,
  signal: AbortSignal,
): Promise<{ form: PinnedForm; bytes: Buffer; labels: Labels; toSign: number }> {
  let bytes = Buffer.alloc(0);
  const input: Source = {
    name: file.name,
    copy: async (to) => {
      const copy = await file.copy(to);
      bytes = await readFile(to);
      return copy;
    },
  };
  const { answer, tags } = await documents.work({ input }, { work: { is: 'places' }, signal }).catch(notRead);
  const given = answer as unknown as {
    format: FormFile['format'];
    places: { name: string; beside: string; isBox?: boolean }[];
    loads: string[];
    toSign: number;
  };
  const wrong = (why: string): never => {
    throw new XinuError('invalid_argument', why, { field: 'file' });
  };
  if (given.loads.length > 0)
    wrong(
      `this file loads parts from outside as soon as it is opened, so it is not used: ${given.loads.join('; ')}. The owner can save a copy in Word without them`,
    );
  if (given.places.length === 0)
    wrong(
      given.format === 'pdf'
        ? 'this PDF has no fields to fill in'
        : 'this Word file has no marks. Each place to fill in needs one, such as {{client}}. Ask the owner to put them in',
    );
  if (given.places.length > MOST_PLACES) wrong(`it has more than ${MOST_PLACES} places to fill in`);
  const places: Record<string, Place> = {};
  for (const [i, { name, beside, isBox }] of given.places.entries()) {
    let field = fieldOf(name, i);
    if (field in places) field = `${field.slice(0, LONGEST - 4)}_${i + 1}`;
    places[field] = { name, beside, ...(isBox === true ? { isBox } : {}) };
  }
  const sha256 = tags.input ?? '';
  const { labels } = await file.knownOf(sha256);
  return {
    ...{ form: { sha256, body: { name: file.name, format: given.format, places } }, bytes, labels },
    toSign: given.toSign,
  };
}

const [YES, NO] = [/^(?:yes|true|on|x|ja|oui|s[iì]|sí)$/i, /^(?:no|false|off|nein|non)$/i];
function ticked(field: string, value: string): boolean {
  if (YES.test(value)) return true;
  if (NO.test(value)) return false;
  throw new XinuError('invalid_argument', `${field} is a box to tick, so its value is yes or no`, { field });
}

/**
 * The file of the owner with these values in its places (rules 27 and 29). One process writes it and another one checks it:
 * every other part by its bytes, and each value where it was asked for. Nothing writes into a place for a signature.
 */
export async function filled(
  documents: DocumentWork,
  { body }: PinnedForm,
  bytes: Buffer,
  fields: Fields,
  signal: AbortSignal,
): Promise<Checked> {
  const { name, format, places } = body;
  const all = Object.entries(places);
  const open = all.filter(([field]) => !(field in fields));
  const given = all.flatMap(([field, place]) => {
    const value = fields[field]?.value;
    return value === undefined ? [] : [{ field, place, value }];
  });
  const values = (): Record<string, string> =>
    Object.fromEntries(given.map(({ place, value }) => [place.name, value]));
  const change =
    format === 'docx'
      ? ({ op: 'text', change: { fill: values() }, isUntracked: true } as const)
      : ({
          op: 'fill',
          fields: Object.fromEntries(
            given.map(({ field, place, value }) => [
              place.name,
              place.isBox === true ? ticked(field, value) : value,
            ]),
          ),
        } as const);
  const made = given.length === 0 ? null : await documents.editor.patch({ name, bytes }, change, signal);
  const next = made?.bytes ?? bytes;
  const pages = await textsOf(documents, next, signal, `document.${format}`);
  const leadsOut = (made?.told['leadsOut'] as string[] | undefined) ?? [];
  const findings: Finding[] = [
    // A field of a form may stay empty. A mark that is left is no text of anybody.
    ...(format === 'docx' || given.length === 0 ? open : []).map(([field]): Finding => ({
      ...{ check: 'placeholder_left', block: field, detail: `the field ${field} has no value yet` },
    })),
    // The ways out of a form are its own, and the owner has it already. A Word file with one was refused before.
    ...(format === 'docx' ? leadsOut : []).map((what): Finding => ({
      ...{ check: 'outside_reference', detail: what.slice(0, 120) },
    })),
  ];
  return { bytes: next, pages, findings, told: toldOf(made?.told, format === 'pdf' ? open : []) };
}
/** What the model has to know of it: notes of the maker, and the fields of a form that are still empty. */
function toldOf(told: JsonObject | undefined, open: readonly [string, Place][]): JsonObject {
  const notes = told?.['notes'];
  return {
    ...(notes === undefined ? {} : { notes }),
    ...(open.length === 0 ? {} : { empty: open.map(([field]) => field) }),
  };
}
