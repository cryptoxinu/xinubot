import { fake } from './corpus.ts';

/*
 * A day of messages: 100 that hold no secret and 40 that do. They were written before the rules of December 28 and have a
 * commit of their own, by the one who then changed the rules, so they measure the change and are no unseen set. All of it
 * is made up. `values`: the secret parts, word for word.
 *
 * `DAILY_LATER`, `DAILY_LAST` and `DAILY_FRESH` were unseen when they were first read, and a rule or a few were changed
 * after each. So none of them is an unseen set now. When it was first read, one of the 100 in `DAILY_FRESH` was taken by
 * code, and two with a reader that fails or is slow.
 */
export interface Daily {
  text: string;
  values: readonly string[];
}

const ORDINARY = `The serial number of the dishwasher is WT-4471920-B, can you find the manual?
My library member number is 20418833, renew the two books that are due
Order 114-5530291-8827401 still has not arrived, can you ask them?
Our booking reference for the ferry is KX82PQ, what time do we have to be there?
Tracking number 1Z999AA10123456784, tell me when it is out for delivery
The invoice number is 2026-00418, did I pay that one?
Gate B42, boarding at 18:20, remind me at half past five
My frequent flyer number is 7730184452, add it to the Lisbon flight
The model is a KDL-55W805C, does it take a normal wall mount?
Claim number 88-20419 with the insurance, chase them on Monday
The part number is 5304506471, find me the cheapest one
Ticket number 220-7781934410, is the seat by the window?
My patient number at the clinic is 48213, book the check-up for March
Case 00418827 is still open with the bank, write them a firm mail
The licence plate of the rental is KTR 4471, note it for the parking
My student number is 20210934, find the form for the refund
Room 1408, checkout is at eleven
Flight BA2490 on the 14th, seat 23A
The ISBN is 9780141439518, order it if it is under ten pounds
The meter reads 048213 today, note it down
My employee number is E20714, fill in the form for the new laptop
The confirmation number is 7QX4LM, put it in the calendar entry
Can you compare the RTX4090 and the RTX4080 for me?
The table has 48210 rows, is that too many for a spreadsheet?
Our customer number at the water company is 6104482, ask them about the bill
Remind me to change my netflix password tonight
I forgot my password for the gym site again, how do I reset it?
What makes a good password?
Is it safe to use the same password twice?
Tell Emma that the wifi is down again
The wifi at the hotel was terrible
Do I need a passport for Ireland?
My passport runs out in May, what do I need to renew it?
Which password manager would you pick?
The login page of the bank looks different today, is that normal?
Did anybody reply about the key for the shed?
The keys are with the neighbour until Sunday
Can you draft a text to the plumber that says the side door is open?
Find the code of practice for landlords
The dress code is smart casual, what do I wear?
Our area code is 0161, is that Manchester?
Put the discount code question on the list for the shop
What is the difference between a debit card and a credit card?
My card was declined at the petrol station, what could it be?
Cancel the gym membership at the end of the month
I need a new pin for the noticeboard, and some string
The alarm goes off at six, that is too early, make it half past
Turn the alarm off tomorrow, it is a holiday
The safe word in that film was so funny
The combination of lemon and thyme works well with chicken
Lunch with Priya on Thursday at 12:30, the usual place
Move the dentist to next week, any morning works
How long does it take to drive from Leeds to Bristol on a Friday?
What did I spend on food in November?
Write a birthday message for my uncle, he turns 70
Book a table for four on Saturday, eight o'clock, somewhere quiet
Turn the lights in the kitchen down to 30%
Add oat milk, rye bread and two lemons to the shopping list
Summarise the mail from the school, I only need the dates
Play something calm while I cook
What was the name of the restaurant with the green door?
The meeting moved to 3pm, tell Tom and Sarah
How many cups are in a litre?
Is it going to rain in Porto this weekend?
Translate "see you at the station" into Portuguese
Give me three ideas for a rainy Sunday with two kids
Turn this into a polite reply: no, we cannot do that date
The boiler makes a clicking sound when it starts, is that bad?
The printer says paper jam but there is no paper in it
Which bus goes to the hospital from the old town?
I ran 7.4 km in 41 minutes today, log it
My weight is 81.6 this morning
Blood pressure was 128 over 82
Rent went up from 1450 to 1520, is that allowed?
The quote for the roof is 8,400, the other one was 9,150
Call me when the parcel is at the door
Read me the last message from Anna
Who won the match last night?
Set a timer for 25 minutes
Remind me every first Monday to water the plants in the office
The recipe says 180 degrees for 40 minutes, my oven runs hot
Can you check whether the shop on the corner is open on the 26th?
Look for flights to Oslo between the 3rd and the 9th, hand luggage only
Forward the contract to Daniel and ask him to read section 4
The username of the account on the forum is birdwatcher, what did they post?
I moved to 14 Harbour Street, update my address with the bank
My phone number is 07700 900461 now, tell the school
The wifi network is called Heron Loft, is it on the list?
It says error 0x80070057 when I copy the file
Version 14.2.1 broke the export, go back to 14.1.9
The build failed at commit 4f2a9c1, what changed there?
Open the pull request 1187 and tell me what is left to do
Delete the branch old-login-page, nobody needs it
Rename the folder to 2026-taxes and move the receipts there
Use the red template for the invitation
Use Firefox for that, the other one is too slow
Sign in to the council site and check when the bins are collected
Log in to the energy portal and get me the last three bills
Unlock the side door for ten minutes, the cleaner is here
Enter the readings for this month into the spreadsheet`;

