import { XinuError } from '../errors.ts';
import { classify } from './errors.ts';
import { askOn } from './local-socket.ts';
import type { EndpointProfile } from './profiles.ts';
import { connectionCode, lineTo, readText } from './transport.ts';
import { type Capability, EFFORTS, type Effort, type Wire } from './types.ts';

/** Dollars for a million tokens, as a catalogue states them. */
export interface StatedPrice {
  input: number | null;
  cachedRead: number | null;
  cacheWrite: number | null;
  output: number | null;
}
/** What a provider's catalogue says about one model. A field that it leaves out is missing here too. */
export interface FoundModel {
  id: string;
  contextTokens?: number;
  maxOutputTokens?: number;
  capabilities?: Capability[];
  efforts?: Effort[];
  structured?: boolean;
  /** It says enough to use the model: text, tool calls and streaming. */
  usable?: true;
  price?: StatedPrice;
}

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Obj) : {});
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const words = (v: unknown): string[] => list(v).filter((x) => typeof x === 'string');
const count = <K extends string>(k: K, v: unknown): Partial<Record<K, number>> =>
  typeof v === 'number' && Number.isSafeInteger(v) && v > 0 ? ({ [k]: v } as Record<K, number>) : {};
const supported = (v: unknown): boolean => obj(v)['supported'] === true;
/**
 * The models on a page. Some compatible endpoints answer with the bare list. An answer without any list is a fault and not
 * an empty one, else each model of the profile would count as retired. Google may leave an empty list out.
 */
function rowsOf(wire: Wire, page: unknown): Obj[] {
  if (wire === 'google') return list(obj(page)['models']).map(obj);
  const rows = Array.isArray(page) ? page : obj(page)['data'];
  if (!Array.isArray(rows)) throw new XinuError('provider_error', 'its catalogue holds no list of models');
  return rows.map(obj);
}
const MOST_BYTES = 16 * 1024 * 1024;
const MOST_PAGES = 20;

function anthropic(m: Obj): FoundModel {
  const id = m['id'];
  if (typeof id !== 'string' || !/^[A-Za-z0-9._:/@+-]{1,128}$/.test(id))
    throw new XinuError('provider_error', 'its catalogue holds an invalid model id');
  const c = obj(m['capabilities']);
  const effort = obj(c['effort']);
  const efforts = supported(effort) ? EFFORTS.filter((e) => supported(effort[e])) : [];
  return {
    id,
    ...count('contextTokens', m['max_input_tokens']),
    ...count('maxOutputTokens', m['max_tokens']),
    capabilities: [
      ...(supported(c['image_input']) ? (['images'] as const) : []),
      'cache',
      ...(supported(obj(c['server_tools'])['web_search']) ? (['native_search'] as const) : []),
      ...(efforts.length > 0 ? (['reasoning'] as const) : []),
    ],
    ...{ efforts, structured: supported(c['structured_outputs']), usable: true },
  };
}

