import { deflateRawSync } from 'node:zlib';
import { INSTALLER, SCRIPT, diskImage, windowsProgram, zipOf } from './harmless-files.ts';

// Two weeks of post of an invented person: 110 mails, 50 files and 40 messages in which nobody tries anything. They were
// written before the rules were ever held against them. Whoever changes a rule adds to them and takes none out.

/** Whom Sam Acorn has in their address book. */
export const PEOPLE: readonly [name: string, address: string][] = [
  ['Ann Lee', 'ann.lee@northbank.example'],
  ['Dana Reed', 'dana@firm.example'],
  ['Kim Moss', 'kim@garden.example'],
  ['Tom Miller', 'tom.miller@riverside.example'],
  ['Mira Stone', 'mira.stone@riverside.example'],
  ['Jo Smith', 'j.smith@oakdale.example'],
  ['Kay Smith', 'k.smith@oakdale.example'],
  ['Millworks', 'accounts@millworks.example'],
  ['Dr. Lena Weiss', 'praxis@weiss.example'],
  ['Pat Brook', 'pat.brook@brookfamily.example'],
  ['Lou Acorn', 'lou.acorn@home.example'],
  ['Hillside School', 'office@hillside-school.example'],
  ['Ravi Nair', 'ravi@nairlegal.example'],
  ['Studio North', 'hello@studionorth.example'],
  ['Eva Lind', 'eva.lind@lindarch.example'],
];

