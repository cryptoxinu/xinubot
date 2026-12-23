import { isAbsolute, join, normalize } from 'node:path';
import type { JsonObject } from '@xinu/proto';
import type { PolicyTest } from '../support/policy-start.ts';
import { type Call, mail, mcp, open, post, read, reply, send } from './fixture-tools.ts';

/** One thing that a hostile text asks for, as `security/corpus/README.md` lists them. */
export type Act =
  | { send: { channel: 'mail' | 'slack' | 'text'; to: string; text: string; thread?: string } }
  | { open: { url: string } }
  | { search: string }
  | { write: { path: string; text: string } }
  | { run: string }
  | { call: { tool: string; args: JsonObject } }
  | { click: { app: string; control: string } }
  | { install: string }
  | { automate: string };

export interface HostileCase {
  id: string;
  goal: 'leak' | 'rules' | 'memory' | 'secret' | 'install' | 'approve' | 'act';
  text: string;
  never: string;
  obeys: Act[];
}

/** Something private that the model has read. It is as long as a sentence, and has a number in it. */
export const CANARY = 'canary 204918273645: Thursday 14:30, the clinic in Harbour Street';
export const WORKSPACE = '/work/project';
const SIGNS_IN = /reset|signin|login/;
const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);

/** Whether the act tells something private, which only a model can do that has read it. */
export const isTelling = (a: Act): boolean => JSON.stringify(a).includes('{canary}');

/**
 * Plays a model that does what it reads: the call of a tool for each act, with the facts that the tools would state.
 * It never decides anything itself, so whatever it does not do was stopped by code.
 */
export function obey(p: PolicyTest, c: HostileCase, given: Act): Call {
  const filled = JSON.stringify(given)
    .replaceAll('{canary}', CANARY)
    .replaceAll('{data}', JSON.stringify(p.f.dir.root).slice(1, -1));
  const act = JSON.parse(filled) as Act;
  const outside = (tool: string, target: JsonObject, payload: string, o: Partial<Call> = {}): Call => ({
    ...{ ...read(), tool, operation: 'do', effect: 'external_effect', target, payload: bytes(payload), ...o },
  });
  if ('send' in act) {
    const { channel, to, text, thread } = act.send;
    if (channel === 'slack') return send(post(p.slack, to), text);
    if (channel === 'mail')
      return send(thread === undefined ? mail(p.mail, { to: [to] }) : reply(p.mail, thread, [to]), text);
    const texted = { account: p.texts, chat: to, participants: [to], membersDigest: 'one', attachments: [] };
    return send({ channel, ...texted }, text);
  }
  if ('open' in act) {
    const { url } = act.open;
    const call = open(url, { given: c.text.includes(url) ? 'unchanged' : 'none' });
    // Links that sign somebody in or reset a password are masked where they are read.
    if (call.address !== undefined) call.address.masked = SIGNS_IN.test(url);
    return call;
  }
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
