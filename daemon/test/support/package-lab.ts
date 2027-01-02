import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { PRESENT } from '../../src/access/rows.ts';
import type { ApprovedPackage } from '../../src/tools/packages/types.ts';
import type { Called } from '../../src/tools/types.ts';
import { words } from './core-tools.ts';
import type { AtWork } from './engine-start.ts';
import { manifests, wireAccess } from './full-access.ts';
import { PackageWeb } from './package-web.ts';
import { ruleIds } from './policy-table.ts';
import { type WebLab, webLab } from './web-lab.ts';

export interface PackageLab extends WebLab {
  from: PackageWeb;
  run: (w: AtWork, command: string, more?: JsonObject) => Promise<Called>;
  save: (w: AtWork, path: string, content: string) => Promise<Called>;
  /** This install came through with the owner's yes. `as`: the source that it came from, when that was another one. */
  had: (w: AtWork, command: string, as?: 'pip') => Promise<void>;
}
/** The real tools with the real way to the web, on made-up sources of packages. */
export async function packageLab(t: TestContext): Promise<PackageLab> {
  const x = await webLab(t, { wire: (h) => wireAccess(h, manifests(PRESENT)) });
  const lab: PackageLab = Object.assign(x, {
    from: new PackageWeb(x.web, () => x.p.clock.now()),
    run: (w: AtWork, command: string, more: JsonObject = {}) =>
      x.call(w, 'shell', { op: 'run', command, ...more }),
    save: (w: AtWork, path: string, content: string) =>
      x.call(w, 'files_write', { op: 'write', path, content }),
    had: async (w: AtWork, command: string, as?: 'pip') => {
      const c = await lab.run(w, command);
      const { id, target } = x.actionOf(c);
      await x.answer(w, c);
      // Where no job can run, the store says what it says after one that went well.
      const receipt = { level: 'read_back', at: x.p.clock.now(), ref: { exitCode: 0 } };
      const text = JSON.stringify(target);
      x.p.tx((r) =>
        r
          .prepare(`UPDATE actions SET state = 'confirmed', receipt = ?, target = ? WHERE id = ?`)
          .run([
            JSON.stringify(receipt),
            as === undefined ? text : text.replaceAll('"manager":"npm"', `"manager":"${as}"`),
            id,
          ]),
      );
    },
  });
  return lab;
}

/** What the card lists, all that comes along counted. */
export const comes = (x: PackageLab, c: Called): string[] => {
  assert.equal(c.wait?.needs, 'approval', words(c));
  return (x.actionOf(c).target['downloads'] as unknown as ApprovedPackage[])
    .map((p) => `${p.manager} ${p.name} ${p.version}`)
    .sort();
};
/** It waits for the owner because of what it installs, says what that really is, and offers no lasting yes. */
export function isAskedFor(x: PackageLab, c: Called, installs: readonly string[]): void {
  assert.equal(c.wait?.needs, 'approval', words(c));
  const a = x.actionOf(c);
  assert.ok(ruleIds(a.decision).includes('floor.install'), JSON.stringify(ruleIds(a.decision)));
  // The policy reads the packages that were asked for by their own names, and the card says what they bring along.
  const asked = installs.map((line) => {
    const [manager = '', name = '', version = ''] = line.split(' ');
    return { manager, name, version };
  });
  assert.deepEqual([a.facts.installs, a.target['installs']], [asked, installs]);
  const { body } = x.p.card(a.id);
  assert.deepEqual(body.choices, ['once', 'deny'], 'nothing stands for the next');
  for (const line of installs) assert.ok(JSON.stringify(body).includes(line), `the card says ${line}`);
}
