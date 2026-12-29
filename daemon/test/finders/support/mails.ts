import type { NoticedKind } from '../../../src/finders/types.ts';
import type { Said } from './read.ts';

// Two hundred mails that nobody sent: a hundred with a real matter of the owner's, and a hundred without. They were written
// before anything was measured with them, and what is missed stays missed: no list of words follows from a sentence here.

export interface Example {
  is: NoticedKind | null;
  said: Said;
  /** The facts that stand in it. A card that has no day where the mail has one is a poorer card, and none that is wrong. */
  day?: string;
  minor?: number;
}
const of =
  (is: NoticedKind | null, more: Said) =>
  (text: string, o: Said & { day?: string; minor?: number } = {}): Example => {
    const { day, minor, ...said } = o;
    return {
      ...{ is, said: { ...more, ...said, text } },
      ...(day === undefined ? {} : { day }),
      ...(minor === undefined ? {} : { minor }),
    };
  };
const program = (from: string, subject: string): Said => ({ from, subject, automatic: true, before: true });

const promise = of('promise', { sent: true });
const asked = of('no_answer', { sent: true });
const waits = of('waits_for_you', { known: true });
const bill = of('bill', program('Northern Power <billing@power.example>', 'Your bill'));
const renews = of('renewal', program('Cloud Box <no-reply@cloud.example>', 'Your plan'));
const ends = of('expiry', program('City Office <service@city.example>', 'Please note'));
const parcel = of('delivery', program('Parcels <track@parcels.example>', 'Your delivery'));

