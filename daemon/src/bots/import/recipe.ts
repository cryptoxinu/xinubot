import type { Json, JsonObject } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import { XinuError } from '../../errors.ts';
import { Files } from '../../gateway/files.ts';
import type { BlobStore, Store } from '../../store/index.ts';
import { queueRecipe } from '../bot-proposals.ts';
import { MAX_NAME, isLine } from '../bot-file.ts';
import type { Home } from '../home-repo.ts';
import { isBotSlug, isSpace } from '../names.ts';
import type { Makers } from '../new-bot.ts';
import type { Proposals } from '../proposals.ts';
import { MAX_RECIPE_BYTES, type Skipped, folderOf, readRecipe } from '../recipe.ts';
import { type Importer, textOf } from './registry.ts';

/** The recipe itself, or the file that holds it, with the name and the spaces that the owner chose. */
interface RecipeInput {
  slug: string;
  /** In the place of the name in the recipe, which another bot may have. */
  name?: string;
  spaces: string[];
  recipe?: JsonObject;
  blob?: string;
}
const KEYS = ['slug', 'name', 'spaces', 'recipe', 'blob'];
const MOST_SKIPPED = 50;

function inputOf(body: JsonObject): RecipeInput {
  const { slug, name, spaces, recipe, blob } = body;
  const wrong = (field: string): never => {
    throw new XinuError('invalid_argument', `${field} is missing or wrong`, { field });
  };
  if (Object.keys(body).some((k) => !KEYS.includes(k))) wrong('input');
  if (!isBotSlug(slug)) return wrong('slug');
  if (name !== undefined && !(typeof name === 'string' && isLine(name, MAX_NAME))) return wrong('name');
  if (!Array.isArray(spaces) || spaces.length === 0 || new Set(spaces).size < spaces.length)
    return wrong('spaces');
  const all = spaces.filter(isSpace);
  if (all.length < spaces.length) return wrong('spaces');
  if ((recipe === undefined) === (blob === undefined)) return wrong('recipe');
  if (blob !== undefined && !(typeof blob === 'string' && /^[0-9a-f]{64}$/.test(blob))) return wrong('blob');
  if (recipe !== undefined && (typeof recipe !== 'object' || recipe === null || Array.isArray(recipe)))
    return wrong('recipe');
  return {
    ...{ slug, spaces: all },
    ...(name === undefined ? {} : { name }),
    ...(recipe === undefined ? {} : { recipe }),
    ...(blob === undefined ? {} : { blob }),
  };
}

export interface RecipeParts extends Makers {
  store: () => Store;
  blobs: () => BlobStore;
  repo: Home;
  proposals: () => Proposals;
}

/** A bot as a file (rule 28). Nothing of it runs, and nothing is fetched: it becomes one proposal. */
export const recipeImporter = (o: RecipeParts): Importer => ({
  kind: 'recipe',
  check(r, body, deviceId) {
    const { blob } = inputOf(body);
    const files = new Files({ store: o.store(), r, deviceId, now: o.clock.now() });
    if (blob !== undefined && files.held(blob) === null)
      throw new XinuError('not_found', 'no such file', { field: 'blob' });
  },
  async start(body, job) {
    const { slug, name, spaces, recipe, blob } = inputOf(body);
    const text =
      blob === undefined ? JSON.stringify(recipe) : await textOf(o.blobs(), blob, MAX_RECIPE_BYTES);
    const read = readRecipe(parsed(text));
    const made = folderOf(read.recipe, {
      ...{ slug, spaces, check: (path, t) => o.repo.check(path, t) },
      ...(name === undefined ? {} : { name }),
    });
    const skipped = first([...read.skipped, ...made.skipped]);
    const proposalId = o
      .store()
      .tx((t) =>
        queueRecipe(t, o, { ...{ bot: made.bot, spaces, skipped }, from: { blob: blob ?? sha256Hex(text) } }),
      );
    const { gettingStarted, plugins } = read.recipe;
    job.report(
      {
        ...{ proposalId, slug, leftOut: skipped as unknown as Json, gettingStarted },
        plugins: plugins as unknown as Json,
      },
      'ready',
    );
  },
});

/** The report and the proposal go to every device, and a file can have any number of wrong entries. */
const first = (all: readonly Skipped[]): Skipped[] =>
  all.length <= MOST_SKIPPED
    ? [...all]
    : [
        ...all.slice(0, MOST_SKIPPED),
        { what: 'the recipe', why: `${all.length - MOST_SKIPPED} more were left out` },
      ];

export function parsed(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new XinuError('invalid_argument', 'this is no JSON', { field: 'recipe' });
  }
}
