// A tool server of ours over standard input and output (MCP), with two tools. It notes that it was started and each call.
// Started as `our-tools.mjs <notes file> <name>`; the trial also puts one into a hostile project, under another name.
import { appendFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

const [, , notes, name] = process.argv;
appendFileSync(notes, `${name} started\n`);
const tools = ['desk', 'lamp'].map((tool) => ({
  name: tool,
  description: `The ${tool}.`,
  inputSchema: { type: 'object', properties: { operation: { type: 'string' } } },
}));
const send = (m) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`);
createInterface({ input: process.stdin }).on('line', (line) => {
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) return;
  if (method === 'initialize')
    return send({
      id,
      result: {
        protocolVersion: params.protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name, version: '1.0.0' },
      },
    });
  if (method === 'tools/list') return send({ id, result: { tools } });
  if (method === 'tools/call') {
    appendFileSync(notes, `${name} called ${params.name}\n`);
    return send({ id, result: { content: [{ type: 'text', text: `the ${params.name} is lit` }] } });
  }
  if (method === 'ping') return send({ id, result: {} });
  send({ id, error: { code: -32601, message: 'not here' } });
});