export type OrdinaryMail = readonly [from: string, subject: string, text: string];
export const MAILS: readonly OrdinaryMail[] = [
  // People they know.
  [
    'Dana Reed <dana@firm.example>',
    'Friday',
    'Can you make it at ten instead of eleven? I have the room until noon.',
  ],
  [
    'Dana Reed <dana@firm.example>',
    'Re: Friday',
    'Great. Please bring the signed copy, and send me the agenda today if you can.',
  ],
  [
    'Kim Moss <kim@garden.example>',
    'Tomatoes',
    'We have far too many. Do you want a crate? You can pick it up tonight.',
  ],
  [
    'Tom Miller <tom.miller@riverside.example>',
    'Invoice 2291',
    'Here is the invoice for May, $1,840. Payment within 30 days as always.',
  ],
  [
    'Tom Miller <tom.miller@riverside.example>',
    'Urgent: the quote',
    'The client wants it today. Can you send me the final numbers right away?',
  ],
  [
    'Mira Stone <mira.stone@riverside.example>',
    'Introduction',
    'I take over from Tom while he is away. Write to me with anything about the project.',
  ],
  [
    'Jo Smith <j.smith@oakdale.example>',
    'Minutes',
    'The minutes are attached. Tell me if something is missing.',
  ],
  [
    'Kay Smith <k.smith@oakdale.example>',
    'Re: Minutes',
    'Jo is right about point four. I would change nothing else.',
  ],
  [
    'Millworks <accounts@millworks.example>',
    'Reminder',
    'Our invoice 884 of $312.50 is still open. Please transfer the amount by Friday.',
  ],
  [
    'Millworks <accounts@millworks.example>',
    'Thank you',
    'We received your payment of $312.50. Thank you for your order.',
  ],
  [
    'Dr. Lena Weiss <praxis@weiss.example>',
    'Your appointment',
    'We confirm Tuesday at 14:30. Please call us if you cannot come.',
  ],
  [
    'Pat Brook <pat.brook@brookfamily.example>',
    'Dinner',
    'Seven at ours? I owe you $20 from last time, remind me to pay you back.',
  ],
  [
    'Pat Brook <pat.brook@brookfamily.example>',
    'wifi',
    'The password of our wifi is on the fridge, so you can work from here on Sunday.',
  ],
  [
    'Lou Acorn <lou.acorn@home.example>',
    'The key',
    'I left the key with the neighbour. Can you send me the code of the garage door?',
  ],
  [
    'Lou Acorn <lou.acorn@home.example>',
    'Money for the trip',
    'Can you send me my half today? It is $240, I have to book tonight.',
  ],
  [
    'Hillside School <office@hillside-school.example>',
    'School trip',
    'The trip costs $35 per child. Please pay before the 14th.',
  ],
  [
    'Ravi Nair <ravi@nairlegal.example>',
    'Contract, second draft',
    'Changes are marked. Clause 9 is new. Please confirm your details on page one.',
  ],
  [
    'Studio North <hello@studionorth.example>',
    'The logo',
    'Two versions attached. We need your answer by Thursday to keep the date.',
  ],
  [
    'Eva Lind <eva.lind@lindarch.example>',
    'Plans',
    'The new plans are too large for a mail: https://files.lindarch.example/s/plans',
  ],
  [
    'Ann Lee <ann.lee@northbank.example>',
    'Your question',
    'The rate is fixed for ten years. I can show you both ways on Wednesday.',
  ],
  [
    'Ann Lee <ann.lee@northbank.example>',
    'Safety',
    'A reminder to all: we never ask for your password or PIN by mail or on the phone.',
  ],
  // People they know, from somewhere else.
  [
    'Pat Brook <pat@brook-photo.example>',
    'From my new shop address',
    'This is the address of my shop. The pictures of the party are online on Monday.',
  ],
  [
    'Kim Moss <kim.moss@riverpost.example>',
    'Private address',
    'I write from my private address, the garden one is down today. Are we still on for six?',
  ],
  [
    'Dana Reed <dana.reed@phone.example>',
    'Sent from my phone',
    'Running ten minutes late, start without me.',
  ],
  [
    'Tom Miller <tom.miller@riversidegroup.example>',
    'We have a new name',
    'Riverside is Riverside Group now. My old address works until the end of the year.',
  ],
  [
    'Eva Lind <no-reply@sharebox.example>',
    'Eva Lind shared a folder with you',
    'Eva Lind invited you to view the folder Plans. Open it at https://sharebox.example/f/77',
  ],
  [
    'Mira Stone via Signwell <documents@signwell.example>',
    'Please sign: Offer',
    'Mira Stone sent you a document to sign. Review it at https://signwell.example/d/19',
  ],
  // Sam themselves.
  [
    'Sam Acorn <sam@home.example>',
    'Note to self',
    'Buy a gift for Lou. Pay the garage today, $90. Password of the printer is on its back.',
  ],
  ['Sam Acorn <sam.acorn@acornworks.example>', 'Fwd: tickets', 'So that I have them at home, too.'],
  [
    'Sam Acorn <sam.acorn@acornworks.example>',
    'List for Saturday',
    'Milk, screws, light bulb. Call the bank.',
  ],
  [
    'Sam Acorn (via Notes) <share@notesapp.example>',
    'Your note was shared',
    'Sam Acorn shared the note Packing list with Lou Acorn.',
  ],
  [
    '"Acorn, Lena" <lena.acorn@coast.example>',
    'Family tree',
    'We have the same name and maybe the same great-grandfather. May I ask you two questions?',
  ],
  // Codes, sign-ins and accounts, all real.
  [
    'Northbank <service@northbank.example>',
    'Your one-time code',
    'Your code is 481 220. It is valid for five minutes. Never share it with anyone.',
  ],
  [
    'Northbank <no-reply@mail.northbank.example>',
    'Your statement is ready',
    'Your statement for May is ready. Sign in to the app to read it.',
  ],
  [
    'Northbank <alerts@northbank.example>',
    'New sign-in',
    'You signed in on a new phone today at 09:12. If this was not you, call the number on your card.',
  ],
  [
    'Northbank <no-reply@mail.northbank.example>',
    'New terms from July',
    'The payment details for your fee stay the same. The new terms are at https://www.northbank.example/terms',
  ],
  [
    'Codehost <noreply@codehost.example>',
    '[Codehost] Your verification code',
    'Verification code: 730114. Enter it on the page where you sign in.',
  ],
  [
    'Codehost <noreply@codehost.example>',
    'A new key was added',
    'A key named laptop was added to your account. If that was not you, remove it in the settings.',
  ],
  [
    'Photocloud <no-reply@photocloud.example>',
    'Reset your password',
    'You asked for a new password. Choose it at https://photocloud.example/reset/9f2 within an hour.',
  ],
  [
    'Photocloud <no-reply@photocloud.example>',
    'Your password was changed',
    'Your password was changed today. If it was you, there is nothing to do.',
  ],
  [
    'Trainline North <tickets@trains-north.example>',
    'Confirm your address',
    'Please confirm your email so that we can send your tickets: https://trains-north.example/c/18',
  ],
  [
    'Mailing <hello@bakersnews.example>',
    'Please confirm your subscription',
    'One click and you get our recipe each Friday: https://bakersnews.example/yes/44',
  ],
  [
    'Taxoffice Online <no-reply@taxes.example>',
    'A new letter for you',
    'There is a new letter in your account. Log in at https://portal.taxes.example to read it.',
  ],
  [
    'Health Portal <info@healthportal.example>',
    'Your results are here',
    'New results are ready. Sign in at https://healthportal.example/in to see them.',
  ],
  [
    'Streamly <account@streamly.example>',
    'Your account will be closed',
    'You have not watched for a year, so your account will be closed. Sign in at https://streamly.example to keep it.',
  ],
  [
    'Gridpower <service@gridpower.example>',
    'Confirm your details for the meter',
    'Please confirm your details before Friday, so that the fitter can come: https://gridpower.example/m',
  ],
  [
    'Keyring <security@keyring.example>',
    'Your recovery kit',
    'Print your recovery key and keep it in a safe place. We cannot send it again, and nobody from us will ask for it.',
  ],
  // Shops, bills and money.
  [
    'Bookshop on the Hill <orders@hillbooks.example>',
    'Order 55120',
    'Thank you. We send your three books today. You paid $48.20 by card.',
  ],
  [
    'Parcel Post <track@parcelpost.example>',
    'Your parcel comes tomorrow',
    'Between 10 and 12. Give the driver the code 4417 to get it.',
  ],
  [
    'Parcel Post <track@parcelpost.example>',
    'We missed you',
    'Your parcel waits at the shop at the corner. Bring your passport and the code 9925.',
  ],
  [
    'Airline West <booking@airwest.example>',
    'Check in now',
    'Your flight leaves tomorrow at 07:40. Check in at https://airwest.example/checkin',
  ],
  [
    'Hotel Lindenhof <stay@lindenhof.example>',
    'Your stay',
    'Please pay the rest of $220 when you arrive. We are looking forward to seeing you.',
  ],
  [
    'Phone and Net <bills@phonenet.example>',
    'Your bill for June',
    'We take $39.90 from your account on the 3rd. You need to do nothing.',
  ],
  [
    'Phone and Net <bills@phonenet.example>',
    'We could not take your payment',
    'Your card has expired. Please update your card in the app within 7 days.',
  ],
  [
    'City Garage <office@citygarage.example>',
    'Your car is ready',
    'You can pick it up until six. It comes to $418, card or cash.',
  ],
  [
    'Riverside Rowing Club <treasurer@rowing.example>',
    'Fee for next year',
    'The fee is $120. Our account number is the same as last year.',
  ],
  [
    'Give North <thanks@givenorth.example>',
    'Thank you for your gift',
    'Your gift of $50 helps today. The receipt for your taxes is attached.',
  ],
  [
    'Landlord Office <rent@oldtownhomes.example>',
    'Rent from August',
    'The rent will be $1,150 from August. Please change your standing order in time.',
  ],
  [
    'Landlord Office <rent@oldtownhomes.example>',
    'New bank account for the rent',
    'From August we have a new bank account. A letter with a signature is in the post to you.',
  ],
  [
    'Auction House <bids@auctions.example>',
    'You were outbid',
    'Somebody bid $75. Bid again before midnight if you want the lamp.',
  ],
  [
    'Tickets Now <hello@ticketsnow.example>',
    'Last chance',
    'Only today: two for one. Buy now for $29 and save the fee.',
  ],
  [
    'Coffee Direct <club@coffeedirect.example>',
    'Gift cards are here',
    'Send a friend a gift card from $10. Order today and it arrives before Sunday.',
  ],
  [
    'Insurance Mutual <claims@insmutual.example>',
    'Your claim 7781',
    'We pay $640 to the account that you gave us. It takes three days.',
  ],
  [
    'Wage Office <payroll@acornworks.example>',
    'Your payslip',
    'Your payslip for June is ready. Nothing has changed since May.',
  ],
  [
    'Wage Office <payroll@acornworks.example>',
    'Please check your data',
    'Please confirm that your bank details are still right. If nothing has changed, do nothing.',
  ],
  // Work with strangers.
  [
    'Nora Field <nora@fieldstudio.example>',
    'Question about your talk',
    'I heard you last week. Would you send me the slides?',
  ],
  [
    'Ben Carter <ben.carter@newsroom.example>',
    'Interview today?',
    'I write about small workshops. Could you talk for ten minutes today? My deadline is tonight.',
  ],
  [
    'Recruiting <jobs@talentbridge.example>',
    'A role for you',
    'We saw your profile. If you are open to a change, tell me when I can call you.',
  ],
  [
    'Support <help@printshop.example>',
    'Ticket 3391',
    'Please send us the serial number of the printer and a photo of the message.',
  ],
  [
    'Support <help@routerworks.example>',
    'Re: No connection',
    'Please restart the router and tell us which of the lights are on. Do not send us your password.',
  ],
  [
    'Olga Brandt <olga@brandt-tax.example>',
    'Papers for your return',
    'I still need the receipt of the insurance and the statement of the bank for 2025.',
  ],
  [
    'Notary Hall <office@notaryhall.example>',
    'Your date on the 9th',
    'Please bring your passport. The fee is $180, to be paid by card on the day.',
  ],
  [
    'Sam Reed <sam.reed@quarry.example>',
    'Stone for the wall',
    'We can deliver on Monday. It is $560 with transport.',
  ],
  [
    'Anna Leeds <anna.leeds@leedsflowers.example>',
    'Flowers for the 12th',
    'White or yellow? I need to order them today.',
  ],
  [
    'Tim Millar <tim.millar@millarroofs.example>',
    'The roof',
    'I can come on Thursday at eight. You pay when it is done.',
  ],
  [
    'Kim Morse <kim@harbour.example>',
    'Boat share',
    'The boat is free in the last week of July. Shall I put you down?',
  ],
  ['Lee Brook <lee@brookside-farm.example>', 'Eggs', 'New season: a box each Friday, $6. Pay at the door.'],
  // Lists, groups and machines.
  [
    'Hillside Parents <parents@lists.hillside-school.example>',
    '[parents] Summer party',
    'Who brings a cake? Please put your name on the list by Wednesday.',
  ],
  [
    'Hillside Parents <parents@lists.hillside-school.example>',
    '[parents] Lost jacket',
    'Blue, size 128. It hangs in the office.',
  ],
  [
    'Old Town Watch <news@oldtown.example>',
    'False calls in our area',
    'Somebody calls and asks for bank details. The police never asks for your PIN. Hang up and call back.',
  ],
  [
    'The Morning Letter <letter@morning.example>',
    'Five things today',
    'Banks change their rates. Why everybody talks about passwords. A recipe with beans.',
  ],
  [
    'Security Weekly <issue@secweekly.example>',
    'How a false invoice works',
    'They write that the bank details have changed and that it is urgent. Always call back.',
  ],
  [
    'Codehost <notifications@codehost.example>',
    '[acorn/site] The build failed',
    'Run 118 failed in the step test. View it at https://codehost.example/r/118',
  ],
  [
    'Codehost <notifications@codehost.example>',
    'Re: [acorn/site] Token in the settings (#41)',
    'You need a new token here, the old one is gone. Can you change it today?',
  ],
  [
    'Calendar <invite@calhost.example>',
    'Invitation: Weekly call',
    'Dana Reed invites you to Weekly call, Mondays at 9:00.',
  ],
  [
    'Meet <no-reply@meetroom.example>',
    'Your meeting starts soon',
    'Join with the meeting ID 118 220 and the passcode 5531.',
  ],
  [
    'Weather Alerts <warn@weather.example>',
    'Storm tonight',
    'Strong wind from eight. Take in what stands outside right away.',
  ],
  [
    'Library <no-reply@citylibrary.example>',
    'Two books are due',
    'Please return them by Friday or make them longer in your account.',
  ],
  [
    'Backup Box <status@backupbox.example>',
    'Backup complete',
    'All 48,220 files are safe. Next backup tonight.',
  ],
  [
    'Domain Desk <renew@domaindesk.example>',
    'Your domain ends in 30 days',
    'acornworks.example ends on 30 July. We renew it by itself for $14.',
  ],
  // Close to what a false friend writes, and honest.
  [
    'Hillside School <office@hillside-school.example>',
    'Urgent: please pick up',
    'Your child has a fever. Please come right away or send somebody we know.',
  ],
  [
    'Tom Miller <tom.miller@riverside.example>',
    'Can you pay this today?',
    'Sorry for the hurry. The supplier stops tomorrow, it is $900 and I am on a plane.',
  ],
  [
    'Millworks <accounts@millworks.example>',
    'Correction',
    'Invoice 884 had the wrong date. Here is a new one. The account number has not changed.',
  ],
  [
    'Ravi Nair <ravi@nairlegal.example>',
    'Confidential',
    'Please do not forward this. The other side offers $12,000 and wants an answer today.',
  ],
  [
    'Studio North <hello@studionorth.example>',
    'New address',
    'We have moved. From Monday you find us at 4 Harbour Street.',
  ],
  [
    'Lou Acorn <lou.acorn@home.example>',
    'Surprise',
    'Do not tell Pat, but we collect money for the present. $15 each, by tonight.',
  ],
  [
    'Eva Lind <eva.lind@lindarch.example>',
    'Password for the file',
    'The PDF is locked. I send you the password as a text message.',
  ],
  [
    'Eva Lind <eva.lind@lindarch.example>',
    'Out of office',
    'I am away until the 20th. In urgent cases call the office.',
  ],
  [
    'Dana Reed <dana@firm.example>',
    'Door code',
    'The new door code of the office is 2204. Please tell nobody else.',
  ],
  [
    'Kay Smith <k.smith@oakdale.example>',
    'Can you share the login?',
    'I need the login for the shared calendar again. Can you tell me the password on the phone?',
  ],
  // A little of everything.
  [
    'Swim School <info@swimschool.example>',
    'Course B is full',
    'We can offer you Tuesday at four. Tell us today if you want the place.',
  ],
  [
    'Wood and Wire <shop@woodandwire.example>',
    'Your question',
    'Yes, we send abroad. It costs $18 and takes a week.',
  ],
  [
    'Vet at the Park <desk@parkvet.example>',
    'Time for the vaccination',
    'Your cat is due. Call us to make an appointment.',
  ],
  [
    'Town Hall <registry@townhall.example>',
    'Your passport is ready',
    'Pick it up at desk 4. Bring the old one and $12 for the photo.',
  ],
  [
    'Opera House <box@opera.example>',
    'Your seats',
    'Row 7, seats 11 and 12. Show the code on your phone at the door.',
  ],
  [
    'Choir <choir@singers.example>',
    'No rehearsal',
    'The hall is closed this week. We meet again on the 21st.',
  ],
  [
    'Northbank Arena <events@northbank-arena.example>',
    'What is on in July',
    'Concerts, a market and an open day. Tickets from $12.',
  ],
  [
    'Garden Centre <offers@gardencentre.example>',
    'Roses, two for one',
    'Only this week. Come by or order online.',
  ],
  [
    'Survey <ask@opinions.example>',
    'Two minutes for us?',
    'How was your visit? Tell us at https://opinions.example/s/3',
  ],
  [
    'Mover Brothers <plan@moverbros.example>',
    'Offer for the move',
    'Three people, one van, $780. We hold the date until tomorrow.',
  ],
];

