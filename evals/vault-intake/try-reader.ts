/** `node try-reader.ts <socket> dev|kept`: code, then the reader, on the messages of `corpus-reader.ts`. */
import { request } from 'node:http';
import { HOW, question } from '../../daemon/src/vault/reader/ask.ts';
import { marks } from '../../daemon/src/vault/reader/marks.ts';
import { contextOf, recognise } from '../../daemon/src/vault/recognise.ts';
import { suspect } from '../../daemon/src/vault/suspect.ts';
import { CHECK_CASES } from './corpus-check.ts';
import { CASES } from './corpus.ts';
import { READER_CASES } from './corpus-reader.ts';

const [socket = '', set = 'dev'] = process.argv.slice(2);
const ask = (how: string, said: string): Promise<{ text: string; ms: number }> =>
  new Promise((ok, no) => {
    const from = performance.now();
    const q = request({ socketPath: socket, path: '/v1/chat/completions', method: 'POST', headers: { 'content-type': 'application/json' } }, (r) => {
      const parts: Buffer[] = [];
      r.on('data', (b: Buffer) => parts.push(b));
      r.on('end', () => ok({ text: JSON.parse(Buffer.concat(parts).toString()).choices[0].message.content, ms: performance.now() - from }));
    });
    q.on('error', no);
    q.end(JSON.stringify({ messages: [{ role: 'system', content: how }, { role: 'user', content: said }], temperature: 0, max_tokens: 200, chat_template_kwargs: { enable_thinking: false } }));
  });
type One = { id: string; text: string; before?: string; cut: readonly string[] };
const cases: readonly One[] =
  set === 'check' ? CHECK_CASES : [...READER_CASES, ...CASES.map((c) => ({ ...c, set: `old-${c.set}` }))].filter((x) => x.set === set);
for (const c of cases) {
  const before = c.before === undefined ? undefined : contextOf(c.before, recognise(c.before));
  const finds = recognise(c.text, before);
  const code = finds.map((f) => c.text.slice(f.start, f.end));
  const sus = suspect(c.text, before);
  const handed = code.length > 0 || sus;
  const a = handed ? await ask(HOW, question({ text: c.text, ...(before === undefined ? {} : { before: c.before }) })) : null;
  console.log(JSON.stringify({ id: c.id, text: (c.before ? `[[${c.before}]] ` : '') + c.text, cut: c.cut, code, handed, a: a === null ? undefined : marks(c.text, a.text, finds).filter((f) => f.field !== 'user').map((f) => c.text.slice(f.start, f.end)).join('\n'), said: a?.text, kinds: a === null ? [] : marks(c.text, a.text, finds).map((f) => f.kind + '.' + f.field), ms: Math.round(a?.ms ?? 0) }));
}
