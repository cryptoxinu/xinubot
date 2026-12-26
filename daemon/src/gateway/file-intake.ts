import type { Labels } from '@xinu/proto';
import type { FileWords, SealedFile } from '../bots/file-words.ts';
import { spacesOfFiles } from '../bots/file-spaces.ts';
import { botOf, spaceOf as spaceIn } from '../bots/home-paths.ts';
import { noticeThread } from '../engine/health.ts';
import type { Reader } from '../engine/rows.ts';
import type { Host } from '../host.ts';
import { idMaker } from '../ids.ts';
import type { Tx } from '../store/index.ts';
import { put } from '../redact/edits.ts';
import { standIn } from '../vault/chip.ts';
import { quoted, valuesIn } from '../vault/file-text.ts';
import { standsOf, writeFileItems } from '../vault/files.ts';
import type { Intake, Taken } from '../vault/intake.ts';
import { KINDS } from '../vault/kinds.ts';

interface Sealed extends SealedFile {
  taken: Taken;
  space: string;
}
export const VAULT_MOVED = 'vault_moved';

/** The owner's words that go into a file of `home/`: the same intake as for a message, and one quiet line of it. */
export class FileIntake implements FileWords {
  readonly #h: () => Host;
  readonly #intake: Intake;

  constructor(o: { host: () => Host; intake: Intake }) {
    this.#h = o.host;
    this.#intake = o.intake;
  }

  async take({ path, text }: { path: string; text: string }): Promise<Sealed> {
    const { store } = this.#h();
    const { inForce, stands, space } = store.readTx((r) => {
      const inForce = this.#h().port('homeRepo').view(r)?.read(path) ?? null;
      return { inForce, stands: standsOf(r, path, inForce), space: spaceOf(this.#spaces(r, path, text)) };
    });
    const taken = await this.#intake.take(
      {
        ...{ blocks: [{ type: 'text', text, inputKind: 'typed' }], space, thread: path },
        op: idMaker(this.#h().clock)('crd'),
      },
      { net: true, file: { path, stands, inForce } },
    );
    const out = textIn(taken);
    const clean = quoted(path, out);
    const values = valuesIn(this.#h().port('redactor'), path, text, inForce);
    const said = new Set(values.map((f) => text.slice(f.start, f.end)));
    return {
      ...{ path, text: clean, holds: taken.items.length > 0, taken, space },
      cleaned: (other, own = false) => (other === text ? clean : this.#named(path, other, said, own)),
    };
  }

  /**
   * Another version of the file: its values are named by their kind alone. A line of it is read as the owner's words only
   * for what was sealed just now, because nobody says which lines of an old skill are the owner's. `own`: that alone.
   */
  #named(path: string, text: string, said: ReadonlySet<string>, own: boolean): string {
    const redactor = this.#h().port('redactor');
    const isWord = (f: { start: number; end: number }): boolean => said.has(text.slice(f.start, f.end));
    const plain = valuesIn(redactor, path, text).filter((f) => !own || isWord(f));
    const mine = valuesIn(redactor, path, text, null).filter(
      (f) => isWord(f) && !plain.some((p) => p.start < f.end && f.start < p.end),
    );
    const found = [...plain, ...mine].sort((a, b) => a.start - b.start);
    const puts = found.map(({ start, end, kind }) => ({
      ...{ start, end, text: standIn(kind, KINDS[kind].title, {}) },
    }));
    return puts.length === 0 ? text : quoted(path, put(text, puts, []).text);
  }

  undo(f: SealedFile | undefined): Promise<void> {
    return this.#intake.undo((f as Sealed | undefined)?.taken);
  }

  write(t: Tx, f: SealedFile | undefined, { stays = false }: { stays?: boolean } = {}): void {
    if (f?.holds !== true) return;
    const { path, text, taken, space } = f as Sealed;
    const { clock } = this.#h();
    const spaces = this.#spaces(t, path, text);
    // What is of no chat is named in none, and a home without any chat has nobody to read it.
    const threadId = spaces?.length === 0 ? null : noticeThread(t, spaces ?? undefined);
    const source = idMaker(clock)('crd');
    const chips = writeFileItems(t, {
      ...{ source, path, space, items: taken.items, text: textIn(taken), clock },
      audit: this.#h().port('audit'),
    });
    if (threadId === null) return;
    const labels: Labels = {
      ...{ spaces: spaces?.length === 1 ? [...spaces] : [], private: false },
      ...{ untrusted: false, privateSources: [] },
    };
    t.putCard({
      ...{ id: source, kind: 'notice', threadId, createdBy: 'engine', labels },
      body: { code: VAULT_MOVED, text: lineOf(this.#whose(t, path), taken, stays), actions: ['ack'], chips },
    });
  }

  /** Whose file it is, in words that somebody understands who never saw `home/`. */
  #whose(t: Tx, path: string): string {
    const [bot, space] = [botOf(path), spaceIn(path)];
    if (bot !== null) {
      const known = this.#h().optional('botList')?.list(t) ?? [];
      return `${known.find((b) => b.slug === bot)?.name ?? bot}’s notes`;
    }
    if (space !== null) return `the notes about ${space}`;
    return path.startsWith('skills/') ? 'a skill' : 'the notes about you';
  }

  #spaces(r: Reader, path: string, text: string): string[] | null {
    const parts = { home: this.#h().port('homeRepo'), roster: this.#h().port('roster') };
    return spacesOfFiles(r, parts, [{ path, text }]);
  }
}

const textIn = ({ blocks: [b] }: Taken): string => (b?.type === 'text' ? b.text : '');
const spaceOf = (spaces: readonly string[] | null): string =>
  spaces?.length === 1 ? (spaces[0] ?? 'personal') : 'personal';

/** "I moved a password from Poppy’s notes to the vault." */
function lineOf(whose: string, { items }: Taken, stays: boolean): string {
  const kinds = [...new Set(items.map((s) => KINDS[s.kind].short))];
  const what = items.length === 1 ? (kinds[0] ?? '') : `${items.length} things`;
  const old = stays
    ? ` An older commit in the history of home/ still holds ${items.length === 1 ? 'it' : 'them'}.`
    : '';
  return `I moved ${what} from ${whose} to the vault.${old}`;
}