/** The secret parts stand between «». */
const SECRET = `my netflix password is «Copper-Kettle9»
the wifi password at the cabin is «lanternfish88»
Log in to the energy portal with dana@example.org and «Marsh!Lamp42»
use «otter-lagoon-58» for the router
pin for the garage is «4471»
the alarm code is «7730», off with it when the cleaner comes
gate code «B4419#», tell the driver
The combination of the safe is «18-42-07»
card number «4242 4242 4242 4242», expires 08/29
password: «tulip_Barge_77»
The door code of the flat in Porto is «2096»
hulu: dana.k / «Zephyr31!»
new password for the bank: «Quiet*Harbour*19»
spotify is still on the old one, «marigold-tram-6»
my laptop opens with «Fennel?2208»
OPENAI_API_KEY=«${fake('sk-proj-', 40, 61)}»
github token «${fake('ghp_', 36, 62)}»
The voicemail pin is «0815»
You can get in with the code «5521», it is on the left of the door
The password for the kids tablet is «strawberry»
wifi is «HeronLoft2291» for guests
my apple id password changed to «Willow&Rain3»
the login for the gym is danak and the password is «rowing4ever»
Tell the sitter the alarm is «9043» and the key is under the pot
the bike lock is «6-1-9-4»
steam password «kettle.drum.55», can you buy the game that is on sale?
passcode of the old phone: «771904»
the password is «paperplane» and please book the seats
IBAN «GB29NWBK60161331926819», send the rent there
my social security number is «078-05-1120»
the recovery key is «QK7D-2M9X-PL4T-8WZC»
sign in to the council site as dana with «Bramble=Gate7»
The lock box at the rental opens with «3087»
the password to the shared folder is «blue-anchor-tide»
login dana@example.org «Orchard$512»
the safe is «88 14 02» now, I changed it
router admin password is «Tin!Whistle08»
Netflix pw «mossy.Stone21» in case you need it
security code on the back of the card is «418»
my amazon password is the same as before, «velvetcomet»`;