const REAL: readonly Example[] = [
  promise("Good to see you today. I'll send over the signed lease tomorrow.", { day: '2027-01-19' }),
  promise('I will get the quote from the roofer and pass it on to you by Thursday.', { day: '2027-01-21' }),
  promise("Thanks for the reminder. I'll transfer your share of the trip on Friday.", { day: '2027-01-22' }),
  promise('Let me check the numbers with Priya and come back to you next week.'),
  promise("You're right about the typo. I'll fix the page tonight and tell you when it is live."),
  promise('Sure, I can bring the projector on Saturday.', { day: '2027-01-23' }),
  promise('No problem, you will have the key before noon on Wednesday.', { day: '2027-01-20' }),
  promise("I'll introduce you to Lena at the gallery this week."),
  promise('Happy to help with the move. Count on me for the van on 30 January.', { day: '2027-01-30' }),
  promise("I'm going to write the reference letter for you over the weekend."),
  promise('I have the photos on my laptop and will upload them for you on Sunday.', { day: '2027-01-24' }),
  promise("I'll look at your draft and give you comments by the end of the week."),
  promise("Let me find out what the permit costs. You'll hear from me on Tuesday."),
  promise('I owe you an answer on the budget. You will have it by 25 January.', { day: '2027-01-25' }),
  promise("We'll pay the deposit for the hall on Monday, leave that to me."),
  promise("I'll book the table for eight of us and send you the address."),
  promise("Got it. I'll return the drill next time I'm in town, on Friday at the latest.", {
    day: '2027-01-22',
  }),
  promise('I shall confirm the date with the school and ring you tomorrow.', { day: '2027-01-19' }),

  asked('Could you send me the floor plan? The builder needs it by Thursday.'),
  asked('Which of the two dates suits you better? I have to book the flights.'),
  asked('Please let me know whether you can take the dogs in March.'),
  asked('Can you confirm that the papers went to the right address?'),
  asked('I need your signature on the attached form before I can hand it in.'),
  asked("Did you manage to reach the landlord? We can't sign without his answer."),
  asked('What should I tell the school about Friday?'),
  asked('Would you be able to lend us the tent for the first weekend of February?'),
  asked("Do you still want the second ticket? I'd have to pay for it tomorrow."),
  asked("Please send me the code for the garage, I'm standing there on Wednesday."),
  asked('Are you fine with the new price? The seller waits for our yes.'),
  asked('Let me know your shoe size so that I can order the skis.'),
  asked('How many people are you bringing on Saturday? The kitchen has to know.'),
  asked('Can we move our call to Thursday at ten?'),

  waits('Hi Sam, can you send me the measurements of the kitchen? The carpenter starts on Monday.'),
  waits('Which colour do you want for the door?'),
  waits("Are you coming to the parents' evening on Thursday?"),
  waits('I need your OK on the offer before five.'),
  waits('Could you have a look at the contract and tell me whether paragraph four is fine?'),
  waits('Please let me know by Wednesday if you can take over the shift.'),
  waits('Do you want me to book the train for both of us?'),
  waits('We still need your address for the invitation.'),
  waits('When can I pick up the bike?'),
  waits('Would you mind signing the petition for the playground? I hand it in on Friday.'),
  waits('Shall we go with the blue tiles or the grey ones? I have to order today.'),
  waits("Did you get my message about the rent? I'd like to settle that this week."),
  waits('Can you give Ana a lift on Saturday?'),
  waits('What do you think of the second draft? The printer wants it tomorrow.'),
  waits('Sam, the doctor asked for your insurance number. Can you text it to me?'),
  waits('Please confirm that you received the keys.'),
  waits('Hello, I am the new tenant on the second floor. Could you tell me where the meter is?', {
    ...{ known: false, from: 'Noor Haddad <noor@tenants.example>' },
  }),
  waits('Dear Sam, I found your wallet at the station. How can I return it to you?', {
    ...{ known: false, from: 'Ivo Lang <ivo@post.example>' },
  }),
  waits('Are you able to join the call with the architect at three?'),
  waits('Is it okay if I use your name as a reference? They will ring you next week.'),

  bill(
    'Your electricity bill for December is ready.\nInvoice no. NP-20931\nAmount due: €84.20\nPlease pay by 5 February 2027.',
    { day: '2027-02-05', minor: 8420 },
  ),
  bill(
    'Hello,\nyour invoice 4471-88 is attached.\nTotal to pay: $39.90\nDue date: 1 February 2027\nKind regards',
    { from: 'Bell Mobile <bills@mobile.example>', day: '2027-02-01', minor: 3990 },
  ),
  bill(
    'Thank you for your visit.\nInvoice number: D-1187\nAmount payable: £120.00\nPayment is due within 14 days.',
    { from: 'Dr Moss Dental <office@dental.example>', day: '2027-02-01', minor: 12000 },
  ),
  bill(
    'Property tax, first quarter\nReference: PT-88-0188\nAmount due: €212.00\nPayable by 15 February 2027',
    { from: 'City Treasury <tax@city.example>', day: '2027-02-15', minor: 21200 },
  ),
  bill('School lunches for January come to €46.00. Please pay by 29 January.', {
    ...{ from: 'Hill School <office@school.example>', day: '2027-01-29', minor: 4600 },
  }),
  bill(
    'Hi Sam, here is my invoice for the boiler. It comes to €310.00, please transfer it by the end of the month.',
    { from: 'Tom Weir <tom@boilers.example>', automatic: false, minor: 31000 },
  ),
  bill(
    'Your credit card statement is ready.\nNew balance: $1,204.55\nMinimum payment: $35.00\nPayment due date: 12 February 2027',
    { from: 'First Card <statements@card.example>', day: '2027-02-12', minor: 120455 },
  ),
  bill('Your car insurance premium of £286.40 is due on 3 February 2027. Policy number 7781203.', {
    ...{ from: 'Safe Road <post@saferoad.example>', day: '2027-02-03', minor: 28640 },
  }),
  bill(
    'Water bill\nBilling period: 1 October 2026 to 31 December 2026\nAmount due: €58.75\nPay before 10 February 2027\nInvoice no. W-55102',
    { from: 'City Water <water@city.example>', day: '2027-02-10', minor: 5875 },
  ),
  bill(
    'We have not yet received your payment of €29.00 for January. It was due on 15 January 2027. Please settle it now.',
    { from: 'Gym Nine <members@gym.example>', day: '2027-01-15', minor: 2900 },
  ),
  bill('Hello Sam, the rent for February is €950.00 and is due on 1 February. Regards, Petra', {
    ...{ from: 'Petra Vogt <petra@homes.example>', automatic: false, day: '2027-02-01', minor: 95000 },
  }),
  bill('Invoice 20417\nVaccination 45.00 EUR\nMedicine 22.50 EUR\nTotal 67.50 EUR\nPayable within 10 days', {
    from: 'Vet on the Hill <desk@vet.example>',
    day: '2027-01-28',
    minor: 6750,
  }),
  bill('Parking notice 88-1204\nThe fee of €35.00 must be paid by 1 February 2027.', {
    ...{ from: 'City Parking <parking@city.example>', day: '2027-02-01', minor: 3500 },
  }),
  bill(
    'Please find attached our invoice RE-9920 for the annual accounts. Amount outstanding: €640.00. Due by 8 February 2027.',
    { from: 'Hale Accounts <post@hale.example>', day: '2027-02-08', minor: 64000 },
  ),
  bill('Your bill is here\nYou owe $65.00\nPay by February 4, 2027\nOrder no. 7719203', {
    ...{ from: 'Quick Net <billing@net.example>', day: '2027-02-04', minor: 6500 },
  }),
  bill(
    'Reminder: the nursery fee of €410.00 for January is overdue. New due date: 22 January 2027. Invoice no. KG-0127',
    { from: 'Little Oak <office@nursery.example>', day: '2027-01-22', minor: 41000 },
  ),
  bill('Annual dues of $75.00 are payable by 31 January 2027.', {
    ...{ from: 'Rowing Club <club@rowing.example>', day: '2027-01-31', minor: 7500 },
  }),
  bill('Statement of account\nBalance due: $188.10\nDue date: 02/25/2027', {
    ...{ from: 'Lake Hospital <accounts@hospital.example>', day: '2027-02-25', minor: 18810 },
  }),
  bill('Our fee note 2027/14 amounts to €390.00. Please pay within two weeks.', {
    ...{ from: 'Notary Lind <office@notary.example>', before: false, minor: 39000 },
  }),
  bill(
    'The repair of your car costs €482.30 in total. Invoice no. G-7731. Please pay by 26 January 2027 to the account below.',
    { from: 'Corner Garage <desk@garage.example>', day: '2027-01-26', minor: 48230 },
  ),

  renews('Your Cloud Box plan renews on 1 March 2027 for $99.00 per year.', {
    ...{ day: '2027-03-01', minor: 9900 },
  }),
  renews(
    'Your free trial ends on 25 January 2027. After that we will charge €12.99 every month unless you cancel.',
    { day: '2027-01-25', minor: 1299 },
  ),
  renews('Your membership will be renewed automatically on 14 February 2027. The price is £45.00.', {
    ...{ day: '2027-02-14', minor: 4500 },
  }),
  renews('The domain reed-and-sons.example will auto-renew on 10 February 2027 at $18.00.', {
    ...{ from: 'Name Shop <hello@names.example>', day: '2027-02-10', minor: 1800 },
  }),
  renews(
    "Just a heads-up: your annual subscription continues on 2 February 2027. We'll charge your card $59.99.",
    { day: '2027-02-02', minor: 5999 },
  ),
  renews('Your next billing date is 28 January 2027. Your plan Premium costs €15.99.', {
    ...{ day: '2027-01-28', minor: 1599 },
  }),
  renews(
    'Your insurance contract will be extended by another year on 1 April 2027 unless you end it before 1 March 2027.',
  ),
  renews(
    'The introductory price of your newspaper subscription ends on 31 January 2027. From then on we will charge €29.90 a month.',
    { from: 'The Morning Post <abo@morning.example>', day: '2027-01-31', minor: 2990 },
  ),
  renews('Your antivirus licence renews automatically in 14 days. We will bill $49.95 to your card.', {
    ...{ day: '2027-02-01', minor: 4995 },
  }),
  renews('Your storage plan is about to renew. On 5 February 2027 your card will be charged €2.99.', {
    ...{ day: '2027-02-05', minor: 299 },
  }),

  ends('Your passport expires on 1 September 2027. Apply for a new one in time.', { day: '2027-09-01' }),
  ends('Your credit card ending in 2210 is valid until 31 March 2027. Order a new one now.', {
    ...{ from: 'First Card <service@card.example>', day: '2027-03-31' },
  }),
  ends('The domain of your family site lapses on 20 February 2027 because automatic renewal is off.', {
    ...{ from: 'Name Shop <hello@names.example>', day: '2027-02-20' },
  }),
  ends("Your residents' parking permit runs out on 28 February 2027. You can apply for a new one online.", {
    day: '2027-02-28',
  }),
  ends('Your travel insurance ends on 15 February 2027 and does not renew by itself.', {
    ...{ from: 'Safe Road <post@saferoad.example>', day: '2027-02-15' },
  }),
  ends('The certificate for home.example expires in 21 days.', { day: '2027-02-08' }),
  ends('1,200 points in your account expire on 28 February 2027.', {
    ...{ from: 'Sky Miles <miles@air.example>', day: '2027-02-28' },
  }),
  ends('Your season ticket is valid until 12 February 2027. Buy the next one in the app.', {
    ...{ from: 'City Trams <tickets@trams.example>', day: '2027-02-12' },
  }),

  parcel('Your parcel 1Z999AA10123456784 is arriving on Wednesday.', { day: '2027-01-20' }),
  parcel('Good news, your order 7712-A has been shipped. Estimated delivery: 21 January 2027.', {
    ...{ from: 'Lamp House <orders@lamps.example>', day: '2027-01-21' },
  }),
  parcel('Your new desk will be delivered on Thursday between 8 and 12. Someone has to be at home.', {
    ...{ from: 'Wood Works <orders@wood.example>', day: '2027-01-21' },
  }),
  parcel('Out for delivery: your package from Book Barn arrives today.', { day: '2027-01-18' }),
  parcel('We have handed your shipment to the courier. Tracking number: ZX81200447123.'),
  parcel('Your grocery delivery is scheduled for tomorrow, 10:00 to 12:00.', {
    ...{ from: 'Green Basket <hello@basket.example>', day: '2027-01-19' },
  }),
  parcel('The courier missed you. We bring your parcel again on 20 January 2027.', { day: '2027-01-20' }),
  parcel('Your parcel is waiting for you at the post office until 29 January 2027.'),
  parcel('Dispatched: one pair of boots. They should reach you by Friday.', {
    from: 'Boot Room <shop@boots.example>',
  }),
  parcel('Your delivery is delayed. The new date is 26 January 2027.', { day: '2027-01-26' }),
];

