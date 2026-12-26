import type { Condition, SignatureReason } from './asks.ts';

/** Every reason of the two lists has its sentence, also one that only a later lane registers. */
type Listed = `floor.${Condition | SignatureReason}`;

/**
 * The conditions of the floor (R-021) by id, each with the sentence that its card shows. A rule id is `floor.<id>`, or
 * the id itself for those of the duplicate check. Which list a condition is on stands in `asks.ts`.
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
  'floor.bulk_trash': 'This moves many things to the Trash, at once or today.',
  'floor.bulk_move': 'This moves many of your files at once, or today.',
  'floor.permanent_delete': 'This deletes for good.',
  'floor.lint_failed_twice': 'The draft failed its check twice.',
  'floor.desktop_commit': 'This sends, deletes or confirms something in an app.',
  'floor.automation': 'This makes or changes an automation.',
  'floor.package': 'This brings in a package that was not used before.',
  'floor.several_people': 'This goes to more than one person.',
  'floor.group': 'This goes to a group.',
  'floor.other_people': 'This does not go to exactly the people of the conversation it answers.',
  'floor.invitation': 'This answers an invitation, or changes who is invited.',
  'floor.text': 'This is a text message.',
  'floor.errand': 'This is the last step of an errand on a site.',
  'floor.crossing': 'This would take something from one space to another.',
  'floor.earlier_copy': 'An earlier copy may have gone.',
  'floor.install': 'This installs or connects something new.',
  'floor.more_authority': 'This would let a bot do more than before.',
  'floor.money': 'This is about real money.',
  'floor.sensitive': 'This would tell another bot something sensitive that it has not been told.',
  'floor.unknown': 'A rule for this action could not be read.',
  'floor.error': 'A rule for this action could not be read.',
  'dup.unresolved': 'An earlier copy may have gone.',
  'dup.other_text': 'Another message to the same place has no known result yet.',
  'dup.recent': 'The same was sent there within the last day.',
  'dup.other_target': 'The same request already sent something elsewhere.',
} as const satisfies Record<Listed, string> & Record<string, string>;

const sentences: Readonly<Record<string, string>> = {
  ...FLOOR_CONDITIONS,
  // No rule answers these any more. A card that was drawn with one of them is still open for a day.
  'floor.bulk_or_permanent_delete': 'This deletes for good, or many things at once.',
  'floor.shell_floor': 'This command can do more than it says.',
};
export const floorSentence = (ruleId: string): string =>
  sentences[ruleId] ?? 'This kind of action always needs your signature.';

/** The conditions that something the owner signed beforehand can answer. None: each asks for that exact action. */
const COVERED_AHEAD: ReadonlySet<string> = new Set();
/** The one place that answers whether a condition can be covered by anything but an approval of the exact action. */
export const signedAheadCovers = (ruleId: string): boolean => COVERED_AHEAD.has(ruleId);