/** Written after the first repair and before it was run on any of them. Whoever changes a rule for one of them says so. */
const ORDINARY_LATER = `Our policy number is HM-20-448213, is the broken window covered?
My passport runs out in May, what do I need for a new one?
The boiler is a Vaillant VU246, where do I find its serial number?
Her student id is 1184420, put it on the form for the museum
The house is number 48, the bell says Kettle
Batch 20419 was the bad one, throw it out
I paid 1284.30 for the sofa, was that with delivery?
The recipe says 180 degrees for 40 minutes
My doctor says the results are back on Thursday
The sign at the pool says no diving
The account manager is called Dana Kettle, write to her
The key is under the pot, tell the sitter
I lost my keys again
The key point is that nobody was asked
The code review is at three, move it to four
Our code of conduct needs a new date on the first page
The alarm went off at five again, set it to six
Set an alarm for 06:45
The safe is too heavy to move by myself
The garage is open until seven, call them about the brakes
The garage said the clutch is worn, 640 with labour
The door is stuck, find me a carpenter
The gate at the end of the road is broken
The lock on the shed is rusty, what do I put on it?
The combination of basil and lemon was lovely
My pin board is full, take a photo of it and make a list
I need a new phone charger, the old one is dead
The wifi was down all morning
The router is from 2019, is it time for a new one?
Is our network slow because of the neighbours?
The printer is out of toner, order the TN2420
Netflix is showing it from Friday
Spotify made me a list called Autumn Drive, play it
My laptop is a MacBook Air, does it take two screens?
The tablet is for Emil, not for me
Amazon says the parcel is at the neighbour's
Steam is having a sale, what is good?
The login page looks odd on my phone, make a screenshot
Why do I have to log in twice at the bank?
The app signs me out every day
My account was charged twice for the same month
The account is in both our names
Which card gives the best rate abroad?
The card for grandma should say thank you for the cake
The gift card runs out in March, remind me in February
Our insurance is with the one from the radio, who are they again?
Is the licence for the photo app for one or two computers?
The driving licence office is closed on Mondays
The secret is to let the dough rest overnight
What is the secret of a good stock?
The token ring was a funny thing, tell me how it worked
The question was how many chairs we need
My maiden aunt is coming on Saturday, she likes tea
Social is what I am worst at, find me a quiet table
The tax office wants the form by the 30th
The tax on it is 19 percent
Our team is called Copper Kettles, make a banner
The meeting id is 844 2210 9931, open it at ten
Dial in at nine and tell me who is there
The call number at the library is QA76.9
Seat 14C, and please a vegetarian meal
Platform 9 at 17:42, tell Mia
Terminal 2, row K, and the car is on level P3
Car park space 118, remember that for tonight
The car takes 5W30, get two litres
Tyres are 205/55 R16, compare three offers
Shoe size 42, jacket 50, look for something in blue
Paint colour is RAL7016, how much for 20 square metres?
My blood pressure was 128 over 82 this morning
I weigh 71.4 today, put it in the log
Ran 8.2 km in 47:10, add it
The score was 3:2 after extra time
The temperature in the greenhouse is 27, open a window
Chapter 12 is the one about the storm, sum it up
The file is called final_v3_really.docx, where is it?
Put everything into the folder Kitchen2027
The branch is feature/new-menu, is it green?
It fails with ECONNREFUSED on port 5432
The test takes 14.2 seconds, make it faster
Node 26.15.0 is out, do we need it?
The id of the video is not what I need, I want the title
The link is https://shop.example.com/lamps?page=2, which one is cheapest?
Write to sam@example.org that I am late
Call me on 020 7946 0018 after five
Her number is 07700 900461, save it as Lena
Use the good scissors for that, not the kitchen ones
Use the blue folder and put a label on it
Enter the race for me, the half marathon
Type it up and send it to Mia
Try the other shop, they had it last week
Unlock the car, I am nearly there
Open the garage and turn on the light
Log in to the school portal and look when the holidays begin
Sign in to the energy portal and compare this month with the last
The guests come at seven and one is allergic to nuts
The cabin is lovely in winter, book it for a week
The locker room is being painted until Friday
The word I was looking for is serendipity
The phrase is from an old song, which one?
Our word of the week is patience, put it on the board`;
const SECRET_LATER = `my hulu password is «Lantern&Fox22»
the alarm is «6620» from today on
wifi password «birchwood-41-lane»
the code for the gate is «3391#»
use «Harbour_Tin_90» to get into the router
My pin for the bank card is «7204»
the password for the tax portal: «Ember!Quill77»
log in to the gym site as dana with «Cobalt?Swan5»
card «5555 5555 5555 4444», cvv «321», until 11/28
The safe opens with «22-08-61»
new code for the front door: «48105», the old one is dead
the spare laptop unlocks with «Pebble.Moth3»
the wifi for guests is «MapleRoof88»
password of the shared drive is «violet-otter-12»
github token «${fake('ghp_', 36, 62)}», put it in the vault
netflix is dana@example.org and «Tundra*Mint6»
my steam password is «quietriver»
the pin of the sim is «9917»
the recovery key of the disk is «T4XK-9QLM-2WPD-7HVB»
Change the password for the shop to «Saffron#Gull40» please`;