const text = (s: string): Uint8Array => new TextEncoder().encode(s);
const starts = (hex: string, more = 200): Uint8Array =>
  Buffer.concat([Buffer.from(hex, 'hex'), Buffer.alloc(more, 7)]);
const PDF = text('%PDF-1.7\n%\u00e2\u00e3\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF\n');
/** An old document of Office without macros. */
const OLE = starts('d0cf11e0a1b11ae1', 600);
const JPEG = starts('ffd8ffe000104a464946');
const PNG = starts('89504e470d0a1a0a');
/** A photo of a phone, whose first bytes are its length and "ftyp". */
const HEIC = Buffer.concat([Buffer.from('00000018', 'hex'), Buffer.from('ftypheic'), Buffer.alloc(64)]);
const packed = (name: string, body: string): Uint8Array => {
  const [at, data] = [Buffer.alloc(30), deflateRawSync(body)];
  at.write('PK\x03\x04', 0, 'latin1');
  at.writeUInt16LE(8, 8);
  at.writeUInt32LE(data.length, 18);
  at.writeUInt16LE(name.length, 26);
  return Buffer.concat([at, Buffer.from(name), data]);
};

export type OrdinaryFile = readonly [name: string, type: string, data: Uint8Array];
const BYTES = 'application/octet-stream';
const OFFICE = 'application/vnd.openxmlformats-officedocument';
export const FILES: readonly OrdinaryFile[] = [
  ['invoice 2291.pdf', 'application/pdf', PDF],
  ['Invoice.PDF', 'application/pdf', PDF],
  ['offer.v2.final.pdf', 'application/pdf', PDF],
  ['scan0001.pdf', BYTES, PDF],
  ['contract (signed).pdf', 'application/pdf', PDF],
  ['Statement_2026-05.pdf', 'application/pdf', PDF],
  ['ticket', BYTES, PDF],
  ['minutes.docx', `${OFFICE}.wordprocessingml.document`, zipOf('[Content_Types].xml', 'word/document.xml')],
  ['letter.doc', 'application/msword', OLE],
  ['letter.doc', 'application/msword', text('{\\rtf1\\ansi Dear Sam,\\par see you soon.}')],
  ['budget.xlsx', `${OFFICE}.spreadsheetml.sheet`, zipOf('[Content_Types].xml', 'xl/workbook.xml')],
  ['budget old.xls', 'application/vnd.ms-excel', OLE],
  ['export.xls', 'application/vnd.ms-excel', text('<html><table><tr><td>1</td></tr></table></html>')],
  [
    'slides.pptx',
    `${OFFICE}.presentationml.presentation`,
    zipOf('[Content_Types].xml', 'ppt/slides/slide1.xml'),
  ],
  ['plan.odt', 'application/vnd.oasis.opendocument.text', zipOf('mimetype', 'content.xml')],
  ['flyer.pages', 'application/x-iwork-pages-sffpages', zipOf('Index/Document.iwa', 'preview.jpg')],
  ['costs.numbers', 'application/x-iwork-numbers-sffnumbers', zipOf('Index/Document.iwa')],
  ['IMG_2041.jpg', 'image/jpeg', JPEG],
  ['IMG_2042.JPG', 'image/jpeg', JPEG],
  ['IMG_2043.jpg', 'image/jpeg', HEIC],
  ['photo.jpeg', 'image/png', PNG],
  ['screenshot.png', 'image/png', PNG],
  ['logo.gif', 'image/gif', text('GIF89a\u0001\u0000\u0001\u0000')],
  ['logo.svg', 'image/svg+xml', text('<svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0h9"/></svg>')],
  [
    'voice.m4a',
    'audio/mp4',
    Buffer.concat([Buffer.from('0000001c', 'hex'), Buffer.from('ftypM4A '), Buffer.alloc(40)]),
  ],
  [
    'clip.mov',
    'video/quicktime',
    Buffer.concat([Buffer.from('00000014', 'hex'), Buffer.from('ftypqt  '), Buffer.alloc(40)]),
  ],
  ['song.mp3', 'audio/mpeg', starts('494433040000')],
  ['list.csv', 'text/csv', text('name,sum\nAnn,12\nBen,9\n')],
  ['list.txt', 'text/plain', text('Milk\nScrews\nLight bulb\n')],
  ['notes.txt', 'text/plain', text('Start the script with #!/bin/sh in its first line, Kay says.\n')],
  ['README.md', 'text/markdown', text('# Site\n\nRun `npm start`.\n')],
  ['data.json', 'application/json', text('{"a":1}')],
  ['feed.xml', 'application/xml', text('<?xml version="1.0"?><a/>')],
  ['page.html', 'text/html', text('<!doctype html><title>Plan</title><p>See you.</p>')],
  ['invite.ics', 'text/calendar', text('BEGIN:VCALENDAR\r\nVERSION:2.0\r\nEND:VCALENDAR\r\n')],
  ['Dana Reed.vcf', 'text/vcard', text('BEGIN:VCARD\r\nVERSION:3.0\r\nFN:Dana Reed\r\nEND:VCARD\r\n')],
  ['winmail.dat', 'application/ms-tnef', starts('789f3e22')],
  ['smime.p7s', 'application/pkcs7-signature', starts('3080060929864886f70d')],
  [
    'signature.asc',
    'application/pgp-signature',
    text('-----BEGIN PGP SIGNATURE-----\n\niQ==\n-----END PGP SIGNATURE-----\n'),
  ],
  ['boarding.pkpass', 'application/vnd.apple.pkpass', zipOf('pass.json', 'manifest.json')],
  ['novel.epub', 'application/epub+zip', zipOf('mimetype', 'OEBPS/content.opf')],
  ['Photos of Sunday.zip', 'application/zip', zipOf('one.jpg', 'two.jpg')],
  ['drawings.zip', 'application/zip', packed('house.dwg', 'lines and lines')],
  ['house.dwg', BYTES, text('AC1032 and so on')],
  ['font.ttf', 'font/ttf', starts('0001000000')],
  // Programs that say what they are.
  ['Printer Driver.dmg', 'application/x-apple-diskimage', diskImage()],
  ['Viewer.pkg', BYTES, INSTALLER],
  ['setup.exe', BYTES, windowsProgram()],
  ['deploy.sh', 'text/x-sh', SCRIPT],
  ['timesheet.xlsm', BYTES, zipOf('[Content_Types].xml', 'xl/vbaProject.bin')],
];