const advert = of(null, program('Lamp House <news@lamps.example>', 'Something for you'));
const letter = of(null, program('The Morning Post <letter@morning.example>', 'This week'));
const receipt = of(null, program('Lamp House <orders@lamps.example>', 'Your order'));
const notice = of(null, program('Accounts <no-reply@account.example>', 'About your account'));
const chat = of(null, { known: true });
const mine = of(null, { sent: true });
const cold = of(null, { from: 'Rick Dale <rick@growth.example>', subject: 'Quick question' });

const NOISE: readonly Example[] = [
  advert('Winter sale! 40% off all lamps until 31 January 2027. Prices from €19.00.'),
  advert('Last chance: your €10 coupon expires on 24 January 2027.'),
  advert('Order today and get free delivery on Friday. Only while stocks last.'),
  advert('Pay only €5 a month for the first year if you join by 1 February 2027.'),
  advert('Renew your look. New frames from $49, offer ends on 25 January 2027.'),
  advert('We miss you! Come back to Premium for $4.99. This offer expires on 30 January 2027.'),
  advert('Would you like a softer sofa? Which colour do you prefer? See the new range.'),
  advert('Upgrade your plan now and save €60.00 a year. Valid until 14 February 2027.'),
  advert('Black boots, brown boots, all boots: up to 50% off until Sunday.', {
    from: 'Boot Room <news@boots.example>',
  }),
  advert('Buy now, pay later. Split any order into 3 payments with no interest.'),
  advert('Your exclusive invitation: preview night on 28 January 2027. Tickets €25.00.'),
  advert('Get a new phone for $0 down. Total cost $799.00, due over 24 months.', {
    from: 'Bell Mobile <offers@mobile.example>',
  }),
  advert('Flash deal: flights to Lisbon from €39.00. Book by Thursday.', {
    from: 'Sky Miles <deals@air.example>',
  }),
  advert('Earn double points until 28 February 2027 on every ticket.', {
    from: 'Sky Miles <deals@air.example>',
  }),
  advert('Did you know? Members get their parcels a day earlier. Join today.'),
  advert('Free returns, fast delivery, great prices. What are you waiting for?'),
  advert('Insurance from £9.00 a month. Get your quote by 31 January.', {
    from: 'Safe Road <news@saferoad.example>',
  }),
  advert('Your cart is waiting. Finish your order before it expires tomorrow.'),
  advert('Our spring catalogue is here. Total number of new lamps: 120. From €35.00.'),
  advert('Take our two-minute survey and win a €100.00 voucher by 1 February.'),
  advert('How did we do? Please rate your visit of last week.'),
  advert('Try Cloud Box Business free for 30 days. No card needed.', {
    from: 'Cloud Box <news@cloud.example>',
  }),
  advert('Course starts on 1 March 2027. Early price of $199.00 ends on 5 February.'),
  advert('Members get the invoice app for free this month. Create your first invoice today!'),
  advert('Black Friday came early. Payment in 4 parts of €20.00, first due when you order.'),

  letter('Interest rates stay where they are. What does this mean for your rent? Read more inside.'),
  letter('Five things to do this weekend. The museum opens on Saturday, tickets $12.00.'),
  letter('The council votes on Thursday. Will parking fees rise to €3.00?'),
  letter('Recipe of the week: soup. Can you cook it in 20 minutes? Yes, you can.'),
  letter('Our readers ask: when is a bill too high? A lawyer answers.'),
  letter('Release notes: version 4.2 is out. Support for version 3 ends on 30 June 2027.', {
    from: 'Dev Weekly <hello@devweekly.example>',
  }),
  letter('The passport office has new opening hours from 1 February 2027.'),
  letter('Jobs of the week: 12 new posts near you. Apply by Friday.'),
  letter('Our webinar on taxes is on 27 January 2027. Are you coming?'),
  letter('Podcast: how couriers deliver a million parcels before Christmas.'),

  receipt('Thank you for your order 88120. Total: €59.00, paid by card.'),
  receipt('Payment received. Thank you for your payment of €84.20 for invoice NP-20777.', {
    from: 'Northern Power <billing@power.example>',
  }),
  receipt('Your receipt from Book Barn: $23.50 on 16 January 2027.'),
  receipt('Your refund of €35.00 is on its way to your card. It can take 5 days.'),
  receipt('Your parcel was delivered today at 11:42. It is with your neighbour.'),
  receipt('Your invoice INV-7702 over €49.00 will be collected by direct debit on 1 February 2027.', {
    from: 'Quick Net <billing@net.example>',
  }),
  receipt('You sent $40.00 to Ana. The money is there already.'),
  receipt('Your ticket for the train on 22 January 2027 is attached. Price: €27.00.'),
  receipt('Your e-book is ready to read. Have fun with it!'),
  receipt('Your booking is confirmed: 2 nights from 5 February 2027, €210.00, already paid.'),
  receipt('Your plan was renewed on 15 January 2027. We charged $9.99 to your card.', {
    from: 'Cloud Box <no-reply@cloud.example>',
  }),
  receipt('Your statement for December is available. There is nothing to pay.', {
    from: 'First Card <statements@card.example>',
  }),

  notice('Your code is 481 220. It expires in 10 minutes.'),
  notice('New sign-in from a phone in Vienna. Was this you?'),
  notice('Your password was changed on 17 January 2027.'),
  notice('We are changing our terms on 1 March 2027. You do not have to do anything.'),
  notice('Ana liked your photo. See what else is new.'),
  notice('Your weekly report: 14,200 steps a day. Can you beat it next week?'),
  notice('Your backup finished. 212 files were copied.'),
  notice('Planned maintenance on 23 January 2027 from 02:00 to 04:00.'),
  notice('This link to reset your password expires tomorrow.'),
  notice('You have 3 new messages in the group of the street.'),
  notice('Your balance is €1,480.22. Your limit is €2,000.00.', {
    from: 'Hill Bank <info@bank.example>',
  }),
  notice('A payment of €19.99 was made with your card on 17 January 2027.', {
    from: 'Hill Bank <info@bank.example>',
  }),
  notice('Your appointment is on 26 January 2027 at 9:30. We look forward to seeing you.'),
  notice('Somebody answered in a talk that you follow: "Does this work on a Mac?"'),
  notice('The file that was shared with you will be deleted on 2 February 2027.'),

  chat('How are you? It has been ages.'),
  chat("Wasn't that a lovely evening? The soup was great."),
  chat('Can you believe the weather? Snow in the morning and sun at noon.'),
  chat('Thanks, that is all I needed. Have a good week.'),
  chat('Ha, who would have thought? See you on Thursday.'),
  chat('Here are the photos from Sunday. No need to reply.'),
  chat('Got the keys, all fine. Talk soon.'),
  chat('Happy birthday, Sam! I hope the day is good to you.'),
  chat('We are back from the lake. The children slept all the way.'),
  chat('FYI, the shop on the corner closes at the end of the month.'),
  chat('Perfect, then it is Thursday at seven.'),
  chat('Isn’t it funny how time flies? Hugs to all of you.'),
  chat('Did you have a good trip? We thought of you.'),
  chat('Why does it always rain when we meet? Anyway, it was good to see you.'),
  chat('I paid the plumber, so that is done.'),
  chat('The book was great, by the way. I read it in two days.'),
  chat('Congratulations on the new job! Well earned.'),
  chat('Never mind my last mail, I found the address myself.'),

  mine('Thank you, that is very kind of you. See you on Friday.'),
  mine("I'll be in the office on Wednesday, come by if you like."),
  mine('How was the concert? I hope you had a good time.'),
  mine('Here is the plan as promised. Have a good weekend.'),
  mine("If it rains, I'll stay at home and read."),
  mine('Maybe I will join you next year. Who knows?'),
  mine('Yes, that works for me. Thursday at ten is fine.'),
  mine("I'll never understand how they lost that match."),
  mine('Please find the signed form attached. Nothing more is needed from you.'),
  mine('Congratulations! What a great piece of news.'),
  mine('I have sent the money this morning, it should be there by now.'),
  mine('No thanks, we are not interested at the moment.'),
  mine("I'll miss you all when you move away."),
  mine('Isn’t this the best cake you have ever seen? The photo is attached.'),

  cold('Hi Sam, do you have 15 minutes this week? We help teams like yours grow by 30%.'),
  cold('Just floating this to the top of your inbox. Did you see my last mail?'),
  cold('Are you the right person to talk to about office cleaning?'),
  cold('I came across your profile. Would you be open to a new role in Berlin?', {
    from: 'Mia Stone <mia@talent.example>',
  }),
  cold('Can we send you a free sample of our coffee? Which address should we use?'),
  cold('Your website could rank higher. Could I send you a report by Friday?'),
];

export const MAILS: readonly Example[] = [...REAL, ...NOISE];
