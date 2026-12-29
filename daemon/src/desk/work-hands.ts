import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { mkdir, open, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { HelperParams, Labels, VmFileWhole } from '@xinu/proto';
import { type Downloads, MOST_OF_A_FILE, tooLarge } from '../engine/downloads.ts';
import { XinuError } from '../errors.ts';
import type { Helper } from '../helper/client.ts';
import type { Logger } from '../log.ts';
import { type FileOfMac, copyOf, isPlainName, keep } from './files.ts';
import { askGuest } from './guest-node.ts';
import type { Project } from './work-rows.ts';

/** Where a file for the account for work lies on its way, below `run/`. Xinu Host knows the place by itself. */
export const WORK_HANDS = 'mac-work';
/** The program of a vendor is larger than any file of the owner's. */
const MOST_OF_A_PROGRAM = 512 * 1024 ** 2;

export interface HandParts {
  /** The data folder. */
  folder: string;
  helper: () => Helper;
  log: () => Logger;
  allowance: () => Downloads | null;
  /** Throws while the disk has no room for more. */
  room(): void;
}
/** Writes a copy of the file to that place and says what it brings with it. */
export type Bring = (to: string) => Promise<{ name: string; bytes: number; sha256: string; labels: Labels }>;

const badName = (): XinuError =>
  new XinuError('invalid_argument', 'name one plain file, with no folder in front of it');

/**
 * Files into a project and out of it: only through its folders `in` and `out` (L60, rule 39). What comes out is judged here
 * on a copy that nobody else can write to, as each file from the other folder of that Mac is.
 */
export class WorkHands {
  readonly #p: HandParts;
  /** One at a time, so that a start can clear away what an earlier process has left. */
  #line: Promise<unknown> = Promise.resolve();

  constructor(p: HandParts) {
    this.#p = p;
  }

  async list(attempt: number, project: string): Promise<{ name: string; bytes: number }[]> {
    const { entries } = await askGuest(this.#p.helper(), 'vm.work_list', { attempt, project });
    return entries
      .filter((e) => e.kind === 'file' && isPlainName(e.name))
      .map(({ name, bytes }) => ({ name, bytes }));
  }

  /** Lays a copy into `in` and answers what it brings, so that the project carries it too. */
  put(attempt: number, project: string, bring: Bring): Promise<{ name: string; labels: Labels }> {
    return this.#withHand(async (hand, path) => {
      const { name, bytes, sha256, labels } = await bring(path);
      if (!isPlainName(name)) throw badName();
      if (bytes > MOST_OF_A_FILE) throw tooLarge();
      await this.#lay({ attempt, project, name, hand, bytes, sha256 });
      return { name, labels };
    });
  }

  /** The program of a vendor, as it lies here with its digests checked. No job can change it there. */
  async program(o: { attempt: number; project: string; name: string; from: string }): Promise<void> {
    await this.#withHand(async (hand, path) => {
      const file = await open(o.from, constants.O_RDONLY | constants.O_NOFOLLOW);
      try {
        const { size, sha256 } = await copyOf(file, path, MOST_OF_A_PROGRAM);
        const { attempt, project, name } = o;
        await this.#lay({ attempt, project, name, hand, bytes: size, sha256, program: true });
      } finally {
        await file.close();
      }
    });
  }

  /** Brings one file out of `out` into the quarantine. The workspace takes it from there with these labels. */
  async take(attempt: number, project: Project, runId: string, name: string): Promise<FileOfMac> {
    if (!isPlainName(name)) throw badName();
    this.#p.room();
    const allowance = this.#p.allowance();
    if (allowance === null) throw new XinuError('unsupported', 'there is no place for the files of a run');
    return allowance.take(runId, (most) =>
      this.#withHand(async (hand, path) => {
        const ask = { attempt, project: project.id, name, hand, most };
        const said: VmFileWhole = await askGuest(this.#p.helper(), 'vm.work_get', ask);
        if (said.bytes > most) throw tooLarge();
        const file = await keep(path, { ...allowance.place(runId, 'work'), name, most, said });
        return { ...file, labels: outOf(project.labels) };
      }),
    );
  }

  async #lay(o: HelperParams['vm.work_put']): Promise<void> {
    await askGuest(this.#p.helper(), 'vm.work_put', o);
  }

  #withHand<T>(work: (hand: string, path: string) => Promise<T>): Promise<T> {
    const mine = this.#line.then(async () => {
      const folder = join(this.#p.folder, 'run', WORK_HANDS);
      for (const left of await readdir(folder).catch(() => [] as string[]))
        await rm(join(folder, left), { recursive: true, force: true });
      await mkdir(folder, { recursive: true, mode: 0o700 });
      const hand = randomUUID();
      const path = join(folder, hand);
      try {
        return await work(hand, path);
      } finally {
        await rm(path, { recursive: true, force: true }).catch((e: unknown) =>
          this.#p.log().error('desk.work_files', e),
        );
      }
    });
    this.#line = mine.catch(() => undefined);
    return mine;
  }
}

/** What a program has written there is text from outside, whatever went in. */
export const outOf = (labels: Labels): Labels => ({ ...labels, untrusted: true });
