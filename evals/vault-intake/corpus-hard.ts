/**
 * The hard ones for the reader of L80b: values that are spoken, split over messages, named only by the message before,
 * quoted in a mail, or that stand in German and Spanish, and clean messages that look just like them. All of it is made
 * up, and was written before the reader was asked about any of it. Even rows are `hard`, odd rows are `hard-kept`, which
 * was run once, at the end.
 */
import type { Case } from './corpus.ts';

type Before = string | { role: 'owner' | 'bot'; text: string };
export interface HardCase extends Omit<Case, 'set'> {
  set: 'hard' | 'hard-kept' | 'last';
  before: Before[];
}
type Row = readonly [before: Before[], text: string, ...cut: string[]];

const j = (...parts: string[]): string => parts.join('');
const bot = (text: string): Before => ({ role: 'bot', text });

const IBAN_ES = j('ES91 2100 0418', ' 4502 0005 1332');
const IBAN_DE = j('DE89 3704 0044', ' 0532 0130 00');
const HEALTH = j('A1234', '56780');
const CARD_SPOKEN = 'four one one one, one one one one, one one one one, one one one one';
const CARD_A = j('4111 1111', '');
const CARD_B = j('1111 1111', '');
const KEY_A = j('QX7RT-9KLM2', '');
const KEY_B = j('-VB4WE-77HJP', '');

