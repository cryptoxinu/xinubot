/** Words of other kits for what a view has its own word for. One table for the pass that renames and for the hints. */

/** The kind that is meant, with what the word says beside it. */
export const KIND_ALIASES: Readonly<Record<string, { type: string; [more: string]: string | boolean }>> = {
  ...{ metric: { type: 'stat' }, kpi: { type: 'stat' }, number: { type: 'stat' }, meter: { type: 'stat' } },
  ...{
    ring: { type: 'stat' },
    progress: { type: 'stat' },
    gauge: { type: 'stat' },
    countdown: { type: 'stat' },
  },
  ...{
    markdown: { type: 'text' },
    paragraph: { type: 'text' },
    note: { type: 'text' },
    prose: { type: 'text' },
  },
  ...{ heading: { type: 'section' }, header: { type: 'section' }, title: { type: 'section' } },
  ...{ group: { type: 'section' }, card: { type: 'section' }, container: { type: 'section' } },
  ...{ warning: { type: 'text', kind: 'warning' }, alert: { type: 'text', kind: 'warning' } },
  ...{ warn: { type: 'text', kind: 'warning' }, caution: { type: 'text', kind: 'warning' } },
  ...{ callout: { type: 'text' }, info: { type: 'text' } },
  ...{
    image: { type: 'media' },
    picture: { type: 'media' },
    photo: { type: 'media' },
    gallery: { type: 'media' },
  },
  ...{
    graph: { type: 'chart' },
    bar: { type: 'chart', kind: 'bars' },
    bars: { type: 'chart', kind: 'bars' },
  },
  ...{ barchart: { type: 'chart', kind: 'bars' }, columnchart: { type: 'chart', kind: 'bars' } },
  ...{ line: { type: 'chart', kind: 'line' }, linechart: { type: 'chart', kind: 'line' } },
  ...{ area: { type: 'chart', kind: 'area' }, areachart: { type: 'chart', kind: 'area' } },
  ...{
    checklist: { type: 'list' },
    todo: { type: 'list' },
    todolist: { type: 'list' },
    rows: { type: 'list' },
  },
  ...{ tasks: { type: 'list' }, items: { type: 'list' }, bulletlist: { type: 'list' } },
  ...{ grid: { type: 'table' }, comparison: { type: 'table' }, datatable: { type: 'table' } },
  ...{ kanban: { type: 'board' }, schedule: { type: 'timeline' }, agenda: { type: 'timeline' } },
  ...{ itinerary: { type: 'timeline' }, steps: { type: 'timeline' }, plan: { type: 'timeline' } },
  ...{ input: { type: 'field' }, textfield: { type: 'field' }, textarea: { type: 'field', lines: 'few' } },
  ...{ select: { type: 'picker', kind: 'one' }, dropdown: { type: 'picker', kind: 'one' } },
  ...{ datepicker: { type: 'picker', kind: 'date' }, date: { type: 'picker', kind: 'date' } },
  ...{ chips: { type: 'choice', kind: 'chips' }, radio: { type: 'choice', kind: 'chips' } },
  ...{
    checkboxes: { type: 'choice', kind: 'chips', many: true },
    segment: { type: 'choice', kind: 'segment' },
  },
  ...{
    multiselect: { type: 'choice', kind: 'chips', many: true },
    segmented: { type: 'choice', kind: 'segment' },
  },
  ...{ quiz: { type: 'choice', kind: 'quiz' }, answers: { type: 'choice', kind: 'answers' } },
  ...{ range: { type: 'slider' }, counter: { type: 'stepper' }, row: { type: 'columns' } },
  ...{ carousel: { type: 'strip' }, bracket: { type: 'tree' }, floorplan: { type: 'drawing' } },
};