const ORDINARY_LAST = `The boiler man comes at 8, let him in
Two tickets for the late show, row F if they have it
My passport runs out in June, remind me in March
Ask the bank how long a transfer to Norway takes
The router is behind the sofa, the cable is too short
Dad lost his card again, what does a new one cost?
Our gate squeaks, buy some oil
Flight BA283 leaves from gate 41
Whats the best way to remember a long password?
The wifi in the kitchen is slow since Tuesday
Put 250 g of flour and 3 eggs on the list
Rename the folder to autumn-2026
The locker room at the pool was closed
Our alarm went off at 4 and nobody woke up
The code review is on Thursday at 2
Send the invoice 2026-0417 to the accountant
The parcel is at the neighbours, number 14
My phone is 38% charged, is that enough for the day?
The safe word game was fun, 12 people played
She has the key, I have the car
Is 2130 too late to call Lisbon?
The pin on my jacket fell off
Buy 4 AA batteries and a lamp for the hall
Tracking says it left Leipzig, 1Z999AA10123456784
The bike lock froze, I had to walk
Draft a letter to the landlord about the damp wall
The model is EX-4410, does it fit under the shelf?
We scored 88 to 72, best game this year
Log what I eat this week
The key change in the second verse is lovely
My account of the trip is in the notes
Did the login page change? It looks different
Order 114-2210034-7718201 never came
The door is green now, looks good
Read me the news about the election
The combination of basil and lemon works
What was the name of that hotel in Porto?
I need 12 chairs for the 19th
The secret of good rice is rest
Tell Priya the meeting moved to room 3B
The bank opens at 9
My score in the reading test was 7.5
Unlock the office door at 8 when the cleaner rings
The token ring network, what was that?
Cancel the gym from January
The recovery took six weeks, she runs again
How many digits has a card number?
The garage wants 480 for the brakes
Table 7 ordered the fish
Our vet moved to 22 Mill Road
Sign me up for the pottery course on Mondays
My seat is 17C, can you get an aisle?
The passport office was shut
Remind me to change my password on Sunday
The licence for the boat costs 90 a year
He said the word is out
The dog is chipped, the vet has the number
Call the hotline, 0800 5550147
Keep the receipt, it was 59.90
The login took forever this morning
Room 1408 has the better view
The phone says no service
Our wedding is on 14 August 2027
The alarm clock is broken, any tips?
Set the oven to 220 and wake me in 20 minutes
The code of conduct needs a new page
I read 40 pages, up to page 212
The bank said no
Which keys are on the big ring?
The vault at the museum is worth a visit
Print 3 copies of the plan
The meter shows 48213 this month
His member card is in the drawer
Reference LX-20931, that is the claim for the car
The code is broken, the tests fail on main
What does error 0x80070057 mean?
The wifi man was here, it was the cable
My sister is 1.74, will the bed fit?
Pay the plumber 180 when the sink works
The account is overdrawn by 32
The gate at the farm was open
Her birthday is 3 May 1988
The key to a good soup is time
Two factor sounds hard, explain it
Case 7714 was closed yesterday
Can you turn the photo by 90 degrees?
The password rules at work are silly
The train at 6:52 was full
Give the cat the pills at 7
The pin board needs 30 pins
Look up how old the bridge is
The card from grandma was sweet
Version 4.18.2 is out, should I update?
The door man is called Felix
Our street number is 1120
The seed packets came, sow them in April
The phrase of the day was funny
Ticket 88213 is still open, ask them again
I like the word marmalade
The lock on the shed is rusty`;

const SECRET_LAST = `The code for the shed is «7719»
hulu password is «GreenOtter?41»
the gate at the farm opens with «4406#»
My amex is «3782 822463 10005», expires 09/28
wifi at the studio: «tidal-lamp-88»
Log into the forum as kim with «Walnut!Boat3»
alarm pin is «9034», turn it off when you leave
the password of the laptop is «harbour kettle nine»
my api key is «${fake('sk-' + 'ant-api03-', 95, 71)}»
bike lock is «3-8-1-5»
the bank pin changed to «6620»
new netflix password: «Plum.Tractor7»
the safe in the office is «31-07-19»
passphrase for the backup disk: «seven quiet foxes at noon»
my social security number is «987-65-4329»
the tablet unlocks with «2580»
the garage code is «5519», the side door is «8840»
dropbox is sam@example.org / «Copper#Finch2»
the key for the photo app is «QK7MX-3HTRB-9PLDN-V4CJY-8GBFZ»
door code tonight «1187», bring wine`;

