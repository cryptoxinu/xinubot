import { existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Apple, AppleRefused, type StoreKey } from './apple.ts';
import { type Outside, appears, wait } from './outside.ts';

export const PAGE = 'https://appstoreconnect.apple.com/access/integrations/api';
const LOOK_MS = 2_000;
/** A new key can take a minute until Apple knows it, so the first question is not put at once. */
const NEW_MS = 10_000;
const LAST_LOOK = { every: 5_000, most: 15 * 60_000 };

/** The two keys, by the name that the person gives them. No program can read which access a key has. */
export const KEYS = {
  setup: { name: 'xinu-setup', access: 'Admin', use: 'is used here alone and ended before we are done' },
  upload: { name: 'xinu-ci', access: 'Developer', use: 'goes to GitHub, to hand in builds' },
} as const;
export type Which = keyof typeof KEYS;

interface Notes {
  issuer?: string;
  /** Apple has taken a key with this Issuer ID, so it is the one of the team that all is made in. */
  isProven?: boolean;
  /** The number of each key that this program has asked for and been given. */
  setup?: string;
  upload?: string;
  /** Keys that were made by mistake, and may still be valid at Apple. */
  wrong: string[];
  /** The key files that were there before a question. They belong to something else. */
  before?: string[];
}

/** What is known of the keys: numbers alone, in the folder that goes at the end. */
export class Keys {
  readonly #o: Outside;
  readonly #file: string;
  #notes: Notes = { wrong: [] };
  constructor(o: Outside) {
    this.#o = o;
    this.#file = join(o.folder, 'keys.json');
    if (existsSync(this.#file)) this.#notes = JSON.parse(readFileSync(this.#file, 'utf8')) as Notes;
  }
  #note(more: Partial<Notes>): void {
    this.#notes = { ...this.#notes, ...more };
    writeFileSync(this.#file, JSON.stringify(this.#notes), { mode: 0o600 });
  }

  async #issuer(): Promise<string> {
    for (;;) {
      const { issuer } = this.#notes;
      if (issuer !== undefined) return issuer;
      const typed = (await this.#o.ask('  Issuer ID (on that page above the list of keys, "Copy"): ')).trim();
      if (/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(typed)) this.#note({ issuer: typed });
      else this.#o.say('  That is no Issuer ID. It has five groups of letters and digits.');
    }
  }

  #path(id: string): string {
    return join(this.#o.downloads, `AuthKey_${id}.p8`);
  }
  #apple(key: StoreKey): Apple {
    return new Apple(key, this.#o.at.apple, (ms) => this.#o.sleep(ms));
  }

  /** The numbers of the keys whose files lie in Downloads. */
  #there(): string[] {
    try {
      return readdirSync(this.#o.downloads).flatMap((f) => /^AuthKey_([A-Z0-9]{10})\.p8$/.exec(f)?.[1] ?? []);
    } catch (e) {
      throw new Error(
        'Terminal may not look into Downloads: System Settings, Privacy & Security, Files and Folders, Terminal',
        { cause: e },
      );
    }
  }

  /** Asks for one key, and takes only a file that comes after the question. */
  async #fresh(which: Which): Promise<string> {
    const { name, access, use } = KEYS[which];
    // What came while the program was closed counts too, for the question had been put.
    if (this.#notes.before === undefined) this.#note({ before: this.#there() });
    this.#o.open({ page: PAGE });
    this.#o.say(
      `  Team Keys, Generate API Key or +: name "${name}", access "${access}", Generate. Then Download.`,
    );
    this.#o.say(`  This key ${use}.`);
    for (;;) {
      const { before = [] } = this.#notes;
      const id = await appears(
        this.#o,
        `The file of the key "${name}"`,
        () => Promise.resolve(this.#there().find((x) => !before.includes(x))),
        LOOK_MS,
      );
      this.#o.say(`  AuthKey_${id}.p8 has come.`);
      const answer = await this.#o.ask(
        `  Does ${id} stand beside "${name}" on the page? Return for yes, n for no: `,
      );
      if (!/^\s*n/i.test(answer)) {
        this.#o.leaveOut(this.#path(id));
        this.#note({ [which]: id });
        // The next question begins with a new look.
        delete this.#notes.before;
        this.#note({});
        return id;
      }
      this.#note({ before: [...before, id] });
      this.#o.say(`  Then that file is left alone. Waiting for the one of "${name}".`);
    }
  }

  async get(which: Which): Promise<StoreKey> {
    for (;;) {
      const old = this.#notes[which];
      const isThere = old !== undefined && existsSync(this.#path(old));
      const id = isThere ? old : await this.#fresh(which);
      if (!isThere) await this.#o.sleep(NEW_MS);
      const key = { id, issuer: await this.#issuer(), pem: readFileSync(this.#path(id), 'utf8') };
      try {
        // Every key of this kind may read the list of apps, whatever its access.
        await this.#apple(key).list('apps');
        this.#note({ isProven: true });
        this.#o.say(`  "${KEYS[which].name}": Apple knows it`);
        return key;
      } catch (e) {
        if (!(e instanceof AppleRefused)) throw e;
        if (e.status === 401) {
          await this.#unknown(which, id, e.message);
        } else {
          this.#o.say(`  Apple refuses the key ${id}: ${e.message}`);
          this.forget(which);
        }
      }
    }
  }

  /**
   * Apple takes this key not at all: it is new, or revoked, or of another team. An Issuer ID that is proven stays: with
   * one of each team both keys would work, and nobody would see that the certificates and the builds belong to two.
   */
  async #unknown(which: Which, id: string, why: string): Promise<void> {
    const { isProven = false } = this.#notes;
    this.#o.say(`  Apple does not know the key ${id} with this Issuer ID: ${why}`);
    this.#o.say(
      isProven
        ? '  It is of another team than the first key, or it was revoked, or it is a minute too new.'
        : '  A new key can take a minute. Else the Issuer ID is not of this team, or the key was revoked.',
    );
    if (isProven)
      this.#o.say('  Both keys have to come from one team. Its name is at the top right of the page.');
    const again = isProven ? 'tries the same key again' : 'tries again with a new copy of the Issuer ID';
    if (/^\s*n/i.test(await this.#o.ask(`  Return ${again}, n waits for another key: `))) this.forget(which);
    else if (!isProven) delete this.#notes.issuer;
  }

  /** This key is not used. The next one is asked for, and this one is named at the end. */
  forget(which: Which): void {
    const id = this.#notes[which];
    if (id === undefined) return;
    delete this.#notes[which];
    this.#note({ wrong: [...this.#notes.wrong, id] });
  }

  /**
   * Has the person end the key that may do all, and looks whether Apple still takes it. Undefined when it is seen to be
   * over; else what is left to do, for only this makes the sitting whole.
   */
  async end(): Promise<string | undefined> {
    const { setup, issuer, wrong } = this.#notes;
    const name = `"${KEYS.setup.name}"${setup === undefined ? '' : ` (${setup})`}`;
    const left = `revoke the key ${name} on the page ${PAGE}`;
    this.#o.open({ page: PAGE });
    this.#o.say(`  Now end the key that may do all: ${name}, Revoke. Only this one`);
    if (wrong.length > 0)
      this.#o.say(`  and those that were made by mistake, if they still stand there: ${wrong.join(', ')}.`);
    this.#o.say(`  "${KEYS.upload.name}" stays, and "${KEYS.upload.access}" has to stand beside it.`);
    if (setup === undefined || issuer === undefined || !existsSync(this.#path(setup))) {
      this.#o.say('  Its file is gone from Downloads, so nobody can look here whether Apple still takes it.');
      return left;
    }
    const apple = this.#apple({ id: setup, issuer, pem: readFileSync(this.#path(setup), 'utf8') });
    let isTaken = false;
    const isOver = async (): Promise<true | undefined> => {
      isTaken = false;
      try {
        await apple.list('apps');
        isTaken = true;
        return undefined;
      } catch (e) {
        // The Issuer ID is proven, so this is about the key and nothing else.
        if (e instanceof AppleRefused && e.status === 401) return true;
        throw e;
      }
    };
    if ((await wait(this.#o, isOver, LAST_LOOK)) === true) {
      this.#o.say(`  "${KEYS.setup.name}" does not work any more`);
      return undefined;
    }
    this.#o.say(
      isTaken
        ? '  Apple still takes it.'
        : '  Apple does not answer now, so nobody knows whether it is over.',
    );
    return left;
  }

  /** The files of the keys that this program asked for, and no other. */
  deleteFiles(): void {
    const { setup, upload, wrong } = this.#notes;
    for (const id of [setup, upload, ...wrong]) if (id !== undefined) rmSync(this.#path(id), { force: true });
  }
}
