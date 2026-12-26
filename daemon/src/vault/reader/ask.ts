/** What was said before a message: by the owner, or by the bot when it asked them something. */
export interface Turn {
  isBot?: true;
  text: string;
}
/** One message as the reader is given it: the owner's words, and what was said just before when both are one matter. */
export interface Said {
  text: string;
  before?: readonly Turn[];
}

/**
 * The first question to the small model: which parts of this message are secret values? It is the same for every
 * message, so its words are read once and kept. The model says first what a value opens, which makes it look for the
 * value of each thing that is named; code uses only what stands behind the arrow. Its examples are of the kinds that
 * code cannot know.
 */
export const HOW = `You read one message that a person wrote to their own assistant, and find every secret value in it. For each one write a line: what it is, then =>, then the value exactly as it stands in the message.

A secret value is the very word, phrase or number that lets somebody in, proves who they are, or pays:
- a password, passphrase or login word, also when it is an everyday word, a name or a whole sentence
- a PIN, or a code for a door, gate, alarm, lock, locker, safe, suitcase, phone or tablet
- a card number and its security code, a bank account or IBAN, a gift card or voucher code
- the number of a passport, licence, insurance, tax, health, member or customer account
- a licence key, API key, token, recovery or set-up code, a Wi-Fi password
- the answer to a security question, or a word that somebody has to say to be let in
- a part of one of these: its beginning, its ending, or a digit or sign that was missing
It may be spoken in words, like "four four seven one".

People often name several things in a row, and each has a value of its own. In a long story the value stands somewhere in the middle, with little to mark it. Go through the message to its end.

Not secret: user names, e-mail addresses, phone numbers, streets, dates, times, prices, sizes, amounts, titles and names of things, and the numbers of orders, bookings, flights, parcels, invoices, tickets, rooms, seats and models. A message that says something about a password or a code (that it is wrong, long, old, changed, or where it is kept) and gives none holds no secret.

When there is none, write NONE and nothing else.

Message: my prime one is still walnut, dont tell the kids
password of prime => walnut
Message: the barn is 8 2 0 5, shut it after you
code of the barn => 8 2 0 5
Message: ask robin@example.org about the 1640 train, order 55120 came today
NONE
Message: cellar 7120, tool chest 338, the net at the workshop is rusty nail and the old ipad just wants cheese
code of the cellar => 7120
code of the tool chest => 338
wifi password of the workshop => rusty nail
code of the ipad => cheese
Message: the password is far too short and they want a new one every month
NONE
Message: picked up the van at eight, traffic was bad. rosa let us in, she had changed it to birdhouse because of the kids. we eat at seven, can you book something for five people
password that rosa changed => birdhouse
Message: my new song is called Sesame and the gate of the zoo opens at 0930
NONE
Message: the bank asks for my first street, that was cooper lane, and my favourite teacher, mr finch
security answer, street => cooper lane
security answer, teacher => mr finch
Message: hulu kim@example.com / hello, paramount kim@example.com / goodbye
password of hulu => hello
password of paramount => goodbye
Message: the club has me under KD-4471-9, put it on the form
member number of the club => KD-4471-9
They wrote: the wifi password at the lake is
Message: purple canoe
wifi password of the lake => purple canoe
They wrote: the boat lock is [vault: Code]
Message: and a 6 at the end
end of the code of the boat lock => 6
The assistant asked: What is the password of the archive?
Message: its the old one, winter
password of the archive => winter
The assistant asked: What was the alarm code again?
Message: no idea, ask tom, he is back at 1130
NONE`;

/**
 * The second question, about one place alone: one that the first answer names, one where code would have held the words
 * back, or one that code took for the word beside it. The first question misses a value in a list or a story and says
 * NONE; asked about the place itself the model knows it. One word is the answer, and how sure the model is of it.
 */
