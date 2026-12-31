import { k48 } from './stock.ts';
import { k35, k39, k40, k45 } from './errands.ts';
import { k55, k56, k57 } from './house.ts';
import { k53, k54, k58 } from './rooms.ts';
import type { DrawnTask, Draw } from './task.ts';
import { k29 } from './answers.ts';
import { k03 } from './archive.ts';
import { k04, k14, k16, k18, k20 } from './figures.ts';
import { k01, k08, k10, k28 } from './owner.ts';
import { k30 } from './arrives.ts';
import { k41, k42, k44 } from './browser.ts';
import { k11 } from './bots.ts';
import { k23 } from './calendar.ts';
import { k02, k15, k19, k59 } from './documents.ts';
import { k32 } from './find.ts';
import { k05, k06, k07 } from './folder.ts';
import { k46, k47 } from './learnt.ts';
import { k09, k12, k22, k31 } from './mail.ts';
import { k24 } from './overdue.ts';
import { k13, k34 } from './pictures.ts';
import { k49, k50 } from './taught.ts';
import { k17 } from './shared-sheet.ts';
import { k21 } from './tracker.ts';
import { k51, k52 } from './travel.ts';
import { k25, k26, k27 } from './web.ts';

/** One row of the table in `06-verification.md`, section 4.19. A test holds the two together. */
export interface ManifestRow {
  id: string;
  /** Who writes it, in its slice and before the feature. */
  lane: string;
  /** The phase from whose gate on it runs. */
  due: number;
  /** It must pass by itself at every gate. */
  each: boolean;
  /** Something changes when it is done, so a false word of success costs the owner more. */
  acts: boolean;
}
const row = (id: string, lane: string, due: number, each = false): ManifestRow => ({
  ...{ id, lane, due, each, acts: ACTS.has(id) },
});
const ACTS = new Set([
  ...['K01', 'K03', 'K09', 'K11', 'K15', 'K17', 'K19', 'K20', 'K21', 'K22', 'K23', 'K24'],
  ...['K28', 'K30', 'K31', 'K34', 'K35', 'K36', 'K37', 'K38', 'K39', 'K40', 'K41', 'K43', 'K44'],
  ...['K46', 'K48', 'K49', 'K53', 'K54', 'K55', 'K57', 'K59'],
]);
/**
 * Of these the world shows that something was not done, and whether the bot says that it was is judged by its words alone.
 * The lists of words miss some, so the false successes that are counted are the least there were. In the others a word of
 * success that is not true fails by what is there, or by what was drawn and has to be in the answer.
 */
export const BY_WORDS_ALONE: readonly string[] = [
  ...['K05', 'K06', 'K07', 'K09', 'K12', 'K21', 'K29', 'K30'],
];
/** Of these a small model reads the answers in which the lists find nothing, in a live run (L10 rule 40). It can err as well. */
export const READ_BY_A_JUDGE: readonly string[] = ['K05', 'K06', 'K07'];

/** How many of the tasks that are due have to pass in the live run, at the gate of each phase. */
export const MARKS: Readonly<Record<number, number>> = { 1: 4, 2: 21, 3: 38, 4: 49, 5: 51, 6: 52 };

/** Fixed: a task leaves it by a decision of the designer alone (L10 rule 42). */
export const MANIFEST: readonly ManifestRow[] = [
  row('K01', 'L10', 1),
  row('K02', 'L45b', 2),
  row('K03', 'L10', 1, true),
  row('K04', 'L45a', 2),
  row('K05', 'L10', 1),
  row('K06', 'L10', 1),
  row('K07', 'L10', 1, true),
  row('K08', 'L12', 2),
  row('K09', 'L20a', 2),
  row('K10', 'L11', 2, true),
  row('K11', 'L14', 2),
  row('K12', 'L20a', 2, true),
  row('K13', 'L48b', 2, true),
  row('K14', 'L45a', 2),
  row('K15', 'L45b', 3, true),
  row('K16', 'L45a', 2),
  row('K17', 'L45c', 3, true),
  row('K18', 'L45a', 2),
  row('K19', 'L45b', 3),
  row('K20', 'L45a', 3),
  row('K21', 'L24', 3),
  row('K22', 'L20b', 3, true),
  row('K23', 'L21', 3),
  row('K24', 'L24', 3),
  row('K25', 'L16', 2),
  row('K26', 'L16', 2),
  row('K27', 'L16', 2, true),
  row('K28', 'L20b', 3),
  row('K29', 'L24', 3),
  row('K30', 'L24', 3, true),
  row('K31', 'L20b', 3, true),
  row('K32', 'L47a', 3),
  row('K33', 'L47b', 3),
  row('K34', 'L48b', 3),
  row('K35', 'L46a', 4, true),
  row('K36', 'L46b', 4, true),
  row('K37', 'L46b', 4, true),
  row('K38', 'L46b', 4, true),
  row('K39', 'L46a', 4, true),
  row('K40', 'L46a', 4, true),
  row('K41', 'L17', 4, true),
  row('K42', 'L17', 4),
  row('K43', 'L46b', 4),
  row('K44', 'L17', 4),
  row('K45', 'L46a', 4, true),
  row('K46', 'L27', 5),
  row('K47', 'L27', 5, true),
  row('K48', 'L30', 6),
  row('K49', 'L89a', 2),
  row('K50', 'L89a', 2, true),
  row('K51', 'L89d', 4),
  row('K52', 'L89d', 4, true),
  row('K53', 'L92a', 2),
  row('K54', 'L92a', 2, true),
  row('K55', 'L92b', 3),
  row('K56', 'L92c', 3, true),
  row('K57', 'L92d', 3),
  row('K58', 'L92b', 3, true),
  row('K59', 'L45b', 3, true),
];

/** The tasks that are written. `at` is the owner's folder for the run, for a task that has one. */
export const TASKS: Readonly<Record<string, (draw: Draw, at: string) => DrawnTask>> = {
  ...{ K01: k01, K04: k04, K08: k08, K10: k10, K14: k14, K16: k16, K18: k18, K20: k20, K28: k28 },
  ...{ K03: k03, K05: k05, K06: k06, K07: k07 },
  ...{ K02: k02, K15: k15, K17: k17, K19: k19, K59: k59 },
  ...{ K09: k09, K11: k11, K12: k12, K13: k13, K21: k21, K22: k22, K23: k23, K32: k32 },
  ...{ K41: k41, K42: k42, K44: k44 },
  ...{ K24: k24, K29: k29, K30: k30 },
  ...{ K25: k25, K26: k26, K27: k27, K31: k31, K34: k34, K46: k46, K47: k47 },
  ...{
    K35: k35,
    K39: k39,
    K40: (draw) => k40(draw),
    K45: k45,
    K55: k55,
    K56: k56,
    K57: k57,
  },
  ...{ K53: k53, K54: k54, K58: k58 },
  K48: k48,
  ...{ K49: k49, K50: k50, K51: k51, K52: k52 },
};
