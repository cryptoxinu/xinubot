/**
 * The conditions of the floor (R-021) by id, each with the sentence that its card shows. A rule id is `floor.<id>`, or
 * the id itself for those of the duplicate check. Conditions that other lanes register bring ids of their own.
 */
export const FLOOR_CONDITIONS = {
  'floor.always_ask': 'You set this to always ask.',
  'floor.first_contact': 'Nothing was ever sent to this address before.',
  'floor.same_text': 'This text would reach a fifth person within a day.',
  'floor.crosses_spaces': 'This would take something from one space to another.',
  'floor.credential_release': 'This releases a stored sign-in.',
  'floor.automation_change': 'This makes or changes an automation.',
  'floor.new_bot': 'This makes a new bot.',
  'floor.enable_script': 'This lets a script run.',
  'floor.install_extension': 'This installs an extension.',
  'floor.bulk_or_permanent_delete': 'This deletes for good, or many things at once.',
  'floor.shell_floor': 'This command can do more than it says.',
  'floor.lint_failed_twice': 'The draft failed its check twice.',
  'floor.desktop_commit': 'This sends, deletes or confirms something in an app.',
  'floor.error': 'A rule for this action could not be read.',
  'dup.unresolved': 'An earlier copy may have gone.',
  'dup.other_text': 'Another message to the same place has no known result yet.',
  'dup.recent': 'The same was sent there within the last day.',
  'dup.other_target': 'The same request already sent something elsewhere.',
} as const satisfies Record<string, string>;

const sentences: Readonly<Record<string, string>> = FLOOR_CONDITIONS;
export const floorSentence = (ruleId: string): string =>
  sentences[ruleId] ?? 'This kind of action always needs your signature.';

/** The conditions that something the owner signed beforehand can answer. None: each asks for that exact action. */
const COVERED_AHEAD: ReadonlySet<string> = new Set();
/** The one place that answers whether a condition can be covered by anything but an approval of the exact action. */
export const signedAheadCovers = (ruleId: string): boolean => COVERED_AHEAD.has(ruleId);
