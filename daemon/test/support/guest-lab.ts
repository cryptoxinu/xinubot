import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import type { DeviceKind } from '@xinu/proto';
import type { Computer } from '../../src/computers/computer.ts';
import type { ComputerId } from '../../src/computers/types.ts';
import { GuestFiles } from '../../src/desk/files.ts';
import { GuestNode } from '../../src/desk/guest-node.ts';
import { MacLife } from '../../src/desk/lifecycle.ts';
import { MacSource, macId } from '../../src/desk/source.ts';
import { type ComputerLab, type Eye, type Take, computerLab } from './computer-lab.ts';
import { settle } from './fake-clock.ts';
import { FakeGuest } from './fake-guest.ts';
import { FakeMac, FakeProxy, FakeRoom } from './fake-mac.ts';

export const MAC: ComputerId = macId('work');

export interface GuestLab {
  lab: ComputerLab;
  mac: FakeMac;
  room: FakeRoom;
  guest: FakeGuest;
  life: MacLife;
  source: MacSource;
  files: GuestFiles;
  readonly computer: Computer;
  /** The owner keeps it always ready, so "Sleep" is a rest. */
  isKept: boolean;
  /** The owner's tap, up to the desktop. */
  wake(): Promise<void>;
  /** Another device of the owner's in front of the Mac. */
  device(kind?: DeviceKind): Eye;
  take(eye: Eye, o?: Take): Promise<void>;
  /** A picture in every capture that runs. How many are still wanted. */
  paint(words: string): Promise<number>;
}

/** The real gate, socket and signatures on the source `mac`, with the real life of a simulated guest. */
export async function guestLab(t: TestContext): Promise<GuestLab> {
  const guest = new FakeGuest();
  type Parts = Pick<GuestLab, 'mac' | 'room' | 'life' | 'source' | 'files'>;
  // Of the present process: a crash makes them anew.
  const got: Partial<Parts> = {};
  const the = <K extends keyof Parts>(k: K): Parts[K] => {
    const part = got[k];
    assert.ok(part, `${k} is there`);
    return part;
  };
  const lab = await computerLab(t, {
    wire(h) {
      const { clock } = h;
      const mac = new FakeMac(clock);
      const room = new FakeRoom();
      const node = new GuestNode(guest);
      const life = new MacLife({
        ...{
          clock,
          log: h.log,
          admission: room,
          proxy: new FakeProxy(),
          machine: mac,
          kept: { failures: 0 },
        },
        isPaused: () => false,
        onState: () => got.source?.look(),
        onBroken: () => undefined,
      });
      const files = new GuestFiles({
        ...{ node, life: () => life, computers: () => h.optional('computers') },
        // Known once the daemon stands.
        get folder() {
          return guest.root;
        },
        room: () => undefined,
      });
      const source = new MacSource({
        ...{ clock, log: () => h.log, node, files, life: () => life },
        wanted: () => undefined,
        isKept: () => x.isKept,
      });
      Object.assign(got, { mac, room, life, source, files });
      h.extend('computers', (c) => c.add(source));
    },
  });
  guest.root = lab.x.dir.root;
  const x: GuestLab = {
    ...{ lab, guest, isKept: false },
    get mac() {
      return the('mac');
    },
    get room() {
      return the('room');
    },
    get life() {
      return the('life');
    },
    get source() {
      return the('source');
    },
    get files() {
      return the('files');
    },
    get computer() {
      return lab.computers.get(MAC);
    },
    async wake() {
      guest.restarted();
      await lab.computers.start(MAC);
      if (x.mac.guest !== null) x.mac.reach('ready');
      await lab.clock.advance(1000);
    },
    device: (kind = 'phone') => lab.device({ kind, at: MAC }),
    take: (eye, o = {}) => eye.take({ computer: MAC, gen: eye.gen, ...o }),
    async paint(words) {
      const wanted = [...guest.looks.keys()].filter((n) => {
        const isWanted = x.source.frame(guest.frame(n, words));
        // As Xinu Host does it.
        if (!isWanted) guest.looks.delete(n);
        return isWanted;
      });
      await settle();
      return wanted.length;
    },
  };
  await x.life.look('work');
  await settle();
  return x;
}
