/**
 * The program of the reader as a test plays it: it answers on the socket in its first argument as llama-server does. It
 * writes to the file in its second argument how it was started and what it was asked, one line of JSON each.
 */
import { appendFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { endWithParent } from './orphan.ts';

endWithParent();

const [socket = '', notes = '', how = ''] = process.argv.slice(2);
const note = (x: object): void => appendFileSync(notes, `${JSON.stringify(x)}\n`);
note({ started: process.pid, args: process.argv.slice(2), env: Object.keys(process.env) });
if (how === 'ends') process.exit(3);

createServer((q, a) => {
  let body = '';
  q.setEncoding('utf8').on('data', (part: string) => (body += part));
  q.on('end', () => {
    if (q.url === '/health') return void a.end('{}');
    const { messages } = JSON.parse(body) as { messages: { role: string; content: string }[] };
    const asked = messages.at(-1)?.content ?? '';
    note({ asked });
    if (how === 'fails') return void a.writeHead(500).end(asked);
    a.end(JSON.stringify({ choices: [{ message: { content: `the answer to ${asked}` } }] }));
  });
}).listen(socket);
