import type { JsonObject } from '@xinu/proto';
import { XinuError } from '../errors.ts';
import { type PlugInPart, type ReadOptions, type ReadServer, readServer, slugOf } from './config.ts';

/** A server as the plug-in that is installed names it, with the folder of the files that the owner has signed. */
export interface PlugInServer {
  root: string;
  given: JsonObject;
  part: PlugInPart;
}
export interface PlugInServers {
  /** `name`: as the page of the plug-in shows it. Null: there is no such server, or the plug-in is off. */
  server(id: string, name: string): Promise<PlugInServer | null>;
}

const isObject = (v: unknown): v is JsonObject => typeof v === 'object' && v !== null && !Array.isArray(v);
const FIELDS = new Set(['plugIn', 'hosts']);

/**
 * What the app hands over for a server of a plug-in: which one, and where on the web it may go beside what its set-up
 * names. All else is read from the files that the owner has signed, and nothing of it from the app.
 */
export async function fromPlugIn(
  plugIns: PlugInServers | null,
  given: JsonObject,
  o: Pick<ReadOptions, 'isSecret'>,
): Promise<ReadServer & { root: string; part: PlugInPart }> {
  const { plugIn, hosts = [] } = given;
  const isWhole = Object.keys(given).every((k) => FIELDS.has(k));
  if (!isWhole || !isObject(plugIn) || !Array.isArray(hosts) || !hosts.every((x) => typeof x === 'string'))
    throw new XinuError('invalid_argument', 'this names no server of a plug-in', { field: 'definition' });
  const { id, server } = plugIn;
  const found =
    typeof id === 'string' && typeof server === 'string' ? await plugIns?.server(id, server) : null;
  if (found === null || found === undefined)
    throw new XinuError('not_found', 'this plug-in is not installed now, or has no such program', {
      field: 'definition',
    });
  const { root, given: setUp, part } = found;
  const read = readServer(slugOf(part.id, part.server), setUp, { ...o, guest: { plugIn: part, hosts } });
  return { ...read, root, part };
}