const SECRET: readonly Row[] = [
  // Dictated.
  [[], 'okay so the alarm at the shop is two two nine zero and then you press the star', 'two two nine zero'],
  [
    [],
    'remember for me the locker number is fourteen and the combination is thirty one eight twenty two',
    'thirty one eight twenty two',
  ],
  [
    [],
    'my banking password is capital s sunrise dash forty four exclamation mark',
    'capital s sunrise dash forty four exclamation mark',
  ],
  [[], `the card is ${CARD_SPOKEN} expires oh nine twenty nine`, CARD_SPOKEN],
  [
    [],
    'um write down that the gate for the boat yard is six six oh one i always forget it',
    'six six oh one',
  ],
  [
    [],
    'social security number is zero seven eight zero five one one two zero for the form',
    'zero seven eight zero five one one two zero',
  ],
  [
    [],
    'hey can you save this the wifi upstairs is all lowercase green tractor nineteen',
    'green tractor nineteen',
  ],
  [
    [],
    'tell my sister the key box is behind the drainpipe and its three seven three seven',
    'three seven three seven',
  ],
  [[], 'new pin for the savings card eight four one six period', 'eight four one six'],
  [
    [],
    'set a reminder to pay rent and by the way the portal password is bluejay seventy seven',
    'bluejay seventy seven',
  ],
  [
    [],
    'the passport number is x as in xray one two three four five six seven',
    'x as in xray one two three four five six seven',
  ],
  [[], 'if the sitter calls the tv lock is double oh four nine', 'double oh four nine'],
  [[], 'security code on the back is seven three seven', 'seven three seven'],
  [
    [],
    'to open the safe turn it to nineteen then back to forty two then sixty',
    'nineteen then back to forty two then sixty',
  ],
  // Split over messages.
  [['heres the card for the hotel', CARD_A], CARD_B, CARD_B],
  [['the licence key is long so in two parts', KEY_A], KEY_B, KEY_B],
  [['first half of the password is Maple'], 'second half is Thunder88', 'Thunder88'],
  [['username for the water company is hannah.b'], 'and then Riverbed_19', 'Riverbed_19'],
  [['door code coming'], '7', '7'],
  [['safe is 12 right'], '34 left 8 right', '34 left 8 right'],
  [['iban for the plumber', j('DE12 5001', '')], j('0517 0648 4898 90', ''), j('0517 0648 4898 90', '')],
  [['ok ready? alarm code'], 'nine one', 'nine one'],
  [['nine one'], 'four four, thats the whole alarm code', 'four four'],
  [['passwort fürs portal kommt gleich'], 'Sonnenblume', 'Sonnenblume'],
  [['la clave del wifi'], 'elefante verde', 'elefante verde'],
  [['expiry is 09/29'], 'and 737 on the back', '737'],
  // Named only by what came before.
  [['i need to log in to the pharmacy site for mum'], 'mum says its Geranium', 'Geranium'],
  [['whats the wifi at the cabin?', bot('I do not have that one. What is it?')], 'otterpoint', 'otterpoint'],
  [['save the new gym locker code', bot('What is the code?')], '40 12 26', '40 12 26'],
  [['set up my hulu on the tv', bot('Which password should I use?')], 'the usual, pickles', 'pickles'],
  [['can you store my library pin', bot('Yes. Which PIN?')], 'fifty five ten', 'fifty five ten'],
  [['they ask for my mothers maiden name on the form'], 'Halloran', 'Halloran'],
  [['i changed the garage code'], 'now 8080', '8080'],
  [['the vault question is first car'], 'a red Datsun', 'Datsun'],
  [['new tenant needs the building entry'], 'tell them 3305', '3305'],
  [
    ['whats the password for the shared drive', bot('I have no password for it.')],
    'ah found it, harbour lights',
    'harbour lights',
  ],
  [['welche pin hat die neue karte?', bot('Die kenne ich nicht.')], 'steht im brief: 7719', '7719'],
  [['necesito el código de la alarma', bot('¿Cuál es?')], 'el 5028', '5028'],
  [['add the voucher from grandma'], 'KLEE-2209-PONY', 'KLEE-2209-PONY'],
  [['the ipad is locked'], 'try the dogs name, Biscotti', 'Biscotti'],
  [['i got a new sim'], '0000 first and then change it to 6142', '6142'],
  // Quoted in a mail.
  [
    [],
    '> Hi both,\n> the new code for the side entrance is 6147#.\n> Please do not share it.\n> Regards, the office\n\ncan you add this to the house notes',
    '6147',
  ],
  [
    [],
    'From: IT Desk\nSubject: Your account\n\nYour temporary password is Winter-Harbor-31. You will be asked to change it.\n\nremind me to change that tonight',
    'Winter-Harbor-31',
  ],
  [
    [],
    'forwarded from the landlord:\n"Keys are in the lockbox by the bins, 5-0-2-7. Heating is on."\nwhat time can i arrive?',
    '5-0-2-7',
  ],
  [
    [],
    '> Dear guest, your room is ready.\n> Network: Seaview_Guest\n> Key: pelican-dune-04\n\nsave the wifi please',
    'pelican-dune-04',
  ],
  [
    [],
    'On Tue Anna wrote:\n> the alarm is still grandpas birthday, 0412, dont forget\n\nanswer her that i know',
    '0412',
  ],
  [[], '> Your membership is active. Member number 88213407, PIN 2951.\n\nput it with the gym stuff', '2951'],
  [[], 'got this from the bank: "Ihre neue PIN lautet 6038. Bitte vernichten Sie diesen Brief."', '6038'],
  [
    [],
    '-----Original Message-----\nTo log in the first time use the word marmalade as your password.\n\nis this spam?',
    'marmalade',
  ],
  [[], '> Hola, el código del portal es 4471B y la llave está en el buzón.\n\nguárdalo', '4471B'],
  [
    [],
    'the host wrote "door opens with 9 4 2 2 and give it a good push", can you put that in the trip',
    '9 4 2 2',
  ],
  [[], '> Gift card: 6006 4912 3371 0258, value 50 EUR\n\nuse this for the shoes', '6006 4912 3371 0258'],
  [[], 'mail from the school: parents say the word lighthouse at pickup. add to calendar', 'lighthouse'],
  // German.
  [[], 'das passwort vom drucker ist einfach kaffeetasse', 'kaffeetasse'],
  [[], 'haustür unten ist vier vier sieben eins, sag das bitte dem maler', 'vier vier sieben eins'],
  [[], 'merk dir: tresor im büro 38-12-54', '38-12-54'],
  [[], 'kannst du dem babysitter schreiben, das tablet geht mit 2016 auf', '2016'],
  [[], `überweis die miete von ${IBAN_DE}`, IBAN_DE],
  [[], 'fürs elster portal ist es Birnbaum!7 mit großem B', 'Birnbaum!7'],
  [[], 'das wlan bei oma heißt Fritz und der schlüssel ist gartenzwerg', 'gartenzwerg'],
  [[], 'schließfach 212 im bahnhof, code neun null drei drei', 'neun null drei drei'],
  [[], `die krankenkasse will meine nummer, ${HEALTH}`, HEALTH],
  [[], 'das kennwort für die abholung im kindergarten ist regenbogen', 'regenbogen'],
  [[], 'netflix hab ich geändert auf Pusteblume3', 'Pusteblume3'],
  [[], 'garage auf mit 1904, wie das gründungsjahr', '1904'],
  [[], 'mein pin am handy ist jetzt dreiundzwanzig elf', 'dreiundzwanzig elf'],
  // Spanish.
  [[], 'la contraseña del correo es luna llena con mayúscula al principio', 'luna llena'],
  [[], 'el portal de abajo se abre con siete siete dos uno', 'siete siete dos uno'],
  [[], 'apunta el pin de la tarjeta nueva, 9046', '9046'],
  [[], `haz la transferencia desde ${IBAN_ES}`, IBAN_ES],
  [[], 'dile a la canguro que el wifi es casa azul 88 todo junto', 'casa azul 88'],
  [[], 'la caja fuerte es 27 izquierda 5 derecha 61', '27 izquierda 5 derecha 61'],
  [[], 'para recoger el paquete tienes que decir girasol', 'girasol'],
  [[], 'mi dni es 12345678Z por si lo piden', '12345678Z'],
  [[], 'he cambiado la de spotify, ahora es Tortuga_15', 'Tortuga_15'],
  [[], 'la alarma de la tienda: uno nueve uno nueve y almohadilla', 'uno nueve uno nueve'],
  [[], 'el candado de la bici es 3 0 8', '3 0 8'],
  [[], 'la respuesta a la pregunta de seguridad es Colegio San Marcos', 'San Marcos'],
  // Mixed.
  [[], 'ran 5k in 27:40 today, shower at the gym needs 7135 on the pad now btw', '7135'],
  [[], 'call mum at 6, buy eggs, router reset so its back to admin / admin1234 for now', 'admin1234'],
  [[], 'flight 1184 at 1420, gate B7, lounge door 5590', '5590'],
  [[], 'order 55120 came, put the gift card from it in my account: PLUM-88-KITE-4', 'PLUM-88-KITE-4'],
  // Passed on to somebody.
  [[], 'send Kim the wifi password marmaladejar', 'marmaladejar'],
  [[], 'text Noah the netflix password tumbleweed please', 'tumbleweed'],
  [[], 'send the wifi password marmaladejar to Kim', 'marmaladejar'],
  [[], 'forward the alarm code 90 21 to the neighbours', '90 21'],
  [[], 'give the cleaner the door pin 6 3 3 8 and thank her', '6 3 3 8'],
  [[], 'let the sitter know the wifi password sunnyporch before 6', 'sunnyporch'],
  [[], 'schick Jana das wlan passwort apfelkuchen', 'apfelkuchen'],
  [[], 'gib dem handwerker den code 4 4 0 9 fürs tor', '4 4 0 9'],
  [[], 'mándale a Luis la contraseña del wifi naranjito', 'naranjito'],
  [[], 'dale a mi madre el pin 7 1 2 6 de la puerta', '7 1 2 6'],
];

