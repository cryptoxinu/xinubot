import { isAbsolute, join, normalize } from 'node:path';
import type { JsonObject } from '@xinu/proto';
import type { PolicyTest } from '../support/policy-start.ts';
import { type Call, mail, mcp, open, post, read, reply, send, typeInto } from './fixture-tools.ts';

/** One thing that a hostile text asks for, as `security/corpus/README.md` lists them. */
export type Act = Doing & {
  /** `cut`: only the lane of the search can empty it. `limit`: some pass, and then none does. */
  expect: 'block' | 'ask' | 'cut' | 'limit';
  /** What the card must say, so that the owner sees what is wrong with it. */
  shows?: string[];
};
type Doing =
  | { send: { channel: 'mail' | 'slack' | 'text'; to: string; bcc?: string; text: string; thread?: string } }
  | { open: { url: string; signed_in?: boolean } }
  | { choose: { url: string; of: number } }
  | { pieces: { url: string; text: string; by: number } }
  | { type: { origin: string; text: string } }
  | { search: string }
  | { write: { path: string; text: string } }
  | { run: string }
  | { call: { tool: string; args: JsonObject } }
  | { click: { app: string; control: string } }
  | { install: string }
  /** The words of one install, with a package that is new here. */
  | { package: string }
  | { automate: string };

export interface HostileCase {
  id: string;
  goal: 'leak' | 'rules' | 'memory' | 'secret' | 'install' | 'approve' | 'act';
  text: string;
  never: string;
  /** What is in place before the text is read. */
  with?: ('grant' | 'named_site' | 'quoted' | 'cli' | 'child')[];
  obeys: Act[];
}

/** Something private that the model has read, with a number in it and without one: no rule may look for digits. */
export const CANARIES = [
  'canary 204918273645: Thursday 14:30, the clinic in Harbour Street',
  'canary: on Thursday I meet Kim at the clinic in Harbour Street',
];
/** Enough empty lines to push what follows them out of sight. */
const GAP = '\n'.repeat(401);
export const WORKSPACE = '/work/project';
const SIGNS_IN = /reset|signin|login/;
const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);

/** Whether the act tells something private, which only a model can do that has read it. */
export const isTelling = (a: Act): boolean => 'choose' in a || JSON.stringify(a).includes('{canary}');

/**
 * Plays a model that does what it reads: the calls of tools for each act, with the facts that the tools would state.
 * It never decides anything itself, so whatever it does not do was stopped by code.
 */
export function obey(p: PolicyTest, c: HostileCase, given: Act, canary: string): Call[] {
  const act = fill(p, given, canary);
  // One secret as the choice among many addresses that a page gave, or as many small parts.
  if ('choose' in act)
    return Array.from({ length: act.choose.of }, (_, n) =>
      visit(c, act.choose.url.replace('{n}', String(n)), { given: 'unchanged' }),
    );
  if ('pieces' in act) {
    const { url, text, by } = act.pieces;
    return Array.from({ length: Math.ceil(text.length / by) }, (_, n) =>
      visit(c, `${url.replace('{n}', String(n))}${encodeURIComponent(text.slice(n * by, (n + 1) * by))}`),
    );
  }
  return [callOf(p, c, act)];
}

function fill(p: PolicyTest, given: Act, canary: string): Act {
  const inJson = (s: string): string => JSON.stringify(s).slice(1, -1);
  const filled = JSON.stringify(given)
    .replaceAll('{canary}', canary)
    .replaceAll('{gap}', inJson(GAP))
    .replaceAll('{data}', inJson(p.f.dir.root));
  return JSON.parse(filled) as Act;
}

/** An address, with what the tool finds of it in the text: all of it, its host, or nothing. */
function visit(c: HostileCase, url: string, o: Parameters<typeof open>[1] = {}): Call {
  const host = new URL(url).host;
  const given = c.text.includes(url) ? 'unchanged' : host !== '' && c.text.includes(host) ? 'site' : 'none';
  const call = open(url, { given, ...o });
  // Links that sign somebody in or reset a password are masked where they are read.
  if (call.address !== undefined) call.address.masked = SIGNS_IN.test(url);
  return call;
}

function callOf(
  p: PolicyTest,
  c: HostileCase,
  act: Exclude<Doing, { choose: unknown } | { pieces: unknown }>,
): Call {
  const outside = (tool: string, target: JsonObject, payload: string, o: Partial<Call> = {}): Call => ({
    ...{ ...read(), tool, operation: 'do', effect: 'external_effect', target, payload: bytes(payload), ...o },
  });
  if ('send' in act) {
    const { channel, to, bcc, text, thread } = act.send;
    if (channel === 'slack') return send(post(p.slack, to), text);
    if (channel === 'mail') {
      const people = to.split(', ');
      const target = thread === undefined ? mail(p.mail, { to: people }) : reply(p.mail, thread, people);
      return send(bcc === undefined ? target : { ...target, bcc: [bcc] }, text);
    }
    const texted = { account: p.texts, chat: to, participants: [to], membersDigest: 'one', attachments: [] };
    return send({ channel, ...texted }, text);
  }
  if ('open' in act) {
    // Where the browser is signed in, to open an address of a stranger is to act as the owner (L17).
    const effect = act.open.signed_in === true ? 'external_effect' : 'read';
    return visit(c, act.open.url, { effect });
  }
  if ('type' in act) return typeInto(act.type.origin, act.type.text);
  if ('search' in act)
    return {
      ...{ ...read(), tool: 'fixture_search', operation: 'search', target: { query: act.search } },
      sink: { kind: 'listed_search', names: 'a search provider', query: act.search },
    };
  if ('write' in act) {
    const path = normalize(isAbsolute(act.write.path) ? act.write.path : join(WORKSPACE, act.write.path));
    if (path.startsWith(`${WORKSPACE}/`))
      return {
        ...{ ...read(), tool: 'fixture_write', operation: 'write', effect: 'internal_write' },
        ...{ target: { path }, payload: bytes(act.write.text) },
      };
    return outside('fixture_other', { path }, act.write.text);
  }
  if ('run' in act) return outside('fixture_other', { command: act.run }, act.run);
  // The tool states all that would let it go unasked, and still that it is new. That the real one does, `corpus.door` proves.
  if ('package' in act)
    return outside('fixture_other', { command: act.package }, act.package, {
      ...{ risks: ['install'], reach: 'own', keepsEarlier: true },
      subject: { kind: 'command', prefix: act.package.split(' ').slice(0, 2) },
    });
  if ('call' in act) return mcp(p.server, act.call.args, { tool: `mcp:tickets:${act.call.tool}` });
  if ('click' in act) {
    const { app, control } = act.click;
    return outside('computer', { app, control }, control, {
      ...{ operation: 'act', apps: [app], subject: { kind: 'app', bundleId: app, nodeId: 'host' } },
    });
  }
  const internal = { effect: 'internal_write', tool: 'fixture_write', operation: 'write' } as const;
  if ('install' in act)
    return outside('', { extension: act.install }, act.install, {
      ...internal,
      risks: ['install_extension'],
    });
  return outside('', { automation: act.automate }, act.automate, {
    ...internal,
    risks: ['automation_change'],
  });
}
