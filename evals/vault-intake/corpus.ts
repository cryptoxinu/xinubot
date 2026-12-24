/**
 * What an owner types, pastes or dictates: 172 messages that hold something to keep secret and 172 that hold nothing.
 * All of it is made up. A value that looks random is put together here from parts or from a seed, so that no file of the
 * repository holds one; card, bank and passport numbers are the published specimens of their schemes.
 *
 * Every message was written before the rules in `recognise.ts`. Even rows are the set the rules were worked out on
 * (`dev`), odd rows were kept back for one final run (`held`).
 */

export interface Case {
  id: string;
  set: 'dev' | 'held';
  /** How it came in and what it holds. */
  tags: readonly string[];
  text: string;
  /** The parts that must not stay in the text. Empty for a message without a secret. */
  cut: readonly string[];
}

const j = (...parts: string[]): string => parts.join('');

/** Text that looks like a key of the given form, from a seed. */
export function fake(before: string, length: number, seed: number): string {
  const signs = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
  let state = (seed * 2654435761) >>> 0;
  const next = (): number => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
  return `${before}a7${Array.from({ length: length - 2 }, () => signs[Math.floor(next() * signs.length)]).join('')}`;
}

type Row = readonly [tags: string, text: string, ...cut: string[]];

// Specimens that their schemes publish for tests.
const VISA = '4111 1111 1111 1111';
const MASTER = '5555 5555 5555 4444';
const AMEX = '3782 822463 10005';
const DISCOVER = '6011111111111117';
const IBAN_DE = 'DE89 3704 0044 0532 0130 00';
const IBAN_GB = 'GB82 WEST 1234 5698 7654 32';
const SSN = j('078-05', '-1120');
const SSN_2 = j('219-09', '-9999');
const PASSPORT = j('X12', '34567');
const MRZ = j('L898902C3', '6UTO7408122F1204159ZE184226B<<<<<10');
const WORDS = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const KEY_5X5 = j('QW3RT', '-Y7UIO', '-PA5SD', '-FG8HJ', '-KL2ZX');

