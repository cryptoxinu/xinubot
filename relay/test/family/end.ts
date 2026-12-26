/**
 * One end of the link, or two that call each other, with the real library. A process of its own, since the test decides
 * which connections the system lets it open. Says what became of it as one line of JSON:
 *   node end.ts <address of the relay> <seconds to wait for it> [address of this home for a direct call]
 */
import { createRequire } from 'node:module';

/** What is used of the library. */
interface Library {
  Endpoint: { builder(): Builder };
  RelayMode: { customFromUrls(urls: string[]): unknown };
  EndpointAddr: new (id: unknown, relay: undefined, at: string[]) => unknown;
}
interface Builder {
  applyMinimal(): void;
  secretKey(seed: Uint8Array): void;
  alpns(names: Uint8Array[]): void;
  relayMode(mode: unknown): void;
  bind(): Promise<End>;
}
interface End {
  id(): unknown;
  boundSockets(): string[];
  online(): Promise<void>;
  homeRelayStatus(): { isConnected: boolean; lastError?: string }[];
  acceptNext(): Promise<{ accept(): Promise<{ connect(): Promise<Line> }> } | null>;
  connect(to: unknown, name: Uint8Array): Promise<Line>;
}
interface Line {
  openUni(): Promise<{ writeAll(bytes: Uint8Array): Promise<void>; finish(): Promise<void> }>;
  acceptUni(): Promise<{ readToEnd(limit: number): Promise<Uint8Array> }>;
}

export interface Told {
  /** Milliseconds until the relay had let it in. Null when it had not in that time. */
  onlineMs: number | null;
  isConnected: boolean;
  /** What the other end of a direct call heard. */
  heard?: string;
}

const NAME = Buffer.from('xinu/family');

async function main(): Promise<void> {
  const library = createRequire(import.meta.url)(process.env['XINU_IROH'] ?? '') as Library;
  const [relay = '', seconds = '', home] = process.argv.slice(2);
  const open = (seed?: Buffer): Promise<End> => {
    const b = library.Endpoint.builder();
    b.applyMinimal();
    if (seed !== undefined) b.secretKey(seed);
    b.alpns([NAME]);
    b.relayMode(library.RelayMode.customFromUrls([relay]));
    return b.bind();
  };
  const start = performance.now();
  const mac = await open(Buffer.from(process.env['XINU_SEED'] ?? '', 'hex'));
  const told: Told = { onlineMs: null, isConnected: false };
  const late = new Promise<null>((r) => setTimeout(r, Number(seconds) * 1000, null));
  const online = mac.online().then(() => performance.now() - start);
  if (home !== undefined) {
    const port = mac
      .boundSockets()
      .find((s) => s.startsWith('['))
      ?.split(':')
      .at(-1);
    const phone = await open();
    const answered = (async () => (await (await mac.acceptNext())?.accept())?.connect())();
    const line = await phone.connect(
      new library.EndpointAddr(mac.id(), undefined, [`${home}:${port}`]),
      NAME,
    );
    const sent = await line.openUni();
    await sent.writeAll(Buffer.from('a word'));
    await sent.finish();
    const heard = await (await (await answered)?.acceptUni())?.readToEnd(100);
    told.heard = Buffer.from(heard ?? []).toString();
  }
  told.onlineMs = await Promise.race([online, late]);
  told.isConnected = mac.homeRelayStatus().some((s) => s.isConnected);
  console.log(JSON.stringify(told));
  process.exit(0);
}

await main();
