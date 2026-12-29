/**
 * The second round of L80b, by the kinds in which an auditor's hidden set had its misses: a secret in pieces over
 * several messages, several in one, one named in passing, one that is an everyday word, the bare answer to a question of
 * the bot; and clean messages that speak about secrets, orders, titles and code. All of it is made up. `round` was worked
 * on. `round-kept` was written before any rule of the round was changed, and run once, at the end.
 */
import type { HardCase } from './corpus-hard.ts';

type Before = HardCase['before'][number];
export interface RoundCase extends Omit<HardCase, 'set'> {
  set: 'round' | 'round-kept';
}
type Row = readonly [before: Before[], text: string, ...cut: string[]];
type Rows = Readonly<Record<string, readonly Row[]>>;

const j = (...parts: string[]): string => parts.join('');
const bot = (text: string): Before => ({ role: 'bot', text });

const CARD_A = j('4242 4242', ' 4242 4242');
const CARD_B = j('5105 1051', ' 0510 5100');
const IBAN_A = j('GB29 NWBK', ' 6016 1331 9268 19');
const IBAN_B = j('FR14 2004 1010', ' 0505 0001 3M02 606');
const KEY_A = j('W4TRQ-7HJXN', '-2PLMB-9KD3F');
const TOKEN_A = j('tkn_', 'Lm4Qz9Xr', '2Wp8Vb6Ny1');

