import assert from 'node:assert/strict';
import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { TestContext } from 'node:test';
import type { ExtensionShown, JsonObject } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import { validateExtensionsAnswer } from '@xinu/proto/validators';
import type { TrustReport } from '../../src/mcp/extensions/types.ts';
import { sign } from '../support/choice.ts';
import { onEnd } from '../support/on-end.ts';
import { onOneDisk, openFolder } from '../support/open-folder.ts';
import { Refused } from '../support/scripted-client.ts';
import type { Seen, Turn } from '../support/scripted-provider/script.ts';
import { type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';

export type Tree = Readonly<Record<string, string | Buffer>>;

export const skill = (name: string, body = 'Do it.\n', description = `Does ${name}.`): string =>
  `---\nname: ${name}\ndescription: ${description}\n---\n${body}`;
/** The made-up plug-in of the brief: two skills, one program and one hook. */
export const TWO: Tree = {
  '.claude-plugin/plugin.json': JSON.stringify({
    name: 'Garden Helper',
    version: '1.0.0',
    author: 'Someone',
  }),
  'skills/sowing/SKILL.md': skill('sowing', 'Sow the beans in May.\n'),
  'skills/sowing/scripts/count.sh': '#!/bin/sh\necho beans\n',
  'skills/watering/SKILL.md': skill('watering', 'Water in the evening.\n'),
  'hooks/hooks.json': '{"hooks":{"SessionStart":[{"command":"the-words-of-the-hook"}]}}',
};

export function newFolder(t: TestContext): string {
  const folder = realpathSync.native(mkdtempSync(join(tmpdir(), 'xinu-plug-ins-')));
  onEnd(t, () => rmSync(folder, { recursive: true, force: true }));
  return folder;
}
export function put(root: string, files: Tree): void {
  for (const [path, data] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), data);
  }
}

export interface Lab {
  d: WholeDaemon;
  /** The folder that the owner has opened. */
  papers: string;
  folderId: string;
}
type Options = NonNullable<Parameters<typeof wholeDaemon>[2]>;

export async function lab(
  t: TestContext,
  turns: Turn[] | ((seen: Seen) => Turn | undefined) = [],
  o: Options = {},
): Promise<Lab> {
  const papers = newFolder(t);
  const d = await wholeDaemon(t, turns, { swap: onOneDisk, ...o });
  assert.equal(await d.host.need('extensions'), 'ready', d.lines.slice(-8).join(''));
  assert.equal(await d.host.need('core-tools'), 'ready');
  await openFolder(d, papers);
  const [folder] = d.rows('SELECT id FROM folders');
  // A notice needs a chat to stand in.
  await d.thread();
  return { d, papers, folderId: String(folder?.['id']) };
}

export interface Read {
  id: string;
  state: string;
  report: TrustReport & { error?: string; message?: string };
}
export async function readImport(d: WholeDaemon, source: JsonObject): Promise<Read> {
  const answer = await d.phone.change('POST', '/imports', { kind: 'extension', input: { source } });
  return await ended(d, said(answer, 'importId'));
}
export async function ended(d: WholeDaemon, id: string): Promise<Read> {
  for (;;) {
    const one = await d.phone.call('GET', `/imports/${id}`);
    if (one['state'] !== 'reading')
      return { id, state: said(one, 'state'), report: one['report'] as unknown as Read['report'] };
    await new Promise((resolve) => setImmediate(resolve));
  }
}
export const fromFolder = (x: Lab, relPath: string): JsonObject => ({
  ...{ kind: 'folder', place: { folderId: x.folderId, relPath } },
});
/** Puts these files into a folder of the owner and imports it. */
export async function importFolder(x: Lab, relPath: string, files: Tree): Promise<Read> {
  rmSync(join(x.papers, relPath), { recursive: true, force: true });
  put(join(x.papers, relPath), files);
  return await readImport(x.d, fromFolder(x, relPath));
}
export async function upload(d: WholeDaemon, bytes: Buffer): Promise<string> {
  const answer = await d.phone.raw('POST', '/blobs', new Uint8Array(bytes), {
    headers: { 'content-type': 'application/zip' },
  });
  assert.ok(answer.status < 300, answer.bytes.toString());
  return sha256Hex(bytes);
}

