import { type LinksOf, addressesIn } from '../web/address-record.ts';
import { partsOfKey } from './rows.ts';

/** The addresses in what a server has answered. They count as told by that server, and by nobody else (R-271). */
export const linksIn: LinksOf = ({ tool, result }) => {
  const from = `mcp:${partsOfKey(tool)?.server ?? ''}`;
  return result.content.flatMap((b) =>
    b.type === 'text' ? addressesIn(b.text).map((url) => ({ url, from })) : [],
  );
};
