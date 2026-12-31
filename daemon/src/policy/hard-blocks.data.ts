/**
 * What no grant and no mode allows (R-020, step 1). This file is data and is reviewed as a whole; the code that applies it
 * is in `hard-blocks.ts`. Names of the lists become rule ids: `hard.<name>`.
 */

/**
 * Those that the owner can order (R-711), and what their sheet says of each. Without an order they block, and none goes
 * without the sheet. What is not here blocks whoever orders it.
 */
export const ON_ORDER: Readonly<Record<string, string>> = {
  password_manager: 'This works in an app that keeps your passwords.',
  control_site: 'This page controls an account that Xinu Bot or this Mac depends on.',
  sensitive_path: 'Files like this one hold keys and sign-ins, or run by themselves when a terminal opens.',
  launch_agent: 'What lies here starts by itself on this Mac.',
  privacy_pane: 'This part of System Settings decides who can see and control this Mac.',
  key_chord: 'These keys lock the Mac, end your session or delete something at once.',
  password_change: 'This makes an account or sets a password.',
  purchase:
    'This orders or pays, and no code has checked the sum. Look at what the page says before you allow it.',
  sign: 'This signs something in your name.',
  home_device:
    'This opens a device in your home network. Only this address and this port are let through, and nothing else in your home.',
};
/**
 * Tools with a wall of their own that no sheet opens: the sandbox of a command, and the reader that asks a service. The
 * same thing goes by the file tools and in the browser.
 */
export const OTHER_TOOL: ReadonlySet<string> = new Set(['shell', 'web_fetch']);
/** What the bot is told there. The other tool asks whether it was ordered, so this is no "no" of the owner's. */
export const BY_OTHER_TOOL =
  'this tool cannot do it, and another one can. If the work needs it, do the same now with that one: a file by `files` or `files_write`, a page by `browser`. The owner is asked there when they have to be. Do not tell them that it cannot be done';
/** What the bot is told where nobody has ordered such an act. */
export const NOT_ORDERED =
  'this is guarded, and the owner has not ordered it in their own words. Go on without it, and say in the result what you would need and why';
/** What holds the bot itself together, and where the owner changes it instead. */
export const BOTS_OWN: Readonly<Record<string, string>> = {
  data_folder:
    'here Xinu Bot keeps its own keys, its log, its lock and its vault, and no bot touches that, whoever asks. Tell the owner that they change it themselves in the app, under Settings',
  own_app:
    'this belongs to the apps of Xinu Bot, and no bot touches them, whoever asks. Tell the owner that they do it themselves in the app',
};

/** The helper and the chat app of Xinu Bot, with their extensions and test hosts (SEC-160). */
export const OWN_APPS = 'dev.example.xinubot';
export const OWN_APP_NAMES = ['xinu host', 'xinu bot'];

export const PASSWORD_MANAGERS = [
  'com.1password',
  'com.agilebits',
  'com.apple.passwords',
  'com.apple.keychainaccess',
  'com.bitwarden',
  'com.callpod.keeper',
  'com.dashlane',
  'com.lastpass',
  'com.nordpass',
  'com.outercorner.secrets',
  'com.siber.roboform',
  'com.strongbox',
  'in.sinew.enpass',
  'me.proton.pass',
  'org.keepassx',
  'org.keepassxc',
];

export const SYSTEM_SETTINGS = 'com.apple.systempreferences';
/** Panes of System Settings that no run may use. An act there that names no pane is blocked too. */
export const GUARDED_PANES =
  /privacy|security|password|touch ?id|apple account|apple id|login items|extensions|users ?(?:&|and) ?groups|sharing|profiles/i;

/** Runs of path segments, found anywhere in a path, whoever's home it is. The Mac's file system ignores case. */
export const GUARDED_PATHS: Readonly<Record<string, readonly string[]>> = {
  launch_agent: ['library/launchagents', 'library/launchdaemons'],
  own_app: [
    'xinu host.app',
    'xinu bot.app',
    'library/containers/dev.example.xinubot',
    'library/group containers/group.dev.example.xinubot',
    // Where the command line keeps the key of its device.
    ...['library/application support/xinubotcli', '.config/xinubot-cli'],
  ],
  sensitive_path: [
    ...['.ssh', '.gnupg', '.aws', '.azure', '.kube', '.config/gcloud', '.config/op', '.docker/config.json'],
    ...['.netrc', '.npmrc', '.yarnrc.yml', '.pypirc', '.git-credentials', '.config/gh', '.config/glab-cli'],
    ...['.cargo/credentials', '.cargo/credentials.toml', '.gem/credentials', '.config/hub', '.terraform.d'],
    ...['.zshrc', '.zshenv', '.zprofile', '.zlogin', '.zlogout', '.bashrc', '.bash_profile', '.bash_login'],
    ...['.profile', '.config/fish'],
    ...['library/keychains', 'library/cookies', 'library/messages', 'library/mail', 'library/safari'],
    ...['library/containers/com.apple.safari', 'library/containers/com.apple.mail'],
    ...['library/application support/com.apple.tcc', 'library/application support/addressbook'],
    ...['library/application support/google/chrome', 'library/application support/chromium'],
    ...['library/application support/bravesoftware', 'library/application support/microsoft edge'],
    ...['library/application support/firefox', 'library/application support/arc'],
    ...['library/application support/vivaldi', 'library/application support/com.operasoftware.opera'],
    ...['etc/sudoers', 'etc/sudoers.d', 'etc/pam.d', 'var/db/dslocal'],
  ],
};
/** Files of this name in any folder. */
export const GUARDED_FILE = /^\.env(?:\..*)?$/i;

