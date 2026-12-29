import assert from 'node:assert/strict';
import { test } from 'node:test';
import { serviceCalled, isNamedIn } from '../../src/connections/names.ts';
import { issuePage, newIssues } from '../../src/connectors/more/issues.ts';
import type { Ask } from '../../src/web/http.ts';
import { readAutomation, runsADay } from '../../src/scheduler/automation.ts';
import { automation } from '../support/automations.ts';

for (const name of ['linear', 'sentry'] as const) {
  test(`${name}: notice accounts are separate from the service plug-in`, () => {
    const plugin = { id: 'mcp.' + name, name, aliases: [], kinds: [], available: true };
    const notices = { ...plugin, id: name + '_notices', name: name + ' notices' };
    assert.equal(serviceCalled('connect my ' + notices.name, [plugin]).is, 'none');
    assert.equal(isNamedIn('connect my ' + notices.name, plugin, []), false);
    assert.deepEqual(serviceCalled(notices.name, [plugin, notices]), { is: 'one', service: notices });
  });
  test(`${name}: first page is quiet, then one private firing, no tool or second firing`, async (t) => {
    const account = 'acc_01JZZZZZZZZZZZZZZZZZZZZZZ4';
    const a = automation({
      name: 'Issues',
      prompt: 'Read the issue.',
      trigger: {
        kind: 'event_source',
        source: { type: 'registered', name, params: { account } },
        state: 'new_items',
        extract: { type: 'text' },
        cooldown: 0,
      },
    });
    assert.equal(runsADay(a.trigger), 5);
    assert.throws(() => readAutomation({ ...a, tools: ['mail'] }));
    const credentials = {
      signal: t.signal,
      claims: () => null,
      entry: (k: string) => (k === 'token' ? 'mock' : 'sample'),
      token: () => assert.fail(),
    };
    const http = {
      ask({ url, headers, body }: Ask) {
        assert.equal(url.host, name === 'linear' ? 'api.linear.app' : 'sentry.io');
        assert.equal(headers?.['authorization'], name === 'linear' ? 'mock' : 'Bearer mock');
        if (name === 'linear') assert.doesNotMatch(String(body), /mutation/i);
        const issue = {
          id: '42',
          createdAt: '2026-02-03T00:00:00Z',
          firstSeen: '2026-02-03T00:00:00Z',
          title: 'Outside text',
          project: { id: '3' },
          status: 'unresolved',
          assignee: { id: '4' },
          state: { type: 'started' },
        };
        const result =
          name === 'linear'
            ? {
                data: {
                  viewer: {
                    id: '4',
                    organization: { id: '2' },
                    assignedIssues: { nodes: [issue], pageInfo: { hasNextPage: false } },
                  },
                },
              }
            : url.pathname.includes('/projects/')
              ? { id: '3', organization: { id: '2' } }
              : [issue];
        return Promise.resolve({ status: 200, headers: {}, body: Buffer.from(JSON.stringify(result)) });
      },
    };
    const page = await issuePage(http, name, credentials);
    const first = newIssues(name, account, 'personal', page, null, 0);
    assert.equal(first.firings.length, 0);
    const next = newIssues(name, account, 'personal', page, { started: 0, ids: [] }, 10);
    assert.equal(next.firings.length, 1);
    assert.equal(next.firings[0]?.labels.untrusted, true);
    assert.ok(!JSON.stringify(next.state).includes('Outside text'));
    assert.equal(newIssues(name, account, 'personal', page, next.state, 20).firings.length, 0);
  });
}
