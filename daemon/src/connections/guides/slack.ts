import { LOOPBACK_PORTS } from '../oauth.ts';
import type { OAuthRequest, SetupGuide } from '../types.ts';
import { tryRegistration } from './registration.ts';

/** The addresses that Slack publishes for its sign-in. */
export const SLACK = {
  authorize: 'https://slack.com/oauth/v2/authorize',
  token: 'https://slack.com/api/oauth.v2.access',
  revoke: 'https://slack.com/api/auth.revoke',
} as const;
/** With PKCE a refresh token of Slack ends after so many days, and each renewal gives a new one. */
export const SLACK_LASTS_DAYS = 30;

/** Slack puts the rights of a person under a name of its own, and that person's tokens into an object of theirs. */
export const slackRequest = (scopes: string[]): OAuthRequest => ({
  endpoints: { authorize: SLACK.authorize, token: SLACK.token },
  loopbackHost: 'localhost',
  ...{ scopes, scopeParam: 'user_scope', tokensIn: 'authed_user', client: { kind: 'own_app' } },
});

/** Where Slack leads back to. Of the addresses of a computer itself its documentation takes `localhost` alone. */
const WAYS_BACK = LOOPBACK_PORTS.map((port) => `http://localhost:${port}`);
/** An app of the first versions has others, and Slack turns its sign-in away until these stand there too. */
const OLDER_APP = `under “OAuth & Permissions” its “Redirect URLs” must have ${WAYS_BACK.slice(0, -1).join(', ')} and ${WAYS_BACK.at(-1) ?? ''}`;

/** What the owner's workspace is asked to make: an app that acts as the owner, reads what `scopes` say, and has no bot. */
export const slackManifest = (scopes: readonly string[]): string =>
  JSON.stringify({
    display_information: { name: 'Xinu Bot' },
    oauth_config: {
      redirect_urls: WAYS_BACK,
      scopes: { user: scopes },
      pkce_enabled: true,
    },
    settings: { token_rotation_enabled: true, org_deploy_enabled: false, socket_mode_enabled: false },
  });

/** An app of one workspace: another workspace makes its own. */
export const slackGuide = (scopes: readonly string[]): SetupGuide => ({
  ...{ id: 'slack', name: 'Slack', ownedBy: 'organisation', serves: 'one_account' },
  ...{ minutes: 5, place: 'Slack’s page for your own apps', triesFirst: true },
  steps: [
    {
      kind: 'open',
      url: `https://api.slack.com/apps?new_app=1&manifest_json=${encodeURIComponent(slackManifest(scopes))}`,
      say: 'You see the question which workspace this is for. Choose yours and press “Next”.',
    },
    { kind: 'open', say: 'You see what the app may do, all filled in already. Press “Create”.' },
    {
      ...{ kind: 'enter', entry: 'client_id', secret: false },
      say: `You see the page of your new app. Copy what stands beside “Client ID” and paste it here. If you use an app that you made before, ${OLDER_APP}.`,
    },
    {
      ...{ kind: 'check', run: 'registration' },
      say: 'That was all. Press “Check”, and Xinu Bot asks Slack whether it knows the ID.',
    },
  ],
  check(entered, at) {
    if (!/^\d+\.\d+$/.test(entered['client_id'] ?? ''))
      return Promise.resolve(
        'This is something else. The “Client ID” is two numbers with a dot between them.',
      );
    return tryRegistration(at, slackRequest([...scopes]), entered, [
      [
        /invalid_client_id|bad_client_secret|invalid_client/,
        'Slack does not know this ID. Copy the “Client ID” again.',
      ],
      [/redirect_uri/, `This app does not lead back to Xinu Bot yet: ${OLDER_APP}.`],
    ]);
  },
});