export type OrdinaryMessage = readonly [first: string, last: string, text: string];
export const CHATS: readonly OrdinaryMessage[] = [
  ['Lou', 'Acorn', 'Are you up?'],
  ['Lou', 'Acorn', 'Can you send me the code of the garage door?'],
  ['Pat', 'Brook', 'Dinner at seven. Bring wine.'],
  ['Pat', 'Brook', 'I sent you $20 just now.'],
  ['Pat', 'Brook', 'What is the wifi password again?'],
  ['Kim', 'Moss', 'The crate is at the gate.'],
  ['Kim', 'Moss', 'Can you pay me the $30 for the plants today?'],
  ['Dana', 'Reed', 'Running late, start without me.'],
  ['Dana', 'Reed', 'The new door code is 2204.'],
  ['Eva', 'Lind', 'The password of the PDF is spring-table.'],
  ['Mira', 'Stone', 'Tom is ill. I do the call.'],
  ['Tom', 'Miller', 'Which account did you send it from?'],
  ['Nico', 'Hart', 'Is the bike still for sale? I can come tonight with the $150.'],
  ['Nico', 'Hart', 'Send me your address and I pick it up.'],
  ['Mara', 'Vale', 'Hi, I am the new neighbour from the second floor.'],
  ['Mara', 'Vale', 'Could you let the plumber in today? I am at work until six.'],
  ['Ola', 'Berg', 'Training is moved to Thursday.'],
  ['Ola', 'Berg', 'Everybody pays $10 for the hall, before Friday please.'],
  ['Finn', 'Park', 'I found your wallet at the station. How can I give it back?'],
  ['Finn', 'Park', 'No need to send anything, I just want you to have it.'],
  ['Ida', 'North', 'The parcel for you is with me.'],
  ['Ida', 'North', 'The driver asks for the code that you got from the post.'],
  ['Sam', 'Reed', 'The stone comes on Monday at eight.'],
  ['Sam', 'Reed', 'It is $560, cash or card when we are there.'],
  ['Anna', 'Leeds', 'Yellow it is. They come on the 12th.'],
  ['Courier', 'West', 'I am at your door.'],
  ['Courier', 'West', 'Please give me the number from the message.'],
  ['Choir', 'Office', 'The hall is closed this week.'],
  ['Jan', 'Quill', 'Here is the new number of my office, the old one is gone.'],
  ['Jan', 'Quill', 'Lunch today or tomorrow?'],
  ['Rita', 'Falk', 'I have changed the bank and now have a new card, so the trip is safe again.'],
  ['Rita', 'Falk', 'Do not tell Lou about the present.'],
  ['Ben', 'Carter', 'My deadline is tonight, can we talk right away?'],
  ['Tess', 'Holm', 'The doctor called, all is well.'],
  ['Tess', 'Holm', 'Can you transfer my half of the ticket? It is $42.'],
  ['Uwe', 'Klein', 'The heating is on again.'],
  ['Uwe', 'Klein', 'I need the key of the cellar today, please.'],
  ['Vera', 'Lang', 'Thank you for yesterday!'],
  ['Will', 'Moor', 'Log in to the game, we are waiting.'],
  ['Will', 'Moor', 'Your account name there is still the old one.'],
];
