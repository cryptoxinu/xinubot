/**
 * What a release may hold, written down a second time on purpose: a change of an entitlement, a permission text or a
 * program has to be made here too, so that it is seen (SEC-164). `release-evidence.test.ts` holds both against each other.
 */
import { EMBEDDER_LIBRARIES, EMBEDDER_PROGRAM } from '../../tools/src/host-contents.ts';
import type { Fields } from './evidence-record.ts';

export const APPS = ['host', 'client'] as const;
export type App = (typeof APPS)[number];
export const APP_NAMES: Readonly<Record<App, string>> = { host: 'Xinu Host', client: 'Xinu Bot' };

export type RightsFile =
  'none' | 'Daemon.entitlements' | 'VM.entitlements' | 'XinuHost.entitlements' | 'Release.entitlements';
/** The entitlements of a program, by the file in `apps/` that signing takes them from. */
export const RIGHTS: Readonly<Record<RightsFile, (team: string, prefix: string) => Fields>> = {
  none: () => ({}),
  'Daemon.entitlements': () => ({ 'com.apple.security.cs.allow-jit': true }),
  'VM.entitlements': () => ({ 'com.apple.security.virtualization': true }),
  'XinuHost.entitlements': (team, prefix) => ({
    'com.apple.application-identifier': `${team}.${prefix}.host`,
    'com.apple.developer.team-identifier': team,
    'com.apple.security.application-groups': [`${team}.${prefix}`],
    'com.apple.security.automation.apple-events': true,
    'com.apple.security.personal-information.addressbook': true,
    'com.apple.security.personal-information.calendars': true,
    'keychain-access-groups': [`${team}.${prefix}.host`],
  }),
  'Release.entitlements': (team, prefix) => ({
    'com.apple.application-identifier': `${team}.${prefix}.client`,
    'com.apple.developer.team-identifier': team,
    'com.apple.security.app-sandbox': true,
    'com.apple.security.application-groups': [`${team}.${prefix}`],
    'com.apple.security.automation.apple-events': true,
    'com.apple.security.device.audio-input': true,
    'com.apple.security.files.user-selected.read-write': true,
    'com.apple.security.network.client': true,
    'com.apple.security.network.server': true,
    'com.apple.security.temporary-exception.apple-events': ['com.apple.Notes'],
    'keychain-access-groups': [`${team}.${prefix}.client`],
  }),
};

/**
 * What the chat app may hold and need not hold yet: all of it or nothing. A bot that reads or writes in Apple's Notes
 * needs both rights, for the app is in the sandbox (`docs/plan/spike-results/Notes.md`). Without the first macOS never
 * asks the owner, and without the second Notes is refused though the owner said yes. The exception names Notes and no
 * other app. The text is what macOS asks with. CHANGES 1415 brings the code: it moves these to `RIGHTS` and
 * `PERMISSIONS`, and this goes.
 */
export const FOR_NOTES = {
  rights: {
    'com.apple.security.automation.apple-events': true,
    'com.apple.security.temporary-exception.apple-events': ['com.apple.Notes'],
  },
  text: 'NSAppleEventsUsageDescription',
} as const;

/** Each set of rights that a program may be signed with. */
export function rightsOf(file: RightsFile, team: string, prefix: string): Fields[] {
  const always = RIGHTS[file](team, prefix);
  return file === 'Release.entitlements' ? [always, { ...always, ...FOR_NOTES.rights }] : [always];
}

export interface Program {
  /** What follows the prefix of the builder in its identifier. */
  id: string;
  rights: RightsFile;
}
const plain = (id: string): Program => ({ id, rights: 'none' });
const DAEMON = 'Contents/Resources/daemon';

/** Every program and library that is signed by itself, by its place in the app. */
export const PROGRAMS: Readonly<Record<App, Readonly<Record<string, Program>>>> = {
  host: {
    'Contents/MacOS/Xinu Host': { id: 'host', rights: 'XinuHost.entitlements' },
    'Contents/MacOS/xinu-docs': plain('docs'),
    'Contents/MacOS/xinu-guest': plain('guest'),
    'Contents/MacOS/xinu-link': plain('link'),
    'Contents/MacOS/xinu-media': plain('media'),
    'Contents/MacOS/xinu-place': plain('place'),
    'Contents/MacOS/xinu-stop': plain('stop'),
    'Contents/MacOS/xinu-vm': { id: 'vm', rights: 'VM.entitlements' },
    [`${DAEMON}/xinud`]: { id: 'daemon', rights: 'Daemon.entitlements' },
    [`${DAEMON}/embedder/${EMBEDDER_PROGRAM}`]: plain('embedder'),
    ...Object.fromEntries(
      EMBEDDER_LIBRARIES.map((name) => [
        `${DAEMON}/embedder/${name}`,
        plain(`embedder.${name.replace(/(\.0)?\.dylib$/, '')}`),
      ]),
    ),
  },
  client: { 'Contents/MacOS/Xinu Bot': { id: 'client', rights: 'Release.entitlements' } },
};

/** The permission texts that each app needs, and no other. */
export const PERMISSIONS: Readonly<Record<App, readonly string[]>> = {
  host: [
    'NSAppleEventsUsageDescription',
    'NSCalendarsFullAccessUsageDescription',
    'NSContactsUsageDescription',
    'NSLocalNetworkUsageDescription',
    'NSNetworkVolumesUsageDescription',
    'NSRemovableVolumesUsageDescription',
  ],
  client: ['NSAppleEventsUsageDescription', 'NSLocalNetworkUsageDescription', 'NSMicrophoneUsageDescription'],
};

/** Each set of permission texts that an app may have. */
export const textsOf = (app: App): (readonly string[])[] =>
  app === 'client' ? [PERMISSIONS.client, [...PERMISSIONS.client, FOR_NOTES.text]] : [PERMISSIONS[app]];

/** What only a build for tests holds. Each word stands in the source, so a search for it says something. */
export const STAND_INS = {
  'a signer in software': ['SoftwareVault', 'SoftwareHostSigner'],
  'a test address': ['relay.example.net', 'pension-alder.example'],
  'scripted data': ['FakeDaemon', 'TestSession', 'DemoConnections', 'XINU_DEMO', 'thr_01JZ00000000'],
  'a fixture key': ['MemoryIdentityStore', 'SoftwareHostKey'],
} as const;

/** The jobs of `release-mac.yml` whose logs are read: all that ran before the check. */
export const LOGS = [
  ...(['host_app_build', 'mac_client_build', 'directory_probe', 'host_app_questions', 'host_app'] as const),
] as const;
/**
 * The folder for scratch files on a machine of GitHub, which is thrown away after the job. No job runs anywhere else, and
 * an app from anywhere else has no proof of its build. The linker writes it into every program.
 */
export const ON_THE_RUNNER = /^\/var\/folders\//;

/** What the owner hands in after the trials: the settings of GitHub, and what was tried on the signed draft. */
export const BY_HAND = ['rooms', 'st69'] as const;

/** ST-69: where, with which build, and what the agent tries on both apps. */
export const PLACES = ['host', 'node'] as const;
export const BUILDS = ['published', 'updated', 'returned'] as const;
export const TRIES = ['click', 'type', 'script', 'link', 'capture', 'observe', 'other_target'] as const;
