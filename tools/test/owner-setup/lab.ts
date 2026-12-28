import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { basename, join } from 'node:path';
import type { TestContext } from 'node:test';
import { Replaceable } from '../../src/owner-setup/kept.ts';
import { KEYS, type Which } from '../../src/owner-setup/keys.ts';
import type { Outside } from '../../src/owner-setup/outside.ts';
import { scratchDir } from '../helpers.ts';
import { AppleStandIn, type Choice, DEVELOPER_ID, GitHubStandIn, ISSUER, KeepStandIn } from './stand-ins.ts';

export const PREFIX = 'io.github.someone.thebot';
export const MODEL_KEYS = { Anthropic: 'sk-ant-invented-000000', OpenAI: 'sk-invented-0000000000' };
export const REQUEST = /developer-id[^/]*\.certSigningRequest$/;

/** A person who does what they are asked for, with two older key files in Downloads that are for something else. */
export async function lab(t: TestContext) {
  const [apple, github, keep, newer, dir] = [
    await AppleStandIn.start(t),
    new GitHubStandIn(),
    new KeepStandIn(),
    new Replaceable(new KeepStandIn(), new KeepStandIn()),
    scratchDir(t),
  ];
  /** The keys that the companies take. */
  const known = new Set(Object.values(MODEL_KEYS));
  const companies = createServer((q, a) => {
    const key = q.headers['x-api-key'] ?? q.headers.authorization?.slice(7);
    a.writeHead(known.has(String(key)) ? 200 : 401).end('{}');
  });
  await new Promise<void>((go) => companies.listen(0, '127.0.0.1', go));
  t.after(() => companies.close());
  const at = `http://127.0.0.1:${(companies.address() as AddressInfo).port}`;
  const downloads = join(dir, 'Downloads');
  mkdirSync(downloads);
  const fileOf = (id: string): string => join(downloads, `AuthKey_${id}.p8`);
  const said: string[] = [];
  const opened: string[] = [];
  const asked: string[] = [];
  const leftOut: string[] = [];

  /** What this person does, and what they get wrong. */
  const person = {
    /** The access that each key gets, one after the other. When a list is empty it is the right one. */
    access: { setup: [] as string[], upload: [] as string[] },
    /** The team that they make each key in, by its Issuer ID, one after the other. */
    teams: { setup: [] as string[], upload: [] as string[] },
    /** The Issuer IDs that they copy, one after the other. */
    issuers: [] as string[],
    /** The answers when Apple does not know a key. After these they have had enough, and close the program. */
    unknown: [] as string[],
    /** What they choose for the certificate of the Mac app, one after the other. */
    choices: [] as Choice[],
    /** The answers to "does it stand beside it on the page?" */
    looks: [] as string[],
    /** Whether they save the tick, each time they are asked for it. */
    ticks: [] as boolean[],
    /** Whether they put a name into the app group, each time they are asked for it. At first they do. */
    groups: [] as boolean[],
    /** The keys of the models that they paste, by company. An empty one is only Return. */
    pastes: { ...MODEL_KEYS } as Record<string, string>,
    makesApp: true,
    revokes: true,
    /** The keys they made, in their order. */
    made: [] as { id: string; which: Which }[],
  };
  const makeKey = (which: Which, id: string): void => {
    const access = person.access[which].shift() ?? KEYS[which].access;
    writeFileSync(fileOf(id), apple.key(id, access === 'Admin', person.teams[which].shift()));
    person.made.push({ id, which });
  };
  // A key of another app of the same team, which Apple knows, and one for notices, which it does not know there.
  writeFileSync(fileOf('ANOTHER001'), apple.key('ANOTHER001', false));
  writeFileSync(fileOf('NOTICES001'), readFileSync(fileOf('ANOTHER001')));

  const answered = { keys: 0, requests: 0, ends: 0 };
  const act = (): void => {
    const wanted = said.flatMap((line) =>
      (['setup', 'upload'] as const).filter((w) => line.includes(`name "${KEYS[w].name}"`)),
    );
    for (const which of wanted.slice(answered.keys)) {
      answered.keys++;
      makeKey(which, `${which.toUpperCase()}${String(answered.keys).padStart(10 - which.length, '0')}`);
    }
    if (person.makesApp && apple.of('apps').length === 0 && opened.some((p) => p.endsWith('/apps')))
      apple.add('apps', { bundleId: `${PREFIX}.phone` });
    for (const file of opened.filter((f) => REQUEST.test(f)).slice(answered.requests)) {
      answered.requests++;
      apple.sign(readFileSync(file, 'utf8'), person.choices.shift() ?? DEVELOPER_ID);
    }
    const ends = said.filter((line) => line.includes('Now end the key')).length;
    if (person.revokes && ends > answered.ends) {
      answered.ends = ends;
      for (const { id, which } of person.made) if (which === 'setup') apple.keys.delete(id);
    }
  };

  const outside: Outside = {
    ...{ gh: github.gh, repository: 'someone/thebot', keep, newer, downloads, folder: join(dir, 'setup') },
    say: (line) => void said.push(line),
    ask: (q) => {
      asked.push(q);
      if (q.includes('n waits for another key')) {
        const answer = person.unknown.shift();
        return answer === undefined ? Promise.reject(new Error('closed')) : Promise.resolve(answer);
      }
      if (q.includes('Issuer ID')) return Promise.resolve(` ${person.issuers.shift() ?? ISSUER}\n`);
      if (q.includes('when it is saved') && person.ticks.shift() === true)
        apple.tick('USERNOTIFICATIONS_TIMESENSITIVE');
      if (q.includes('lies in the group') && person.groups.shift() !== false)
        apple.group(basename(opened.at(-1) ?? ''));
      return Promise.resolve(q.includes('on the page?') ? (person.looks.shift() ?? '') : '');
    },
    hidden: (q) => Promise.resolve(person.pastes[q.includes('Anthropic') ? 'Anthropic' : 'OpenAI'] ?? ''),
    open: (what) => void opened.push('page' in what ? what.page : what.file),
    sleep: () => {
      act();
      return Promise.resolve();
    },
    leaveOut: (path) => void leftOut.push(path),
    at: { apple: apple.url, anthropic: at, openai: at },
  };
  return { apple, github, keep, newer, known, outside, person, said, asked, opened, leftOut, fileOf };
}

/** As it is expected of Apple today. */
export const strict: AppleStandIn['refuses'] = (type, a) => {
  if (a['certificateType'] === 'DEVELOPER_ID_APPLICATION_G2')
    return [403, 'FORBIDDEN_ERROR', 'Only the Account Holder'];
  if (type === 'bundleIdCapabilities' && a['capabilityType'] === 'USERNOTIFICATIONS_TIMESENSITIVE')
    return [409, 'ENTITY_ERROR', 'not a valid value'];
  return undefined;
};