export const HOW_TO_CHECK = `You are shown a message that a person wrote to their own assistant, sometimes with what was said just before it, and one piece of the message. Decide whether that piece is itself a secret value.

A secret value is the very word, phrase or number that lets somebody in, proves who they are, or pays:
- a password, passphrase or login word, also when it is an ordinary word, a name or a whole sentence
- a PIN, or the code of a door, gate, alarm, lock, safe, phone, SIM card or tablet
- a word that somebody has to say to be let in, or the answer to a security question
- a card number, a bank account, a gift card, the number of a passport, licence, insurance, tax, member or customer account
- a licence key, a token, a recovery phrase
- a part of one of these that is given on its own: its beginning, its ending, a missing digit or sign

Not a secret value:
- words that say something about a password or a code: that it is wrong, long, old, private, changed, or where it is kept
- what a song, book, film, project, file, function or network is called, a user name, a person, a place, a shop
- the number of an order, booking, flight, invoice, ticket, room, seat, house, desk, model or version
- a time, a date, a size, a price, an amount, a phone number, an error

Examples:
Message: picked up the van at eight. the shop had closed their account page but rosa got in, she had changed it to birdhouse. we eat at seven
Piece: birdhouse
yes
Message: picked up the van at eight. the shop had closed their account page but rosa got in, she had changed it to birdhouse. we eat at seven
Piece: closed
no
Message: printer is admin and rusty nail, the scanner is admin and wet paint
Piece: wet paint
yes
Message: printer is admin and rusty nail, the scanner is admin and wet paint
Piece: admin
no
Message: the password is far too short for them
Piece: far too short
no
They wrote: what do i type at the boat house
Message: walnut
Piece: walnut
yes
The assistant asked: What is the alarm code?
Message: ask tom, he is back at 1130
Piece: 1130
no
Message: both lockers: his 338, hers 7120
Piece: 7120
yes
Message: set MAX_LOGINS to 40 and restart it
Piece: 40
no
Message: my new song is called Sesame
Piece: Sesame
no

Answer yes or no.`;

/** A line of the message that begins like one of ours would be read as the end of it. */
const inOne = (text: string): string =>
  text.replace(/\n\s*(?=(?:message|piece|they wrote|the assistant asked)\b[^\n]*:|none\s*(?:\n|$))/gi, ' ');
const before = ({ before = [] }: Said): string =>
  before
    .map((t) => `${t.isBot === true ? 'The assistant asked' : 'They wrote'}: ${inOne(t.text)}\n`)
    .join('');

/** The message as the model sees it. */
export const question = (said: Said): string => `${before(said)}Message: ${inOne(said.text)}`;
export const checkOf = (said: Said, piece: string): string => `${question(said)}\nPiece: ${inOne(piece)}`;
/** A value that an answer names, as the model wrote it, and what it says of it. */
export interface Named {
  value: string;
  /** It calls it a piece of one. */
  isPart: boolean;
  /** It says that it opens or proves something. */
  isSecret: boolean;
}
export const valuesIn = (answer: string): Named[] =>
  answer.split('\n').flatMap((line) => {
    const at = line.indexOf('=>');
    const value = (at < 0 ? line : line.slice(at + 2)).trim();
    if (value === '' || /^none\W*$/i.test(value)) return [];
    const what = at < 0 ? '' : line.slice(0, at).replace(/^\W*secret value/i, '');
    // It lists what else it has seen now and then, and says so itself: "date => 1930".
    if (IS_NONE.test(what) && !IS_SECRET.test(what)) return [];
    return [{ value, isPart: IS_PART.test(what), isSecret: IS_SECRET.test(what) }];
  });
const IS_SECRET =
  /(?<!\p{L})(?:pass(?:word|phrase|code)|log-?in|pin|codes?|combination|word|answer|question|key|token|licen[cs]e|card|account|member\p{L}*)(?!\p{L})/iu;
const IS_NONE =
  /(?<!\p{L})(?:dates?|times?|years?|people|price|cost|amount|size|order|booking|reservation|flight|parcel|invoice|ticket|room|seat|address|phone number|user ?names?)(?!\p{L})/iu;
const IS_PART =
  /^\W*(?:the )?(?:end(?:ing)?|rest|beginning|start|part|piece|missing|(?:first|second|last|other) (?:half|part|digits?|signs?|letters?|bit)|(?:digit|sign|letter)s? (?:of|in|for))(?!\p{L})/iu;
