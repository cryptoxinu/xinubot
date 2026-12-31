import type { BrowserService } from '../browser/types.ts';
import type { EngineSignals } from '../engine/types.ts';
import type { idMaker } from '../ids.ts';
import type { NewLogins } from '../gateway/new-logins.ts';
import type { Logger } from '../log.ts';
import type { Clock } from '../ports.ts';
import type { Mandates } from '../policy/mandates/index.ts';
import type { Grants } from '../policy/types.ts';
import type { BlobStore, Store } from '../store/index.ts';
import type { Answers } from '../trackers/answers.ts';
import { XinuError } from '../errors.ts';
import type { ToolContext } from '../tools/types.ts';
import type { Trackers } from '../trackers/module.ts';
import type { FormsKey } from './key.ts';
import type { ReadChat } from './chat-reader.ts';
import type { ReadPage } from './page-reader.ts';

/** What the parts of the errands share. Everything but the clock is there once the daemon is wired. */
export interface ErrandParts {
  clock: Clock;
  newId: ReturnType<typeof idMaker>;
  log: () => Logger;
  store: () => Store;
  blobs: () => BlobStore;
  browser: () => BrowserService;
  mandates: () => Mandates;
  grants: () => Pick<Grants, 'revoke'>;
  answers: () => Answers;
  trackers: () => Pick<Trackers, 'writeRecord'>;
  /** Where the password of a new account is kept. Null: this build has no vault for it, and the owner makes the account. */
  logins: () => Pick<NewLogins, 'keep'> | null;
  /** Reads the page after the last press as a person would. It can only take away what code took for a receipt. */
  reads: ReadPage;
  /** Reads a message before it goes into a chat. It can only bring it before the owner. */
  chats: ReadChat;
  /** The key of their digests. */
  key: FormsKey;
  signals: () => Pick<EngineSignals, 'reviewEnded'>;
  /** Its page is still open here. */
  hasTab: (id: string) => boolean;
  /** What was read of its page is not kept any longer. */
  forget: (id: string) => void;
}
export const TOOL = 'errand';

/** The id of the action. Whatever is done outside for a form has one. */
export function keyOf({ key }: ToolContext): string {
  if (key === undefined) throw new XinuError('tool_failed', 'this is no action');
  return key;
}
