/** Words that say nothing of what is wanted, also those that a dictation leaves in. */
const EMPTY = `a an the this that these those it its it's he she they them his her their we us our you your yours u ur
i i'm im i'd i'll i've me my mine myself is are was were be been being am do does did done doing have has had having can
could would should will shall may might must to of in on at by for from with without into onto over under about as and or
but if then than so not no yes yeah ok okay please pls plz thanks thank hey hi hello um uh er erm like just also too
very really now again still there here what what's whats which who whom whose when where why how all any some every each
one ones other another same such own up down out off let let's lets gonna wanna gotta need needs want wants wanted get
gets got go goes going gone way ways thing things stuff bit lot lots kind sort-of maybe actually basically right well
between because while until before after during only more most much many few less least both anything something
everything nothing somebody someone anybody somewhere anywhere back ready currently nearly almost already always never through around along across against above below behind near beside inside outside
ever yet however though today's don't doesn't didn't can't won't isn't aren't wasn't there's that's here's`;
export const STOP: ReadonlySet<string> = new Set(EMPTY.split(/\s+/));

/** Words of everyday messages, whatever they are about. They count a little, and one of them alone finds nothing. */
const EVERYDAY = `find search look check see watch show tell give make made take put write read send do help use using
start stop begin end open close change add remove set move turn run running try think know mean say call called come came
bring leave let keep kept hold work working happen ask asked talk talked speak save pick choose follow finish
new old good best better great fine cheap cheapest nice big small little large main real full empty free short long high
low hard easy quick quickly fast slow early late later soon left extra different whole half next last first second third
today tomorrow yesterday tonight morning afternoon evening noon midday midnight night nights day days daily weekend week
weeks month months year years time times date dates monday tuesday wednesday thursday friday saturday sunday mon tue wed
thu fri sat sun january february march april may june july august september october november december hour hours minute
minutes second seconds zero two three four five six seven eight nine ten eleven twelve twenty hundred name names named
list lists number numbers place places people person man woman friend home work note notes file files message messages
page question answer answers usual word words line lines part side top bottom group form step steps task tasks job
case idea reason problem kind type example link code state open price prices cost costs pay paid money phone everyone
everybody understand remember forget happen need sure able together away once twice missing enough instead ago since
per want love hope feel care careful mind sign signs learn learned lost live won win done done due`;
export const WEAK: readonly string[] = EVERYDAY.split(/\s+/);

/** Forms of a word that no rule of endings finds. */
const FORMS = `buy bought; send sent; write wrote written; pay paid; eat ate eaten; fly flew flown; drive drove driven;
take took taken; break broke broken; steal stole stolen; teach taught; bring brought; sell sold; spend spent; build built;
sleep slept; grow grew grown; choose chose chosen; lose lost; child children; foot feet; tooth teeth; man men; woman women;
person people; shelf shelves; knife knives; wife wives; meet met; speak spoke spoken; swim swam; sing sang sung;
hire hiring; tidy tidied; photo photos photograph`;
export const SAME_WORD: readonly string[][] = FORMS.split(';').map((line) => line.trim().split(/\s+/));

/**
 * Everyday words that mean the same when somebody asks for something, so that a skill is found by words that its writer
 * did not use. Each line is one meaning, and a word can have several. Two words of a line count nearly as one.
 */