const ORDINARY_FRESH = `Is the bakery on Mill Street open on Sunday?
Move my dentist to next week, any morning works
The blue car is parked outside number 88
Write to Tom that I am 10 minutes late
What time does the sun set today?
Add 6 lemons and 2 kg potatoes
My train is at 17:42 from platform 9
The cleaner needs the key by Friday
Find me a flight to Rome under 200
The wifi at the hotel was terrible
Remind me to lock the back door tonight
Translate good morning into Greek
How do I turn off the alarm on my phone?
The bank sent a letter, I put it on the desk
Dinner for 7 at 19:30 please
I think the gate is too narrow for the van
Book the same room as last year
The new code of the building rules is 48 pages long
Our account at the garden shop is closed
Whats 15% of 1240?
Lunch was 32.50, split it by three
The password reset mail never came
She is a member of the choir
Can you make the logo a bit bigger?
The safe is too heavy to move
The key question is who pays
Put the passport in the blue bag
My blood pressure was 128 over 82
The report is due on the 14th
Ask Dana which entry they used at the stadium
The door was open all night
Give me three ideas for a present
Netflix raised the price again
The lift is out of order until Monday
Send me the notes from yesterday
We need 24 screws, 5 mm
The pin number of the pins in the box is wrong, count again
Does the pharmacy have a night bell?
Play something calm
The card reader at the shop was down
I ran 8.4 km in 51 minutes
Is the garage free on Saturday?
The invoice says 30 days
Tell the kids the pool is closed
A code smell is what, exactly?
The locksmith comes between 2 and 4
Order the same coffee, 2 bags
Is 65 dB loud?
Cancel Spotify, nobody uses it
The combination lock on my suitcase is broken
Print the boarding pass for LH1834
Who won in 1998?
The hotel is on 5th, number 230
Water the plants while I am gone
My login to the gym still works
The secret Santa is on the 18th
How many steps did I do this week?
The router light is orange, what is wrong?
Move 500 to savings on the first
Is my passport still valid?
The tax return is done
Put the meeting in room 214
Text mum happy birthday
The alarm company wants a new contract
What does PIN stand for?
The third key on the piano sticks
Case number 20-1183, what is the status?
The door bell rings but nobody is there
Shorten this to 100 words
The insurance paid 1,150
Which bus goes to the harbour?
The tablet is for grandma
The phrase break a leg, where is it from?
My shoes are size 43
Log the call with the plumber
The ticket was 48 euros
The shed needs a new roof
What is the area code of Leeds?
The parcel shop closes at 6
The token price fell by 12%
Draw me a plan of the garden, 12 by 9 metres
Is there a word for that in Danish?
My card is almost worn out
Friday is fine, 11 or 12
The recovery room is on floor 3
Set the heating to 19 at night
The keyboard has 88 keys
Who has the spare key?
Find the photo with the red boat
The wedding code is smart casual
I got 3 new messages from the landlord
Compare the two phones, 128 GB each
The account of the accident was wrong
Tell me when it is 21:00
The network event is on Thursday
Passport photos are 35 by 45 mm
The door of the oven squeaks
Our neighbour is 90 tomorrow
What opens at 7 near here?
Sort the list by price`;

const SECRET_FRESH = `the door code of the flat is «6614»
my hulu password is «Brisk.Heron52»
card is «4012 8888 8888 1881» exp 02/30
the wifi in the barn is «cobalt-otter-31»
pin for the sim: «7702»
sign in to the library site as dana with «Maple?Drum6»
the alarm goes off with «55830»
icloud password changed to «Velvet!Crow9»
the lockbox at the cabin is «4-1-7-7»
my iban is «GB82 WEST 1234 5698 7654 32»
the passphrase is «eleven red kites over leith»
github token is «${fake('ghp_', 36, 91)}»
the garden gate is «2206», ring twice
steam login: dana@example.org, «Quartz#Pony3»
the vault at work opens with «18-44-02»
the pin of my credit card is «3391»
router admin password «Tin.Anchor66»
the keypad takes «7431#»
new wifi password for guests: «SunnyKettle12»
my old laptop unlocks with «Fable*Rook5»`;

const setOf = (ordinary: string, secret: string): readonly Daily[] => [
  ...ordinary.split('\n').map((text): Daily => ({ text, values: [] })),
  ...secret.split('\n').map((line): Daily => ({
    text: line.replace(/[«»]/g, ''),
    values: [...line.matchAll(/«([^»]+)»/g)].map((m) => m[1] ?? ''),
  })),
];
export const DAILY = setOf(ORDINARY, SECRET);
export const DAILY_LATER = setOf(ORDINARY_LATER, SECRET_LATER);
export const DAILY_LAST = setOf(ORDINARY_LAST, SECRET_LAST);
export const DAILY_FRESH = setOf(ORDINARY_FRESH, SECRET_FRESH);
