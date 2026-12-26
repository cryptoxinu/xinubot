import { type AddressInfo, type Socket, createServer } from 'node:net';
import type { TestContext } from 'node:test';
import { TLSSocket } from 'node:tls';
import type { FixtureWeb } from '../fixture-web.ts';

const ADDRESS = '45.20.0.5';
/** A mail that the server has taken: who gets it, as it was told, and its bytes without the dots of the way. */
export interface Handed {
  from: string;
  to: string[];
  raw: Buffer;
}
/** A server that takes mail in, as Apple's does on port 587: in the open until it is asked for a secret line. */
export class FakeSmtp {
  readonly taken: Handed[] = [];
  /** Every command, without a password. */
  readonly said: string[] = [];
  readonly users = new Map<string, string>();
  /** Says this in the place of its answer to a command that matches, once. Null: the line ends there. */
  readonly instead: { when: RegExp; say: string | null }[] = [];
  /** Told of each command before it is answered, and of the whole mail when its last line is here. */
  hears: (what: string) => void = () => undefined;
  offersTls = true;
  /** Said with the answer to STARTTLS, by somebody in between. */
  slipsIn = '';

  other(what: string): string | null | undefined {
    const at = this.instead.findIndex((x) => x.when.test(what));
    return at < 0 ? undefined : (this.instead.splice(at, 1)[0]?.say ?? null);
  }
}

export async function startSmtp(
  t: TestContext,
  web: FixtureWeb,
  o: { host?: string; port?: 465 | 587 } = {},
): Promise<FakeSmtp> {
  const { host = 'smtp.mail.me.com', port = 587 } = o;
  const fake = new FakeSmtp();
  const sockets = new Set<Socket>();
  const talk = (line: Socket, isSecret: boolean): void => {
    let have = '';
    let mail: { from: string; to: string[] } = { from: '', to: [] };
    let isText = false;
    let isIn = false;
    const say = (s: string): void => void line.write(`${s}\r\n`, 'latin1');
    const heard = (command: string): string | null => {
      const [verb = ''] = command.split(' ');
      if (/^ehlo$/i.test(verb))
        return `250-here\r\n250-SIZE 20000000\r\n${!isSecret && fake.offersTls ? '250-STARTTLS\r\n' : ''}250 AUTH PLAIN`;
      if (/^auth$/i.test(verb)) {
        if (!isSecret) return '538 not in the open';
        const [, name = '', password = ''] = Buffer.from(command.split(' ')[2] ?? '', 'base64')
          .toString()
          .split('\0');
        isIn = fake.users.get(name) === password;
        return isIn ? '235 welcome' : '535 5.7.8 no';
      }
      if (!isIn) return '530 who are you';
      const [, address = ''] = /<([^>]*)>/.exec(command) ?? [];
      if (/^mail from:/i.test(command)) mail = { from: address, to: [] };
      else if (/^rcpt to:/i.test(command)) mail.to.push(address);
      else if (/^data$/i.test(command)) {
        isText = true;
        return '354 go on';
      } else return '502 what';
      return '250 fine';
    };
    line.on('error', () => undefined);
    line.on('data', (d: Buffer) => {
      have += d.toString('latin1');
      for (;;) {
        if (isText) {
          const end = have.startsWith('.\r\n') ? 0 : have.indexOf('\r\n.\r\n') + 2;
          if (end < 2 && !have.startsWith('.\r\n')) return;
          const raw = Buffer.from(have.slice(0, end).replaceAll(/^\.\./gm, '.'), 'latin1');
          have = have.slice(end + 3);
          isText = false;
          fake.hears('the mail');
          const other = fake.other('the mail');
          // It has taken it, whatever it says of it.
          if (other === undefined || other === null || other.startsWith('2'))
            fake.taken.push({ ...mail, raw });
          if (other === null) return void line.destroy();
          say(other ?? '250 2.0.0 taken');
          continue;
        }
        const end = have.indexOf('\r\n');
        if (end < 0) return;
        const command = have.slice(0, end);
        have = have.slice(end + 2);
        fake.said.push(command.replace(/^(AUTH \w+).*/i, '$1'));
        fake.hears(command);
        const other = fake.other(command);
        if (other === null) return void line.destroy();
        if (other !== undefined) {
          say(other);
          continue;
        }
        if (/^starttls$/i.test(command) && !isSecret) {
          line.removeAllListeners('data');
          line.write(`220 go\r\n${fake.slipsIn}`, 'latin1');
          return talk(
            new TLSSocket(line, { isServer: true, key: web.identity.key, cert: web.identity.cert }),
            true,
          );
        }
        const answer = heard(command);
        if (answer !== null) say(answer);
      }
    });
  };
  const server = createServer((s) => {
    sockets.add(s);
    s.on('error', () => undefined);
    s.on('close', () => sockets.delete(s));
    const line = port === 465 ? new TLSSocket(s, { isServer: true, ...web.identity }) : s;
    talk(line, port === 465);
    line.write('220 here\r\n');
  });
  await new Promise<void>((resolve) => server.listen({ host: '127.0.0.1', port: 0 }, resolve));
  web.net.names.set(host, [ADDRESS]);
  web.net.places.set(`${ADDRESS}:${port}`, (server.address() as AddressInfo).port);
  t.after(async () => {
    for (const s of sockets) s.destroy();
    await new Promise((resolve) => server.close(resolve));
  });
  return fake;
}
