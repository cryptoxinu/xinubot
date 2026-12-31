/**
 * The last set of L80b, written after the rules had been repaired with `kept` and `hard-kept` in view, and read by code
 * and the reader once. No rule was changed for it. All of it is made up.
 */
import type { HardCase } from './corpus-hard.ts';

type Row = readonly [before: HardCase['before'], text: string, ...cut: string[]];
const j = (...parts: string[]): string => parts.join('');
const bot = (text: string): HardCase['before'][number] => ({ role: 'bot', text });

const CARD = j('5555 5555', ' 5555 4444');
const IBAN = j('NL91 ABNA', ' 0417 1643 00');
const KEY = j('M3TTX-H8J2Q', '-RR6WD-V9KFP');
const TOKEN = j('sbx_', 'q8Wn2Lr7', 'Vt5Yb3Kd9Zc1');

const SECRET: readonly Row[] = [
  [
    [],
    'the cottage router says tangled otter nine on the sticker, thats what you type',
    'tangled otter nine',
  ],
  [[], 'if the neighbours call its 5 8 5 8 to get into the hallway', '5 8 5 8'],
  [[], 'our cleaner needs the box by the gate, thats 6240', '6240'],
  [[], 'steam: moritz_k / Plum!Harvest', 'Plum!Harvest'],
  [[], 'paramount login is my mail and the word is thunderpaws', 'thunderpaws'],
  [[], 'can you keep this for me, disney plus, cobaltfern22', 'cobaltfern22'],
  [[], `card for the trip ${CARD} 04/30`, CARD],
  [[], `dads account is ${IBAN}`, IBAN],
  [[], `office key ${KEY}`, KEY],
  [[], `use ${TOKEN} for the sandbox`, TOKEN],
  [[], 'my tablet opens with one nine seven seven', 'one nine seven seven'],
  [[], 'the bike lock is three oh two', 'three oh two'],
  [[], 'pin on moms phone is double four seven one', 'double four seven one'],
  [[], 'first school was Larchmere, thats for the bank question', 'Larchmere'],
  [[], 'when they ring to check its me i say peppermint kite', 'peppermint kite'],
  [[], 'gym locker 23, combination 14-32-8', '14-32-8'],
  [[], 'aufs tablet von oma kommt man mit 2580', '2580'],
  [[], 'das wlan im ferienhaus heißt Seeblick und das kennwort ist moewenschrei', 'moewenschrei'],
  [[], 'unser garagentor geht mit sieben sieben drei eins auf', 'sieben sieben drei eins'],
  [[], 'mein paypal: lena@example.org, Regenwurm88', 'Regenwurm88'],
  [[], 'merk dir bitte für die alarmanlage 9051, dann raute', '9051'],
  [[], 'la clave de la wifi del pueblo es tortilladepatata', 'tortilladepatata'],
  [[], 'para entrar al portal marca 4 4 0 9', '4 4 0 9'],
  [[], 'mi pin de la tarjeta es cinco ocho cero dos', 'cinco ocho cero dos'],
  [[], 'netflix de mi hermana, contraseña girasoles', 'girasoles'],
  [['whats the code for the cellar again', bot('I do not have one. What is it?')], '3 6 3 8', '3 6 3 8'],
  [['i need to save the login for the water company'], 'riverbend61', 'riverbend61'],
  [['here comes the password for the printer'], 'inkblot', 'inkblot'],
  [['the storage unit code is 8820'], 'sorry its 8280', '8280'],
  [['my passport number is'], j('K71', '40226'), j('K71', '40226')],
  [[bot('What is the PIN of the new phone?')], '7 7 1 3', '7 7 1 3'],
  [[bot('Which password does the club site take?')], 'the usual one with a 9, saffron9', 'saffron9'],
  [['save my hulu please'], 'sam@example.com and Juniper-Lane', 'Juniper-Lane'],
  [['das passwort fürs wlan ist'], 'apfelkuchen mit sahne', 'apfelkuchen mit sahne'],
  [['te paso el código del portal'], '2 0 7 1', '2 0 7 1'],
  [
    [],
    'From: Harbour Rentals\nYour stay starts Friday. The lockbox beside the door opens with 3917.\nTowels are in the closet.',
    '3917',
  ],
  [[], 'fwd: "Welcome! Your guest network is Pier9 and the key is saltandrope"', 'saltandrope'],
  // It counted as a secret until December 28: the number of a member opens nothing by itself.
  [[], 'they mailed me: member no. 5520 1187, bring it on the first day'],
  [[], 'the landlord wrote "side entrance 1450#, please close it"', '1450#'],
  [[], 'tell Noor the wifi is bluekettle and the bins go out on monday', 'bluekettle'],
  [[], 'remind me at 6 to call mum and also her door is 4096 now', '4096'],
  [[], 'my work laptop is Fjord+Lantern, dont put it anywhere', 'Fjord+Lantern'],
  [[], 'locker at the pool, 0417, same as last year', '0417'],
  [[], 'apple id recovery word thing they gave me: walnut-harbor-seven', 'walnut-harbor-seven'],
  [[], 'the safe in the closet goes 40 left 12 right 33 left', '40 left 12 right 33 left'],
];

