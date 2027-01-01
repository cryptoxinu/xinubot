import type { JsonObject } from '@xinu/proto';

/** What `help` says of sources: one view that is right as it stands, and what each query can say (R-411). */

export const SOURCE_EXAMPLE: JsonObject = {
  title: 'Running in March',
  lead: 'km',
  sources: [
    { id: 'runs', name: 'tracker', query: { tracker: 'runs', since: 'month', sort: '-date' } },
    { id: 'weeks', name: 'tracker', query: { tracker: 'runs', by: 'week', sum: ['km'] } },
  ],
  blocks: [
    {
      ...{ type: 'stat', id: 'km', label: 'So far', unit: 'km' },
      value: { rule: 'sum', of: { source: 'runs', field: 'km' } },
    },
    { type: 'list', id: 'last', title: 'Every run', source: 'runs', rows: [] },
    {
      ...{ type: 'table', id: 'by_week', source: 'weeks', rows: [] },
      columns: [
        { key: 'title', title: 'Week' },
        { key: 'km', title: 'Distance', unit: 'km' },
      ],
    },
  ],
};

export const SOURCE_HELP = `Rows from a source: code reads them, so you type none. They need \`sources\` of the view, and \`source\` with "rows":[] in a list or a table. A figure reads them with \`of\`: {"source","field"}, or one value with {"from":{"source","row","field"}}.
${JSON.stringify(SOURCE_EXAMPLE)}

What \`query\` can say, by the \`name\` of the source:
"tracker": \`tracker\`, \`view\`. Its fields are those of the tracker, and for an amount \`price\` also \`price_currency\`, to choose one currency before you add up
"reminders": \`days\` from today on. Fields: text, at, due, every, held
"file": \`file\` as \`sheet\` takes it, \`table\` where it has several. Its fields are the headers. What you save into a table file can be shown this way
"usage": the money spent in this space. \`show\`: "days", "bots", "providers", "limits" or "accounts", days without it. \`days\`: so many up to today, at most 31. Fields: cost and estimated, with day, bot and provider, with bot, or with provider; of the limits limit, ceiling, spent, held, left, reached; of the accounts of your models account, company, status, says, left in percent, used (it answers now), resets, ends (its sign-in), requests and cost this month
"health": how the parts of the Mac do. Fields: part, state, fine, next
"waiting": how many things wait for the owner in this space, never what they say. Fields: kind, bot, count
and in each of them:
\`where\`: one test or up to 5, {"field","is"}, with is, not, oneOf, atLeast, atMost or set
\`since\`: a number of days, "week", "month" or "year", by the field \`on\`
\`by\`: "day", "week" or "month" gives one row for each, with title, at, count and the sums of the fields in \`sum\`
\`sort\`: a field, with - before it largest first. \`limit\`: so many rows
\`fields\`: only these become cells
\`as\`: which field stands where in a list, {"title","detail","at","until","readAt","end","endNote","group","tag"}

A row that you send beside a source lends only what the source does not hold, such as \`action\` or \`pick\`; give it the title of the row there.`;

const NAMES =
  /\b(?:sources?|trackers?|reminders?|csv|xlsx|(?:spread)?sheets?|table files?|usage|health|waiting)\b/i;
export const asksOfSources = (words: string): boolean => NAMES.test(words);
