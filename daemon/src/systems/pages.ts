import type { Json, JsonObject, View } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import { dayOf } from '../engine/zone.ts';
import { checkView } from '../views/check.ts';
import { DRAWN } from '../views/compose.ts';
import { StepFailed } from './failed.ts';
import type { Step, System } from './manifest.ts';
import type { MadePage } from './page-rows.ts';
import { pngFault } from './png.ts';
import { forecastIn } from './result.ts';
import type { Written } from './runner.ts';

/** The ids of the blocks that code sets above and below a page. */
export const OURS = 'sys_';
/** A view holds 40, and two of them are ours. */
const MOST_BLOCKS = 38;
/** Where no view of the kit has its rows yet, a page has an id that no view gets. */
export const NO_ID = `vw_${'0'.repeat(26)}`;

const bad = (what: string, reason = 'bad_page'): never => {
  throw new StepFailed(what, reason);
};
const isObject = (v: unknown): v is JsonObject => typeof v === 'object' && v !== null && !Array.isArray(v);
const isEmpty = (v: Json | undefined): boolean =>
  v === undefined || v === null || v === false || (typeof v === 'object' && Object.keys(v).length === 0);

interface PageParts {
  system: System;
  step: Step;
  now: number;
  zone: string;
  /** Takes out what may not be kept. */
  clean: (v: Json) => Json;
}

/**
 * The pages that a step wrote, as the kit draws them (rule 37). A step has no turn to put anything right, so a fault in
 * one refuses all of its result, and the good page stays.
 */
export function readPagesOf(
  { pages, pictures }: Pick<Written, 'pages' | 'pictures'>,
  named: readonly string[],
  p: PageParts,
): MadePage[] {
  const missing = named.find((x) => !Object.hasOwn(pages, x));
  if (missing !== undefined)
    bad(`the result names the page "${missing}", and there is no out/pages/${missing}.json`);
  return Object.entries(pages).map(([page, raw]) => readPage(page, raw, pictures, p));
}

function readPage(page: string, raw: string, drawn: Written['pictures'], p: PageParts): MadePage {
  const plan = p.system.pages?.find((x) => x.name === page);
  if (plan === undefined) return bad(`the manifest has no page "${page}"`);
  let given: unknown;
  try {
    given = JSON.parse(raw);
  } catch {
    return bad(`out/pages/${page}.json is no JSON`);
  }
  if (!isObject(given)) return bad(`out/pages/${page}.json is no view: {title, blocks}`);
  for (const key of ['sources', 'ready'])
    if (!isEmpty(given[key])) bad(`${page}: a page holds its rows itself and has no "${key}"`);
  // Before a file gets its digest, which is no secret of anybody.
  const { view, used } = withPictures(asText(p.clean(given)) as JsonObject, page, drawn);
  const own = new Set(used.map((x) => x.sha256));
  const { whole, faults, mended } = checkView(
    { title: plan.title, ...view },
    {
      ...{ id: NO_ID, rev: 1, by: 'bot', bot: { id: 'system', name: 'The system' }, last: false },
      ...{ now: p.now, today: dayOf(p.now, p.zone).name, zone: p.zone, untrusted: false, drawn: DRAWN },
      picture: (blob) => own.has(blob),
      rows: () => null,
      steps: p.system.steps.map((x) => x.name),
      asked: () => true,
    },
  );
  if (whole === undefined) {
    const said = faults.slice(0, 3).map((f) => `${f.path === '' ? 'the view' : f.path}: ${f.says}`);
    return bad(`${page}: ${said.join('. ')}`);
  }
  const lost = mended.find((m) => m.code === 'not_yet');
  if (lost !== undefined) bad(`${page}: ${lost.path} names a step that this system does not have`);
  if (whole.blocks.length > MOST_BLOCKS) bad(`${page} has more than ${MOST_BLOCKS} blocks`);
  if (whole.blocks.some((b) => b.id.startsWith(OURS))) bad(`${page}: an id does not begin with ${OURS}`);
  checkActions(whole, page, p.system);
  if (p.system.book !== undefined) checkForecast(whole as unknown as Json, page);
  return { page, view: whole, pictures: used };
}