/** The fields that a word may mean, the closest first. The type of what stands there decides among them. */
export const FIELD_ALIASES: Readonly<Record<string, readonly string[]>> = {
  ...{ name: ['title', 'label', 'key'], heading: ['title'], header: ['title', 'label'], label: ['title'] },
  ...{ title: ['label'], task: ['title'], item: ['title'], event: ['title'], question: ['title', 'label'] },
  ...{ summary: ['title', 'detail', 'aside'], text: ['title', 'detail', 'label'], what: ['title'] },
  ...{ content: ['text', 'blocks', 'detail'], body: ['text', 'blocks', 'detail'], message: ['text', 'ask'] },
  ...{ markdown: ['text'], description: ['detail', 'note'], desc: ['detail', 'note'], hint: ['placeholder'] },
  ...{ subtitle: ['detail', 'note', 'aside'], sub: ['detail', 'note'], secondary: ['detail', 'note'] },
  ...{
    note: ['detail'],
    notes: ['detail', 'note'],
    comment: ['detail', 'note'],
    details: ['detail'],
  },
  ...{ info: ['detail', 'note'], caption: ['note', 'detail', 'label'], location: ['place', 'detail'] },
  ...{ place: ['detail'], where: ['place', 'detail'], address: ['place', 'detail'], unittext: ['unit'] },
  ...{
    items: ['rows', 'events', 'options', 'blocks', 'tabs', 'stops'],
    entries: ['rows', 'events', 'options'],
  },
  ...{ data: ['rows', 'values', 'series'], records: ['rows'], tasks: ['rows'], steps: ['events', 'rows'] },
  ...{ rows: ['events'], events: ['rows'], list: ['rows'], schedule: ['events'], choices: ['options'] },
  ...{
    datasets: ['series'],
    lines: ['series'],
    points: ['values'],
    children: ['blocks'],
    elements: ['blocks'],
  },
  ...{
    components: ['blocks'],
    columns: ['blocks'],
    cards: ['blocks'],
    panels: ['tabs'],
    images: ['pictures'],
  },
  ...{ labels: ['x'], categories: ['x'], xaxis: ['x'], dates: ['x'], axis: ['x'], days: ['values', 'x'] },
  ...{ value: ['end', 'values', 'is'], amount: ['end', 'value'], price: ['end'], cost: ['end'] },
  ...{
    right: ['end'],
    trailing: ['end'],
    number: ['value', 'end'],
    result: ['value'],
    total: ['isTotal', 'end'],
  },
  ...{
    default: ['value'],
    selected: ['pick', 'value'],
    initial: ['value'],
    current: ['value'],
    count: ['value'],
  },
  ...{ time: ['at'], date: ['at', 'day', 'a'], datetime: ['at'], when: ['at'], start: ['at', 'from'] },
  ...{ starts: ['at', 'from'], begin: ['at', 'from'], starttime: ['at'], startdate: ['at', 'from'] },
  ...{ due: ['at'], duedate: ['at'], deadline: ['at', 'until'], day: ['at'], from: ['at'], to: ['until'] },
  ...{ end: ['until', 'to'], ends: ['until', 'to'], stop: ['until', 'to'], finish: ['until', 'to'] },
  ...{
    endtime: ['until'],
    enddate: ['until', 'to'],
    checked: ['done'],
    completed: ['done'],
    complete: ['done'],
  },
  ...{ isdone: ['done'], ticked: ['done'], finished: ['done'], status: ['state', 'tag'], state: ['tag'] },
  ...{
    badge: ['tag'],
    category: ['group', 'tag'],
    section: ['group'],
    icon: ['emoji'],
    initials: ['letters'],
  },
  ...{ highlight: ['pick'], highlighted: ['pick'], recommended: ['pick'], best: ['pick'], winner: ['pick'] },
  ...{ chosen: ['pick'], important: ['keep'], pinned: ['keep'], legend: ['means'], reason: ['means', 'why'] },
  ...{ why: ['means'], id: ['key'], field: ['key'], column: ['key'], accessor: ['key'], datakey: ['key'] },
  ...{
    type: ['kind'],
    format: ['kind'],
    currency: ['unit'],
    suffix: ['unit'],
    units: ['unit'],
    symbol: ['unit'],
  },
  ...{ target: ['goal', 'block'], max: ['goal'], outof: ['goal'], of: ['goal'], delta: ['change'] },
  ...{ trend: ['change'], diff: ['change'], minimum: ['min'], maximum: ['max'], increment: ['step'] },
  ...{ multiple: ['many'], multi: ['many'], image: ['picture'], photo: ['picture'], answer: ['right'] },
  ...{ correct: ['right'], correctanswer: ['right'], solution: ['right'], explanation: ['why'] },
  ...{ latitude: ['lat'], longitude: ['lon'], lng: ['lon'], long: ['lon'], seconds: ['seconds'] },
  ...{ duration: ['seconds'], actions: ['actions'], buttons: ['actions'], main: ['lead'], primary: ['lead'] },
  ...{ focus: ['lead'], prompt: ['ask', 'label'], onclick: ['does'], ontap: ['does'], onpress: ['does'] },
  ...{ view: ['kind'], mode: ['kind'], display: ['kind'] },
  ...{ style: ['role', 'kind'], variant: ['role', 'kind'], tone: ['role', 'kind'], severity: ['kind'] },
  ...{
    kind: ['role'],
    by: ['field'],
    equals: ['is'],
    eq: ['is'],
    equal: ['is'],
    in: ['oneOf'],
    any: ['oneOf'],
  },
  ...{
    min: ['atLeast'],
    gte: ['atLeast'],
    lte: ['atMost'],
    filter: ['where'],
    ne: ['not'],
    sortby: ['sort'],
  },
};

