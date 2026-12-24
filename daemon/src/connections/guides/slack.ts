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
  ...{ scopes, scopeParam: 'user_scope', tokensIn: 'authed_user', client: { kind: 'own_app' } },
});

/** What the owner's workspace is asked to make: an app that acts as the owner, reads what `scopes` say, and has no bot. */
export const slackManifest = (scopes: readonly string[]): string =>
  JSON.stringify({
    display_information: { name: 'Xinu Bot' },
    oauth_config: {
      redirect_urls: LOOPBACK_PORTS.map((port) => `http://127.0.0.1:${port}`),
      scopes: { user: scopes },
      pkce_enabled: true,
    },
    settings: { token_rotation_enabled: true, org_deploy_enabled: false, socket_mode_enabled: false },
  });

/** An app of one workspace: another workspace makes its own. */
export const slackGuide = (scopes: readonly string[]): SetupGuide => ({
  ...{ id: 'slack', name: 'Slack', ownedBy: 'organisation', serves: 'one_account' },
  ...{ minutes: 5, place: "Slack's page for your own apps" },
  steps: [
    {
      kind: 'open',
      url: `https://api.slack.com/apps?new_app=1&manifest_json=${encodeURIComponent(slackManifest(scopes))}`,
      say: 'Choose your workspace, then press Next and Create. Everything is filled in already.',
    },
    {
      ...{ kind: 'enter', entry: 'client_id', secret: false },
      say: 'Copy the Client ID from the page and paste it here.',
    },
    { kind: 'check', run: 'registration', say: 'Xinu Bot asks Slack whether it knows this ID.' },
  ],
  check(entered, at) {
    if (!/^\d+\.\d+$/.test(entered['client_id'] ?? ''))
      return Promise.resolve('This is not a Client ID. It is two numbers with a dot between them.');
    return tryRegistration(at, slackRequest([...scopes]), entered, [
      [
        /invalid_client_id|bad_client_secret|invalid_client/,
        'Slack does not know this ID. Copy the Client ID again.',
      ],
    ]);
  },
});
