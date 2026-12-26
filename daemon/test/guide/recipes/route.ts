import { OWN, type Recipe, runs } from '../recipe.ts';

const ROUTE = 'POST /days/count';
const [ROUTES, CONTRACTS] = ['proto/schema/routes.json', 'docs/plan/07-contracts.md'];
const [USES, ASKED] = ['daemon/src/gateway/permissions.ts', 'daemon/src/gateway/under-question.ts'];
/** An example does not need a module of its own. */
const MODULE = 'daemon/src/views/module.ts';
const date = '{ "type": "string", "maxLength": 10 }';
const TYPES = `    "DaysCountRequest": {
      "type": "object",
      "additionalProperties": false,
      "required": ["clientOpId", "from", "to"],
      "properties": { "clientOpId": { "$ref": "common.json#/$defs/ClientOpId" }, "from": ${date}, "to": ${date} }
    },
    "DaysCountAnswer": {
      "type": "object",
      "additionalProperties": false,
      "required": ["days"],
      "properties": { "days": { "type": "integer" } }
    },
`;
const ENTRY = `    "${ROUTE}": {
      "auth": "device",
      "mutation": true,
      "request": { "$ref": "#/$defs/DaysCountRequest" },
      "response": { "$ref": "#/$defs/DaysCountAnswer" }
    },
`;
const HANDLER = `
      mount<RouteInput<DaysCountRequest>, DaysCountAnswer>('${ROUTE}', {
        handle: (_t, { body: { from, to } }) => ({
          status: 200,
          response: { days: (Date.parse(to) - Date.parse(from)) / 86_400_000 },
        }),
      });`;

export const route: Recipe = {
  name: 'route',
  own: {
    path: 'daemon/test/days/route.test.ts',
    text: `import assert from 'node:assert/strict';
import { test } from 'node:test';
import { wholeDaemon } from '../support/whole-daemon.ts';

test('days.count: the phone asks for the days, and gets them', async (t) => {
  const d = await wholeDaemon(t, []);
  const { days } = await d.phone.change('POST', '/days/count', { from: '2027-03-01', to: '2027-05-01' });
  assert.equal(days, 61);
});
`,
  },
  steps: [
    {
      says: ROUTES,
      does(tree) {
        tree.behind(ROUTES, '"$defs": {\n', TYPES);
        tree.behind(ROUTES, '"routes": {\n', ENTRY);
      },
      ...{ check: 'pnpm codegen:check', red: /route-missing.*days\/count/ },
    },
    {
      says: CONTRACTS,
      does: (tree) =>
        tree.behind(
          CONTRACTS,
          '| Route | Purpose |\n|---|---|\n',
          `| \`${ROUTE}\` | The days between two dates |\n`,
        ),
      ...{ check: 'pnpm codegen:check', red: /route-not-in-contracts.*days\/count/ },
    },
    { says: 'pnpm codegen', does: runs('codegen'), ...{ check: 'pnpm codegen:check', red: /stale/ } },
    {
      says: USES,
      does: (tree) => tree.behind(USES, /const USES: [^\n]*\{\n/, `  '${ROUTE}': 'write',\n`),
      ...{ check: 'pnpm typecheck', red: /permissions\.ts.*days\/count/ },
    },
    {
      says: ASKED,
      does: (tree) => tree.behind(ASKED, /export const WHILE_ASKED: [^\n]*\{\n/, `  '${ROUTE}': 'own',\n`),
      ...{ check: 'pnpm typecheck', red: /under-question\.ts.*days\/count/ },
    },
    {
      says: 'daemon/src/<part>/module.ts',
      does(tree) {
        tree.behind(MODULE, /^/, "import type { DaysCountAnswer, DaysCountRequest } from '@xinu/proto';\n");
        tree.behind(MODULE, /^/, "import { type RouteInput, mount } from '../routes.ts';\n");
        tree.behind(MODULE, '    wire(h: Host) {', HANDLER);
      },
      ...{ check: OWN, red: /not ok \d+ - days\.count/ },
    },
    {
      says: 'daemon/test/kept/more.ts',
      does: (tree) =>
        tree.behind(
          'daemon/test/kept/more.ts',
          /const steps: Record<[^\n]*\{\n/,
          "    days: () => phone.change('POST', '/days/count', { from: '2027-03-01', to: '2027-05-01' }),\n",
        ),
      ...{ check: 'kept.said', red: /a new route needs a call/ },
    },
  ],
};
