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
  'floor.invitation': 'Other people are invited to this event, and they hear of it.',
  'floor.shared_calendar': 'Others can see what is in this calendar, or nobody could tell who does.',
  'floor.answers_invitation': 'This answers an invitation in your name.',
  'floor.leaves_list':
    'This asks a mailing list to take you off, and tells it that somebody reads this mailbox.',
  'floor.house_guarded': 'This opens a way into your home, or switches on what heats.',
  'floor.whole_series': 'This makes, changes or deletes a whole series.',
  'floor.many_events': 'This is about more than 20 events at once.',
  'floor.no_way_back': 'This cannot be undone from here.',
  'floor.hidden_text': 'Somebody is added who gets a text that is hidden from bots and from this card.',
  'floor.hidden_people': 'Somebody is in this event whom the service does not name, and they hear of it.',
  'floor.books_room': 'A room or a thing is booked with this event.',
  'floor.second_one': 'Nobody knows yet whether the first of these was made, and this makes one more.',
  'floor.new_site': 'This bot has no login of yours at this site yet.',
  'floor.ends_login': 'This ends your login at this site.',
  'floor.text': 'This is a text message.',
  'floor.telegram': 'This goes out over Telegram, which can read it.',
  'floor.health_or_money': "This tells of somebody's health or money.",
  'floor.text_signature': 'Open the app to sign this text.',
  'floor.errand': 'This is the last step of an errand on a site.',
  'floor.crossing': 'This would take something from one space to another.',
  'floor.earlier_copy': 'An earlier copy may have gone.',
  'floor.install': 'This installs or connects something new.',
  'floor.more_authority': 'This would let a bot do more than before.',
  'floor.money': 'This is about real money.',
  'floor.sensitive': 'This would tell another bot something sensitive that it has not been told.',
  'floor.speaks_of_itself':
    'This text speaks of a bot or an assistant that writes for you. Change it, or send it as it is.',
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