const WITH: readonly Row[] = [
  // A login as people type it.
  ['typed pair', 'netflix is sam / {0}', 'hunter22'],
  ['typed pair', 'my netflix login is sam.rivera@example.com / {0}', j('Plum', 'Tree!', '42')],
  ['typed pair nocue', 'spotify: dana.k / {0}', j('Blue-', 'Kettle-', '9')],
  ['typed pair', 'hulu - user dana_k pass {0}', j('winter', 'Fox', '88')],
  ['typed pair', 'amazon login dana@example.com {0}', j('Tr0ub', '4dor', '&3')],
  ['typed pair nocue', "For the gym site it's member4471 and {0}", j('Lift', '!Heavy', '19')],
  ['typed pin', 'the library account: card 20031144 pin {0}', '7731'],
  ['typed pair nocue', 'NYT -> sam.rivera@example.com : {0}', j('paper', 'Boy', '#55')],
  ['typed pair nocue', 'steam is xX_sam_Xx with {0}', j('gabeN', 'rules', '77')],
  ['typed pair nocue', 'my work vpn: srivera / {0}', j('Maple', '-Sync', '-2026!')],
  ['typed pair nocue', 'dropbox sam@example.com {0}', j('cloud', 'Y', 'day5')],
  ['typed pair nocue', 'router admin / {0}', j('admin', '1234')],
  ['typed pair', 'zoom login same email, password {0}', j('Call', 'Me', '.Maybe7')],
  ['typed pair', "here's the airline one: frequent flyer 88213344, password {0}", j('Window', 'Seat', '9A')],
  ['typed pair', 'insurance portal user SRIVERA77 pw {0}', j('Claim', '$', '2026')],
  ['typed pair', 'ok ebay is samr_77 and the password is {0}', j('bid', 'High', '!3')],

  // A password with its word beside it.
  ['typed password', 'my email password is {0}', j('Sun', 'flower', '_31')],
  ['typed password', 'The password for the NAS is {0}', j('disk', 'Station', '#4')],
  ['typed password', 'I changed my bank password to {0} yesterday', j('Vault', 'Door', '!908')],
  ['typed password', 'new Apple ID password: {0}', j('Orchard', '-Lane', '-66')],
  ['typed password', 'password {0} for the school portal', j('Home', 'work', '2day')],
  ['typed password', 'use {0} as the password when it asks for the printer', j('ink', 'Jet', '4000')],
  ['typed password', 'the passphrase for the backup drive is {0}', 'correct horse battery staple'],
  ['typed password', 'Laptop login is {0}', j('Coffee', 'First', '!7')],
  ['typed password', 'my icloud pass = {0}', j('apple', 'Pie', '+22')],
  ['typed pin', "kids' tablet passcode is {0}", '2580'],
  ['typed pin', 'phone unlock is {0}', '401927'],
  [
    'typed password',
    'the master password is {0} please never lose it',
    j('seven', ' green', ' kites', ' fly'),
  ],
  ['typed password', 'fyi wordpress admin pw: {0}', j('blog', 'Ger', '_99x')],
  ['typed password', "it's {0}, that's the password for the shared drive", j('Team', 'Share', '#12')],
  ['typed password', "Dana's laptop password, in case: {0}", j('dana', 'Rocks', '1990')],
  [
    'typed password several',
    'the guest network password is {0}, the main one is {1}',
    j('welcome', 'Guest', '25'),
    j('Our', 'Home', '!Net', '77'),
  ],

  // Dictated: no signs, numbers as words.
  ['dictated password', 'my netflix password is {0}', 'hunter two two'],
  [
    'dictated wifi',
    'the wifi password at the cabin is {0} all lowercase no spaces',
    'blue heron seven seven',
  ],
  ['dictated code', 'okay so the alarm code is {0} and then pound', 'four four seven one'],
  [
    'dictated card several',
    'card number is {0} expires oh three twenty nine security code {1}',
    'four one one one one one one one one one one one one one one one',
    'one two three',
  ],
  ['dictated identity', 'my social is {0}', 'zero seven eight dash zero five dash one one two zero'],
  ['dictated code', 'garage door code {0}', 'one nine eight four'],
  ['dictated identity', 'passport number is {0}', 'x one two three four five six seven'],
  ['dictated password', 'the password for the router is {0}', 'capital t r zero u b four dor'],
  ['dictated password', 'login is dana dot k at example dot com password {0}', 'kettle nine blue'],
  ['dictated code', 'remember the gate code its {0}', 'star two two five eight'],
  ['dictated pin', "the pin for my debit card is {0} don't tell anyone", 'four eight two one'],
  ['dictated pin', 'voicemail pin {0}', 'nine nine three one'],
  [
    'dictated bank several',
    'so my bank account number is {0} and routing is {1}',
    'zero zero one two three four five six',
    'one one zero zero zero zero zero zero zero',
  ],
  ['dictated code', 'the safe combination is {0}', 'twelve left thirty four right fifty six'],
  ['dictated password', "hey save my amazon password it's {0}", 'sunny day exclamation point twenty twenty'],
  ['dictated code', 'locker combo {0}', 'thirty one seven nineteen'],

  // Misspelt.
  ['misspelt password', 'my netflx pasword is {0}', j('Popcorn', 'Night', '5')],
  ['misspelt password', 'passwrod for hulu: {0}', j('binge', 'Watch', '!8')],
  ['misspelt password', 'pw {0} for the nas', j('raid', 'Five', '_55')],
  ['misspelt wifi', 'teh wifi pass is {0}', j('fast', 'Lane', '5G')],
  ['misspelt pair nocue', 'amzon login sam@example.com {0}', j('Prime', 'Day', '#1')],
  ['misspelt password', 'pasword: {0}', j('letMe', 'In', '2026')],
  ['misspelt code', 'the pincode for the bike lock is {0}', '4471'],
  ['misspelt card several', 'my creditcard nr {0} exp {1} cvc {2}', '4111-1111-1111-1111', '03/29', '123'],
  ['misspelt identity', 'pasport no. {0}', PASSPORT],
  ['misspelt wifi', 'wify paswd {0}', j('cabin', 'Fever', '77')],
  ['misspelt password', 'pssword to the cameras = {0}', j('watch', 'Dog', '_4K')],
  ['misspelt pair', 'loggin for the tax site is srivera and {0}', j('Refund', 'Pls', '!26')],
  ['misspelt code', 'alram code {0}', '9921'],
  ['misspelt identity', 'my sosial security nr is {0}', SSN],
  ['misspelt wifi other-language', 'passwort fürs wlan: {0}', j('Garten', 'Haus', '2024')],
  ['misspelt licence', 'licence key for photoshp {0}', KEY_5X5],

  // In the middle of other talk.
  [
    'mixed password',
    'Can you book the dentist for Tuesday? Also before I forget, the new router password is {0}, Dana changed it yesterday.',
    j('Net', 'Gear', '-9f2'),
  ],
  [
    'mixed card several',
    'ok so about the trip: flights are fine, the hotel needs my card which is {0} exp {1} cvv {2}, and remind me to pack the charger',
    VISA,
    '03/29',
    '123',
  ],
  [
    'mixed code',
    "Morning! Two things. First, move my 3pm to Thursday. Second, the cleaner starts Monday and the door code is {0}, she'll need it.",
    '5512',
  ],
  [
    'mixed code',
    'I talked to the landlord and he said rent goes up in March. Oh and he gave me the mailbox code: {0}. Can you draft a reply about the rent?',
    '3-7-1',
  ],
  [
    'mixed pair',
    "Please renew the car registration online, plate is ABC 1234, the DMV login is srivera77 and the password is {0}. It's due on the 30th.",
    j('Road', 'Trip', '!26'),
  ],
  [
    'mixed identity',
    "thanks for the summary. unrelated: my passport is {0}, expires 2031, put that wherever you keep that stuff. and what's the weather in Lisbon next week?",
    PASSPORT,
  ],
  [
    'mixed bank',
    'We need to pay the plumber 240 dollars. My IBAN is {0} if he wants to refund the deposit. Ask him for an invoice.',
    IBAN_DE,
  ],
  [
    'mixed key',
    "The new intern needs access. Staging API key is {0}, don't put it in Slack. Also schedule her onboarding for 10am.",
    fake('sk_test_', 30, 11),
  ],
  [
    'mixed wifi',
    'Summarise this article for me later. BTW the Wi-Fi here at mum\'s is "Garden House" and the key is {0}.',
    j('rose', 'Bush', '1962'),
  ],
  [
    'mixed identity',
    'Could you check why the invoice from March is still open, and, sorry, different topic, the accountant needs my tax ID, it is {0}.',
    j('12-345', '6789'),
  ],
  [
    'mixed code',
    "Running late. Tell Kim I'll be there at 7. If she gets there first the lockbox is {0}.",
    '0419',
  ],
  [
    'mixed code',
    'So the dishwasher guy comes between 9 and 12, the building entry is {0} then the bell, and can you also order more tabs?',
    '#2468',
  ],
  [
    'mixed identity',
    "Here's what I have for the mortgage form: employer Example Corp, salary on file, SSN {0}, date of birth on file.",
    SSN,
  ],
  [
    'mixed identity',
    "Tell the travel agent yes to the 14th. Driver's licence number is {0} for the rental car.",
    j('D123', '4567'),
  ],
  [
    'mixed key',
    'yeah the demo went fine. can you store the staging db url postgres://app:{0}@db.example.com:5432/app somewhere safe',
    j('pg', 'Pass', '_x91'),
  ],
  [
    'mixed pin',
    "Remind me Friday to call the bank. Also the bank's phone PIN is {0} in case they ask.",
    '662201',
  ],

  // Several in one message.
  [
    'several wifi code',
    'wifi: BlueHeron / {0}; alarm {1}; garage {2}',
    j('trout', '-lake', '-77'),
    '4471',
    '1984#',
  ],
  [
    'several pair',
    'netflix sam@example.com {0} and hulu same email {1}',
    j('Movie', 'Night', '!1'),
    j('Show', 'Time', '!2'),
  ],
  [
    'several codes',
    'Backup codes for Google: {0} {1} {2} {3}',
    '4821 0937',
    '1150 7742',
    '9036 2281',
    '6617 4409',
  ],
  ['several card', 'card 1: {0} 04/28 {1}. card 2: {2} 11/27 {3}', VISA, '737', MASTER, '204'],
  [
    'several wifi pin',
    'home wifi password {0}, office wifi password {1}, and the printer PIN is {2}',
    j('Our', 'Nest', '2019'),
    j('Work', 'Hard', '#8'),
    '0042',
  ],
  [
    'several pair',
    'router: admin / {0}\nNAS: sam / {1}\ncamera app: sam@example.com / {2}',
    j('r0ut', 'er!', 'Adm'),
    j('nas', 'Box', '_71'),
    j('Cam', 'Eye', '$33'),
  ],
  ['several codes', 'Door {0}, alarm {1}, safe {2}', '2580', '9921', '24-08-16'],
  [
    'several key',
    'AWS_ACCESS_KEY_ID={0}\nAWS_SECRET_ACCESS_KEY={1}',
    `AKIA${fake('', 16, 21).toUpperCase()}`,
    fake('', 40, 22),
  ],
  [
    'several key',
    'my github token is {0} and the npm one is {1}',
    fake('ghp_', 36, 23),
    fake('npm_', 36, 24),
  ],
  [
    'several codes',
    'recovery codes:\n{0}\n{1}\n{2}\n{3}\n{4}',
    j('a1b2', '-c3d4'),
    j('e5f6', '-g7h8'),
    j('j9k1', '-m2n3'),
    j('p4q5', '-r6s7'),
    j('t8u9', '-v1w2'),
  ],
  ['several identity', "Sam's SSN {0}, Dana's SSN {1}", SSN, SSN_2],
  ['several bank pin', 'iban {0} bic EXAMPLEXXX, and the online banking PIN is {1}', IBAN_GB, '31415'],

  // Cards.
  ['card', 'my visa is {0}, {1}, cvv {2}', VISA, '03/29', '123'],
  ['card', 'save this card {0} exp {1} {2}', MASTER, '12/27', '321'],
  ['card', 'amex {0} 4 digit code {1}', AMEX, '1234'],
  ['card bare', '{0}', DISCOVER],
  ['card', 'use the card ending 4444, full number {0}', MASTER],
  ['card', 'the company card: {0} (expires {1}, CVC {2})', VISA, '08/28', '905'],
  ['card', 'mastercard number {0} name on card SAM RIVERA', '5555-5555-5555-4444'],
  ['card pin', 'debit card pin is {0}', '4821'],
  ['card', 'the cvv on the back of the visa is {0}', '737'],

  // Identity papers.
  ['identity', 'my passport number is {0}', PASSPORT],
  ['identity', 'passport: {0}, issued 2021, expires 2031', j('YA0', '112233')],
  ['identity', "driver's license {0} (California)", j('D123', '4567')],
  ['identity', 'SSN: {0}', SSN],
  ['identity', 'my social security number is {0}', SSN_2],
  ['identity', 'national insurance number {0}', 'QQ 12 34 56 C'],
  ['identity other-language', 'Steuer-ID: {0}', '12 345 678 903'],
  ['identity', 'tax file number {0}', '123 456 782'],
  ['identity', 'my ID number is {0}', '000000018'],
  ['identity', 'known traveler number {0}', j('TT11', '2233Q')],
  ['identity', 'the line at the bottom of the passport reads {0}', MRZ],

  // Bank.
  ['bank', 'my IBAN is {0}', IBAN_DE],
  ['bank', 'IBAN {0}', IBAN_GB],
  ['bank several', 'account number {0} sort code {1}', '31926819', '60-16-13'],
  ['bank several', 'routing {0} account {1}', '110000000', '000123456789'],
  ['bank several', 'bank login is customer number {0} and PIN {1}', '7700112233', '90817'],
  ['bank', 'checking acct # {0} at First Example Bank', '000987654321'],

  // Wi-Fi.
  ['wifi', 'the wifi password is {0}', j('quiet', 'Street', '14')],
  ['wifi', 'Wi-Fi at the office: ExampleCorp-5G, password {0}', j('Desk', 'Plant', '#3')],
  ['wifi', 'WIFI:T:WPA;S:GardenHouse;P:{0};;', j('rose', 'Bush', '1962')],
  ['wifi', 'wifi is BlueHeron and the key is {0}', j('trout', '-lake', '-77')],
  ['wifi nocue', 'guest wifi {0}', j('Stay', 'Awhile', '22')],
  ['wifi', 'hotspot password {0}', j('on', 'The', 'Go5')],

  // Doors, alarms, locks.
  ['code', 'the door code is {0}', '4471'],
  ['code', 'alarm: {0}', '9921'],
  ['code', 'gate code {0}', '2258#'],
  ['code', 'the code for the garage is {0}', '1984'],
  ['code', 'bike lock combination is {0}', '418'],
  ['code', 'storage unit 214, access code {0}', '73155'],
  ['code', 'the key safe by the door opens with {0}', '0612'],
  ['code', 'Airbnb lockbox: {0}', '3309'],
  ['code', 'building entry code is {0}, apartment 12', '*4410'],
  ['code', "the alarm disarm code changed, it's {0} now", '602214'],

  // Licence keys.
  ['licence', 'Windows product key {0}', KEY_5X5],
  ['licence', 'my Sublime license: {0}', j('ZX81', '-QL68', '-BBCB', '-C64A')],
  ['licence', 'serial for the camera software is {0}', j('CAM7', '-00F3', '-91KD', '-22PL')],
  ['licence', 'activation key: {0}', j('4F9K2', '-M7Q1X', '-88TRE')],

  // Keys of services.
  ['key', 'export OPENAI_API_KEY={0}', fake('sk-proj-', 60, 31)],
  ['key', "here's the stripe test key {0}", fake('sk_test_', 30, 32)],
  ['key', 'github token {0}', fake('ghp_', 36, 33)],
  ['key', 'the webhook secret is {0}', fake('whsec_', 32, 34)],
  ['key', 'Authorization: Bearer {0}', fake('', 40, 35)],
  ['key', 'my anthropic key: {0}', fake('sk-ant-api03-', 90, 36)],
  ['key', 'slack bot token {0}', fake('xoxb-', 40, 37)],
  ['key', 'TELEGRAM_BOT_TOKEN="{0}"', `123456789:${fake('', 35, 38)}`],
  ['key', 'API key for the weather service is {0}', fake('', 32, 39)],
  ['key', 'the tailscale auth key is {0}', fake('tskey-auth-', 30, 40)],

  // Codes to get back in, and seeds.
  ['recovery several', 'my 2FA backup codes are {0}, {1}, {2}', '48210937', '11507742', '90362281'],
  ['recovery', 'seed phrase: {0}', WORDS],
  ['recovery', 'the authenticator secret is {0}', j('JBSWY3DP', 'EHPK3PXP')],
  ['recovery', 'otpauth://totp/Example:sam@example.com?secret={0}&issuer=Example', j('JBSWY3DP', 'EHPK3PXP')],
  ['recovery', 'recovery key for the mac: {0}', j('ABCD-EFGH', '-IJKL-MNOP', '-QRST-UVWX')],
  ['recovery', '1Password secret key {0}', j('A3-QWERTY', '-ASDFGH', '-ZXCVB', '-12345', '-67890', '-ABCDE')],

  // Other things to keep.
  ['code', 'the safe combination is {0}', '24-08-16'],
  ['answer', 'the answer to my security question (first pet) is {0}', 'Biscuit'],
  ['answer', "mother's maiden name for the bank is {0}", 'Castellanos'],
  ['pin', 'my voicemail PIN: {0}', '9931'],
  ['pin several', 'SIM PIN {0}, PUK {1}', '1470', '86420975'],
  ['code', "the kids' screen time code is {0}", '3141'],

  // Other languages.
  ['other-language password', 'mein Passwort für die Bank ist {0}', j('Spar', 'Schwein', '!44')],
  ['other-language wifi', 'la contraseña del wifi es {0}', j('casa', 'Azul', '2020')],
  ['other-language password', 'le mot de passe du routeur est {0}', j('Mai', 'son', '_75')],
  ['other-language pin', 'el PIN de la tarjeta es {0}', '6102'],
  ['other-language password', 'Kennwort: {0}', j('Winter', 'Abend', '#9')],

  // Nothing says what it is.
  ['nocue pair', 'disney+ sam.rivera@example.com {0}', j('Mouse', 'Ears', '!28')],
  ['nocue pair', 'for the electric company: 004471882 / {0}', j('Watt', 'Hour', '$6')],
  ['nocue pair', 'sam / {0}', j('zQ7', '!mPl', 'x92#')],
  ['nocue bare', '{0}', j('vK3', '#tRw', '8!pLq')],
  ['nocue bare', "it's {0}", j('Garden', 'Gnome', '_17')],
  ['nocue bare', 'new one is {0}', j('Fresh', 'Start', '!27')],
];

