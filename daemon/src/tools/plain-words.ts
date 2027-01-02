/**
 * The ordinary words that somebody uses for what a tool of ours does, where its name and description do not hold them:
 * nobody says "tracker" for what they have spent. Only the search reads them, so they cost no request anything. A new
 * deferred tool needs a line here (`tool_search.ordinary`).
 */
const WORDS = {
  ask_secret: 'password card number code pin login secret credential type enter',
  bot_admin: 'new bot make create change soul personality assistant rename settings',
  buy: 'pay purchase checkout cart basket shop card order bill',
  calendar:
    'calendar event meeting appointment agenda free busy slot invite invitation move cancel accept decline day week date block afternoon morning evening monday tuesday wednesday thursday friday saturday sunday',
  call: 'ring dial telephone speak restaurant hairdresser dentist garage reservation',
  chrome_tab: 'browser window webpage share shared sharing current extension',
  computer: 'program app window screen mouse keyboard click press use desktop',
  web_check: 'verify fact claim quote source number prove',
  connections:
    'connect connected account service link google gmail outlook slack telegram login set up working broken',
  contacts:
    'contact person phone telephone number address email birthday who reach call family friend colleague',
  doc: 'word pdf docx powerpoint pptx presentation deck slide letter report contract form page read write document fill',
  document:
    'write letter report contract offer invoice pdf word template form fill deck version sign signed came back returned',
  draft_message:
    'send write email mail text sms message tell say answer reply respond let know draft letter thank apologize forward dm slack telegram whatsapp imessage',
  earlier_assistant: 'import move switch old previous earlier assistant memory chatgpt openclaw hermes bring',
  errand:
    'form fill apply application sign up register registration request booking book reserve submit online',
  feeds: 'feed rss atom blog site website publication news headline subscribe follow updates',
  file_job:
    'convert export compress merge split combine compare rotate pages pdf recalculate black out blackout redact searchable scan',
  find_file: 'find where file document lease contract pdf drive folder attachment lost',
  finds:
    'noticed bill due unpaid owe promise waiting unanswered renewal parcel package delivery birthday follow up',
  health_numbers:
    'health steps walked walk slept sleep heart rate pulse resting training workout apple watch',
  house:
    'light lamp switch on off heating thermostat temperature warm cold blind curtain shutter lock door plug sensor scene room music speaker play volume vacuum house home smart',
  look: 'picture photo image screenshot scan scanned see read text ocr shows',
  lookup: 'compare prices flights hotels cars offers places taught task cheapest',
  mail: 'email mail inbox message letter newsletter unsubscribe archive label unread search read sender attachment',
  mandate: 'allow permission alone without asking limit approve authority sign',
  meeting: 'meeting minutes notes transcript summary recap decisions action items',
  messages:
    'apple messages imessage sms text texts texted phone from chat group conversation history search read',
  notes: 'note notes apple write down jot save idea',
  own_mac:
    'github repository clone install build compile run program app package npm homebrew python code project try out test codex claude coding agent own mac computer',
  picture: 'picture photo image drawing draw paint illustration logo generate make create edit change',
  places:
    'near nearby around restaurant cafe coffee pharmacy shop store supermarket doctor hotel address open closed map',
  plug_in: 'plugin extension install github repository',
  schedule:
    'remind reminder ping nudge alarm timer wake hour minute every each daily weekly monthly hourly morning evening tonight tomorrow later monday tuesday wednesday thursday friday saturday sunday weekday weekend repeat recurring regularly automatic automatically routine automation schedule watch notify',
  sheet:
    'excel spreadsheet add up numbers table csv workbook sum total average column row cell chart formula google sheet calculate',
  keep_answering:
    'answer reply respond for me on my behalf landlord garage conversation thread keep going handle until done stop answering',
  skill: 'how way procedure teach learn recipe steps instruction rule',
  skill_admin: 'skill skills list unused improve new change teach',
  slack: 'slack channel dm direct message thread conversation colleague reaction emoji unread',
  system:
    'system program script code pull data feed stock price monitor watch automatic background works by itself',
  telegram: 'telegram chat message group channel read search',
  tracker:
    'track tracking log record list expense expenses spend spent spending cost budget money habit weight run running sleep mood headache workout trip payment subscription inventory collection count total entry add table how much how many',
  transcript:
    'transcribe transcription speech audio recording voice memo podcast episode video film captions subtitles listen said say timestamps',
  vault_catch: 'password pin card number secret code save store hide safe vault credential',
  weather: 'weather rain umbrella sun sunny snow cold warm hot wind temperature forecast degrees jacket',
  wiki: 'wiki known knowledge background',
  wish: 'missing feature cannot unsupported wish asked',
  x: 'twitter tweet post reply mention thread',
} as const;

export const plainWordsOf = (tool: string): string =>
  Object.hasOwn(WORDS, tool) ? WORDS[tool as keyof typeof WORDS] : '';
