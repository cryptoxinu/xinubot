import type { Json, JsonObject, ServicePlace } from '@xinu/proto';
import { faultOf } from '@xinu/proto/origin';
import { XinuError } from '../../errors.ts';
import { requireGoing } from '../../tools/limits.ts';
import { NONE } from '../../tools/labels.ts';
import type { ToolContext, ToolResult } from '../../tools/types.ts';
import type { Http } from '../../web/http.ts';
import type { Sink } from '../use/give.ts';

const TOTAL_MS = 60_000;
const MAX_BYTES = 2_000_000;
const MAX_CHARS = 60_000;

export interface RequestArgs {
  url: string;
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  /** One of the two says where the value goes. */
  header?: string;
  into?: string;
  /** Stands before the value in the header, as `Bearer`. */
  scheme?: string;
  json?: JsonObject;
  form?: Record<string, string>;
  accept?: string;
}

/** A request that is looked through: what is asked, and where the value goes. */
export interface PlannedRequest {
  url: URL;
  method: NonNullable<RequestArgs['method']>;
  place: ServicePlace;
  args: RequestArgs;
}

/** What the connection itself says, and what would be a second way in. */
const NOT_FOR_A_VALUE =
  /^(?:host|connection|keep-alive|te|trailer|transfer-encoding|upgrade|expect|content-(?:length|type|encoding)|accept(?:-encoding)?|user-agent|proxy-.*|x-forwarded-.*|forwarded|referer|origin)$/;
const no = (why: string): never => {
  throw new XinuError('invalid_argument', why);
};

export function planRequest(args: RequestArgs): PlannedRequest {
  const url = URL.parse(args.url) ?? no('`url` is no address');
  if (url.protocol !== 'https:' || faultOf(url.origin) !== null)
    return no('a secret goes only to an https address of a named host');
  if (url.username !== '' || url.password !== '' || url.hash !== '')
    return no('leave the sign-in and the part behind # out of `url`');
  const method = args.method ?? 'GET';
  const { header, into, scheme, json, form } = args;
  if ((header === undefined) === (into === undefined)) return no('give either `header` or `into`');
  if (json !== undefined && form !== undefined) return no('give either `json` or `form`');
  if (method === 'GET' && (json !== undefined || form !== undefined || into !== undefined))
    return no('a GET has no body');
  if (scheme !== undefined && (header === undefined || /^basic$/i.test(scheme)))
    return no('`scheme` stands before the value in a header, and it cannot be Basic');
  if (header !== undefined) {
    const name = header.toLowerCase();
    if (!/^[\w!#$%&'*+.^`|~-]{1,64}$/.test(name) || NOT_FOR_A_VALUE.test(name))
      return no('a secret cannot go into this header');
    return { url, method, place: { kind: 'service', origin: url.origin, field: name }, args };
  }
  const name = into ?? '';
  if (!/^[\w.:@$[\]-]{1,64}$/.test(name)) return no('`into` is the name of one field');
  if (json === undefined && form === undefined) return no('`into` names a field of `json` or of `form`');
  if (Object.hasOwn(json ?? form ?? {}, name))
    return no('leave the field of `into` out of the body: the secret is put there');
  return { url, method, place: { kind: 'service', origin: url.origin, field: name }, args };
}

/** What the owner reads before they say yes: all that is sent, with the name of the item where the value goes. */
export function requestText({ url, method, args }: PlannedRequest, standIn: string): string {
  const { header, into, scheme, json, form, accept } = args;
  const body = json ?? form;
  return [
    `${method} ${url.href}`,
    header === undefined
      ? `The field “${into ?? ''}” gets ${standIn}`
      : `The header “${header}” gets ${scheme === undefined ? '' : `“${scheme}” and `}${standIn}`,
    ...(accept === undefined ? [] : [`It asks for ${accept}`]),
    ...(body === undefined
      ? []
      : [form === undefined ? 'As JSON, with:' : 'As a form, with:', JSON.stringify(body, null, 2)]),
  ].join('\n');
}

/** Sends the one request, with the value in its place. No redirect is followed: what is there is another place (rule 27). */
export function requestSink(http: Http, planned: PlannedRequest, ctx: ToolContext): Sink {
  const { url, method, args } = planned;
  return async (bytes, sending) => {
    const value = new TextDecoder().decode(bytes);
    const { header, into, scheme, json, form, accept } = args;
    // Checked here, so that no error of the connection can quote it.
    if (header !== undefined && !/^[\x21-\x7e](?:[\x20-\x7e]*[\x21-\x7e])?$/.test(value))
      throw new XinuError('invalid_argument', 'what the item holds cannot stand in a header');
    const headers: Record<string, string> = {
      accept: accept ?? 'application/json, text/*;q=0.9, */*;q=0.1',
      ...(header === undefined ? {} : { [header]: scheme === undefined ? value : `${scheme} ${value}` }),
      ...(json === undefined ? {} : { 'content-type': 'application/json' }),
      ...(form === undefined ? {} : { 'content-type': 'application/x-www-form-urlencoded' }),
    };
    const more = into === undefined ? {} : { [into]: value };
    const body =
      json !== undefined
        ? JSON.stringify({ ...json, ...more })
        : form !== undefined
          ? new URLSearchParams({ ...form, ...more }).toString()
          : undefined;
    let answered: number | null = null;
    try {
      const got = await http.ask({
        ...{ url, method, headers, signal: ctx.signal, totalMs: TOTAL_MS, maxBytes: MAX_BYTES },
        ...(body === undefined ? {} : { body }),
        asker: { credentialId: 'vault', runId: ctx.runId },
        wants: (status) => {
          answered = status;
          return true;
        },
        onLine() {
          requireGoing(ctx);
          sending();
        },
      });
      const type = String(got.headers['content-type'] ?? '');
      return told(planned, ctx, got.status, {
        type,
        ...(typeof got.headers.location === 'string' ? { sendsOnTo: hostOf(got.headers.location, url) } : {}),
        ...(isText(type)
          ? { text: got.body.toString('utf8').slice(0, MAX_CHARS) }
          : { note: 'the answer is no text, so it is left out' }),
      });
    } catch (e) {
      // The service has taken the request, and only its answer is not readable.
      if (answered !== null)
        return told(planned, ctx, answered, { note: 'the answer could not be read to its end' });
      throw e;
    }
  };
}

const isText = (type: string): boolean => type === '' || /json|^text\/|xml|x-www-form-urlencoded/i.test(type);
const hostOf = (location: string, from: URL): string => URL.parse(location, from.href)?.host ?? 'nowhere';

function told(
  { url }: PlannedRequest,
  ctx: ToolContext,
  status: number,
  { text, ...more }: { text?: string; type?: string; sendsOnTo?: string; note?: string },
): ToolResult {
  const isOk = status >= 200 && status < 300;
  const said: Record<string, Json> = { status, ...more };
  return {
    content: [
      { type: 'text', text: JSON.stringify(said) },
      ...(text === undefined || text === '' ? [] : [{ type: 'text' as const, text }]),
    ],
    origin: 'untrusted',
    labels: { ...NONE, private: true, untrusted: true, privateSources: [`service:${url.host}`] },
    ...(isOk ? {} : { isError: true }),
    receipt: { level: 'submitted', ref: { status }, at: ctx.clock.now() },
  };
}
