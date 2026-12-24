/** One message as the reader is given it: the owner's words, and those of the message before when both are one matter. */
export interface Said {
  text: string;
  before?: string;
}

/**
 * What the small model is told. It is the same for every message, so its words are read once and kept. Its examples are
 * of the kinds that code cannot know: a plain word that lets somebody in, a number that opens something without a name
 * for it, and the numbers and words that only look like one of these.
 */
export const HOW = `You read one message that a person wrote to their own assistant. Copy every secret value out of it.

A secret value is something that lets somebody in or proves who they are:
- a password, passphrase or login word, also when it is an ordinary word or a name
- a PIN, or a code for a door, gate, alarm, lock, locker, safe, suitcase, phone or tablet
- a card number and its security code, a bank account or IBAN, a gift card or voucher code
- the number of a passport, licence, insurance, tax, health or member account
- a licence key, API key, token, recovery or set-up code, a Wi-Fi password
- the answer to a security question, or a word that somebody has to say to be let in
It may be spoken in words, like "four four seven one".

Not secret: names, user names, e-mail addresses, phone numbers, streets, dates, times, prices, sizes, amounts, and the
numbers of orders, bookings, flights, invoices, tickets, rooms, seats and models. A message that asks about a password
or a code, or says that it was lost or changed, and gives none, holds no secret.

Write each secret value on a line of its own, exactly as it stands in the message, without the words around it. Write
nothing else. When there is none, write NONE.

Message: my prime one is still walnut, dont tell the kids
walnut
Message: the barn is 8 2 0 5, shut it after you
8 2 0 5
Message: ask robin@example.org about the 1640 train, order 55120 came today
NONE
Message: for the pool use robin and then Tulip44, opens at 9
Tulip44
Message: tablet of the kids five nine two two
five nine two two
Message: at the desk just say magnolia and they give you the parcel
magnolia
Message: i changed the code for the barn yesterday, remind me at 1830
NONE
Message: hotel is booked, confirmation 90417733, room 318, two nights for 260
NONE
Message: the club has me under KD-4471-9, put it on the form
KD-4471-9
The message before, only to understand this one: the wifi password at the lake is
Message: purple canoe
purple canoe
The message before, only to understand this one: what was the alarm code again?
Message: no idea, ask tom, he is back at 1130
NONE`;

/** A line of the message that begins like one of ours would be read as the end of it. */
const inOne = (text: string): string =>
  text.replace(/\n\s*(?=(?:message|the message before)\b[^\n]*:|none\s*(?:\n|$))/gi, ' ');

/** The message as the model sees it. */
export const question = ({ text, before }: Said): string =>
  before === undefined
    ? `Message: ${inOne(text)}`
    : `The message before, only to understand this one: ${inOne(before)}\nMessage: ${inOne(text)}`;