const SAME = `
flight fly plane airline airfare
mile point award
fare ticket seat
car vehicle van automobile auto
rent rental hire lease
hotel accommodation airbnb hostel lodging
trip travel journey vacation holiday getaway tour
pack suitcase luggage baggage bag
restaurant dinner eat dine table supper lunch brunch
meal food dish cook menu recipe dinner lunch
ingredient grocery supermarket shopping basket fridge
invoice bill receipt
expense reimbursement reimburse spending claim
tax taxation
bank banking statement
mail email inbox mailbox gmail newsletter
tidy clean cleanup declutter mess messy organise organize sort triage
archive album folder
prescription pill tablet medicine medication meds pharmacy chemist refill
doctor dentist physician clinic gp
flat apartment listing
house property home
gift present birthday anniversary
meeting call conference
summary summarise summarize report recap roundup writeup digest gist overview takeaway highlight
note minutes todo transcript transcribe transcription
bot assistant agent
skill procedure routine
password passcode credential pin secret
login signin logon
connect connection connector integrate integration hookup
calendar schedule agenda
appointment slot
train rail railway
parcel package delivery shipment courier
job vacancy position career
application apply applicant cv resume
workout gym exercise fitness training
buy order purchase
reserve reservation book booking
visa permit passport residence immigration
document paper paperwork certificate
renew renewal extend extension prolong expire expiry
plant flower garden pot
water watering irrigate
photo picture image pic snap snapshot camera
duplicate double copy
video film movie clip
music song playlist album track
podcast episode show interview
listen hear play audio
child kid son daughter toddler baby
story tale fairytale bedtime
sleep bed bedtime nap
pet dog cat vet
language vocabulary spanish french german italian grammar
practice practise drill train exercise quiz
translate translation interpreter
exam test quiz revision
study homework school course lesson
insurance insurer policy
damage broken break crash accident burst leak
theft steal thief robbery burglary
repair fix mend maintenance service
garage mechanic workshop
inspection mot checkup check
plumber electrician handyman craftsman builder
electricity power energy gas utility
internet broadband wifi provider
move relocate relocation removal mover
address postal post
subscription membership subscribe unsubscribe cancel
refund return money-back chargeback
complaint complain dispute
letter correspondence
contract agreement lease
quote estimate offer
budget saving spending finance finances
invest investment stock share portfolio
salary payslip wage payroll
customer client
supplier vendor seller
team colleague coworker staff
standup scrum status
update progress
ticket issue bug
code software developer dev programming
release deploy deployment publish
post tweet blog article newsletter
slide presentation deck
spreadsheet sheet table excel
backup restore
computer laptop mac pc
bike bicycle cycling
run running jog marathon
hike hiking walk trail
weather forecast rain
event concert show festival gig
party celebration invite invitation guest
wedding marriage
tradition ritual habit
diet nutrition calorie healthy
symptom illness sick pain
clothes clothing outfit wardrobe
laundry washing wash
trash garbage rubbish bin recycling
furniture sofa chair
novel reading author library
game match fixture
idea suggestion inspiration
draft compose
compare comparison versus
plan planning prepare preparation
reminder remind alert
notify ping shout
feed rss blog news headline
nudge prod chase
blocked denied refused banned
decision decide choice undecided torn dilemma
track tracking monitor
measure count
improve better optimise optimize
teach teaching tutor
delete erase
`;
export const MEANINGS: readonly string[][] = linesOf(SAME);

/** Words of one subject. They are not the same, and two of them say what one alone does not. */
const NEAR = `
flight airport layover boarding luggage visa hotel trip
car garage brake tyre tire oil engine mileage fuel petrol driver
plant leaf soil basil fern cactus orchid ficus pot balcony garden lawn
visa embassy consulate foreigner immigration border citizenship passport
podcast interview guest host transcript listen
child kid school kindergarten nursery story toy
kitchen cook oven vegetable fish meat pasta soup ingredient fridge
restaurant vegetarian waiter menu reservation
money tax expense refund invoice accounting bookkeeping reimbursement
insurance claim damage policy accident theft
flat landlord tenant rent mortgage neighbour lease
move mover box handover key address
photo album camera duplicate beach
language verb vocabulary noun grammar tense pronunciation
team standup commit ticket sprint scrum blocker
health pill doctor pharmacy blood dose
mail sender newsletter unsubscribe inbox spam label
password login account key token secret credential
exam study homework grade teacher
run race pace marathon kilometre
wine bottle cellar vintage
dog vet walk food leash
`;
export const SUBJECTS: readonly string[][] = linesOf(NEAR);

function linesOf(text: string): string[][] {
  return text
    .trim()
    .split('\n')
    .map((line) => line.split(/\s+/));
}
