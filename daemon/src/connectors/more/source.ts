import type { JsonObject } from '@xinu/proto';
import { identityKey } from '../../connections/identity.ts';
import type { Reader } from '../../engine/rows.ts';
import { XinuError } from '../../errors.ts';
import type { Host } from '../../host.ts';
import { NOTICE_RUNS, isNoticeRuns } from '../../scheduler/automation.ts';
import type { TriggerSource } from '../../scheduler/triggers/port.ts';
import { readLabels } from '../../tools/account-answers.ts';
import { signedNotice } from '../github/approval.ts';
import type { GitHubEventWatch as Watch } from '../github/source.ts';
import { isObject } from '../shared/api-reader.ts';
import { masker } from '../shared/mask.ts';
import { connected } from './account.ts';
import { reportRefusal } from './failure.ts';
import { nextIssueCheck, resilientLook } from './recovery.ts';
import { type Page, type Service, issueKey, issuePage, names, newIssues } from './issues.ts';
import type { Transport } from './request.ts';

type Event = Watch['trigger'];
function choose(): never {
  throw new XinuError('invalid_argument', 'Choose a notices account and a daily limit from 1 to 20.');
}
function params(name: Service, t: Event) {
  if (t.source.type !== 'registered' || t.source.name !== name || t.filter?.length || t.state !== 'new_items')
    return choose();
  const p = t.source.params;
  const { account, selection } = p;
  const prior = isObject(selection) ? selection : {};
  const n = p['maxRunsPerDay'] ?? prior['maxRunsPerDay'] ?? NOTICE_RUNS.usual;
  if (
    !isNoticeRuns(n) ||
    typeof account !== 'string' ||
    !account ||
    Object.keys(p).some((k) => !['account', 'selection', 'maxRunsPerDay'].includes(k))
  )
    return choose();
  return { account, maxRunsPerDay: n, prior };
}
export function issueSource(h: Host, http: Transport, name: Service): TriggerSource<Event> {
  const service = name + '_notices';
  const current = (r: Reader, t: Event, space: string) => {
    const { account, prior } = params(name, t);
    const live = connected(r, service, account, space);
    if (
      prior['identity'] !== live.identity ||
      prior['label'] !== live.label ||
      !isNoticeRuns(prior['maxRunsPerDay'])
    )
      return choose();
    return { ...live, account };
  };
  const approved = (r: Reader, w: Watch) => {
    if (!signedNotice(h.port('triggerHost').p, r, w))
      throw new XinuError('policy_blocked', 'Sign this routine to start it.');
    return current(r, w.trigger, w.space);
  };
  async function read(w: Watch, signal: AbortSignal) {
    const { account, signIn } = h.store.readTx((r) => approved(r, w));
    const page = await h
      .port('connections')
      .use(
        account,
        w.space,
        async (c) => {
          const result = await issuePage(http, name, c);
          h.store.readTx((r) => {
            const live = approved(r, w);
            if (
              live.signIn !== signIn ||
              live.identity !== identityKey(r, { service, principal: result.principal })
            )
              return choose();
          });
          return result;
        },
        signal,
        signIn,
      )
      .catch((error: unknown) => reportRefusal(h.store, h.port('connections'), account, signIn, error));
    signal.throwIfAborted();
    return { account, page };
  }
  function confirmed(account: string, page: Page, keys: readonly string[]) {
    const as: Record<string, JsonObject> = {};
    const mask = masker(h.port('redactor'));
    for (const item of page.issues) {
      const key = issueKey(name, account, page, item.id);
      if (keys.includes(key)) as[key] = { service: name, id: item.id, title: mask(item.title).text };
    }
    return as;
  }
  return {
    everyMinutes: () => null,
    begin() {
      const started = h.clock.now();
      return { started, next: started };
    },
    nextAt: (_, state) => nextIssueCheck(state),
    prepare(t, space) {
      const { account, maxRunsPerDay } = params(name, t);
      const { identity, label } = h.store.readTx((r) => connected(r, service, account, space));
      const selection = { identity, label, maxRunsPerDay };
      return Promise.resolve({
        params: { account, selection },
        recheck: (r: Reader) => {
          if (connected(r, service, account, space).identity !== identity) choose();
        },
      });
    },
    check(r, w) {
      current(r, w.trigger, w.space);
    },
    describe(_, t) {
      const { prior, maxRunsPerDay } = params(name, t);
      const event = name === 'linear' ? 'an open issue is assigned to you' : 'a new unresolved issue appears';
      const label = typeof prior['label'] === 'string' ? prior['label'] : names[name];
      return `when ${event} at ${label}. Every 5 minutes, the first 1,000 issues. At most ${maxRunsPerDay} runs a day, with the issue title and no tools.`;
    },
    async poll(w, state, signal) {
      return resilientLook(state, h.clock.now(), signal, async () => {
        const { account, page } = await read(w, signal);
        return newIssues(name, account, w.space, page, state, h.clock.now());
      });
    },
    async confirm(w, keys, signal) {
      const { account, page } = await read(w, signal);
      const as = confirmed(account, page, keys);
      return { keys: Object.keys(as), as, labels: readLabels(w.space, [account]) };
    },
  };
}
