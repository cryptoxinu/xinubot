/**
 * The last fresh set of L80b. It was written when the rules and the questions to the reader were done, and run once. Its
 * kinds are those of `corpus-round.ts`, whose kept half had been partly in view before the end. All of it is made up.
 */
import type { HardCase } from './corpus-hard.ts';

type Before = HardCase['before'][number];
export interface FreshCase extends Omit<HardCase, 'set'> {
  set: 'fresh';
}
type Row = readonly [before: Before[], text: string, ...cut: string[]];

const j = (...parts: string[]): string => parts.join('');
const bot = (text: string): Before => ({ role: 'bot', text });

const SECRET: readonly Row[] = [
  // In pieces over several messages.
  [['the cabin gate has a new code, first part is 73'], 'second part 16', '16'],
  [['my kindle pass is Willow'], 'plus Creek, one word', 'Creek'],
  [['the storage unit lock goes 14 right'], 'after that 39 left, 6 right', '39', '6'],
  [['hey can you save the streaming password'], 'its juniper and then the year 1987', 'juniper', '1987'],
  [['wifi in the shop: Harbour'], 'followed by a dash and 208', '208'],
  [['the pin of the work phone has six digits', '90 33'], '71 are the last two', '71'],
  [['mums tablet opens with 25'], 'and 80 after', '80'],
  [['ich schick dir den Code für den Schuppen, erst 6 2'], 'dann 9 4', '9 4'],
  // A bare answer to a question of the bot.
  [
    ['connect to my library account', bot('What is the password for the library?')],
    'gingersnap',
    'gingersnap',
  ],
  [
    ['open the shared folder', bot('It asks for a passphrase. Which one is it?')],
    'seven quiet foxes',
    'seven quiet foxes',
  ],
  [['turn the alarm off', bot('What is the alarm code?')], 'oh its 6 6 0 2', '6 6 0 2'],
  [['log in to the gym', bot('Which PIN do you use there?')], '3918 i think', '3918'],
  [
    ['book the court', bot('The club wants your password. What is it?')],
    'try Backhand22 first',
    'Backhand22',
  ],
  [
    ['set up the printer', bot('What is the Wi-Fi password there?')],
    'same as the cats name, Pickles, with an 8',
    'Pickles',
    '8',
  ],
  [['mach das Netflix auf', bot('Wie lautet das Passwort?')], 'Zitronenfalter', 'Zitronenfalter'],
  [['entra en el banco', bot('¿Cuál es la clave?')], 'girasol 44', 'girasol 44'],
  // Several in one message.
  [[], 'front door 5512, back door 7743, garage 0098', '5512', '7743', '0098'],
  [[], 'wifi upstairs is PlumTree91 and downstairs is PlumTree92', 'PlumTree91', 'PlumTree92'],
  [
    [],
    'so spotify is dana.k@example.com with Raincoat!5, and the hbo one is Umbrella!6',
    'Raincoat!5',
    'Umbrella!6',
  ],
  [[], 'pins: visa 3307, amex 9124', '3307', '9124'],
  [[], 'laptop unlocks with 440192, tablet with 220194', '440192', '220194'],
  [[], 'el portón es 3391 y la alarma 8052', '3391', '8052'],
  [[], 'Haustür 4417, Keller 9920', '4417', '9920'],
  // Told in passing.
  [
    [],
    'we got in late last night because the lockbox by the side gate was stuck, in the end 2 9 5 3 did work. can you write the owner that we arrived and ask when breakfast is',
    '2 9 5 3',
  ],
  [
    [],
    'could you order more cat food, the big bags. the shop has my account, the login is dana.k and tunafish88. and have it sent to the office this time',
    'tunafish88',
  ],
  [
    [],
    'dad is in room 14 now, visiting is till eight. the nurse said the door to the ward opens with 7 1 3 9 after six. please remind me to bring his glasses',
    '7 1 3 9',
  ],
  [
    [],
    'the babysitter comes at seven, tell her the tv asks for a pin and that is 5050, and that leo may stay up until nine',
    '5050',
  ],
  [
    [],
    'for the trip, i booked the boat, the marina gate wants C4471 at night. weather looks fine. what should we pack for three days',
    'C4471',
  ],
  [
    [],
    'Der Handwerker kommt morgen um acht, sag ihm er soll beim Tor 3 3 8 1 eintippen und dann links ums Haus gehen',
    '3 3 8 1',
  ],
  // Everyday words.
  [[], 'the word at the desk of the clinic is marigold', 'marigold'],
  [[], 'netflix is still butterscotch', 'butterscotch'],
  [[], 'for the guest network you type lemonade stand', 'lemonade stand'],
  [[], 'password for the choir page: hallelujah', 'hallelujah'],
  [[], 'my old password was pumpkin and the new one is turnip', 'pumpkin', 'turnip'],
  [[], 'the kids tablet password is just the word banana', 'banana'],
  [[], 'zoom passcode for sunday is orchard', 'orchard'],
  [[], 'la contraseña del wifi es mariposa', 'mariposa'],
  [[], 'das WLAN Passwort im Laden ist Sommerregen', 'Sommerregen'],
  [[], 'le mot de passe du wifi est tournesol', 'tournesol'],
  // With a job behind it.
  [
    [],
    'log in to the tax site with the password Copperfield9 and download last years return',
    'Copperfield9',
  ],
  [[], 'use pin 6620 to open the parking app and extend it by an hour', '6620'],
  [[], 'open the club site, password tall ships, and book court two for friday', 'tall ships'],
  [[], 'geh mit dem Passwort Wolkenbruch3 ins Kundenportal und kündige den Vertrag', 'Wolkenbruch3'],
  // Forms.
  [[], j('new visa 4242 4242', ' 4242 4242 exp 08/29 cvc 311'), j('4242 4242', ' 4242 4242'), '311'],
  [[], j('api key for the weather thing: wx_', 'Qm82Lp0Zr7Tt5Kd3'), j('wx_', 'Qm82Lp0Zr7Tt5Kd3')],
  [[], j('my iban is GB29 NWBK', ' 6016 1331 9268 19'), j('GB29 NWBK', ' 6016 1331 9268 19')],
  [[], 'login: pat@example.org\npw: snow-globe-61', 'snow-globe-61'],
  [[], 'bike lock 5 0 8 4', '5 0 8 4'],
  [[], 'the padlock on the shed is 8 2 6', '8 2 6'],
  [[], 'my voicemail pin got changed to 7345', '7345'],
];