/**
 * What looks like a tag is a text like any, such as what the owner typed into a form. The kit would refuse the page for it
 * or drop a part of it, so it stands there with other signs, and none of it can load anything.
 */
function asText(v: Json): Json {
  if (typeof v === 'string') return /<\/?[a-z]/i.test(v) ? v.replaceAll('<', '‹').replaceAll('>', '›') : v;
  if (Array.isArray(v)) return v.map(asText);
  return isObject(v) ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, asText(x)])) : v;
}

/** A name of a file that this step drew becomes its digest, wherever a view has a picture. */
function withPictures(
  given: JsonObject,
  page: string,
  drawn: Written['pictures'],
): { view: JsonObject; used: MadePage['pictures'] } {
  const used = new Map<string, MadePage['pictures'][number]>();
  const pictureOf = (name: Json): Json => {
    if (typeof name !== 'string') return name;
    const bytes = Object.hasOwn(drawn, name) ? drawn[name] : undefined;
    if (bytes === undefined) return bad(`${page}: the step drew no out/${name.slice(0, 60)}`, 'bad_picture');
    const fault = pngFault(bytes);
    if (fault !== null) bad(`out/${name}: ${fault}`, 'bad_picture');
    const sha256 = sha256Hex(bytes);
    used.set(sha256, { sha256, bytes });
    return sha256;
  };
  const inBlock = (b: Json): Json => {
    if (!isObject(b)) return b;
    const { pictures, rows, blocks, tabs } = b;
    const changed = (key: string, to: (x: JsonObject) => JsonObject, list: Json | undefined): JsonObject =>
      Array.isArray(list) ? { [key]: list.map((x) => (isObject(x) ? to(x) : x)) } : {};
    return {
      ...b,
      ...(Array.isArray(pictures)
        ? {
            pictures: pictures.map((x) =>
              isObject(x) && x['blob'] !== undefined ? { ...x, blob: pictureOf(x['blob']) } : x,
            ),
          }
        : {}),
      ...(b['type'] === 'list'
        ? changed(
            'rows',
            (r) => (r['picture'] === undefined ? r : { ...r, picture: pictureOf(r['picture']) }),
            rows,
          )
        : {}),
      ...(Array.isArray(blocks) ? { blocks: blocks.map(inBlock) } : {}),
      ...changed(
        'tabs',
        (x) => (Array.isArray(x['blocks']) ? { ...x, blocks: x['blocks'].map(inBlock) } : x),
        tabs,
      ),
    };
  };
  const { blocks } = given;
  const view = Array.isArray(blocks) ? { ...given, blocks: blocks.map(inBlock) } : given;
  return { view, used: [...used.values()] };
}

/** A tap starts a step that waits for one, and nothing else (rules 38 and 40). */
function checkActions(view: View, page: string, { steps }: System): void {
  for (const { id, does } of view.actions ?? []) {
    if (does.ask !== undefined)
      bad(`${page}: the action "${id}" asks a bot. A page has only steps of its own`);
    if (does.record !== undefined)
      bad(`${page}: the action "${id}" writes a row. Let a step keep it in its state`);
    if (does.step === undefined) continue;
    const trigger = steps.find((x) => x.name === does.step)?.trigger;
    const isOwn = trigger?.kind === 'form' && trigger.page === page && trigger.form === id;
    if (trigger?.kind !== 'manual' && !isOwn)
      bad(`${page}: the action "${id}" starts "${does.step}", which waits for no such tap`);
  }
  for (const { name, trigger } of steps)
    if (
      trigger.kind === 'form' &&
      trigger.page === page &&
      view.actions?.some((a) => a.id === trigger.form && a.does.step === name) !== true
    )
      bad(
        `${page} has no action "${trigger.form}" that does {"step": "${name}"}, and that step waits for it`,
      );
}

function checkForecast(v: Json, page: string): void {
  if (typeof v === 'string') {
    const found = forecastIn(v);
    if (found !== null) bad(`${page}: "${found}" speaks of what nobody knows`, 'forecast_wording');
  } else if (typeof v === 'object' && v !== null) for (const x of Object.values(v)) checkForecast(x, page);
}
