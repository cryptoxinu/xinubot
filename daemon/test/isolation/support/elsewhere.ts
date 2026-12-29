/**
 * The cases of ST-160 to ST-179 that are proven outside this folder, next to what they try, each with words of the name of
 * its test. `waiting.test.ts` looks for them, so that a test which is renamed or taken away is missed here. In the files of
 * the app the names are those of functions. What only a host can show stands in `waiting.ts`.
 */
export interface Proof {
  file: string;
  names: readonly string[];
}
const MAC = 'apps/mac/Packages/Installations/Tests';
const APP = 'apps/shared/Packages/XinuSync/Tests/XinuSyncTests';
const HOSTED = 'daemon/test/installation';
const HERE = 'daemon/test/isolation';

export const PROVEN: Readonly<Record<string, readonly Proof[]>> = {
  'ST-160': [
    { file: `${HERE}/apart.test.ts`, names: ['places:', 'relay:'] },
    { file: `${MAC}/WardenTests.swift`, names: ['heavy.one_at_a_time'] },
    { file: `${HOSTED}/level.test.ts`, names: ['heavy.one_at_a_time'] },
  ],
  'ST-161': [
    { file: `${HERE}/hosted.test.ts`, names: ['wrong daemon:'] },
    {
      file: `${APP}/SyncTests.swift`,
      names: ['anImpostorGetsNothingPrivate', 'aStreamThatNobodySignedIsNotRead'],
    },
  ],
  'ST-162': [
    { file: `${HERE}/hosted.test.ts`, names: ['ST-162'] },
    { file: `${HERE}/clash.test.ts`, names: ['led to the disk'] },
    { file: 'daemon/test/backup/destination.test.ts', names: ['claim.two_hosts', 'a folder of another key'] },
    { file: 'daemon/test/restore/refusals.test.ts', names: ['a folder with data', 'another key'] },
    { file: 'daemon/test/restore/crash.test.ts', names: ['restore.crash_matrix'] },
    { file: 'daemon/test/restore/crash-after.test.ts', names: ['restore.crash_matrix'] },
    { file: 'daemon/test/restore/purge-daemon.test.ts', names: ['restore.purged'] },
  ],
  'ST-163': [{ file: `${MAC}/WardenTests.swift`, names: ['warden.disk'] }],
  'ST-164': [
    {
      file: `${MAC}/WardenTests.swift`,
      names: ['level.steps', 'warden.stops_account', 'warden.leaves_others'],
    },
    { file: `${HOSTED}/hosted.test.ts`, names: ['level.gives_way'] },
    { file: `${HOSTED}/level.test.ts`, names: ['heavy.waiter_goes_on', 'level.unreadable_is_red'] },
  ],
  'ST-165': [{ file: `${MAC}/CommandTests.swift`, names: ['list.hostile_status', 'operator.own_refused'] }],
  'ST-166': [
    { file: `${MAC}/RemovalTests.swift`, names: ['remove.order', 'remove.resumes', 'remove.offline'] },
    { file: `${MAC}/RegistryTests.swift`, names: ['registry.rebind', 'registry.generation_once'] },
    { file: `${HOSTED}/recovery.test.ts`, names: ['retire.signed'] },
  ],
  'ST-167': [
    { file: `${HERE}/hosted.test.ts`, names: ['late push:'] },
    { file: 'daemon/test/push/seal.test.ts', names: ['none opens for another device'] },
  ],
  'ST-168': [
    { file: `${MAC}/RegistryTests.swift`, names: ['registry.own_untouched', 'registry.fail_closed'] },
    { file: `${MAC}/CommandTests.swift`, names: ['add.undo'] },
    { file: `${HOSTED}/hosted.test.ts`, names: ['registry.own_untouched', 'registry.fail_closed'] },
  ],
  'ST-170': [
    { file: `${HOSTED}/hosted.test.ts`, names: ['notice.list', 'notice.words_from_app', 'notice.ends'] },
    { file: `${HERE}/hosted.test.ts`, names: ['ST-170'] },
  ],
  'ST-171': [
    {
      file: `${MAC}/PlacingTests.swift`,
      names: [
        'place.needs_ready',
        'place.other_untouched',
        'place.unhealthy',
        'place.stopped_before',
        'place.power_cut',
      ],
    },
    { file: `${HOSTED}/way-back.test.ts`, names: ['ready.snapshot', 'place.back'] },
    { file: `${HOSTED}/recovery.test.ts`, names: ['ready.after_signature'] },
    { file: `${HERE}/life.test.ts`, names: ['isolation.hermetic, update'] },
  ],
  'ST-172': [
    { file: `${MAC}/WardenTests.swift`, names: ['hosted.unsupported'] },
    { file: `${HOSTED}/hosted.test.ts`, names: ['hosted.unsupported'] },
    { file: `${HOSTED}/own-part.test.ts`, names: ['local_model.off', 'ready.not_here'] },
  ],
  'ST-173': [{ file: `${HERE}/names.test.ts`, names: ['one_owner.schema'] }],
  'ST-174': [
    {
      file: `${APP}/OnePairingTests.swift`,
      names: [
        'aSecondCodeMeansUnpairFirst',
        'everyStepIsWrittenDownFirst',
        'changingTheMacSurvivesAnEndAtAnyStep',
      ],
    },
    { file: `${APP}/OnePairingTests.swift`, names: ['onePairingAtATime', 'aRestoredMacGetsNothing'] },
  ],
  'ST-175': [
    { file: `${HOSTED}/recovery.test.ts`, names: ['recovery.proof', 'recovery.on_phone', 'copy.carried'] },
    { file: `${APP}/HostedPairingTests.swift`, names: ['recovery.proof'] },
  ],
  'ST-177': [
    {
      file: `${HOSTED}/payer.test.ts`,
      names: ['payer.recorded', 'runtime.own_signin', 'no leave for unattended work'],
    },
  ],
  'ST-179': [
    { file: `${APP}/HostedPairingTests.swift`, names: ['join.invitation_only', 'join.wrong_window'] },
    { file: `${MAC}/CommandTests.swift`, names: ['invite.fields'] },
  ],
};
