/**
 * Words by which most tools that write to other people name themselves. It is a guess by the name alone: a tool that is
 * called something else is missed, and the sheets say so (R-539). One word too many costs a tap, one too few a surprise.
 */
const TELLS = new RegExp(
  `^(?:${[
    ...['send', 'sent', 'resend', 'post', 'repost', 'crosspost', 'repl(?:y|ies|ied)', 'respond', 'answer'],
    ...[
      'invite',
      'invit(?:ing|ation)',
      'message',
      'messag(?:ing)',
      'msg',
      'publish',
      'publication',
      'share',
      'shar(?:ing)',
    ],
    ...[
      'mail',
      'email',
      'tweet',
      'retweet',
      'dm',
      'pm',
      'im',
      'sms',
      'mms',
      'fax',
      'chat',
      'ping',
      'alert',
      'mention',
    ],
    ...[
      'notify',
      'notif(?:y|ies|ied|ication)',
      'forward',
      'fwd',
      'comment',
      'react',
      'reaction',
      'upload',
      'broadcast',
    ],
    ...[
      'announce',
      'announc(?:ing|ement)',
      'submit(?:t(?:ed|ing))?',
      'submission',
      'deliver',
      'delivery',
      'transmit',
    ],
    ...['dispatch', 'contribute', 'review'],
  ].join('|')})(?:s|es|d|ed|ing)?$`,
);
/** The same words where a name joins them to another without a sign between, such as `sendmail` or `createpost`. */
const JOINED =
  /^(?:re)?send(?!er)|^(?:forward|publish|upload|broadcast|notif|tweet|invit|announc|reply)|(?:(?<!^g|^hot)mail|messages?|msg|sms|tweet|upload|comment|reply|invite|notification|notify)$|(?:create|new|make|add|write|blog|publish|submit)posts?$/;

/** The parts of a name: at each sign between, at each capital after a small letter, and at the end of an `SMS`. */
const partsOf = (name: string): string[] =>
  name
    .slice(0, 200)
    .normalize('NFKC')
    .replaceAll(/([\p{Ll}\p{N}])(\p{Lu})/gu, '$1 $2')
    .replaceAll(/(\p{Lu})(\p{Lu}\p{Ll})/gu, '$1 $2')
    .toLowerCase()
    .split(/[^\p{L}]+/u)
    .filter((part) => part !== '');

/** Whether the name of a tool sounds as if it told other people something. The sheet then begins with "Off". */
export const tellsOthers = (name: string): boolean =>
  partsOf(name).some((part) => TELLS.test(part) || JOINED.test(part));
