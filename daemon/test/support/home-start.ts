import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { type Actor, Home, type HomeFile } from '../../src/bots/home-repo.ts';
import { DEVICE, type TempStore, tempStore } from './temp-store.ts';

export const OWNER: Actor = { kind: 'owner', deviceId: DEVICE };

export interface HomeTest extends TempStore {
  root: string;
  home: Home;
  /** An edit of the owner. */
  edit(...files: HomeFile[]): ReturnType<Home['commit']>;
  /** What a new process sees. */
  again(): Home;
}

/** `home/` alone, on the real store. */
export function homeStart(t: TestContext, o: { room?: () => boolean } = {}): HomeTest {
  const s = tempStore(t);
  const root = join(s.dir.root, 'home');
  const make = (): Home =>
    new Home({ store: () => s.store, clock: s.clock, newId: s.newId, root, room: o.room ?? (() => true) });
  const h: HomeTest = Object.assign(s, {
    ...{ root, home: make() },
    edit: (...files: HomeFile[]) => h.home.commit({ verb: 'edit', files, actor: OWNER, origin: 'owner' }),
    again: () => (h.home = make()),
  });
  return h;
}
