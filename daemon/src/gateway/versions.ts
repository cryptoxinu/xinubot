import type { ProtocolRange } from '@xinu/proto';
import { PROTOCOL, type TooOld, tooOld } from '@xinu/proto/wire';
import { XinuError } from '../errors.ts';

const WORDS: Readonly<Record<TooOld, string>> = {
  client_too_old: 'this app is too old for Xinu Bot. Update the app',
  daemon_too_old: 'Xinu Bot is too old for this app. Update it at the Mac',
};

/** Null when the client speaks a version of ours; otherwise what it is told, with the version to reach (R-334). */
export function outside(client: ProtocolRange): { code: TooOld; error: XinuError } | null {
  if (client.min > client.max) throw new XinuError('invalid_argument', 'the range ends before it begins');
  const found = tooOld(client, PROTOCOL);
  if (found === null) return null;
  const { code, reach } = found;
  return { code, error: new XinuError(code, WORDS[code], { protocol: { ...PROTOCOL }, reach }) };
}
