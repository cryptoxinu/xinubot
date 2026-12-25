/**
 * Words that say nothing about anybody by themselves, though they can stand in something sensitive: "back" and "pain" do,
 * and "sertraline" does not. In English, as a list for every language would be long: in another one more is asked about.
 */
export const COMMON: readonly string[] = `
  ability above accept access accident account across act action active activity actual add address adult advice after
  again against age agency agree ahead air alarm all allow almost alone along already also always amount angle animal
  another answer any anybody anyone anything apart app appear apple apply area arm around arrive art article aside asleep
  attack attention available average avoid awake away baby back bad bag balance ball band bank bar base basic bath battery
  beach bean bear beautiful become bed bedroom beer begin behind believe below bend beside best better between beyond big
  bike bill bird birth bit bite black blank block blood blow blue board boat body bone book border born both bottle bottom
  box boy brain branch bread break breakfast breath bridge bright bring broken brother brown build building burn bus
  business busy butter button buy cake call camera camp capital car card care careful carry case cash cat catch cause
  cell center central centre certain chain chair chance change channel charge cheap check cheese chest chicken child
  children choice choose church circle city claim class clean clear clock close clothes cloud club coast coat code coffee
  cold collect color colour come comfort common community company compare complete computer condition connect consider
  contact contain contract control cook cool copy corn corner correct cost count country couple course court cover cream
  create credit cross crowd cup current customer cut cycle damage dance danger dark data date daughter dead deal death
  decide deep degree delay deliver dentist depend describe design desk detail device difference different difficult dinner
  direct direction disease distance divide doctor document dog door double doubt down draft draw dream dress drink drive
  driver drop dry due during dust each ear early earth easy eat edge effect egg either electric else email emergency empty
  end energy engine enjoy enough enter entire environment equal error especially event ever every evidence exact example
  exchange exercise expect expensive experience expert explain extra eye face fact fail fair fall false family far farm
  fast fat father favorite favourite feature feel feeling field fight figure file fill film final find fine finger finish
  fire first fish fit fix flat flight floor flow flower fly focus follow food foot force foreign forget form forward free
  fresh friend front fruit fuel full fun function further future game garden gas gate general gentle girl give glass goal
  gold good grass great green grey ground group grow growth guard guess guest guide hair half hall hand handle hang happen
  happy hard harm hat hate head health hear heart heat heavy height help here high hill history hit hold hole holiday home
  honey hope horse hospital hot hotel hour house huge human hundred hurry hurt husband ice idea image important impossible
  improve inch include increase indeed inform information inside instead insurance interest internal international invite
  iron island issue item job join journey joy juice jump just keep key kid kind kitchen know lack lake lamp land language
  large last late laugh law layer lead leader leaf learn least leather leave left leg legal length less lesson let letter
  level library licence license lie life lift light like limit line lip list listen little live load local lock long look
  lose loss lot loud love low luck lunch machine main major make man manage manager many map mark market marriage married
  match material matter maximum maybe meal mean measure meat media medicine meet meeting member memory men mental message
  metal method middle might mile milk mind mine minimum minor minute mirror miss mistake mix model modern moment money
  mood more most mother motor mountain mouse mouth move movement movie much multiple music must name narrow nature near
  nearly neck need negative neighbour neighbor nerve network never new news next nice nobody noise none normal nose note
  nothing notice number nut object occur ocean off offer office official often oil old older only open operation opinion
  option orange order ordinary organ original other others outside over own owner pack page pain paint pair pan paper
  parent park part partner party pass past path patient pattern pause pay payment peace pen people pepper perfect perform
  perhaps period person personal phone photo picture piece pilot pipe place plain plan plane plant plastic plate play
  please plenty pocket point police policy poor popular position positive possible post potato pound power practice
  prepare present president press pressure pretty prevent price print private problem process produce product professional
  program progress project proof proper protect provide public pull purpose push put quality quarter question quick quiet
  quite race radio rain raise range rate rather reach reaction read ready real reason receive recent record red reduce
  region regular relation release remain remember remove repair repeat replace reply report require rest result return rice
  rich ride right ring rise risk river road rock role roll roof room root rough round route row rule run sad safe safety
  salt same sample sand save scale schedule school science screen sea search season seat second secret section security
  see seed seem seen sell send sense sensitive separate series serious serve service set several severe shape share sharp
  she sheet shelf ship shirt shock shoe shop short shot shoulder shout show shower side sight sign signal silver similar
  simple single sister sit site situation size skill skin sky sleep slight slow small smell smile smoke smooth snow social
  society soft software solid somebody someone something sometimes son song soon sorry sort sound source south space speak
  special speed spend spirit split sport spot spread spring square staff stage stair stand standard star start state
  statement station stay steady steel step stick still stock stomach stone stop store storm story straight strange street
  strength stress strong structure student study stuff style subject success such sudden sugar suggest suit summer sun
  supply support sure surface surprise sweet swim switch system table take talk tall target task taste tax tea teach
  teacher team tear technology teeth telephone television tell temperature tend term test text thank thick thin thing think
  third thought thousand throat through throw ticket tie tight tired title toe together tomorrow tonight tooth top total
  touch tour toward tower town toy track trade traffic train travel treat treatment tree trial trip trouble truck true
  trust truth try turn twice type under understand union unit until upper use usual valley value various vegetable very
  view village visit voice wait walk wall want war warm warn wash waste watch water wave way weak wear weather wedding
  weight welcome well west wet wheel white whole wide wife wild win wind window wine wing winter wish within without woman
  women wonder wood word work worker world worry worse worst wrong yard yellow yesterday yet young zero zone`
  .trim()
  .split(/\s+/);

/** Between the words of a value: they part it, and are no part of what it says. */
export const FILLER: readonly string[] = `
  yes no true false now ago since until till while during every each per about around approx
  day week month year hour minute time daily weekly monthly yearly annual annually once twice often sometimes always never
  today morning noon evening night weekend monday tuesday wednesday thursday friday saturday sunday
  january february march april may june july august september october november december spring summer autumn winter
  owner has have had is was takes needs uses using mr mrs ms dr
  euro euros dollar dollars pound pounds franc francs cent cents eur usd gbp chf k thousand million
  mg mcg µg g ml iu unit units tablet tablets pill pills drop drops dose`
  .trim()
  .split(/\s+/);