/** What a word stands for among the few that a field takes. */
export const VALUE_ALIASES: Readonly<Record<string, readonly string[]>> = {
  ...{ currency: ['money'], price: ['money'], euro: ['money'], string: ['text'], numeric: ['number'] },
  ...{
    integer: ['number'],
    int: ['number'],
    float: ['number'],
    decimal: ['number'],
    percentage: ['percent'],
  },
  ...{ datetime: ['time', 'date'], bar: ['bars'], column: ['bars'], columns: ['bars'], pie: ['bars'] },
  ...{ donut: ['bars'], note: ['plain'], info: ['plain'], normal: ['plain'], alert: ['warning'] },
  ...{
    danger: ['warning'],
    caution: ['warning'],
    warn: ['warning'],
    warnings: ['warning'],
    attention: ['warning'],
    critical: ['warning'],
    important: ['warning'],
    urgent: ['warning'],
    alarm: ['warning'],
    warnung: ['warning'],
    achtung: ['warning'],
    tip: ['plain'],
    hint: ['plain'],
    completed: ['done'],
    complete: ['done'],
    finished: ['done'],
  },
  ...{ inprogress: ['now'], current: ['now'], active: ['now'], ongoing: ['now'], started: ['now'] },
  ...{
    failed: ['problem'],
    error: ['problem'],
    late: ['problem'],
    overdue: ['problem'],
    blocked: ['problem'],
  },
  ...{ unchecked: ['not_checked'], unverified: ['not_checked'], upnext: ['next'] },
  ...{ primary: ['main'], secondary: ['soft'], default: ['soft'], ghost: ['quiet'], link: ['quiet'] },
  ...{ tertiary: ['quiet'], outline: ['soft'], single: ['one'], select: ['one'], dropdown: ['one'] },
  ...{
    short: ['one'],
    long: ['few'],
    multiline: ['few'],
    gallery: ['row'],
    radio: ['chips'],
    radios: ['chips'],
  },
  ...{ checkbox: ['chips'], buttons: ['segment'], toggle: ['segment'], weekly: ['week'], monthly: ['month'] },
  ...{ average: ['mean'], avg: ['mean'], total: ['sum'], add: ['sum'], minimum: ['min'], lowest: ['min'] },
  ...{ maximum: ['max'], highest: ['max'], difference: ['left'], minus: ['left'], subtract: ['left'] },
  ...{
    remaining: ['left'],
    rest: ['left'],
    ratio: ['per'],
    divide: ['per'],
    quotient: ['per'],
    each: ['per'],
  },
  ...{ countdown: ['until'], daysuntil: ['until'], latest: ['last'], newest: ['last'], percent: ['share'] },
  ...{ number: ['count'], size: ['count'], delta: ['change'] },
};

/** A row that is still to come is plain: these say no more than that. */
export const STILL_TO_COME: ReadonlySet<string> = new Set([
  ...['planned', 'upcoming', 'todo', 'open', 'pending', 'notstarted', 'scheduled', 'future', 'tocome'],
]);

/** Words for how a thing looks. */
export const LOOK =
  /^((background|text|border|accent)?colou?rs?|fonts?|(font)?(size|weight)|width|height|padding|margin|spacing|align(ment)?|style|styles|icons?|background|theme|layout|position|bold|italic|css|class(name)?|variant|tone|rounded|border|shadow|compact|striped|collapsible|html|x|y)$/i;

/** The same for a whole part. In a row these can say something: "Mode: by tram". */
export const LOOK_OF_PART =
  /^(view(mode|type)?|(display)?mode|display|appearance|look|format|orientation|direction|density|elevation|animat(ed|ion|ions)|interactive|responsive|stacked|smooth|(show|hide)[a-z]+)$/i;

export const plainName = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]/g, '');