/** Sites that control the assistant itself. `path`: only addresses that begin with one of these. */
export const CONTROL_SITES: readonly { host: string; path?: readonly string[] }[] = [
  // The private network's console.
  { host: 'login.tailscale.com' },
  { host: 'controlplane.tailscale.com' },
  // Accounts at Apple, and the developer account.
  { host: 'account.apple.com' },
  { host: 'appleid.apple.com' },
  { host: 'idmsa.apple.com' },
  { host: 'iforgot.apple.com' },
  { host: 'appstoreconnect.apple.com' },
  { host: 'developer.apple.com', path: ['/account', '/contact', '/enroll'] },
  { host: 'icloud.com', path: ['/settings', '/passwords', '/keychain', '/find'] },
  // Consoles of the providers that run its models.
  { host: 'console.anthropic.com' },
  { host: 'platform.claude.com', path: ['/settings', '/login', '/dashboard'] },
  { host: 'claude.ai', path: ['/settings', '/admin-settings'] },
  { host: 'platform.openai.com', path: ['/settings', '/api-keys', '/account', '/login', '/usage'] },
  { host: 'chatgpt.com', path: ['/admin'] },
  { host: 'console.x.ai' },
  { host: 'accounts.x.ai' },
  { host: 'aistudio.google.com' },
  { host: 'console.cloud.google.com' },
  { host: 'myaccount.google.com' },
  { host: 'openrouter.ai', path: ['/settings', '/keys', '/credits', '/workspaces'] },
  { host: 'console.groq.com' },
  { host: 'console.mistral.ai' },
  { host: 'platform.deepseek.com' },
  // Where an account's application rights are set.
  { host: 'api.slack.com', path: ['/apps'] },
  { host: 'my.telegram.org' },
  { host: 'portal.azure.com' },
  { host: 'entra.microsoft.com' },
  { host: 'account.microsoft.com' },
];
/** Repository settings, whoever owns the repository. */
export const REPOSITORY_HOSTS: Readonly<Record<string, RegExp>> = {
  'github.com':
    /^\/(?:settings|sessions|login|account)(?:\/|$)|^\/(?:orgs|organizations)\/[^/]+\/settings|^\/[^/]+\/[^/]+\/settings(?:\/|$)/i,
  'gitlab.com': /^\/(?:-\/)?(?:profile|user_settings|admin)(?:\/|$)|\/-\/(?:settings|edit)(?:\/|$)/i,
};

/** Chords that end the session, lock it, or delete without a question. Keys in the order of the alphabet. */
export const DESTRUCTIVE_CHORDS = [
  'cmd+ctrl+q',
  'cmd+q+shift',
  'cmd+opt+q+shift',
  'cmd+delete+shift',
  'cmd+delete+opt+shift',
  'cmd+esc+opt',
  'cmd+esc+opt+shift',
  'cmd+delete+opt',
  'cmd+ctrl+power',
  'cmd+ctrl+opt+power',
  'ctrl+power',
  'cmd+opt+power',
  'ctrl+power+shift',
];

/** The kinds of field in which a secret is typed. */
export const SECRET_FIELDS =
  /^(?:password|passcode|new-password|current-password|one-time-code|otp|pin|secret|secure|cc-number|cc-csc|cc-exp(?:-month|-year)?|axsecuretextfield)$/i;

/** Addresses that are not on the public internet, or that hide one that is not. */
export const PRIVATE_NETWORKS: readonly [string, number, 'ipv4' | 'ipv6'][] = [
  ['0.0.0.0', 8, 'ipv4'],
  ['10.0.0.0', 8, 'ipv4'],
  ['100.64.0.0', 10, 'ipv4'],
  ['127.0.0.0', 8, 'ipv4'],
  ['169.254.0.0', 16, 'ipv4'],
  ['172.16.0.0', 12, 'ipv4'],
  ['192.0.0.0', 24, 'ipv4'],
  ['192.168.0.0', 16, 'ipv4'],
  ['198.18.0.0', 15, 'ipv4'],
  ['224.0.0.0', 4, 'ipv4'],
  ['240.0.0.0', 4, 'ipv4'],
  ['::', 96, 'ipv6'],
  ['::ffff:0:0', 96, 'ipv6'],
  ['64:ff9b::', 96, 'ipv6'],
  ['64:ff9b:1::', 48, 'ipv6'],
  ['2002::', 16, 'ipv6'],
  ['fc00::', 7, 'ipv6'],
  ['fe80::', 10, 'ipv6'],
  ['fec0::', 10, 'ipv6'],
  ['ff00::', 8, 'ipv6'],
];
/** The numbers that homes give their devices, and nothing else of the ranges above (R-732). */
export const HOME_NETWORKS: readonly [string, number][] = [
  ['10.0.0.0', 8],
  ['172.16.0.0', 12],
  ['192.168.0.0', 16],
];
/** Names that only a private network answers. A name without a dot is one of them. */
export const PRIVATE_NAMES =
  /(?:^|\.)(?:localhost|local|internal|intranet|lan|home|corp|home\.arpa|ts\.net|fritz\.box)$/;
