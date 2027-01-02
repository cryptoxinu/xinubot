import { SLACK_LASTS_DAYS, slackRequest } from '../../connections/guides/slack.ts';
import { ConnectionError } from '../../connections/oauth.ts';
import { changeRow } from '../../connections/rows.ts';
import type {
  Account,
  Allowed,
  AskService,
  ConnectionDescriptor,
  ConnectionReason,
  Credentials,
  Proved,
} from '../../connections/types.ts';
import { XinuError } from '../../errors.ts';
import { slackConversationKey } from '../../policy/slack-items.ts';
import type { Clock } from '../../ports.ts';
import type { Tx } from '../../store/index.ts';
import { textIn } from '../shared/api-reader.ts';
import type { MaskSecrets } from '../shared/mask.ts';
import { endAll } from './access.ts';
import { type SlackConnector, reasonIn } from './index.ts';
import { isConversation } from './types.ts';

/** What reading takes, and nothing that writes: the rest is asked for when the owner wants to post (rule 1). */
export const READ_SCOPES: readonly string[] = [
  ...['channels', 'groups', 'im', 'mpim'].flatMap((x) => [`${x}:history`, `${x}:read`]),
  ...['users:read', 'search:read'],
];
export const WRITE_SCOPES: readonly string[] = ['chat:write', 'reactions:write'];
const REVOKE = 'https://slack.com/api/auth.revoke';

export interface DescriptorParts {
  clock: Clock;
  slack: SlackConnector;
  mask: MaskSecrets;
  ask: () => AskService;
  /** Somebody may wait for new messages of an account that works again. */
  waited: () => void;
  forget: (t: Tx, account: string) => void;
}
interface Whose {
  team: string;
  teamId: string;
  user: string;
  userId: string;
  /** Null when Slack gave no address of its own. */
  url: string | null;
}

/** What stands between this account and being read, as Connections calls it. */
const failed = (e: unknown): unknown =>
  // Slack is busy, or refuses this for a reason of its own. That is no fault of the sign-in.
  reasonIn(e) === null && e instanceof XinuError && e.code === 'provider_error'
    ? new ConnectionError('server_unreachable')
    : e;

async function whose({ slack }: DescriptorParts, a: Account, c: Credentials): Promise<Whose> {
  try {
    const said = await slack.api.read(c, a.id, 'auth.test');
    const [teamId, userId] = [textIn(said, 'team_id'), textIn(said, 'user_id')];
    if (teamId === '' || userId === '') throw new ConnectionError('not_supported');
    const url = URL.parse(textIn(said, 'url'));
    const isSlack = url?.protocol === 'https:' && url.hostname.endsWith('.slack.com');
    return {
      ...{ teamId, userId, team: textIn(said, 'team') || teamId, user: textIn(said, 'user') || userId },
      url: isSlack ? url.origin : null,
    };
  } catch (e) {
    throw failed(e);
  }
}

/** One Slack workspace, as the owner sees it (rules 1 and 2). */
export function slackDescriptor(p: DescriptorParts): ConnectionDescriptor {
  return {
    ...{ id: 'slack', name: 'Slack', group: 'chat', accountKind: 'slack', route: 'built_in' },
    ...{ signIn: 'oauth', redirect: 'loopback', registration: 'slack' },
    signInLasts: { days: SLACK_LASTS_DAYS, counted: 'from_last_renewal' },
    can: { reads: ['your Slack conversations'], asks: ['posts a message', 'reacts to one'] },
    removeBy: 'open your workspace’s page of installed apps, choose Xinu Bot, and remove it.',
    isUntried: true,
    hasConversations: true,
    config: () => ({ conversations: [] }),
    oauth: (_a, use) => slackRequest([...READ_SCOPES, ...(use === 'read_write' ? WRITE_SCOPES : [])]),
    async granted(a, c, scopes, use): Promise<Allowed> {
      if (scopes !== null) {
        const wanted = [...READ_SCOPES, ...(use === 'read_write' ? WRITE_SCOPES : [])];
        return wanted.every((s) => scopes.includes(s)) ? 'yes' : 'no';
      }
      // Whether it may post is seen only by posting, so without the words of Slack nobody says yes to that.
      if (use === 'read_write') return 'unknown';
      try {
        await p.slack.joined(c, a);
        return 'yes';
      } catch (e) {
        return reasonIn(e) === 'more_access_needed' || reasonIn(e) === 'admin_must_approve'
          ? 'no'
          : 'unknown';
      }
    },
    async identity(a, c) {
      const { teamId, team, userId, user } = await whose(p, a, c);
      return {
        ...{ service: 'slack', tenant: teamId, principal: userId, shown: `${user} at ${team}` },
        organisation: team,
      };
    },
    async proof(a, c): Promise<Proved> {
      const { teamId, team, userId, user, url } = await whose(p, a, c);
      try {
        const { all } = await p.slack.joined(c, a);
        const named = all.find((x) => x.name !== '');
        const item = named === undefined ? 'You are in no conversation yet' : `#${p.mask(named.name).text}`;
        return {
          ...{ account: `${user} at ${team}`, item },
          keep: (t) =>
            void changeRow(t, p.clock, a.id, {
              config: { workspaceId: teamId, ownerUserId: userId, ...(url === null ? {} : { url }) },
            }),
        };
      } catch (e) {
        throw failed(e);
      }
    },
    async health(a, c): Promise<ConnectionReason | null> {
      try {
        await whose(p, a, c);
        return null;
      } catch (e) {
        const reason = reasonIn(e);
        if (reason !== null) return reason;
        throw e;
      }
    },
    catchUp() {
      p.waited();
      return Promise.resolve();
    },
    removing: (t, a) => p.forget(t, a.id),
    otherPerson(t, a) {
      p.forget(t, a.id);
      endAll(t, p.clock, a.id);
    },
    async choices(a, conversation) {
      // An id of Slack has a digit in it. DESIGN is what somebody types who looks for the channel of that name.
      const isName = conversation !== undefined && !(isConversation(conversation) && /\d/.test(conversation));
      const { items, isWhole } = isName
        ? await p.slack.find(a, conversation)
        : await p.slack.channelList(a, conversation, Infinity);
      const choices = items.map(({ id, name, kind, access, external }) => ({
        ...{ id, kind, title: kind.endsWith('dm') ? name : `#${name}`, access, external },
        setting: slackConversationKey(a.id, id),
      }));
      return { choices, incomplete: !isWhole };
    },
    async revoke(_a, c) {
      const { status, body } = await p.ask()({
        ...{ url: REVOKE, method: 'POST' },
        headers: { authorization: `Bearer ${await c.token()}` },
      });
      const said = typeof body === 'object' && body !== null && !Array.isArray(body) ? body : {};
      const isOver = ['token_revoked', 'invalid_auth', 'token_expired', 'account_inactive', 'not_authed'];
      if (status !== 200 || (said['ok'] !== true && !isOver.includes(textIn(said, 'error'))))
        throw new ConnectionError('server_unreachable');
    },
  };
}