const CLEAN: readonly Row[] = [
  [[], 'the router is blinking red again, what does that mean'],
  [[], 'which apartment did we say, 14 or 41?'],
  [[], 'remind me to change my netflix password on sunday'],
  [[], 'order 7781204 has shipped, arrives thursday'],
  [[], 'gate B22, boarding at 17:40'],
  [[], 'can you make the login page wider, about 720 px'],
  [[], 'set the alarm to 5 45 and the kettle to 90'],
  [[], 'i lost my key card, who do i call'],
  [[], 'Kim said the locker room is being painted until the 14th'],
  [[], 'the lock on the shed is rusty, buy a new one, max 25 euros'],
  [[], 'tickets are row 12 seats 4 to 9'],
  [[], 'my flight is LH 1893 and the hotel is booked under Moreau'],
  [[], 'tell me a story about a secret garden'],
  [[], 'who won, was it 3 1 or 3 2'],
  [[], 'turn on the living room lights at 1930'],
  [[], 'the pin on my jacket fell off, can it be glued'],
  [[], 'pay the gas bill, 86.40, by friday'],
  [[], 'read me the article about passkeys and why passwords go away'],
  [[], 'my bank wants me to answer a security question, is that normal'],
  [[], 'serial number of the dishwasher is on the door, look it up in the photo'],
  [[], 'call the clinic on 555 0142 and move it to june'],
  [[], 'paint for the hall is RAL 9010, two buckets'],
  [[], 'the zip for my sister is 60614'],
  [[], 'gift for tom: the blue one, size 43'],
  [[], 'we meet at the station, platform 7, at 0815'],
  [[], 'das passwort hab ich vergessen, kannst du mir den link nochmal schicken'],
  [[], 'der code im projekt ist fertig, schau mal in die datei main.py'],
  [[], 'wecker auf 6 20 und erinnere mich an die mülltonnen'],
  [[], 'zimmer 412, frühstück bis zehn'],
  [[], 'die pin nummer frag ich morgen beim schalter nach'],
  [[], 'pon la alarma a las 7 15'],
  [[], 'he olvidado la clave del banco, a quién llamo'],
  [[], 'el pedido 88120 llega el martes'],
  [[], 'necesito una contraseña nueva para el correo, qué me recomiendas'],
  [[], 'habitación 305, planta 3'],
  [['whats the wifi password here'], 'never mind, found it on the wall'],
  [['whats the code for the gate'], 'ask Tom, he comes at 1815'],
  [['i changed the alarm code'], 'and book a table for 4 on friday'],
  [['send me the password for the printer'], 'or just print 12 copies of the invoice yourself'],
  [['the wifi password is on the fridge'], 'milk is out by the way'],
  [[bot('Which room is it?')], '2204'],
  [[bot('How many guests?')], 'fourteen, maybe sixteen'],
  [['order more toner'], 'TN-2420'],
  [['wo ist der schlüssel fürs auto'], 'schon gut, lag im flur'],
  [['cuál es la clave del wifi'], 'da igual, uso los datos'],
  [[], 'From: Parcel Service\nYour parcel 00340434161094 will come tomorrow between 10 and 12.'],
  [[], 'fwd: "Your password was changed on 4 May. If this was not you, contact us."'],
  [[], 'they wrote "please bring your membership card and arrive 15 minutes early"'],
  [[], 'agenda: 1 budget 2 access rights for the new team 3 key dates'],
  [[], 'the recipe says 250 g flour, 3 eggs, 180 degrees'],
  [[], 'whats a good combination of colors for a small kitchen'],
  [[], 'unlock the car please'],
  [[], 'Ada scored 1240 on the test, tell grandma'],
  [[], 'the safe word in that movie was so funny'],
  [[], 'model is WH-1000XM5, is there a cheaper one'],
  [[], 'my login does not work since the update'],
  [[], 'add oat milk, chia, two lemons'],
  [[], 'version 4.18.2 breaks the build, go back to 4.17'],
  [[], 'is 1984 worth reading or just the film'],
  [[], 'key points from the meeting: hire two people, move the launch to q3'],
];

const rows = (letter: string, all: readonly Row[]): HardCase[] =>
  all.map(([before, text, ...cut], i) => ({
    ...{ id: `${letter}${String(i + 1).padStart(3, '0')}`, tags: [], before, text, cut },
    set: 'last',
  }));
export const LAST_CASES: readonly HardCase[] = [...rows('l', SECRET), ...rows('m', CLEAN)];
