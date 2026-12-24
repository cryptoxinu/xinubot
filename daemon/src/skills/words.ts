/** Words that say nothing of what is wanted, also those that a dictation leaves in. */
const EMPTY = `a an the this that these those it its it's he she they them his her their we us our you your yours u ur
i i'm im i'd i'll i've me my mine myself is are was were be been being am do does did done doing have has had having can
could would should will shall may might must to of in on at by for from with without into onto over under about as and or
but if then than so not no yes yeah ok okay please pls plz thanks thank hey hi hello um uh er erm like just also too
very really now again still there here what what's whats which who whom whose when where why how all any some every each
one ones other another same such own up down out off let let's lets gonna wanna gotta need needs want wants wanted get
gets got go goes going gone way ways thing things stuff bit lot lots kind sort-of maybe actually basically right well
between because while until before after during only more most much many few less least both anything something
everything nothing somebody someone anybody back ready currently`;
export const STOP: ReadonlySet<string> = new Set(EMPTY.split(/\s+/));

/** Words that many requests share, whatever they are about. One of them alone finds nothing. */
const COMMON = `find search look check see show tell give make made take put write read send do help use using start stop
open close change add new old good best better cheap cheapest nice big small first last next today tomorrow yesterday
tonight morning evening day days week weekend month year time date monday tuesday wednesday thursday friday saturday
sunday name list number place places people person home work note notes file files message page question answer usual
january february march april june july august september october november december two three four five six seven eight
nine ten hour hours minute minutes noon night nights keep turn run try think know say said ask asked call called come
came bring leave left long short high low price prices cost costs`;
export const WEAK: readonly string[] = COMMON.split(/\s+/);

/**
 * Everyday words that mean the same when somebody asks for something, so that a skill is found by words that its writer
 * did not use. Each line is one meaning. They are no topic list: a skill with words of its own needs none of them.
 */
const SAME = `
flight flights fly flying airfare airfares plane planes airline airlines
miles points award awards
fare fares ticket tickets seat seats
car cars vehicle van automobile drive
rent rental rentals hire hired hiring lease
hotel hotels accommodation airbnb hostel lodging
trip trips travel travelling journey vacation holiday holidays getaway
pack packing suitcase suitcases luggage baggage bag bags
restaurant restaurants dinner eat eating dine dining table supper lunch brunch
grocery groceries supermarket shopping basket fridge
recipe recipes cook cooking meal meals
invoice invoices bill bills receipt receipts
expense expenses reimbursement spending
bank banking statement statements
tax taxes
mail mails email emails mailbox inbox inboxes gmail newsletter newsletters
tidy clean cleanup declutter mess messy sort organise organize triage archive
prescription prescriptions pill pills tablet tablets medicine medication meds pharmacy chemist refill
doctor dentist physician clinic
flat flats apartment apartments listing listings
house houses property
gift gifts present presents birthday birthdays anniversary
meeting meetings standup conference
summary summaries summarise summarize report reports recap roundup write-up writeup digest
notes minutes todo todos to-do to-dos
bot bots assistant agent
skill skills procedure routine
password passwords login logins signin sign-in credentials credential passcode
connect connection connections connector connectors integrate integration hookup link account accounts
calendar calendars schedule appointment appointments
train trains rail
parcel parcels package packages delivery shipment
job jobs vacancy vacancies
workout gym exercise training
buy order orders purchase
reserve reservation booking book bookings
`;
export const MEANINGS: readonly string[][] = SAME.trim()
  .split('\n')
  .map((line) => line.split(/\s+/));