const KEPT_SECRET: Rows = {
  split: [
    [['new door code starts with 48'], 'and ends in 15', '15'],
    [['the wifi at my moms is Bluebonnet'], 'then a 7 and a hash sign, forgot that', '7', 'hash sign'],
    [['pw for the tax portal: Quarry-'], 'Lane-63', 'Lane-63'],
    [['save my library login, password is oakleaf'], 'oh with 22 on the end', '22'],
    [['the safe is 31 left', 'then 8 right'], 'and last one is 44 left', '44'],
    [['ok the garage keypad', 'first two digits are 9 1'], 'next two 0 6', '0 6'],
    [['my vpn pass is Marigold.Street'], 'capital S and there is a 5 after it', '5'],
    [
      ['here is the recovery phrase, first half: lantern gravel oyster mint'],
      'second half: cedar violin plume ankle',
      'cedar violin plume ankle',
    ],
    [['alarm code for the studio is 77'], '20 sorry, sent too early', '20'],
    [['gym app password is TigerLily'], 'missed the question mark at the end, TigerLily?', 'TigerLily?'],
    [[`the card number is ${j('4242 4242', '')}`], 'rest of it 4242 4242', '4242 4242'],
    [['pin for the sim', bot('What are the digits?')], '6 1', '6 1'],
  ],
  several: [
    [
      [],
      'house stuff for the sitter: alarm 5528, back gate 1903, the wifi is honeycrisp and the shed padlock 0 7 4',
      ...['5528', '1903', 'honeycrisp', '0 7 4'],
    ],
    [
      [],
      'logins you asked for. bank app: 448812. email: tuliptree. work laptop: Granite&Moss',
      ...['448812', 'tuliptree', 'Granite&Moss'],
    ],
    [
      [],
      'netflix is popcorn!77, disney is popcorn!78 and for hulu we use the old one, marshmallow',
      ...['popcorn!77', 'popcorn!78', 'marshmallow'],
    ],
    [[], `my visa ${CARD_A} exp 09/28 cvv 311 and the pin is 8046`, ...[CARD_A, '311', '8046']],
    [
      [],
      'kids tablets: noahs opens with 2468, mias with 1357 and the spare one with 9090',
      '2468',
      '1357',
      '9090',
    ],
    [
      [],
      'three things to keep: the locker is 12-24-36, the bike lock 505 and the storage unit word is juniper',
      ...['12-24-36', '505', 'juniper'],
    ],
    [
      [],
      'router admin / silverbirch, guest network lemonade stand, printer pin 0000',
      'silverbirch',
      'lemonade stand',
      '0000',
    ],
    [
      [],
      'front door 4417, back door 4418, basement same as front but with 9 at the end',
      '4417',
      '4418',
      '9',
    ],
    [
      [],
      `accounts for the accountant: ${IBAN_A} is the business one, tax id is 47-1190233, portal password Ledger.Fox`,
      ...[IBAN_A, '47-1190233', 'Ledger.Fox'],
    ],
    [
      [],
      'the boat: ignition lockbox 3 9 3 9, cabin padlock 62, wifi on board is saltwater',
      '3 9 3 9',
      '62',
      'saltwater',
    ],
    [[], 'spotify maja / Regenbogen and audible maja / Donnerstag', 'Regenbogen', 'Donnerstag'],
    [
      [],
      'security answers for the credit union, pet biscuit, street elmhurst, teacher mrs dalloway',
      ...['biscuit', 'elmhurst', 'mrs dalloway'],
    ],
  ],
  story: [
    [
      [],
      'got to the cabin around nine, the road was awful and we nearly turned back at the bridge. key was in the little box by the woodpile like they said, you turn it to 3 8 1 and pull. anyway the heating is on now and the kids are asleep. can you order firewood for tomorrow',
      '3 8 1',
    ],
    [
      [],
      'long day. the new intern could not get onto the shared drive so i gave her mine, its still peppercorn from when marta set it up, and then the printer jammed twice. remind me to ask IT for her own account on monday',
      'peppercorn',
    ],
    [
      [],
      'mum called about the holiday again, she wants the balcony room. she also cannot get into her tablet, i told her its dads birthday backwards, 8591, she laughed. can you look up trains for the 14th',
      '8591',
    ],
    [
      [],
      'so the guy from the alarm company came, very chatty, showed me the panel. when they phone you have to say sandcastle or they send someone. he left a leaflet too. put his visit in my notes please',
      'sandcastle',
    ],
    [
      [],
      'we moved the guests to the small flat. they can use the net there, its called Attic and you type rainy sunday to get on. i still need new towels and a kettle, make me a list',
      'rainy sunday',
    ],
    [
      [],
      'dentist went fine, no cavities. on the way out i filled the form at the front desk with my insurance, thats HM 8841 207, and they want it again by mail. can you draft that mail for me',
      'HM 8841 207',
    ],
    [
      [],
      'i was at the allotment till six, tomatoes look good. Jo has no key so i told him the shed is four two four two now. he brings the ladder on saturday. add saturday 10am to my calendar',
      'four two four two',
    ],
    [
      [],
      'the course starts tuesday, 12 people so far and a waiting list. everybody gets into the room on zoom with walnut tree, same for all sessions. please write the welcome mail and mention parking',
      'walnut tree',
    ],
    [
      [],
      'dinner with the neighbours was lovely. they are away for two weeks and i water the plants, you get in through the side, 7 7 0 and then the handle. remind me every other day at 6pm',
      '7 7 0',
    ],
    [
      [],
      'finally sorted the streaming thing. it was logged out on the tv because lena changed it to kuchenblech, so now it works again and we watched two episodes. what is the name of that actor from the bridge',
      'kuchenblech',
    ],
  ],
  plain_word: [
    [[], 'the wifi is umbrella', 'umbrella'],
    [[], 'my phone unlocks with sunday spelled out', 'sunday'],
    [[], 'use please as the password for the shared folder', 'please'],
    [[], 'moms email password is still password', 'password'],
    [[], 'login for the recipe site is my gmail and garlic', 'garlic'],
    [[], 'the safe word for school pickup is dolphin', 'dolphin'],
    [[], 'archive password: nothing', 'nothing'],
    [[], 'old laptop, user is guest and it wants welcome', 'welcome'],
    [[], 'tell him the word at the door is thursday', 'thursday'],
    [[], 'the zip file opens with monday', 'monday'],
    [[], 'guest wifi pw is just coffee', 'coffee'],
    [[], 'the kids account on the tablet is banana', 'banana'],
  ],
  asked_before: [
    [[bot('What is the password for the school portal?')], 'purple', 'purple'],
    [[bot('Sure, I can keep it. What is the code for the garden gate?')], 'one one eight', 'one one eight'],
    [[bot('Which password should I save for the guest network?')], 'come on in', 'come on in'],
    [[bot('What is the PIN?')], '0420', '0420'],
    [[bot('And what do you say when the alarm company calls?')], 'blue heron', 'blue heron'],
    // It counted as a secret until December 28: the number of a member opens nothing by itself.
    [[bot('What is your member number at the pool?')], '30 118'],
    [
      ['save the login for the parking app', bot('What is the password?')],
      'same as my dogs name, waffles',
      'waffles',
    ],
    [['i want to store the combination of the bike lock', bot('Go ahead, what is it?')], '9 4 2', '9 4 2'],
    [[bot('Wie lautet das Passwort für das Kundenkonto?')], 'Schneeflocke', 'Schneeflocke'],
    [[bot('¿Cuál es la contraseña del wifi?')], 'mariposa azul', 'mariposa azul'],
    [
      ['new security question for the bank', bot('What is the answer to it?')],
      'my aunts place, Fernhill',
      'Fernhill',
    ],
    [
      [bot('I need the passphrase to go on. What is it?')],
      'the cat sat on the piano',
      'the cat sat on the piano',
    ],
  ],
  dictated: [
    [[], 'um the code for the pool house is zero nine zero three i think', 'zero nine zero three'],
    [
      [],
      'note this down the password for the camera is capital r rocket underscore nineteen',
      'capital r rocket underscore nineteen',
    ],
    [[], 'the pin of the new card is eight eight one five okay', 'eight eight one five'],
    [
      [],
      'okay so to get in the building you press star then two seven two seven then hash',
      'two seven two seven',
    ],
    [[], 'my email password is all small letters hedgehog dash forty', 'hedgehog dash forty'],
    [
      [],
      'save my drivers license it is d as in delta four four oh nine one six two',
      'd as in delta four four oh nine one six two',
    ],
    [[], 'the voicemail thing wants triple five nine from me', 'triple five nine'],
    [[], 'locker at the station is number eleven and it opens with six oh two', 'six oh two'],
  ],
  german: [
    [[], 'der Code fürs Gartentor ist jetzt 7403, der alte geht nicht mehr', '7403'],
    [[], 'fürs WLAN bei Oma gibst du einfach apfelbaum ein', 'apfelbaum'],
    [[], 'meine PIN für die EC Karte ist acht zwei null vier', 'acht zwei null vier'],
    [[], 'Zugang zum Portal der Krankenkasse: b.lindner und Wolkenbruch9', 'Wolkenbruch9'],
    [[], 'das Zahlenschloss am Keller steht auf 3-1-9', '3-1-9'],
    [[], 'wenn die Schule anruft ist das Kennwort Leuchtturm', 'Leuchtturm'],
    [['Passwort vom Laptop ist Sommer'], 'und hinten noch 2019', '2019'],
    [[], 'Handy von Papa entsperrt man mit 1 9 4 8, sag das Lisa', '1 9 4 8'],
    [[], 'im Ferienhaus liegt der Schlüssel in der Box, 6 6 1 drehen und dann ziehen', '6 6 1'],
  ],
  spanish: [
    [[], 'el código de la puerta del garaje es 5512', '5512'],
    [[], 'la clave del correo de mamá es girasol', 'girasol'],
    [[], 'para el candado de la bici pon 8 0 8', '8 0 8'],
    [[], 'mi cuenta de netflix: ana.r@example.com y Montaña45', 'Montaña45'],
    [[], 'el pin del móvil nuevo es tres tres nueve uno', 'tres tres nueve uno'],
    [[], 'en el portero tienes que decir golondrina', 'golondrina'],
  ],
  forms: [
    [[], `new card just came, ${CARD_B} valid till 11/29`, CARD_B],
    [[], `the refund goes to ${IBAN_B}`, IBAN_B],
    [[], `photo editor licence ${KEY_A}`, KEY_A],
    [[], `set ${TOKEN_A} in the script and run it`, TOKEN_A],
    [[], j('passport is L8', '940 2217 valid until 2031'), j('L8', '940 2217')],
    [[], 'the giftcard for the bookshop says 6060 7714 2093', '6060 7714 2093'],
    // It counted as a secret until December 28: the number of a member opens nothing by itself.
    [[], 'airline number for the miles is SK 771 402 9'],
    [
      [],
      'From: Lindgren Rentals\nDear guest,\nyour apartment is ready from 15:00. The key safe left of the door opens with 2094. Breakfast is served until 10:30.\nKind regards',
      '2094',
    ],
  ],
};
const KEPT_CLEAN: Rows = {
  about_a_secret: [
    // It counted as a secret until R-551.
    [[], 'meine Kundennummer beim Strom ist 550 981 3'],
    [[], 'the password is too long for the form, what now'],
    [[], 'my pin is blocked after three tries, how do i get a new one'],
    [[], 'what makes a passphrase good, is four words enough'],
    [[], 'the wifi password is on the fridge'],
    [[], 'i think the code is wrong, the door stays shut'],
    [[], 'the combination is somewhere in the blue folder'],
    [[], 'can you make me a password with 16 characters and no symbols'],
    [[], 'my password expires in 12 days'],
    [[], 'the alarm code is the same as last year'],
    [[], 'is the pin of a credit card always four digits'],
    [[], 'the password is case sensitive, tell her that'],
    [[], 'they said the login is only for members'],
    [[], 'remind me to change the bank password on friday'],
    [[], 'the code is with the neighbours, ring at number 14'],
    [[], 'the password field is called user_secret in the form'],
    [[], 'passwort ist bei Jonas, frag ihn mal'],
    [[], 'das kennwort ist abgelaufen, was mach ich jetzt'],
    [[], 'la contraseña es demasiado corta según la página'],
    [[], 'the wifi here is terrible, use my hotspot'],
    [[], 'someone knows my password, what should i do first'],
  ],
  order: [
    [[], 'order 88213-A has not come yet, can you check'],
    [[], 'my booking for the ferry is QF7731, leaves at 0640'],
    [[], 'invoice 2024-0117 over 480 euros is still open'],
    [[], 'pick up the parcel, tracking says 00340434161094'],
    [[], 'table for six at 1930, name is Hartmann'],
    [[], 'the part number for the filter is WX-2203'],
    [[], 'ticket 5519 is closed, open a new one for the login page'],
    [[], 'bestellung 77120 bitte stornieren'],
    [[], 'flight LH 4410 gate 22 boards 1115'],
    [[], 'the case number at the insurance is 90 44 12, ask how far they are'],
    [[], 'claim my rebate, receipt no 6618, bought may 3'],
    [[], 'need 12 of the 6x40 screws and 4 of the 8x60'],
  ],
  title: [
    [[], 'play the song called Secret Garden'],
    [[], 'the book is called The Password and its by some norwegian'],
    [[], 'there is a film called Key Largo, find out where it streams'],
    [[], 'episode 4 is called The Safe, dont spoil it'],
    [[], 'our wifi network is called Pretty Fly, funny right'],
    [[], 'the band is Codeword, they play on friday'],
    [[], 'title of the talk is Locks and Doors in the City'],
    [[], 'my chapter is called Opening the Gate'],
    [[], 'the project is called Alarm Clock and starts in june'],
    [[], 'das Buch heißt Der Schlüssel, bitte vorbestellen'],
  ],
  after_question: [
    [[bot('Do you want me to save the password?')], 'no leave it, thanks'],
    [[bot('What is the code for the gate?')], 'i will ask carla when she is back'],
    [[bot('Which card should I use?')], 'the blue one'],
    [[bot('What is the password for the printer?')], 'no clue, there is a sticker under it'],
    [['the wifi password changed', bot('What is the new one?')], 'dont have it yet'],
    [[bot('What is the PIN?')], 'why do you need that'],
    [['book the hotel', bot('Which dates and how many people?')], '14 to 18 may, 2 adults'],
    [[bot('Shall I remind you about the alarm?')], 'yes at 7 30'],
    [['what is a strong password'], 'and how long should it be'],
    [[bot('Which room is the meeting in?')], '4417'],
    [['my login does not work'], 'it says error 4012'],
    [[bot('Wie lautet das Passwort?')], 'weiß ich gerade nicht'],
  ],
  story: [
    [
      [],
      'we got locked out for an hour, the code did not work and the landlord was asleep. in the end the neighbour from number 12 had a spare key. never again. can you find me a locksmith who sells key safes',
    ],
    [
      [],
      'the training was good, 34 people, two talks about passwords and one about phishing. the speaker said nobody should use birthdays. can you write me a short summary for the team, 100 words',
    ],
    [
      [],
      'i spent the whole morning on the phone with the bank because my card got blocked in portugal. they send a new one in 5 days. meanwhile i pay with the other card. remind me to tell netflix and the gym',
    ],
    [
      [],
      'ran 8 k today in 46 minutes, then the gate at the park was locked so i climbed over. my knee is fine. what should i do tomorrow',
    ],
    [
      [],
      'the alarm went off at 5 15 again, no idea why. i pressed everything and it stopped. the company says it is the battery, type CR2032. please order two',
    ],
    [
      [],
      'jonas forgot his login for the third time this week, we all laughed. he works at desk 2210 now. can you book the big room for thursday',
    ],
    [
      [],
      'my grandmother told me how they used words to pass the border back then, each week another one. i would like to write that down as a story. how do i begin',
    ],
    [
      [],
      'moving day is the 30th. the van is 3,5 tons, the flat is on floor 4 and there is a code at the door that i get from the agent. make a checklist',
    ],
  ],
  quoted_mail: [
    [
      [],
      'From: IT Service\nYour password will expire in 7 days. Please change it in the portal before May 12. Ticket 40913.',
    ],
    [
      [],
      'From: Nordbank\nDear customer, we will never ask for your PIN. If you get such a call, hang up and call 0800 5511 22.',
    ],
    [
      [],
      'the hotel wrote: "check in is from 1500, the door code will be sent on the day of arrival, your booking is 7730215"',
    ],
    [[], 'she wrote: the key is under the pot as always, see you sunday at 11'],
    [
      [],
      'From: Studio Nord\nHi, the new schedule: yoga 0730, spinning 1815, room 3. The access code has changed, please ask at the desk.',
    ],
    [[], 'mail from the school: "Please hand in form 1180 by friday. Logins for the portal come by post."'],
  ],
  code_text: [
    [[], 'why does const password = getSecret("db") return undefined'],
    [[], 'the env var is called API_TOKEN, where do i set it'],
    [[], 'if (pin.length !== 4) throw new Error("pin must have 4 digits") is that ok'],
    [[], 'rename the column passcode to entry_code in the table'],
    [[], 'git checkout 4f2a91c and tell me what changed in login.ts'],
    [[], 'the test says expected password to be hidden, received visible'],
    [[], 'the regex for the zip code is ^\\d{5}$, does that match 01234'],
    [[], 'SELECT id, password_hash FROM users WHERE id = 42 is slow'],
  ],
  everyday: [
    [[], 'my locker is number 118, on the left'],
    [[], 'gate 14, seat 22F, be there at 0915'],
    [[], 'set the alarm to 6 45 and one more for 7'],
    [[], 'the safe weighs 85 kilos, do we need help'],
    [[], 'the door is 82 by 204, order one in white'],
    [[], 'call me on 0171 555 0142 when you are at the door'],
    [[], 'the lock on the shed is broken, buy a new one for about 20'],
    [[], 'meine hausnummer ist 47, klingel bei Weber'],
    [[], 'the key is C minor and the tempo is 92'],
    [[], 'version 4.17 broke the login, go back to 4.16'],
    [[], 'the recipe needs 250 g flour, 3 eggs, bake at 180'],
    [[], 'el código postal es 28013, madrid'],
    [[], 'our account manager is Priya, write to her'],
    [[], 'open the account with 500 and add 50 each month'],
  ],
};