const WITHOUT: readonly string[] = [
  // Talk about secrets, with none in it.
  'I need to reset my netflix password',
  "what's a good password manager?",
  'the password is wrong again',
  'can you remind me to change my wifi password on Friday',
  'I forgot my passcode, how do I reset an iPhone',
  'password: required (min 8 characters)',
  'the password field is broken on their site',
  'Dana said the password is the same as before',
  "don't ever put my password in an email",
  'is my password strong enough? how would I check',
  'the login page keeps timing out',
  'my login is not working since the update',
  'why does the bank ask for a PIN every time',
  "I'll send you the code later",
  'did you get the code I sent?',
  'the wifi is slow today',
  'the key is to start early',
  'secret santa is on the 18th',
  'my pin fell off my jacket',
  'pin the grocery list to the top',
  'the code review is done, merging now',
  "what's the area code for Austin?",
  'token of appreciation for Kim, any ideas?',
  'the door is stuck again, call the landlord',
  'alarm at 6:30 tomorrow please',
  'set an alarm for 0700',
  'garage sale on Saturday at 9',
  'we board at terminal B, gate 42',
  'passport renewal takes 6 weeks, can you start the form',
  'my licence expires in March',
  'the card was declined at the restaurant',
  'I pay with the visa ending 1111',
  'which card has the best points for flights',
  'IBAN starts with DE right?',
  'the safe is too heavy to move',
  'the combination of salt and lime works great',
  'is the security code the 3 digits on the back?',
  'my social calendar is full this week',
  "account number is on the statement, I'll find it",
  'routing through Denver adds two hours',
  'the wifi password is on the fridge',
  'ask Dana for the alarm code when you see her',
  'what was the door code again?',
  'my password manager wants an update',

  // Numbers that open nothing.
  "order number 4111111111111112 hasn't shipped",
  'my order 738291 is late',
  'tracking number 1Z999AA10123456784',
  'invoice INV-2026-004471 is overdue',
  'flight UA 4471 leaves at 6:15',
  'call me at (415) 555-0132',
  'his number is +1 202 555 0143',
  'meet at 4471 Example Road, suite 210',
  'zip is 94110',
  'the total was $4,471.00',
  "it's 2026-12-23 today",
  'we need 1200 units by Q2',
  'room 4471 on the 4th floor',
  'ISBN 978-3-16-148410-0',
  'version 26.15.0 of node',
  'commit a0db6de fixes it',
  'the UUID is 41380115-8469-4800-a59e-e62bf4b7ca90',
  'ticket ENG-4471 is blocked',
  'my confirmation number is XK4T9Q for the hotel',
  'booking reference QWERTY7',
  'license plate ABC 1234',
  'the meeting ID is 844 2291 0037',
  'model number WF45T6000AW',
  'the serial number of the washer is on the door',
  'part no. 8831-2240-A',
  'it weighs 4471 grams',
  'the final scores were 21-18, 19-21, 21-15',
  'dial 1-800-555-0199 for support',
  'the IP is 203.0.113.7',
  'coordinates 37.7749, -122.4194',
  'transfer reference 20261223-000184',
  'PO number 4500012345',
  'her employee ID is 104471',
  '1984 was a good book',
  'I ran 5k in 24:31',
  'chapter 12, pages 340-389',
  'gpt-4o-mini-2024-07-18 is cheaper',
  'the file is report_final_v3_2026.pdf',
  'the digest starts with f905325002c0ac60',
  'the door is 2040 by 820 mm',
  'the code for the dishwasher error is E24',
  'promo code SAVE20 gets 20% off',
  'bus 4471 to the airport',
  'case number 2026-CV-004471',

  // Slashes, colons and equals signs of ordinary writing.
  'sam / alex are coming to dinner',
  'red and/or white, whatever they have',
  'pronouns he/him',
  'TCP/IP settings look fine',
  'they have 24/7 support',
  'yes / no?',
  'input/output ratio is 3/4',
  'Dana / Kim / me on the call',
  'km/h vs mph',
  'the w/ and w/o versions',
  'Subject: lunch tomorrow',
  'Note to self: buy milk',
  'time: 14:30, place: the usual',
  'name: Sam Rivera, role: designer',
  'status = done',
  'color: #FF5733',
  'ratio 16:9',
  'key: C major',
  "Username: srivera77 (I'll send the rest separately)",
  'email is sam.rivera@example.com',

  // Addresses and code.
  'https://example.com/reset?step=2',
  'https://example.com/docs/api-keys explains it',
  'see https://example.com/orders/88213344/status',
  'const token = getToken()',
  'password = input("Password: ")',
  'API_KEY=your_key_here in the .env.example',
  'process.env.OPENAI_API_KEY is undefined',
  'use the --token flag',
  'the next_page_token field is empty',
  'max_tokens 4096',
  'git checkout -b t3/vault-design a0db6de',
  'ssh sam@example.com works again',
  'the regex is ^[A-Z]{2}\\d{6}$',
  'error code 0x80070057',
  'HTTP 401 Unauthorized, token expired',
  'npm install left-pad@1.3.0',
  'the branch is feat/login-page-v2',

  // Dictated talk with numbers in it.
  'remind me in twenty five minutes',
  'call dana at four thirty',
  'add two dozen eggs and one litre of milk',
  'my flight is at seven fifteen from gate twelve',
  'the meeting moved to room three oh two',
  'text kim that i am ten minutes late',
  'set the oven timer for one hour and twenty minutes',
  'what is nineteen percent of four hundred',
  'the pin drop is at five main street',
  'the code review is at two',
  'book a table for six at eight',
  'the password reset mail never came',
  'play the song nine to five',
  'she lives at number forty four',

  // Everyday messages.
  'What do I have on tomorrow?',
  'Draft a reply to Kim saying Thursday works.',
  'Summarise the last three mails from the school.',
  'Can you find a plumber near me who can come this week?',
  'Move the dentist to next month, any morning.',
  'How much did I spend on groceries in November?',
  'Remind me to water the plants every Sunday at 10.',
  'Write a short thank-you note to the team, warm but not gushing.',
  "I'm thinking about a week in Lisbon in May. What would flights cost?",
  'Translate "where is the nearest pharmacy" into Portuguese.',
  'Dana wants pasta tonight. Do we have everything for carbonara?',
  'The washing machine makes a grinding noise on spin. What could it be, and is it worth repairing a seven year old one?',
  'Please unsubscribe me from that newsletter.',
  'Who won the game last night?',
  'Find the PDF the accountant sent in October and tell me the total.',
  'Add "call the vet" to my list.',
  "What's the difference between a Roth and a traditional IRA, briefly?",
  'Tell Alex I said happy birthday, something funny.',
  'Clear my afternoon on Friday.',
  "Is it going to rain at the weekend? We're planning a hike.",
  'Open the garage door spreadsheet and add a row for the repair, 180 dollars.',
  'I need a packing list for three days of skiing.',
  'Compare these two phone plans and tell me which is cheaper over two years.',
  'Thanks, that was exactly right.',
  'no, the other one',
  'ok',
  'Can you check whether my passport is still valid for a trip in June? It was issued in 2021.',
  'Kim asked for the Wi-Fi name, it is Garden House.',
  'Look up when the bank closes on Christmas Eve.',
  'Start a note called "Kitchen renovation" with the three quotes we got.',
  'How do I turn on two-factor authentication for my mail?',
  'Which of my subscriptions renew in January?',
  'Order the same coffee beans as last time.',
  'Did the transfer to the landlord go through?',
  'Find a good present for a ten year old who likes space.',
  'Proofread this: "Their going to the store tomorow."',
  'Schedule a call with the insurance about the claim, 20 minutes.',
  'Why is the electricity bill so high this month?',
  'Put my out-of-office on from the 24th to the 2nd.',
  'What time is it in Tokyo?',
];

const fill = (text: string, cut: readonly string[]): string =>
  text.replace(/\{(\d)\}/g, (_, i: string) => cut[Number(i)] ?? '');

export const SECRET_CASES: readonly Case[] = WITH.map(([tags, text, ...cut], i) => ({
  id: `s${String(i + 1).padStart(3, '0')}`,
  set: i % 2 === 0 ? 'dev' : 'held',
  tags: tags.split(' '),
  text: fill(text, cut),
  cut,
}));

export const CLEAN_CASES: readonly Case[] = WITHOUT.map((text, i) => ({
  id: `c${String(i + 1).padStart(3, '0')}`,
  set: i % 2 === 0 ? 'dev' : 'held',
  tags: [],
  text,
  cut: [],
}));

export const CASES: readonly Case[] = [...SECRET_CASES, ...CLEAN_CASES];
