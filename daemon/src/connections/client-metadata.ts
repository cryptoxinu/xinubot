import type { Http } from '../web/http.ts';
import { XinuError } from '../errors.ts';
import { LOOPBACK_PORTS } from './oauth.ts';

/**
 * Where the project publishes the document by which a server knows this program without a registration (rule 37). Null:
 * there is no such address yet, so no server is told of one, and a server that takes new programs registers this one.
 * With an address `site/oauth/client.json` is that document, letter by letter, and a test holds them together.
 */
export const DOCUMENT_ADDRESS: string | null = null;

const ANSWER_MS = 10_000;
const MOST_BYTES = 16 * 1024;

/** The document. It names itself by its address and holds no secret, for whoever reads it can say that they are us. */
export const documentAt = (address: string): string =>
  `${JSON.stringify(
    {
      client_id: address,
      client_name: 'Xinu Bot',
      redirect_uris: LOOPBACK_PORTS.map((port) => `http://127.0.0.1:${String(port)}`),
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
    },
    null,
    2,
  )}\n`;

/** Our own document, looked at before each sign-in that names it. */
export class ClientDocument {
  readonly address: string | null;
  readonly #http: Http;

  constructor(http: Http, address: string | null = DOCUMENT_ADDRESS) {
    [this.#http, this.address] = [http, address];
  }

  /**
   * Whether exactly the document of this build stands at this address now. Whoever could change it there could send the
   * answer of a sign-in to themselves, so a single other letter counts as no document.
   */
  async isPublished(address: string): Promise<boolean> {
    if (address !== this.address) return false;
    try {
      const { status, body } = await this.#http.ask({
        ...{ url: new URL(address), headers: { accept: 'application/json' } },
        ...{ signal: new AbortController().signal, totalMs: ANSWER_MS, maxBytes: MOST_BYTES },
        asker: { credentialId: 'connections' },
      });
      return status === 200 && body.equals(Buffer.from(documentAt(address)));
    } catch (e) {
      if (e instanceof XinuError && e.code !== 'paused') return false;
      throw e;
    }
  }
}