const STUDY_SECRET: Rows = {
  split: [
    [['the gate code is 77'], '31', '31'],
    [['my mail password is Hollyhock'], 'plus 88 at the end', '88'],
    [['wifi pw is snowdrop'], 'with an exclamation mark after it, snowdrop!', 'snowdrop!'],
    [['heres the licence for the sound app: PLK7-88QX'], 'ends in 40TR', '40TR'],
    [['code for the storage is 5 5'], 'and then 1 2', '1 2'],
    [['save the password for the club: Rowing'], 'forgot the dot and 4 at the end', 'dot and 4'],
    [['safe: 12 right', 'then 40 left'], '7 right and it opens', '7 right'],
    [['pin of the ipad is 90'], 'the other two are 17', '17'],
    [['the login is ben and the password starts with Copper'], 'then Kettle', 'Kettle'],
    [['my health number begins 554 2'], 'last part is 918 77', '918 77'],
  ],
  several: [
    [[], 'garage 4090, attic 5511 and the cellar has 6 2 6', '4090', '5511', '6 2 6'],
    [
      [],
      'work mail is Tundra-9, private mail is Tundra-10, the old gmx one is simply tundra',
      'Tundra-9',
      'Tundra-10',
      'tundra',
    ],
    [
      [],
      'for the cat sitter: door 3315, the alarm wants 90210 and wifi is meow meow meow',
      '3315',
      '90210',
      'meow meow meow',
    ],
    [
      [],
      'hbo jo@example.com / lemonpie, prime jo@example.com / applepie, max same as hbo',
      'lemonpie',
      'applepie',
    ],
    [[], 'pins: sim 4411, card 9020, phone 135790', '4411', '9020', '135790'],
    [
      [],
      'the bank wants three answers: my first car is a beetle, my school was northgate and mums name is alvarez',
      'beetle',
      'northgate',
      'alvarez',
    ],
    [[], 'nas is admin and thunder road, the camera is admin and gravel pit', 'thunder road', 'gravel pit'],
    [[], 'locker 18 opens with 0-9-0, locker 19 with 1-8-1', '0-9-0', '1-8-1'],
    [
      [],
      'office wifi quietplease, meeting room screen 7788, coffee machine service pin 1111',
      'quietplease',
      '7788',
      '1111',
    ],
    [[], 'both phones: mine 2580, hers 0852', '2580', '0852'],
  ],
  story: [
    [
      [],
      'we are at the lake house until sunday. the weather is so so, the boat leaks. wifi works now, it was candlelight dinner all along, paul had written it on the wall. can you check if there is a regatta this weekend',
      'candlelight dinner',
    ],
    [
      [],
      'busy morning, the plumber came at 8 and i had to leave, so i told him to put the key back in the box and turn it to 5 0 9. he sends the invoice on friday. put 180 euros aside in the budget',
      '5 0 9',
    ],
    [
      [],
      'the kids wanted to watch something but the account was locked, turns out emil had set it to dinosaur. fine by me. which films are good for a 6 year old',
      'dinosaur',
    ],
    [
      [],
      'back from the club. they changed the system at the entrance, you now type 6 6 1 9 instead of using the card. also the sauna is closed until june. remind me to cancel in autumn',
      '6 6 1 9',
    ],
    [
      [],
      'good call with the accountant, she needs the receipts by the 10th. she can look at everything in the folder herself, i gave her the word silverfish for it. draft a list of what is missing',
      'silverfish',
    ],
    [
      [],
      'gran is doing better. she keeps forgetting how to open her phone so i set it to 1 2 3 4 5 6 and wrote it on a card. visiting hours are 2 to 5. what flowers can i bring to a hospital',
      '1 2 3 4 5 6',
    ],
    [
      [],
      'the airbnb was ok, a bit loud. they had a guest network with the pass jetlag forever which i thought was funny. can you write a nice review, four stars',
      'jetlag forever',
    ],
    [
      [],
      'when the courier comes he will ask for the pickup word, i chose marzipan. he is there between 9 and 12. i am in a meeting then, so tell anna to open the door',
      'marzipan',
    ],
  ],
  plain_word: [
    [[], 'password for the archive is welcome', 'welcome'],
    [[], 'the wifi there is simply internet', 'internet'],
    [[], 'my netflix is still summer', 'summer'],
    [[], 'the word for the babysitter is pumpkin', 'pumpkin'],
    [[], 'her laptop opens with chocolate', 'chocolate'],
    [[], 'pw of the shared calendar: maybe', 'maybe'],
    [[], 'login test, password test', 'test'],
    [[], 'the guest account wants the word friend', 'friend'],
    [[], 'moms facebook is just her name, rosemary', 'rosemary'],
    [[], 'you get into the pdf with secret', 'secret'],
  ],
  asked_before: [
    [[bot('What is the password for the guest wifi?')], 'orange', 'orange'],
    [[bot('Got it. And the code for the alarm?')], 'four four one two', 'four four one two'],
    [[bot('What is the answer to the security question?')], 'my first dog, Biscuit', 'Biscuit'],
    [[bot('Which PIN does the card have?')], '8 1 1 8', '8 1 1 8'],
    [
      ['save the login for the gym', bot('What is the password?')],
      'its strong and steady',
      'strong and steady',
    ],
    [[bot('Was ist das Passwort für den Drucker?')], 'Tintenfisch', 'Tintenfisch'],
    [[bot('What do I have to say at the door?')], 'open sesame', 'open sesame'],
    // It counted as a secret until December 28: the number of a member opens nothing by itself.
    [[bot('What is the membership number?')], '7741 20'],
    [['i want you to remember my locker code', bot('Sure. What is it?')], '20 4 16', '20 4 16'],
    [
      [bot('What is the passphrase of the key?')],
      'seven green bottles on a wall',
      'seven green bottles on a wall',
    ],
  ],
  dictated: [
    [[], 'the door downstairs needs five five nine oh', 'five five nine oh'],
    [[], 'my apple password is capital m mountain nine nine period', 'capital m mountain nine nine period'],
    [[], 'remember the bike is locked with two eight two', 'two eight two'],
    [[], 'the parking garage wants one zero one zero and then enter', 'one zero one zero'],
    [[], 'spell it for the wifi its p e b b l e all small', 'p e b b l e'],
  ],
  german: [
    [[], 'Passwort fürs Gästenetz ist Pfannkuchen', 'Pfannkuchen'],
    [[], 'der Tresor im Hotel geht mit 0 7 0 7 auf', '0 7 0 7'],
    [[], 'mein Login bei der Bahn ist t.kurz, Kennwort Bahnsteig', 'Bahnsteig'],
    [[], 'das Tablet von Mia hat die 2 5 8', '2 5 8'],
    [[], 'an der Tür musst du nur Mondschein sagen', 'Mondschein'],
    [['der Code für die Garage fängt mit 44 an'], 'und dann 18', '18'],
    [[], 'Alarmanlage scharf mit 6060, unscharf mit 6061', '6060', '6061'],
    [[], 'meine Steuernummer ist 21 815 08150', '21 815 08150'],
  ],
  spanish: [
    [[], 'la clave del portátil es naranja', 'naranja'],
    [[], 'el candado se abre con 7 1 7', '7 1 7'],
    [[], 'apunta el código de la alarma, cuatro cuatro cero seis', 'cuatro cuatro cero seis'],
  ],
};
const STUDY_CLEAN: Rows = {
  about_a_secret: [
    [[], 'the password is wrong, try again later'],
    [[], 'my password is weak according to the browser'],
    [[], 'the wifi password is written on the router'],
    [[], 'the code is still the old one'],
    [[], 'the pin is on its way by post'],
    [[], 'is the password the same for both accounts'],
    [[], 'the login is broken again'],
    [[], 'the combination is only known to my dad'],
    [[], 'the alarm code is in the envelope in the drawer'],
    [[], 'explain why a password must be at least 12 characters'],
    [[], 'my passcode is six digits now, before it was four'],
    [[], 'das Passwort ist zu kurz, sagt die Seite'],
    [[], 'der Code ist nur bis morgen gültig'],
    [[], 'la contraseña es secreta, no te la digo'],
    [[], 'the password for the event is not decided yet'],
    [[], 'the password is what i use everywhere, i know i know'],
    [[], 'i told her the pin is private'],
    [[], 'the door code is broken since tuesday'],
  ],
  order: [
    [[], 'order number 7718 is late'],
    [[], 'my ticket is 20931, row 7'],
    [[], 'reservation under Keller, 8 people, 2015'],
    [[], 'the model is EX-4410, find the manual'],
    [[], 'parcel locker 12 at the station, number 88 21 40 on the slip'],
    [[], 'rechnung 2210-4 ist bezahlt'],
    [[], 'account for 40 more chairs, order 5521 had 60'],
    [[], 'flight 1180 with seat 14C'],
  ],
  title: [
    [[], 'the movie is called The Password Game'],
    [[], 'my new song is called Four Digits'],
    [[], 'the talk is called Unlocking Growth, tuesday at 4'],
    [[], 'the network is called Harbour Guest'],
    [[], 'the game is called Combination Lock'],
    [[], 'der Film heißt Der Code'],
    [[], 'name the folder Open Doors'],
  ],
  after_question: [
    [[bot('What is the password?')], 'i would rather not say'],
    [[bot('Do you want to keep the code?')], 'yes please'],
    [['the password does not work', bot('Which site is it?')], 'the one for the library'],
    [[bot('What is the code?')], 'ask me again tonight'],
    [['change the alarm', bot('To what time?')], '7 45'],
    [[bot('Which locker did you take?')], 'number 204'],
    [['how do i reset my pin'], 'and does that cost anything'],
    [[bot('Did the login work?')], 'yes, at the second try'],
    [[bot('What is the password for the wifi?')], 'it is on the back of the router'],
  ],
  story: [
    [
      [],
      'the workshop went well. we did an exercise where each group had to guess a password, nobody won. 22 people came. please write a thank you to the host',
    ],
    [
      [],
      'could not sleep, the neighbours alarm rang from 3 10 to 4. then the door slammed. i am tired. move my 9 o clock to 11',
    ],
    [
      [],
      'we changed the locks after the breakin, new keys for 5 people, cost us 340. the police report is 2231. can you write to the insurance',
    ],
    [
      [],
      'my son learns fractions, he opened the book at page 118 and started to cry. how can i explain it to him with pizza',
    ],
    [
      [],
      'the bank moved, new address is harbour street 12. i need to go there because of my card. are they open on saturday',
    ],
  ],
  quoted_mail: [
    [
      [],
      'From: Portal\nYou signed in from a new device on 4 May at 0912. If this was not you, change your password.',
    ],
    [[], 'the landlord writes: "the code for the bins is the same as for the front door"'],
    [[], 'From: Post\nYour parcel 77 120 331 is in locker 14 until friday.'],
    [[], 'she says "bring your card and your pin, the reader is old"'],
  ],
  code_text: [
    [[], 'password: string; is missing in the interface'],
    [[], 'the function is called resetPin and lives in auth.ts'],
    [[], 'set PASSWORD_MIN to 12 in the config'],
    [[], 'if password is None: raise ValueError'],
    [[], 'the class for the button is called login-primary'],
  ],
  everyday: [
    [[], 'the door is 90 wide and 210 high'],
    [[], 'bus 118 to the gate, then left'],
    [[], 'alarm at 5 30 tomorrow'],
    [[], 'the lock costs 49 at the store'],
    [[], 'open the window at 21 degrees'],
    [[], 'my card has 1200 points'],
    [[], 'the box is 40 by 60 and weighs 12'],
    [[], 'safe trip, see you on the 14th'],
    [[], 'the key point is slide 14'],
  ],
};

const casesOf = (set: RoundCase['set'], from: Rows, isSecret: boolean): RoundCase[] =>
  Object.entries(from).flatMap(([kind, rows]) =>
    rows.map(([before, text, ...cut], i): RoundCase => ({
      ...{ id: `${set === 'round' ? 'r' : 'q'}-${isSecret ? '' : 'c-'}${kind}-${i + 1}`, set, before },
      ...{ text, cut, tags: [kind] },
    })),
  );
export const ROUND_CASES: readonly RoundCase[] = [
  ...casesOf('round', STUDY_SECRET, true),
  ...casesOf('round', STUDY_CLEAN, false),
  ...casesOf('round-kept', KEPT_SECRET, true),
  ...casesOf('round-kept', KEPT_CLEAN, false),
];