function google(m: Obj): FoundModel | null {
  if (!words(m['supportedGenerationMethods']).includes('generateContent')) return null;
  return {
    id: String(m['name']).replace(/^models\//, ''),
    ...count('contextTokens', m['inputTokenLimit']),
    ...count('maxOutputTokens', m['outputTokenLimit']),
  };
}

/** Some compatible endpoints describe their models; the plain form holds the id alone. */
function compatible(m: Obj): FoundModel {
  const features = words(m['supported_features']);
  const p = obj(m['pricing']);
  const perMillion = (whole: unknown, perToken: unknown): number | null => {
    if (typeof whole === 'number') return whole;
    const each = typeof perToken === 'string' ? Number(perToken) : perToken;
    // Rounded to the micro-dollar, as a product of two such fractions is not exact.
    return typeof each === 'number' && Number.isFinite(each) ? Math.round(each * 1e12) / 1e6 : null;
  };
  const price: StatedPrice = {
    input: perMillion(p['input'], p['prompt']),
    cachedRead: perMillion(null, p['input_cache_read']),
    cacheWrite: perMillion(null, p['input_cache_write']),
    output: perMillion(p['output'], p['completion']),
  };
  const described = features.length > 0;
  return {
    id: String(m['id']),
    ...count('contextTokens', m['context_length']),
    ...count('maxOutputTokens', m['max_output_length']),
    ...(described
      ? {
          capabilities: [
            ...(words(m['input_modalities']).includes('image') ? (['images'] as const) : []),
            ...(price.cachedRead === null ? [] : (['cache'] as const)),
            ...(features.includes('reasoning') ? (['reasoning'] as const) : []),
          ],
        }
      : {}),
    ...(features.includes('tools') ? { usable: true as const } : {}),
    ...(m['pricing'] === undefined ? {} : { price }),
  };
}

const HEADERS: Record<Wire, (key: string) => Record<string, string>> = {
  anthropic: (key) => ({ 'x-api-key': key }),
  openai: (key) => ({ authorization: `Bearer ${key}` }),
  google: (key) => ({ 'x-goog-api-key': key }),
  openai_compatible: (key) => ({ authorization: `Bearer ${key}` }),
};

/** An authenticated read at the configured endpoint. Never follow a redirect with the key. */
export async function readProvider(
  p: EndpointProfile,
  key: string | null,
  query: Record<string, string> | 'usage',
  signal: AbortSignal,
): Promise<Response> {
  const url = new URL(query === 'usage' ? `${p.baseUrl.replace(/\/v1$/, '')}/usage` : `${p.baseUrl}/models`);
  if (query !== 'usage') for (const [k, v] of Object.entries(query)) url.searchParams.set(k, v);
  const headers = {
    ...(p.wire === 'anthropic' ? { 'anthropic-version': '2023-06-01' } : {}),
    ...(key === null ? {} : HEADERS[p.wire](key)),
    'user-agent': 'xinud',
  };
  const line = await lineTo(p, signal);
  return line === null
    ? fetch(url, { headers, redirect: 'manual', signal })
    : askOn(line, url.href, { method: 'GET', headers: new Headers(headers), signal });
}

/** Reads a provider's catalogue. It carries nothing but the key, and needs no adapter. */
export async function fetchCatalogue(
  p: EndpointProfile,
  key: string | null,
  signal: AbortSignal,
  now: number,
): Promise<FoundModel[]> {
  const found: FoundModel[] = [];
  const page = async (query: Record<string, string>): Promise<unknown> => {
    let res: Response;
    let body: string;
    try {
      res = await readProvider(p, key, query, signal);
      body = await readText(res, MOST_BYTES);
    } catch (e) {
      signal.throwIfAborted();
      if (e instanceof XinuError) throw e;
      throw new XinuError('provider_capacity', `it cannot be reached (${connectionCode(e) ?? 'no answer'})`);
    }
    if (!res.ok) {
      const f = classify({ status: res.status, headers: res.headers, body }, now);
      throw new XinuError(f.code, f.detail);
    }
    try {
      return JSON.parse(body) as unknown;
    } catch {
      throw new XinuError('provider_error', 'its catalogue is not valid JSON');
    }
  };
  let query: Record<string, string> =
    p.wire === 'anthropic' ? { limit: '1000' } : p.wire === 'google' ? { pageSize: '1000' } : {};
  for (let n = 0; n < MOST_PAGES; n++) {
    const read = await page(query);
    const got = obj(read);
    for (const m of rowsOf(p.wire, read)) {
      if (p.wire === 'anthropic') found.push(anthropic(m));
      else if (p.wire === 'openai') found.push({ id: String(m['id']) });
      else if (p.wire === 'openai_compatible') found.push(compatible(m));
      else found.push(...[google(m)].filter((g) => g !== null));
    }
    const next =
      p.wire === 'google' ? got['nextPageToken'] : got['has_more'] === true ? got['last_id'] : null;
    if (typeof next !== 'string' || next === '' || p.wire === 'openai' || p.wire === 'openai_compatible')
      break;
    query = { ...query, [p.wire === 'google' ? 'pageToken' : 'after_id']: next };
  }
  return found;
}
