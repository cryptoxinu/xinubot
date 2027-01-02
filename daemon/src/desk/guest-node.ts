import type {
  ErrorCode,
  HelperMethod,
  HelperParams,
  HelperResults,
  InputEvent,
  VmFileEntry,
  VmActParams,
  VmAimed,
  VmFileWhole,
  VmLook,
  VmProgram,
  VmSight,
  VmTarget,
} from '@xinu/proto';
import { plainLine } from '../computers/status.ts';
import type { FrameMeta } from '../computers/types.ts';
import { XinuError } from '../errors.ts';
import type { Helper } from '../helper/client.ts';

/** The guest's screen, in points. Pictures may be packed smaller; places are always points of this. */
export const SCREEN_SIZE = { width: 1440, height: 900, scale: 1 } as const;
/** A larger picture is none: this screen packs to a fraction of it. */
export const PICTURE_MOST = 2 * 1024 ** 2;
const APP_NAME = 120;
const APPS = 20;
const JPEG = Buffer.from([0xff, 0xd8, 0xff]);

/** What a picture of the guest says about itself. `isSecret`: null while nobody inside can say. */
export interface GuestPicture {
  data: Uint8Array;
  isSecret: boolean | null;
  about: Pick<FrameMeta, 'origin' | 'cursor'>;
}
/** What of the owner's is still there, as the guest says it. Null: nobody inside can say. */
export interface GuestLeft {
  isSecret: boolean | null;
  hasOwnerApps: boolean | null;
}

/** While `MAC_HANDS` is off nothing but the owner's view reaches inside. */
export const handsWait = (): XinuError =>
  new XinuError('unsupported', "a bot cannot work in the bot's Mac yet; the owner can look and use it");

/** What a refusal from below is called here. Every other one is `tool_failed`. */
const SAYS: Partial<Record<ErrorCode, string>> = {
  unsupported: "This version cannot do that. Update Xinu Host and the bot's Mac.",
  permission_missing: 'Xinu Host denied permission. Ask the owner to check Permissions.',
  invalid_argument: "The bot's Mac could not read the request. Check the arguments.",
  not_found: "The item is missing from the bot's Mac. Check its name or job number.",
  conflict: "The bot's Mac is busy or the name is taken. Check what is running before trying again.",
  timeout: "The bot's Mac did not answer in time. Check what finished before trying again.",
  outcome_unknown: "The bot's Mac did not confirm the result. Check what changed before trying again.",
  node_offline: "The bot's Mac is offline. Wait for it to start.",
  owner_in_control: "the owner has the bot's Mac, so nothing begins there until they give it back",
  sandbox_unavailable:
    "The place for work in the bot's Mac is not closed as it should be. Ask the owner to restart that Mac.",
  too_large: "The bot's Mac cannot handle that much at once. Try a smaller request.",
};

/** Of a step of a bot alone. In the owner's own hand no field is shut. */
const SAYS_OF_A_STEP: typeof SAYS = {
  ...SAYS,
  permission_missing:
    "in the bot's Mac the switch for xinu-guest is off: the owner turns it on in System Settings, Privacy & Security, Accessibility",
  policy_blocked: 'this field takes a password, which only the owner types',
};

/** Of a refusal only its code counts. What it says may be a word of the guest's, so ours stands in its place. */
export async function askGuest<M extends HelperMethod>(
  helper: Helper,
  m: M,
  p: HelperParams[M],
  says = SAYS,
): Promise<HelperResults[M]> {
  try {
    return await helper.call(m, p);
  } catch (error) {
    const code = error instanceof XinuError ? error.code : 'tool_failed';
    const words = says[code];
    throw words === undefined
      ? new XinuError(
          'tool_failed',
          "The bot's Mac could not do this. Check its status and the result before trying again.",
        )
      : new XinuError(code, words);
  }
}

/** The name of an app as one plain line: it is the guest's own word, so it carries no address, no mark and no control. */
const appName = (said: string): string => plainLine(said, APP_NAME);
const appNames = (said: readonly string[]): string[] =>
  [...new Set(said.map(appName))].filter((name) => name !== '').slice(0, APPS);

/**
 * The guest as the daemon meets it: the calls of the namespace `vm` that a view and the one folder need, for one attempt
 * each. It is no node and holds no authority (R-586, point 15): what comes back is only ever shown, counted or refused.
 */
export class GuestNode {
  readonly #helper: Helper;

  constructor(helper: Helper) {
    this.#helper = helper;
  }

  #call<M extends HelperMethod>(m: M, p: HelperParams[M], says = SAYS): Promise<HelperResults[M]> {
    return askGuest(this.#helper, m, p, says);
  }