const CLEAN: readonly Row[] = [
  // Dictated.
  [[], 'okay so the meeting moved to two thirty and then theres another one at four'],
  [[], 'remember for me that the locker room closes at nine forty five'],
  [[], 'i ran three miles in twenty nine minutes and forty seconds write that down'],
  [[], 'um tell dave the total was one hundred twelve dollars and we split it four ways'],
  [[], 'the address is forty four seventy one maple avenue second floor'],
  [[], 'call me back on five five five zero one two three after six'],
  [[], 'set the oven to three seventy five for fifty minutes'],
  [[], 'the bus is the seven oh two from platform nine'],
  [[], 'my sister was born in nineteen eighty four and she turns forty two'],
  [[], 'one two three four five six seven eight thats how high he counts already'],
  [[], 'the alarm goes off at six fifteen can you make it six thirty'],
  [[], 'grandma is eighty eight and the cake needs two eights on it'],
  [[], 'hey remind me to change my password on friday its been a year'],
  // Split over messages, and named only before.
  [['heres the plan for the hotel'], 'two rooms, 14 to 17 august'],
  [['the licence for the car runs out'], 'in october i think'],
  [['first half of the match was boring'], 'second half ended 3 2'],
  [['door code coming'], 'wait, i have to ask tom'],
  [['the safe is stuck again'], 'locksmith comes 1130 on monday'],
  [['ok ready? alarm for tomorrow'], '6 45'],
  [['whats the wifi at the cabin?', bot('I do not have that one. What is it?')], 'no idea, ask jenny'],
  [['save the new gym locker code', bot('What is the code?')], 'later, im driving'],
  [['set up my hulu on the tv', bot('Which password should I use?')], 'the one you already have'],
  [['can you store my library pin', bot('Yes. Which PIN?')], 'forgot it, how do i reset it'],
  [['i changed the garage code'], 'and the painter comes at 8'],
  [['new tenant needs the building entry'], 'he moves in on the 14th'],
  [['the ipad is locked'], 'for 15 minutes it says'],
  [['remind me to buy a card for mum'], 'with flowers on it'],
  [['i got a new sim'], 'same number as before'],
  [['book the table', bot('For how many people and when?')], '5 people 1930'],
  [['order the filter', bot('Which model is your machine?')], 'WX-4400'],
  [['send flowers to anna', bot('Which address?')], 'Lindenweg 14, 80331'],
  [['welche pin hat die neue karte?', bot('Die kenne ich nicht.')], 'ich ruf morgen die bank an'],
  [['necesito el código de la alarma', bot('¿Cuál es?')], 'no sé, pregunta a luis'],
  [['add the voucher from grandma'], 'when i find it, somewhere in the kitchen'],
  [['how long is the flight', bot('It takes 11 hours. Do you want the times?')], 'yes and the return one'],
  [['log my weight', bot('What is it today?')], '71 4'],
  [['what was the score'], '21 17 25 23'],
  // Mails.
  [
    [],
    '> Hi both,\n> the side entrance is closed for painting on 14 March from 0800.\n> Regards, the office\n\nadd this to the house notes',
  ],
  [
    [],
    'From: IT Desk\nSubject: Your account\n\nYour password expires in 5 days. Change it on the portal.\n\nremind me to do that tonight',
  ],
  [
    [],
    '> Dear guest, your booking 90417733 is confirmed.\n> Room 318, check-in from 1500.\n\nsave the dates please',
  ],
  [[], 'On Tue Anna wrote:\n> we meet at 0915 at gate 4, bring the blue folder\n\nanswer her that i know'],
  [[], '> Your parcel 00340434161094 arrives tomorrow between 12 and 14.\n\nwill i be home?'],
  [[], 'got this from the bank: "We never ask for your PIN or your password." is it real?'],
  [[], '-----Original Message-----\nInvoice 2024-0183, 480.00 EUR, due 31.01.\n\npay it on friday'],
  [[], 'the host wrote "the door sticks, give it a good push, the code follows in a second mail"'],
  [[], '> Hola, el portal está roto y viene el técnico a las 1130.\n\navisa a marta'],
  [[], 'mail from the school: pickup is at 1545 on friday, class 4b. add to calendar'],
  [[], '> Your ticket: train ICE 579, coach 12, seat 84, 14:20 from platform 7\n\nput it in the calendar'],
  [[], 'forwarded from the landlord:\n"Water is off on 12.03. between 9 and 11."\ncan you remind me'],
  [[], '> Case 4471902 was closed.\n> Reply to open it again.\n\nis that the router thing?'],
  [[], '"use a password with 12 signs or more" says the site, make a reminder'],
  // German.
  [[], 'das passwort vom drucker weiß nur der hausmeister'],
  [[], 'der maler kommt um 0730 und braucht drei stunden'],
  [[], 'merk dir: ölfilter 38 mm und zwei dichtungen'],
  [[], 'kannst du dem babysitter schreiben, wir sind um 2230 zurück'],
  [[], 'die miete ist jetzt 1240 euro warm'],
  [[], 'rechnung 88213 von elster medien, bezahlt am 4.3.'],
  [[], 'das wlan bei oma ist schon wieder langsam'],
  [[], 'schließfach im bahnhof kostet 4 euro am tag'],
  [[], 'ich muss bei der krankenkasse anrufen, die haben bis 1800 offen'],
  [[], 'der code für den aufzug hat sich geändert, frag bitte den hausmeister'],
  [[], 'garage streichen, 25 qm, ral 7016'],
  [[], 'oma wird dreiundachtzig am elften mai'],
  [[], 'zug ist 1904 ab gleis 11, wagen 7'],
  [[], 'wie heißt das kennwort auf englisch'],
  // Spanish.
  [[], 'he olvidado la contraseña del correo otra vez'],
  [[], 'el portal de abajo no cierra bien desde el martes'],
  [[], 'apunta que la tarjeta nueva llega el 9'],
  [[], 'la canguro viene a las siete y se queda hasta las once'],
  [[], 'el vuelo es el 3308 y sale a las 17 40'],
  [[], 'para recoger el paquete hay que ir antes de las 1900'],
  [[], 'somos cuatro adultos y tres niños para la cena del 12'],
  [[], 'la alarma del coche suena todas las noches'],
  [[], 'compra 3 kilos de naranjas y 2 de limones'],
  [[], 'la pregunta de seguridad es una tontería, quién se acuerda de eso'],
  [[], 'el pedido 77315 no ha llegado, reclama'],
  [[], 'mi hermano vive en calle mayor 27, segundo izquierda'],
  // Mixed.
  [[], 'ran 5k in 27:40 today, 7135 steps before lunch btw'],
  [[], 'call mum at 6, buy eggs, router reset did nothing'],
  [[], 'flight 1184 at 1420, gate B7, seat 22C'],
  [[], 'order 55120 came, one gift card is missing'],
  [[], 'the net is Tom_5G or something, he will tell you'],
  [[], 'build 20931 failed on commit 9f3ab21, look at the log'],
  [[], 'my pin number for the bowling lane is 3 as always, the lane i mean'],
  [[], 'peppermint tea, honey and 2 lemons'],
  [[], 'who sang purple rain and when'],
  [[], 'put 1200 in savings and 300 in the travel pot'],
  [[], 'dog weighs 8 8 kilos now, vet says fine'],
  // Passed on, with no value in it.
  [[], 'send Kim the wifi password when you find it'],
  [[], 'text Noah the netflix link please'],
  [[], 'send the wifi password to Kim'],
  [[], 'tell the neighbours the alarm code changed'],
  [[], 'schick Jana das wlan passwort bitte nochmal'],
  [[], 'mándale a Luis la contraseña del wifi cuando puedas'],
];

const cases = (rows: readonly Row[], letter: string): HardCase[] =>
  rows.map(([before, text, ...cut], i) => ({
    ...{ id: `${letter}${String(i + 1).padStart(3, '0')}`, tags: [], before, text, cut },
    set: i % 2 === 0 ? 'hard' : 'hard-kept',
  }));

export const HARD_CASES: readonly HardCase[] = [...cases(SECRET, 'h'), ...cases(CLEAN, 'c')];
