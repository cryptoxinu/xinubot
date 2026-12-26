import { existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Apple, AppleRefused, type StoreKey } from './apple.ts';
import { type Outside, appears, wait } from './outside.ts';

const PAGE = 'https://appstoreconnect.apple.com/access/integrations/api';
const LOOK_MS = 2_000;
const LAST_LOOK = { every: 5_000, most: 15 * 60_000 };

/** The two keys, by the name that the person gives them. No program can read which access a key has. */
export const KEYS = {
  setup: { name: 'xinu-setup', access: 'Admin', use: 'is used here alone and ended before we are done' },
  upload: { name: 'xinu-ci', access: 'Developer', use: 'goes to GitHub, to hand in builds' },
} as const;
export type Which = keyof typeof KEYS;

interface Notes {
  issuer?: string;
  /** The number of each key that this program has asked for and been given. */
  setup?: string;
  upload?: string;
  /** Keys that were made with the wrong access and are still valid at Apple. */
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
      const id = old !== undefined && existsSync(this.#path(old)) ? old : await this.#fresh(which);
      const key = { id, issuer: await this.#issuer(), pem: readFileSync(this.#path(id), 'utf8') };
      try {
        // Every key of this kind may read the list of apps, whatever its access.
        await this.#apple(key).list('apps');
        this.#o.say(`  "${KEYS[which].name}": Apple knows it`);
        return key;
      } catch (e) {
        if (!(e instanceof AppleRefused)) throw e;
        if (e.status === 401) {
          this.#o.say(`  Apple does not know the key ${id} with this Issuer ID: ${e.message}`);
          this.#o.say('  A new key can take a minute. Copy the Issuer ID once more.');
          delete this.#notes.issuer;
        } else {
          this.#o.say(`  Apple refuses the key ${id}: ${e.message}`);
          this.forget(which);
        }
      }
    }
  }

  /** This key was made with the wrong access. The next one is asked for, and this one is named at the end. */
  forget(which: Which): void {
    const id = this.#notes[which];
    if (id === undefined) return;
    delete this.#notes[which];
    this.#note({ wrong: [...this.#notes.wrong, id] });
  }

  /** Has the person end the key that may do all, and looks whether Apple still takes it. */
  async end(): Promise<void> {
    const { setup, issuer, wrong } = this.#notes;
    if (setup === undefined || issuer === undefined || !existsSync(this.#path(setup))) return;
    const apple = this.#apple({ id: setup, issuer, pem: readFileSync(this.#path(setup), 'utf8') });
    const isOver = async (): Promise<true | undefined> => {
      try {
        await apple.list('apps');
        return undefined;
      } catch (e) {
        if (e instanceof AppleRefused && e.status === 401) return true;
        throw e;
      }
    };
    this.#o.open({ page: PAGE });
    this.#o.say(`  Now end the key that may do all: "${KEYS.setup.name}" (${setup}), Revoke. Only this one`);
    if (wrong.length > 0) this.#o.say(`  and those that were made by mistake: ${wrong.join(', ')}.`);
    this.#o.say(`  "${KEYS.upload.name}" stays, and "${KEYS.upload.access}" has to stand beside it.`);
    if ((await wait(this.#o, isOver, LAST_LOOK)) === true)
      this.#o.say(`  "${KEYS.setup.name}" does not work any more`);
    else
      this.#o.say(
        `  STILL OPEN: Apple still takes "${KEYS.setup.name}". Revoke it on that page; nothing waits for it.`,
      );
  }

  /** The files of the keys that this program asked for, and no other. */
  deleteFiles(): void {
    const { setup, upload, wrong } = this.#notes;
    for (const id of [setup, upload, ...wrong]) if (id !== undefined) rmSync(this.#path(id), { force: true });
  }
}
