import { fake } from './corpus.ts';

/*
 * A day of messages: 100 that hold no secret and 40 that do. They were written before the rules of December 28 and have a
 * commit of their own, by the one who then changed the rules, so they measure the change and are no unseen set. All of it
 * is made up. `values`: the secret parts, word for word.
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

export const DAILY: readonly Daily[] = [
  ...ORDINARY.split('\n').map((text): Daily => ({ text, values: [] })),
  ...SECRET.split('\n').map((line): Daily => ({
    text: line.replace(/[«»]/g, ''),
    values: [...line.matchAll(/«([^»]+)»/g)].map((m) => m[1] ?? ''),
  })),
];
