import { parse } from 'acorn';
import type { FreeBundle, Json, SketchItem, View } from '@xinu/proto';
import { canonicalJson, sha256Hex } from '@xinu/proto/signing';
import { validateFreeBundle, validateSketchItem } from '@xinu/proto/validators';
import { isObject } from './form.ts';

interface Refusal {
  line: number;
  says: string;
}
const no = (says: string, line = 1): Refusal => ({ says, line });
const mark = /(?:#|0x)?(?:5b3df5|a99bff)|(?:rgb|hsl|hwb|lab|lch|oklab|oklch|color)a?\s*\(/i;
const outside =
  /(?:\b[a-z][a-z0-9+.-]*:\/\/|\b(?:data|blob|file|javascript|mailto|tel|sms|xinufree):|\b(?:[a-z0-9-]+\.)+(?:com|net|org|app|example|test|invalid|dev|io)\b|\b(?:\d{1,3}\.){3}\d{1,3}\b)/i;
const denied = /\b(?:import|importScripts|eval|Function|Worker|SharedWorker|FontFace|RTCPeerConnection)\b/;
const attributes = /\b(?:prefetch|speculationrules|icon|serviceWorker|href)\b|url\s*\(/i;

/** Parse only. A script is never run by the host. Runtime isolation is independent of this diagnostic. */
function checked(text: string): Refusal | undefined {
  let fault: Refusal | undefined;
  let previous = '';
  function words(value: string, line: number, literal: boolean): void {
    if (fault) return;
    if (denied.test(value) || ((literal || previous === '.' || previous === '?.') && attributes.test(value)))
      fault = no('This name is unavailable inside a free page.', line);
    else if (literal && (outside.test(value) || /\b[a-z][a-z0-9+.-]*:[^\s]/i.test(value)))
      fault = no('Declare an address as a link outside the script.', line);
    else if (literal && /<\s*\/?[a-z]/i.test(value)) fault = no('Draw on the canvas without markup.', line);
    else if (mark.test(value))
      fault = no('Use the supplied palette or hex colours outside the signing palette.', line);
  }
  try {
    parse(text, {
      ecmaVersion: 'latest',
      locations: true,
      onComment: (_block, value, _start, _end, at) => {
        for (const [index, line] of value.split(/\r\n?|\n/).entries())
          words(line, (at?.line ?? 1) + index, true);
      },
      onToken: (token) => {
        const line = token.loc?.start.line ?? 1;
        const kind = token.type.label;
        const value = 'value' in token ? token.value : undefined;
        if (kind === 'num') {
          if (value === 0x5b3df5 || value === 0xa99bff) fault = no('Use the page palette.', line);
        } else if (typeof value === 'string') words(value, line, kind === 'string' || kind === 'template');
        previous = kind;
      },
    });
  } catch (error) {
    const e = error as { loc?: { line?: number } };
    return fault ?? no('The script does not parse here.', e.loc?.line);
  }
  return fault;
}

export function bundle(raw: unknown): FreeBundle | Refusal {
  if (!isObject(raw) || 'digest' in raw) return no('Give the files and, if needed, fields and links.');
  const data = { ...raw, digest: '0'.repeat(64) };
  if (!validateFreeBundle(data) || !data.files.length)
    return no('Give one to eight scripts, up to eight fields and up to eight links.');
  const { files, fields = [], links = [] } = data;
  if (files.reduce((bytes, f) => bytes + Buffer.byteLength(f.text), 0) > 512 * 1024)
    return no('Keep the scripts together within 512 KB.');
  if (
    files.some((f) => !/^[-A-Za-z0-9_][-.A-Za-z0-9_]*$/.test(f.name)) ||
    new Set(files.map((f) => f.name)).size !== files.length
  )
    return no('Use a different plain name for each script.');
  const names = new Set<string>();
  for (const item of [...fields, ...links]) {
    if (
      !/^[a-z][a-z0-9_]*$/i.test(item.name) ||
      names.has(item.name) ||
      !item.label.trim() ||
      /\p{C}/u.test(item.label)
    )
      return no('Use a different short name and a visible label for each field and link.');
    names.add(item.name);
  }
  for (const link of links) {
    const u = URL.parse(link.url);
    if (!u || u.protocol !== 'https:' || u.username || u.password || /[\s\p{C}]/u.test(link.url))
      return no('Give a full HTTPS address without a login.');
  }
  const fault = checked(files.map((f) => f.text).join('\n'));
  if (fault) return fault;
  return { ...data, digest: sha256Hex(canonicalJson({ files, fields, links } as unknown as Json)) };
}

export function sketch(raw: unknown, pictures: ReadonlySet<string>): SketchItem[] | Refusal {
  if (
    !Array.isArray(raw) ||
    !raw.length ||
    raw.length > 40 ||
    !raw.every((item: unknown): item is SketchItem => validateSketchItem(item))
  )
    return no('A drawing has one to forty shapes with positions from 0 to 100.');
  const ids = new Set(raw.map((item) => item.id));
  if (
    ids.size !== raw.length ||
    raw.some((item) => !/^[a-z][a-z0-9_-]*$/i.test(item.id)) ||
    raw.some((item) => item.to !== undefined && (!ids.has(item.to) || item.to === item.id))
  )
    return no('Give each shape a different id and connect it to another shape in this drawing.');
  if (
    raw.some(
      (item) =>
        !item.label.trim() ||
        (item.kind === 'picture') !== (item.picture !== undefined) ||
        (item.picture !== undefined && !pictures.has(item.picture)),
    )
  )
    return no('Give each shape a label and use only pictures from this conversation.');
  return raw;
}

export const extras = ({ free, sketch }: View): Pick<View, 'free' | 'sketch'> => ({
  ...(free === undefined ? {} : { free }),
  ...(sketch === undefined ? {} : { sketch }),
});

/**
 * Whether a bot is told how to make a free page. The apps draw one only where `FreeRelease.enabled` is on, after a proof
 * for that system, and no release has it on. Until then the bot says so and offers the nearest thing (R-426).
 */
export const FREE: { open: boolean } = { open: false };
export const NOT_ON =
  'Free pages are not turned on yet: the apps would show only the ordinary view beside one. Tell the owner so when a wish needs one, and offer the nearest thing: a page of ordinary blocks, "sketch", a picture, or a file they open themself.';
export const GUIDE =
  'Use send_card.page with an ordinary accessible view and view.free for an offline canvas app. files:[{name,text}] are one script in order. Optional fields:[{name,label,kind:text|number|date,max?}], links:[{name,label,url}] (HTTPS). page.on(kind,fn) hears start {canvas,width,height,scale,look,state}, touch, key, size and state. Call page.get(), page.set(state) on every change (64 KB), page.size(height), page.field(name), page.link(name), page.act(id,values) for a declared action. No network, markup or imports.';
export const SKETCH_GUIDE =
  'For a picture the owner can edit, send_card.page with ordinary blocks and view.sketch:[{id,kind,label,x,y,size?,to?,picture?}]. Use box, circle, formula, bar or picture. Use percentages, connect to another id with to, use a picture digest from this chat. Give formulas as ordinary math text.';