  // -- The picture

  async subscribe(look: VmLook): Promise<void> {
    await this.#call('vm.subscribe', look);
  }
  async want(look: VmLook): Promise<void> {
    await this.#call('vm.want', look);
  }
  async keyframe(attempt: number, look: number): Promise<void> {
    await this.#call('vm.keyframe', { attempt, look });
  }
  async close(attempt: number, look: number): Promise<void> {
    await this.#call('vm.close', { attempt, look });
  }
  /** Null: this is no picture of ours. */
  picture(p: HelperParams['daemon.mac_frame']): GuestPicture | null {
    const data = Buffer.from(p.data, 'base64');
    if (data.byteLength > PICTURE_MOST || !data.subarray(0, JPEG.length).equals(JPEG)) return null;
    const origin = appName(p.app ?? '');
    const { x, y } = p.cursor ?? { x: -1, y: -1 };
    return {
      ...{ data, isSecret: p.secure ?? null },
      about: { ...(origin === '' ? {} : { origin }), ...(isOnScreen(x, y) ? { cursor: { x, y } } : {}) },
    };
  }

  // -- The owner's control

  /** Resolves once nothing but the owner's view and input is under way inside. */
  async freeze(attempt: number, gen: number, frozen: boolean): Promise<void> {
    await this.#call('vm.freeze', { attempt, gen, frozen });
  }
  async input(attempt: number, event: InputEvent): Promise<void> {
    if ('x' in event && !isOnScreen(event.x, event.y))
      throw new XinuError('invalid_argument', 'this place is not on the screen');
    await this.#call('vm.input', { attempt, event });
  }
  async releaseAll(attempt: number): Promise<void> {
    await this.#call('vm.release_all', { attempt });
  }
  async left(attempt: number): Promise<GuestLeft> {
    const { secure, ownerApps } = await this.#call('vm.look_check', { attempt });
    return { isSecret: secure ?? null, hasOwnerApps: ownerApps ?? null };
  }
  async closeOwnerItems(attempt: number): Promise<void> {
    await this.#call('vm.close_owner_items', { attempt });
  }
  async note(attempt: number): Promise<{ before: string[]; after: string[] }> {
    const { before, after } = await this.#call('vm.note', { attempt });
    return { before: appNames(before), after: appNames(after) };
  }

  // -- The hands of a bot. `gen`: the control under which it has looked. Xinu Host refuses an older one (R-681).

  sight(attempt: number, gen: number, confirm?: VmTarget): Promise<VmSight> {
    return this.#call(
      'vm.sight',
      { attempt, gen, ...(confirm === undefined ? {} : { confirm }) },
      SAYS_OF_A_STEP,
    );
  }
  async programs(attempt: number, gen: number): Promise<VmProgram[]> {
    return (await this.#call('vm.programs', { attempt, gen }, SAYS_OF_A_STEP)).programs;
  }
  async launch(attempt: number, gen: number, program: string): Promise<void> {
    await this.#call('vm.launch', { attempt, gen, program }, SAYS_OF_A_STEP);
  }
  act(attempt: number, gen: number, step: Pick<VmActParams, 'target' | 'act'>): Promise<VmAimed> {
    return this.#call('vm.act', { attempt, gen, ...step }, SAYS_OF_A_STEP);
  }

  // -- The folder ~/Xinu. `files.ts` judges what these say.

  async files(attempt: number): Promise<VmFileEntry[]> {
    return (await this.#call('vm.file_list', { attempt })).entries;
  }
  /** `most`: Xinu Host counts what comes and stops there. */
  fetch(attempt: number, name: string, hand: string, most: number): Promise<VmFileWhole> {
    return this.#call('vm.file_get', { attempt, name, hand, most });
  }
  async lay(attempt: number, name: string, hand: string, whole: VmFileWhole): Promise<void> {
    await this.#call('vm.file_put', { attempt, name, hand, ...whole });
  }
}

const isOnScreen = (x: number, y: number): boolean =>
  x >= 0 && y >= 0 && x <= SCREEN_SIZE.width && y <= SCREEN_SIZE.height;

/** Why a guest that should be there cannot be reached: this Xinu Host has no view, or nobody inside answers. */
export function lostBy(error: unknown): ErrorCode {
  const isOld = error instanceof XinuError && ['unsupported', 'permission_missing'].includes(error.code);
  return isOld ? 'unsupported' : 'node_offline';
}
/** Nobody answered in time. Any other error is an answer. */
export const isSilence = (error: unknown): boolean =>
  error instanceof XinuError && ['timeout', 'outcome_unknown', 'node_offline'].includes(error.code);