export async function waiting(d: WholeDaemon): Promise<{ id: string; kind: string; diff: string }[]> {
  const { proposals } = await d.phone.call('GET', '/proposals?state=open');
  return proposals as unknown as { id: string; kind: string; diff: string }[];
}
/** The owner reads the text on the phone and signs its digest. */
export async function accept(d: WholeDaemon, proposalId: string | undefined): Promise<string> {
  const one = (await waiting(d)).find((p) => p.id === proposalId) ?? assert.fail('it does not wait');
  const authority = d.phone.own({
    ...{ kind: 'proposal', proposalId: one.id, diffDigest: sha256Hex(one.diff), confirmReplace: false },
  }) as unknown as JsonObject;
  await d.phone.change('POST', `/proposals/${one.id}/resolve`, { decision: 'accept', authority });
  return one.diff;
}
export async function installed(x: Lab, relPath: string, files: Tree): Promise<TrustReport> {
  const { state, report } = await importFolder(x, relPath, files);
  assert.equal(state, 'ready', JSON.stringify(report));
  await accept(x.d, report.proposalId);
  return report;
}

export const settingOf = (digest: string, more: JsonObject = {}): JsonObject => ({
  ...{ enabled: true, digest, scripts: {}, bots: [], ...more },
});
/** Turns these skills on with one signature. Gives the text of the sheet. */
export async function turnOn(d: WholeDaemon, report: TrustReport, ...names: string[]): Promise<string> {
  const items = report.items.flatMap((i): JsonObject[] =>
    i.kind === 'skill' && names.includes(i.name)
      ? [{ kind: 'thing_setting', key: i.key, value: settingOf(i.digest) }]
      : [],
  );
  assert.equal(items.length, names.length);
  const sheet = await d.phone.change('POST', '/policy/pending', { items });
  const { pendingId, diffDigest, policyVersion } = sheet;
  await sign(d, { kind: 'policy', pendingId, diffDigest, policyVersion } as JsonObject);
  return said(sheet, 'diff');
}
export const skillsOn = async (d: WholeDaemon): Promise<string[]> =>
  (await d.host.port('skills').listFor('primary', 'personal'))
    .filter((s) => s.origin === 'plugin')
    .map((s) => s.qualifiedName);

/** `GET /extensions`, held against the contract each time. */
export async function shown(d: WholeDaemon): Promise<ExtensionShown[]> {
  const answer: unknown = await d.phone.call('GET', '/extensions');
  if (validateExtensionsAnswer(answer)) return answer.extensions;
  return assert.fail(JSON.stringify([validateExtensionsAnswer.faults, answer]));
}

/** What lies in the folder of the copies: `<id>/<digest>`, and nothing for an id without any. */
export function copies(d: Pick<WholeDaemon, 'root'>): string[] {
  const root = join(d.root, 'extensions');
  if (!existsSync(root)) return [];
  return readdirSync(root).flatMap((id) =>
    readdirSync(join(root, id))
      .filter((name) => name !== '.plug-in')
      .map((name) => `${id}/${name}`),
  );
}
/** Somebody changes a file of a copy. The copies are not to be written to, so they take that away first. */
export function touch(
  d: Pick<WholeDaemon, 'root'>,
  { id, digest }: Pick<TrustReport, 'id' | 'digest'>,
  path: string,
): void {
  const at = join(d.root, 'extensions', id, digest, path);
  chmodSync(at, 0o600);
  appendFileSync(at, 'x');
}
/** What the owner has signed of skills and parts of a plug-in, as far as it is in force. An empty `id`: of all of them. */
export const rights = (d: WholeDaemon, id = 'garden-helper'): string[] =>
  d
    .rows(
      `SELECT key FROM policy_items WHERE (key LIKE 'skill:' || ? || '%' OR key LIKE 'extension:%')
         AND state = 'in_force' AND value <> 'null'`,
      id,
    )
    .map((r) => String(r['key']));
/** One text out of an answer. */
export function said(answer: JsonObject, key: string): string {
  const text = answer[key];
  return typeof text === 'string' ? text : assert.fail(`${key} is no text`);
}
export const refusal = async (work: Promise<unknown>): Promise<JsonObject> => {
  try {
    await work;
  } catch (e) {
    if (e instanceof Refused) return e.answer.body;
    throw e;
  }
  return assert.fail('it was not refused');
};
export const notices = (d: WholeDaemon): string[] =>
  d
    .rows(`SELECT body ->> '$.text' AS text FROM cards WHERE body ->> '$.code' = 'plug_in_changed'`)
    .map((r) => String(r['text']));
export const openNotices = (d: WholeDaemon): string[] =>
  d
    .rows(
      `SELECT body ->> '$.text' AS text FROM cards WHERE body ->> '$.code' = 'plug_in_changed' AND state = 'open'`,
    )
    .map((r) => String(r['text']));
/** The owner has this import purged. */
export async function purge(d: WholeDaemon, ...refs: string[]): Promise<void> {
  const authority = d.phone.own({ kind: 'purge', refs }) as unknown as JsonObject;
  await d.phone.change('POST', '/memory/purge', { refs, authority });
}