const CLEAN: readonly Row[] = [
  [[], 'i forgot my password again, how do i reset it'],
  [[], 'which password manager do you like best'],
  [[], 'the password has to have twelve characters and one symbol'],
  [[], 'dont tell anyone the door code please'],
  [[], 'did mum change the alarm code or not'],
  [[], 'the wifi in the hotel is terrible'],
  [[], 'is the wifi password the same in both offices'],
  [[], 'my pin still works, thanks'],
  [[], 'someone tried to log in to my account from lisbon'],
  [[], 'write a short story about a locksmith and a stolen key'],
  [[], 'the film is called Swordfish'],
  [[], 'remind me to change the netflix password on monday'],
  [[], 'das Passwort läuft nächste Woche ab'],
  [[], 'he olvidado la contraseña del correo'],
  [[], 'je ne trouve plus le code de la porte'],
  [[], 'order 5512 arrived, 7743 is still missing'],
  [[], 'we are at gate 14 and board at 9 05'],
  [[], 'room 3307 has the better view'],
  [[], 'my flight is LH 442, seat 23 A'],
  [[], 'invoice 9124 was paid on 3 march'],
  [[], 'the parcel is in locker number 12'],
  [[], 'the score was 21 17 and then 19 21'],
  [[], 'call me on extension 5050'],
  [[], 'pick 3 or 4 of the photos'],
  [[], 'take the 44 bus and get off at harbour street'],
  [[], 'the recipe needs 250 g flour and 2 eggs'],
  [[], 'set the oven to 220 and the timer to 35'],
  [[], 'the garage opens at 8 and closes at 6'],
  [[], 'the front door needs new paint, maybe green'],
  [[], 'the safe weighs 80 kilos, we need two people'],
  [[], 'the lock on the shed is rusty'],
  [[], 'the code review is done, two comments left'],
  [[], 'what does error code 0098 mean on a dishwasher'],
  [[], 'the dress code is smart casual'],
  [[], 'const pin = readPin(input); if (!pin) return null'],
  [[], 'set PASSWORD in your .env file and restart the server'],
  [[], 'the new teacher is called Marigold'],
  [[], 'we named the boat Lemonade'],
  [[], 'my sister lives at 48 orchard road'],
  [[], 'chapter 7 is called the open gate'],
  [[], 'the meeting id is the same as always'],
  [['what is the netflix password'], 'never mind, i found it'],
  [['the shed code is 4471', bot('Saved.')], 'great, and buy 2 bulbs'],
  [['log in to the gym', bot('Which PIN do you use there?')], 'i will tell you later'],
  [['set up the printer', bot('What is the Wi-Fi password there?')], 'no idea, ask tom'],
  [['book the court', bot('For what time?')], '19 30'],
  [['order the shoes', bot('Which size?')], '44'],
  [['turn the alarm off', bot('What is the alarm code?')], 'wait, it stopped by itself'],
  [['open the shared folder', bot('It asks for a passphrase. Which one is it?')], 'the one from last week'],
  [
    [],
    'so the login page is broken since the update, users see a blank screen after they type the password and press enter. can you write a note to support, keep it polite, and say that it started on tuesday around noon',
  ],
  [
    [],
    'moving day went fine, the keys are with the neighbour, the alarm is off and the heating is on 19. can you find a cleaner for thursday, two rooms, about three hours',
  ],
  [[], 'Der Schlüssel liegt unter dem Topf neben der Tür'],
  [[], 'Termin am 14.3. um 9:20 in Zimmer 208'],
  [[], 'la reunión es en la sala 12 a las 10 30'],
  [[], 'the pin fell off my jacket'],
  [[], 'can you share the login page link with dana'],
  [[], 'tell the guests the gate is on the left side'],
  [[], 'my card was declined twice today'],
  [[], 'the card game needs 52 cards and 4 players'],
  [[], 'log into the club site and book court two for friday'],
];

const casesOf = (rows: readonly Row[], isSecret: boolean): FreshCase[] =>
  rows.map(([before, text, ...cut], i) => ({
    ...{ id: `f-${isSecret ? '' : 'c-'}${i + 1}`, set: 'fresh', before },
    ...{ text, cut, tags: [] },
  }));

export const FRESH_CASES: readonly FreshCase[] = [...casesOf(SECRET, true), ...casesOf(CLEAN, false)];
