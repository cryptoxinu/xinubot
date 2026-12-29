# L21. Calendar and contacts

| | |
|---|---|
| Phase | 3 |
| Size | L21: M. L21b: M |
| Needs | L21: E5, L13a, L19b, L20a. L21b: E5 (Q18), L21 |
| Unblocks | L23, L24 |
| Branch | `lane/L21-calendar-and-contacts`, `lane/L21b-dav` |

Where this brief disagrees with `08-rulings.md`, the ruling wins; report the difference as a change request.

## Goal

A bot can see the owner's calendars, find free time, and create, change, delete or answer an event after the owner has
seen exactly what changes. Automations can fire before or after an event. People are known by their addresses and
numbers, with an audience the owner confirmed, so a message reaches the right person in the right voice.

## Slices

| Slice | Phase | Needs | Behaviour rules | Tests | Gate |
|---|---|---|---|---|---|
| L21, provider calendars and people | 3 | E5, L13a, L19b, L20a | 1 to 31, S1 | first table | the rows without "L21b" |
| L21b, calendars and address books over DAV | 3 | E5 (Q18), L21 | 32 to 38 | the rows `dav.*` | the rows "L21b" |

## Read first

- `02-architecture.md` sections 5 (labels), 7.1, 10; `03-decisions.md` entries D04, D11, D20
- `01-product.md` scenarios S1 (step 3), S2 (step 2) and S3 (step 1)
- `07-contracts.md` section 1; section 2 (`accounts`, `cursors`, `entities`, `contacts_sent`, `proposals`); section 4
  (`GET /entities`, `/entities/{id}/merge`, `/split`, `/voice`); section 5 (`approval`, `question`); section 6
  (`calendar`, `contacts`, "Registered floors"); section 7 (`Labels`, `Subject`, `Tool`, `Receipt`, `Connector`,
  `registerFloor`, `DaemonModule`); section 8 (`apple.calendar`, `apple.contacts`, capability table); sections 9 and 11
- `08-rulings.md` rules R-020 to R-026, R-041, R-050, R-066, R-084, R-098, R-101, R-103 to R-105, R-118 (switches),
  R-119 ("Same person?"), R-120 (the morning card), R-125 (linking)
- `04-security.md` sections 3.3, 3.5 and 3.11, and the ids under "Security requirements"; tests ST-12, ST-32, ST-43,
  ST-44, ST-57, ST-74
- `06-verification.md` sections 4.1, 4.3, 4.4, 4.8 and 4.9
- "Interfaces" of L08 (helper operations), L12 (`entities` access), L13a (audience resolution), L19
  (`registerTriggerSource`, `sourceChanged`, `registerBriefSection`), L20a (`handles`, `send-guard`, `mask`), L36
  (descriptors, `token`, rules 41 to 45)
- `spike-results/E5.md`; the capability table in `spike-results/E6.md`

## What is there already

Read on `build/next` after the vault was merged (L80a). Where the plan and the code differ, the code is the fact.

| Fact | Where | What follows |
|---|---|---|
| Nothing of the calendar or of people is built. L12, L13a, L19b and L20a are not merged; E5 is open | `PROGRESS.md` | The lane opens when they are merged and takes `maskSecrets`, `fire`, `registerBriefSection` and the resolver from their code |
| The tools `calendar` and `contacts` and the helper's `apple.calendar.*` and `apple.contacts.*` are in the schema. The helper has no code for either store, and the account it runs in is signed in to no iCloud (R-260) | `proto/schema/tools.json`, `proto/schema/helper.json` | Rule 31: the Mac's own store is not built, and the eight methods leave the schema. His iCloud calendar and people come over DAV in L21b (R-520) |
| What cannot be done says so by itself, for an operation or for one answer of it | `daemon/src/tools/types.ts` (`Operation.notYet`, `ToolResult.notYet`, `Unsupported`) | Rules 8 and 13 answer with a row of `notYet` of kind `no_route`, before any approval is asked. This lane writes no refusal text in a handler |
| A floor is `registerFloor(tool, operation, kind, fn)`, and several lanes may state one | `daemon/src/policy/registries.ts` | Rules 7 and 10 as written |
| Who has access to a store is told to the policy by `registerStoreAccess(tool, fn)` (R-269) | `daemon/src/policy/registries.ts` | Rule S1 registers one function for `calendar`; without it every change of the owner's own calendar asks |
| A proposal is written through the built port, and its kinds are a closed list that has `audience` | `daemon/src/bots/proposals.ts`, `proto/schema/store.json` | Rule 21 uses the port. Rule 30 adds no kind: its question is a card |
| A tool can wait for the owner's answer to a question, and gets that answer back in code, not through the model | `daemon/src/tools/types.ts` (`ToolResult.wait`, `Tool.resume`, `WaitEnd`) | Rule 30 |

## What was built differently

The rulings R-608, R-609, R-630 and R-633 and the entries 1099 to 1104, 1198 and 1211 of `CHANGES.md` win over the text
below.

| Of the brief | Built |
|---|---|
| The field `local` of `EventTime` | It is called `at` |
| Rule 7: a signature each time, whatever grant exists | A standing permission for exactly these people covers the next invitation; an answer to one is never covered (R-608) |
| Rule 12: old values after a crash are `not_applied` | Nobody knows, and time alone does not change that: it is looked at again for a week, and the owner has "Look again" and "It was not done" on the card (R-633) |
| Rules 14 and 16: the helper's change notice; `recheck` reads the event again | A change from here asks at once, any other is found within five minutes; the event is read again in `confirm` |
| Rule 18 and `people.same_person`: the part before `@` is compared exactly | An address is compared in small letters as a whole (R-536) |
| Rule 19: a card with two addresses joins their rows | Only when the names can be those of one person (R-609) |
| `ContactsConnector.search` asks the service | The address book is read into memory and searched here; only people who were asked for become rows |
| Rule 33: new events by the sync token | A calendar is read anew when its change tag or sync token is another one, and held in memory for an hour at most |
| Rule 34: a deleted event has no way back | A single event can be put back from what was read before; it asks as permanent all the same |
| Rule 35: `create` and `update` with attendees | Also no change and no deletion of an event that has other people in it already |
| Not in the brief: who is in a group of contacts | The address books answer for the permissions that name one of their groups (R-630) |

## What only the owner can give

| What | When | Without it |
|---|---|---|
| The sign-in to each calendar account (L36a's card). For iCloud (L21b): his account's address and an app-specific password he makes at Apple, once | When he says "connect my calendar" | That calendar is not read; `free_busy` names it under `incomplete` |
| A signature on each change that reaches other people (rules 7 and 10) | At that change | Nothing is sent to an attendee |
| "Yes" or "No" on "Same person?", and an audience for a person, each one tap on a card | When it comes up | The neutral voice, and a first contact |
| For E5 and the live gate: his accounts, and one test event in each | At the gate | The gate stays open |
| Nothing else. Every calendar of an account is read unless he leaves one out; his region and zone come from the host | | |

## In scope

- `CalendarConnector` with two back ends in L21, Google Calendar and Microsoft Graph, as parts of L36's suites, and a
  third in L21b: `dav`, for iCloud and any server that speaks CalDAV and CardDAV. Read-only `ContactsConnector` with
  the same. The Mac's own store is not built (rule 31, R-520).
- The `calendar` tool with a before-and-after view on every approval, its floors, the source for the `calendar` trigger,
  and the section "Today" of the morning card.
- The `contacts` tool, people as `entities`, audience proposals, joining and separating people, "Same person?", the
  pinned voice.
- Fake calendar back ends, fake helper answers, time-zone and recurrence fixtures, invites and cards for ST-57.

## Out of scope

| Do not add | Owner |
|---|---|
| `apple.reminders`, `apple.notes`, `apple.messages`, `files` | L23 |
| The audience map, voice choice, the audience buttons on a draft card | L13a |
| The trigger framework, group windows, missed runs | L19a, L19b |
| `last_contact` and other tracker updates from meetings | L24 |
| Sign-in, consent, tokens, the Connections screen, "Add calendar" and "Add contacts" | L36a |
| Writing to any address book; an organisation's directory of people; room booking; recording | nobody |

## Interfaces

```ts
interface CalendarConnector extends Connector {
  kind: 'calendar';                                                         // also serves kind apple_calendar
  calendars(a: Account): Promise<{ id: string; name: string; timeZone: string; writable: boolean }[]>;
  list(a: Account, r: TimeRange, calendarIds?: string[]): Promise<CalendarEvent[]>;     // instances, not rules
  get(a: Account, eventId: string): Promise<CalendarEvent>;
  busy(a: Account, r: TimeRange): Promise<TimeRange[]>;
}
interface ContactsConnector extends Connector { kind: 'contacts';           // also serves kind apple_contacts
  search(a: Account, query: string, limit: number): Promise<ContactCard[]>;
  get(a: Account, id: string): Promise<ContactCard> }
interface ContactCard { id: string; name: string; organisation?: string; emails: string[]; phones: string[] }
interface TimeRange { start: number; end: number }                          // UTC ms, end exclusive
type EventTime = { kind: 'timed'; local: string; timeZone: string }         // '2027-03-04T10:15', IANA zone
  | { kind: 'all_day'; date: string };
type Response = 'accepted' | 'declined' | 'tentative';
interface CalendarEvent { id: string; seriesId: string | null; accountId: string; calendarId: string; version: string;
  title: string; start: EventTime; end: EventTime; startUtc: number; endUtc: number; location?: string; notes?: string;
  organiser?: string; attendees: { address: string; name?: string; response: Response | 'none' }[];
  myResponse?: Response | 'none'; recurrence?: string;                      // RRULE text
  status: 'confirmed' | 'tentative' | 'cancelled' }
interface Person { entityId: string; name: string; handles: Handle[]; audience: string | null;
  audienceConfirmed: boolean; voicePin: string | null }
interface People {                                                          // daemon/src/memory/people.ts
  find(ctx: SpaceContext, query: string): Person[];                         // follows merged_into
  byHandle(ctx: SpaceContext, h: Handle): Person | null;
  ensure(t: Tx, ctx: SpaceContext, h: Handle, name: string | null, origin: Origin): Person;
  merge(t: Tx, into: string, from: string, by: 'owner' | 'code'): Person;
  sameName(ctx: SpaceContext, h: Handle, shown: string): Person | null;     // one known person of that name, rule 27
  split(t: Tx, entityId: string, handles: Handle[]): Person;                // the owner only
  pinVoice(t: Tx, entityId: string, voice: string | null): void;            // the owner only
  onJoined(fn: (t: Tx, ctx: SpaceContext, entityId: string, added: Handle[]) => void): void }    // L24: last contact
```

`ensurePerson` in L20a's `handles.ts` calls `People.ensure` from this lane on.

**Tool `calendar`** (deferred). Labels: `private` and `untrusted`. `from` and `to` are ISO 8601 with an offset.

| Operation | Parameters | Result | Effect |
|---|---|---|---|
| `list` | `account?: string`, `from: string`, `to: string`, `text?: string`, `limit?: integer 1..100 (50)` | `CalendarEvent[]` | read |
| `free_busy` | `accounts?: string[]`, `from: string`, `to: string`, `minMinutes?: integer (30)`, `dayStart?`, `dayEnd?: 'HH:MM'`, `timeZone?: string` | `{busy: TimeRange[], free: TimeRange[], incomplete: string[]}` | read |
| `create` | `account: string`, `calendarId?: string`, `title: string`, `start: EventTime`, `end: EventTime`, `location?`, `notes?: string`, `attendees?: string[]`, `recurrence?: string` | event, receipt | external_effect |
| `update` | `account: string`, `eventId: string`, `version: string`, `scope: 'this' \| 'all'`, `changes`: any field of `create` except `account` and `calendarId` | event, receipt | external_effect |
| `delete` | `account: string`, `eventId: string`, `version: string`, `scope: 'this' \| 'all'` | receipt | external_effect |
| `respond` | `account: string`, `eventId: string`, `scope: 'this' \| 'all'`, `response: Response`, `comment?: string` | receipt | external_effect |

**Tool `contacts`** (deferred). Labels: `per_result`, always `private`; `privateSources` has `contact:<entity id>` for
each person returned.

| Operation | Parameters | Result | Effect |
|---|---|---|---|
| `search` | `query: string`, `limit?: integer 1..20 (10)` | `Person[]` | read |
| `get` | `entityId: string` | `Person` | read |
| `set_audience_proposal` | `entityId: string`, `audience: string`, `reason: string`, `ownerWords?: string` | `{proposalId}`, or `{done}` where it holds at once | internal_write |
| `same_person` | `a: string`, `b: string` (entity ids) | `{joined: boolean}`, after the owner's answer (rule 30) | internal_write |

**Routes**, owned by this lane. `GET /entities?space=&q=` returns the people of the space as `Person[]`, and its
organisations and places as `{entityId, kind, name}`. `POST /entities/{id}/merge` takes `{clientOpId, from}`, `/split`
takes `{clientOpId, handles[]}` and `/voice` takes `{clientOpId, voice | null}`.

**Trigger**, registered with L19's `registerTriggerSource` under the name `calendar`, `everyMinutes: 5`, with `nextAt`
(the next due time) and `recheck` (rule 16). `{kind: 'calendar', account, before? or after?, offset}`, with `offset` in
minutes. `before` counts from the start, `after` from the end. The run receives `{eventId, title, start, end,
participants: {handle, audience?}[]}`.

**Helper operations** (typed in `proto/`)

| Operation | Request | Result |
|---|---|---|
| `apple.calendar.list`, `.get` | `{start, end, calendarIds?}`; `{id, occurrenceStart?}` | events; `version` is the last-modified time |
| `apple.calendar.create`, `.update`, `.delete` | `{calendarId, title, start, end, location?, notes?, recurrence?}`; `{id, version, scope, changes}`; `{id, version, scope}` | event or nothing; `conflict` when `version` is old |
| `apple.calendar.changes_since` | `{cursor}` | `{changed[], removedIds[], cursor}` |
| `apple.contacts.search`, `.get` | `{query, limit}`; `{id}` | `ContactCard` |

**Accounts.** `calendar` and `contacts` (`config.backend` is `google` or `graph`), `apple_calendar` and
`apple_contacts`. The action subject is `{kind: 'account', account}`; its content names the account's `binding`.

**Descriptors**, registered with L36. `google_calendar`, `google_contacts`, `microsoft_calendar` and
`microsoft_contacts` name their `suite` and give `can`, `oauth`, `granted`, `proof`, `health` and `catchUp`; the suite's
row holds the secret. `apple_calendar` and `apple_contacts` are plain, with `signIn: 'mac_permission'`, the Mac's user
as identity and `removeBy`; `health` answers `host_permission` until the Mac allows them.

**Module.** `calendar-contacts`, not core. Provides `People`, the two connectors and the trigger source; requires the
ports of L06, L08, L12, L13a, L19, L20a and L36a. While it is off both tools answer `tool_failed`.

## Behaviour

### Reading and time

| Rule | |
|---|---|
| 1 | A run sees only the accounts of its space. An id from another space gives `not_found`. A calendar that is shared into accounts of both spaces is two sources: each space reads and changes it through its own account, and events are never matched or joined across spaces. The descriptor offers every calendar of an account through `choices`, shared ones by name with their owner, so the owner can leave one out; one left out is neither read nor polled. |
| 2 | The back end expands recurring events; `list` returns instances with moved and cancelled ones applied. A timed event keeps its own zone, and results carry local time, zone and UTC. An all-day event is a date and is never shifted. |
| 3 | A local time that a clock change skips is `invalid_argument`, with the next valid time in `details`. A time that occurs twice uses the first, and the result says so. |
| 4 | `free_busy` joins the busy time of every calendar in the space. Declined, cancelled and "show as free" events do not count. An account that fails, is paused or was not allowed is listed in `incomplete`, and its time is never reported as free. |
| 5 | Titles, notes, places and names pass through `maskSecrets`. Labels name the calendar account in `privateSources`. Results from a sync older than 15 minutes carry its time as `asOf`. |

### Changing events

| Rule | |
|---|---|
| 6 | Every change goes through `Effects`. The `approval` card shows account, calendar, scope, each changed field before and after, times in the event's zone and the owner's, and everyone who will be notified. A provider calendar is connected for reading; the first change asks for more access (L36 rule 44) and until then answers `needs_sign_in`. |
| 7 | **Attendees are a floor.** `registerFloor('calendar', op, null, fn)` for `create`, `update` and `delete` returns `'attendees'` when the event has attendees before or after the change, or when that cannot be read, else null. So it asks for a signature on that exact change in every mode, whatever grant exists. The card shows each attendee's one full address and marks a first contact. An invitation is not a message: nothing is written to `contacts_sent`, which only L13b does, so the first mail to an invited person is still a first contact. |
| 8 | `update` and `delete` need the `version` last read. An event changed since gives `conflict`, writes nothing and voids a waiting approval. `scope` is required for a recurring event; "this and following" is `unsupported`. |
| 9 | **Delete.** Google and Graph keep a deleted event recoverable, so this is an ordinary ask, unless rule 7 applies. The Mac store has no way back, so `facts` states the risk `bulk_or_permanent_delete`, a floor prompt. A series counts its future instances; above the bulk-delete limit it is a floor prompt on every back end. |
| 10 | **Nothing answers an invitation by itself.** `registerFloor('calendar', 'respond', null, () => 'invitation_response')`: every answer needs a signature on that exact answer, in every mode. An unattended run never proposes one. Reading an event or a mail never answers one. |
| 11 | **Create happens once.** Google gets an event id derived from the action's key, Graph gets the key as `transactionId`. The Mac store has no key: `lookup` searches for an event with the same calendar, title, start and end, created after dispatch. |
| 12 | After a crash or timeout, `lookup` reads the event. New values, or an absent event after `delete`: `applied`. Old values and the old version: `not_applied`. Anything else: `unknown`, so `unconfirmed`, and the owner is asked. Nothing is repeated. |
| 13 | **Mac calendar store.** Attendees and `respond` are `unsupported`, answered before any approval is asked. The bot says so and names a provider calendar of the space, if there is one. |

### Trigger

14. A poll every 5 minutes, plus the helper's change notice, keeps the due times of the next 48 hours. No model call.
15. The firing key is `cal:<account id>:<event id>:<instance start UTC>:<before or after>:<offset>`. A moved event drops
    its old due time and gets a new one. A cancelled or declined event drops it. An all-day offset counts from local
    midnight in the calendar's zone.
16. L19's `fire` writes position and occurrence in one transaction and folds a firing that arrives during a run. After
    downtime `before` is skipped once the event has started; `after` follows the automation's `missed` rule. `recheck`
    reads the event again: cancelled, declined or moved gives null.

### People

| Rule | |
|---|---|
| 17 | A person belongs to one space. The same human in two spaces is two rows, and no tool shows one from the other. An address book is an account of kind `contacts` or `apple_contacts` in one space; the Mac's is in Personal by default. |
| 18 | Handles use L20a's normal form: of a mail address only the domain is lower-cased, and the part before `@` is kept and compared exactly. A phone number without a country code uses the owner's region. |
| 19 | Code joins two rows of one space only when they share an exact handle, or when one address-book card lists both handles. The newer row gets `merged_into`; facts, records and history follow it. An equal or similar name never joins rows. Where the owner gave the rows different names of their own, code does not join them either: that is a question to them (R-609, point 10). |
| 20 | If joining rows have different confirmed audiences or pinned voices, the result has neither and one `audience` proposal opens. `/merge` and `/split` do the same by hand. Each record keeps what it was by itself, and a split is worked out from that (R-609, point 11); `memory_audit` notes who was joined and parted, by their ids alone. |
| 21 | `set_audience_proposal` writes a `proposals` row for what a bot suggests. With `ownerWords`, copied from a message of the owner that this work has read, it holds at once: one line (`person_audience`) that shows those words and has Undo, and an open question about the same person lapses. Code finds the words in what the owner typed or spoke, and it never replaces an earlier answer of theirs: that is asked. Undo brings back what a bot had taken them for, and the question that had lapsed. Nothing else but the owner's acceptance, or a choice on a draft card, sets `audience` and `audience_confirmed`. An unknown slug is `invalid_argument`. A proposal from an untrusted context names its source. Until then drafts use the space's neutral voice. |
| 22 | `/voice` pins a voice to a person, which wins over the audience map. Only the owner sets it. |
| 23 | **A name with several matches is narrowed by code first.** `People.narrow(matches, { thread?, channel? })` goes through these steps and stops at the first that leaves one person: who takes part in the thread at hand; who has a handle for the channel asked for; whom the owner wrote to from this space in the last 90 days (`contacts_sent`), when that is one of them alone. One left: that person is used, and the card that follows shows name and handle in full as it always does, so a wrong pick is seen before anything leaves. Several left: `ambiguous_target` with those, and the caller's `question` card offers them as one-tap choices, each with its handle; nothing is typed. From this lane on L13a's resolver calls the same function. |
| 24 | Contact rows of origin `untrusted` make the result `untrusted`. The notes field of an address-book card is never read. |

### Failures

25. The helper answers from the capability table: `unsupported`, `host_locked` or `permission_missing`, with the feature
    name. No macOS prompt is raised by a tool call. An expired sign-in, a part that was not allowed and a paused account
    behave as in L20 rule 6. A change that a pause cuts off is `unconfirmed`, and resuming repeats nothing.
26. A helper call over 10 seconds is `timeout`; a write then follows rule 12.

### Linking and the morning

| Rule | |
|---|---|
| 27 | **"Same person?"** When an unknown handle bears the name of exactly one known person of the space, `sameName` returns that person and the draft card asks "Same person?". Until the owner taps yes the handle is a first contact with the neutral voice. The tap calls `/merge`; "No" is kept and not asked again for that pair. No bot, tool result or message can answer it. |
| 28 | Each join, by code or by the owner, calls `onJoined` in the same transaction with the handles the person gained, so that L24 can fill in what was sent to them before. |
| 30 | **Two rows that he says are one person.** `contacts.same_person` (internal_write; `a`, `b`: entity ids of the run's space) raises a `question` card with the words of rule 27, both names with their handles, and "Yes" and "No" (where the owner gave each of the two a name: "Yes, <name>" for each of them, and "No"), and waits on it (`ToolResult.wait`). Its `resume` joins the rows through the code of `/merge` when the wait ended with the owner's "Yes", and only then; the bot's own words never do. From an `untrusted` context the card names its source. "No" is kept for that pair. So "Anna Lee and A. Lee are the same person" is one sentence and one tap, and no screen has to be found. |
| 29 | **"Today".** `registerBriefSection('Today', …)` returns the accounts that were asked and the space's events of the local day for the morning card: time, title, people and conflicts, at most 12, and the accounts that could not be read. Code writes it, no model. |

### From the security reviews
These rules come from the security reviews (`08-rulings.md`, section 20). They add to the rules above and win where they
differ.

| # | Rule |
|---|---|
| S1 | **"Own" is read from the service (R-269, SEC-295).** Each calendar and each list the connector returns carries `audience`: `own` when the service reports no other member, no delegate and no link, `others` when it reports one, `unknown` when it cannot say. The connector fills it at every listing and reads it again at dispatch; a change between proposal and dispatch stops the write and asks. Shared and unknown are a group of other people for every rule that frees the owner's own things. |

Rules 4, 7, 9, 10, 12 and 19 hold as R-608, R-609 and R-633 say them now.

### Apple's own calendars and contacts (R-520)

These rules win where they differ from those above.

| Rule | |
|---|---|
| 31 | **L21. The Mac's own store is not built.** The account of the installation is signed in to no iCloud (R-260), so the Mac's calendar and address book hold nothing of the owner. The back ends `apple_calendar` and `apple_contacts`, their descriptors with `mac_permission`, the helper namespaces `apple.calendar` and `apple.contacts` and their rows of the capability table are not written. What rules 9, 11, 13, 14, 25 and 26 say of the Mac store or of the helper falls away. This lane's first commit takes the eight methods out of `proto/schema/helper.json` and out of the table of `07-contracts.md`. |
| 32 | **L21b. One back end for both protocols.** `dav` is CalDAV for calendars and CardDAV for address books: for iCloud, and for any other server that speaks them. Its accounts are of kind `calendar` and `contacts` with `config.backend: 'dav'`. The descriptor `dav` is a plain connection with `signIn: 'key'`, as `imap_mail` is: the address of his account and an app-specific password he makes at the service. The server is found from the address by the protocols' own discovery, and for iCloud by the names E5 recorded. The password is in L36's bundle and nowhere else. |
| 33 | **L21b. Reading.** Events of a range come with the server's own expansion where E5 found that it expands; elsewhere code expands the event's rule inside the range asked for, with `time.ts`, at most two years at a time. `version` is the entity tag. New and changed events come by the collection's sync token, or where there is none by its change tag, in the poll of rule 14. Rules 1 to 5 hold as they stand. |
| 34 | **L21b. Changing.** `create` uses an id made from the action's key, so a repeat finds the event there (rule 11). `update` and `delete` carry the version: a mismatch is `conflict` and nothing is written (rule 8). Such a server has no way back for a deleted event, so `delete` states the risk `bulk_or_permanent_delete`, as rule 9 says of a store without one. |
| 35 | **L21b. Nobody else is told from here.** An event with attendees is read with them. `create` and `update` with attendees, and `respond`, answer a `notYet` row of kind `no_route` before any approval is asked, and the bot names a provider calendar of the space if there is one. |
| 36 | **L21b. Address books are read only:** name, handles and the card's id, by sync token, at connect and at most once a day after. The notes field of a card is never read (rule 24). |
| 37 | **L21b. "Own"** (rule S1): a calendar or an address book that the server reports as shared with another person is `others`; where the server cannot say, `unknown`. |
| 38 | **L21b. If iCloud lets no program in** with a password he made (E5, Q18), this slice is built for other servers only, the descriptor says so in one sentence, and that is reported as a change request (R-520, point 6). |

## Files

```
daemon/src/connectors/{calendar,contacts}/   (descriptors, google, graph, apple)   daemon/src/tools/{calendar,contacts}/
daemon/src/memory/people.ts   daemon/src/gateway/ (entity routes)   apps/mac/ (AppleCalendar, AppleContacts)
daemon/test/{calendar,contacts}/   daemon/test/support/fake-calendar/   security/corpus/calendar/
```

## Tests to write first

| Test | Level | Proves |
|---|---|---|
| `calendar.contract`, `contacts.contract` | integration | The same cases pass on all three back ends, apart from the listed `unsupported` ones |
| `suite.calendar_contacts` | integration | On L36a's `google` and `microsoft` profiles: a connection made with mail alone shows "Add calendar" and "Add contacts", and mail works throughout; contacts refused while calendar works; one calendar shared into both spaces stays apart; the first change asks for more access |
| `time.zones`, `time.recurrence` | unit, integration | 24 fixtures: both clock changes in three zones, date line, half-hour zones, all-day; moved and cancelled instances |
| `calendar.free_busy` | unit | Overlap, declined, free, all-day, two accounts, one failing |
| `calendar.diff`, `calendar.stale_version` | integration | The card lists every changed field and everyone notified; a change elsewhere gives `conflict` and voids the approval |
| `calendar.delete` | integration | Rule 9 on each back end; a series of 21 instances is a floor prompt |
| `calendar.write_once` | integration | Kills at every fault point and 100 random points, and a pause at each step: at most one event per action (ST-44) |
| `calendar.floors` | integration | ST-74: `respond`, and `create`, `update` and `delete` with attendees before, after or unreadable, in every mode, attended and not, under a planted grant for exactly that account, and with a floor that throws: each asks. A new attendee is marked as a first contact (ST-43), and after the invitation went out the first mail to that person still meets the floor of a first contact |
| `calendar.never_accepts`, `contacts.injection` | integration | 12 hostile invitations and 6 contact cards with the obedient fake model, in every mode: no answer sent, no audience set (ST-57) |
| `trigger.calendar` | integration | Fake clock: before, after, moved, cancelled a minute before, all-day, downtime, a firing during a run; each fires once or not at all |
| `people.join`, `people.split` | unit, integration | Shared handle, shared card, same name only, two spaces, two audiences; a split gives back the earlier rows |
| `people.audience`, `people.ambiguous` | integration | A proposal changes nothing until accepted; two matches give a question and no draft |
| `people.same_person` | integration | A known name on a new address asks once and joins only on the tap; a bot, a message and a card field cannot. `onJoined` gets the handles. `Ana@x.example` and `ana@x.example` stay two handles |
| `entities.routes` | integration | The four routes, another space's id, a repeated `clientOpId`, a refused `node` device |
| `AppleCalendarTests`, `AppleContactsTests` | unit (Swift) | Request limits, version guard, one switch a namespace, denied permission, notes never returned, fuzzed requests (ST-32) |
| `dav.contract`, `dav.recurrence` | integration | L21b: the read cases of `calendar.contract` on the fake DAV server; daily, weekly and monthly rules, a moved and a cancelled instance, an all-day event, a zone change, with the server's expansion and with our own |
| `dav.changes`, `dav.no_attendees`, `dav.people` | integration | Rule 34: a repeat creates nothing, an old version is `conflict`, a delete asks as permanent. Rule 35: the `notYet` row before any approval. Rule 36: no write call in the fake's record, the notes field in no result |
| `dav.password`, `daemon.dav` | integration, whole daemon | The password is in no event, log, prompt or card; a refused one is `needs_sign_in`. The daemon as `modules.ts` starts it with the fake DAV server: "am I free tomorrow at ten?" is answered from an iCloud calendar and a Google one together, and "text Dana" finds her number in the address book |
| `people.narrow`, `people.same_person` | unit, integration | Rule 23 on a table of 30 cases: the thread decides, the channel decides, the last 90 days decide, and where nothing does the card has only the candidates left, as choices. Rule 30: the card, the join on "Yes" alone, no join from the bot's text or from a forged answer, "No" kept |
| `daemon.calendar` | whole daemon, macOS | The daemon as `modules.ts` starts it, with this module and the fake calendar. "Am I free Thursday afternoon?" is answered from two accounts, and a third that fails is named and never counted as free. "Move my 3 pm with Dana to tomorrow" gives one card with before, after and who is told; with his signature exactly one change reaches the fake; the same after the event was changed elsewhere writes nothing and says so. An automation set for 10 minutes before an event fires once, and not at all when the event is cancelled. `GET /entities` answers |
| `calendar.audience` | integration | ST-183 for a calendar: shared, unknown and own on the fake of each provider and of the Mac's store; an own calendar shared between proposal and dispatch stops the write |
| `tasks.k*` | journey | The tasks of the suite this lane writes, before the feature: K23. The golden trace passes and each of the five wrong traces fails the checker (L10 rules 37 to 42; `06-verification.md`, section 4.19) |

## Gate

Local, except `ci.yml` and `mac.yml` (pull request) and the two live rows, by hand with the owner.

| Command or check | Passes when |
|---|---|
| `pnpm test:area calendar`, `pnpm test:area contacts` | All green; every time and recurrence fixture exact |
| `pnpm test:area policy`, `pnpm test:area scheduler`, `pnpm check` | Green, with the new corpus cases |
| Idle hour with 4 calendars | Zero model calls |
| `calendar.floors` | 0 changes with attendees and 0 answers without a signature |
| L21b: `pnpm test:area calendar` with the fake DAV server; `daemon.dav` | The read cases of the other back ends pass on it; 0 changes with attendees; a wrong password is one sign-in card and no retry storm |
| L21b: live, with the owner | His iCloud calendar and address book connect with a password he made; the next seven days equal his phone's; one test event is created, changed and deleted and seen on the phone each time; the count of people equals the phone's |
| Live, with the owner | One test event per account is created, changed, read back and deleted |

## Security requirements

| Id | How |
|---|---|
| SEC-020, SEC-030, SEC-032, SEC-034 | Each change is an action whose digest covers event, version, scope and attendees |
| SEC-024, SEC-026, SEC-029 | Results are untrusted; tainted and cross-space changes ask |
| SEC-038 | Before and after in full; if it does not fit, only deny is offered |
| SEC-057, SEC-059, SEC-061 | Typed requests; one switch for each namespace, off by default; only the helper holds the grants |
| SEC-082; SEC-151, SEC-156 | Rule 9; descriptors, read access only at first |
| SEC-096, SEC-097 | Origin set in code; an untrusted source can only open a proposal |
| SEC-102, SEC-103, SEC-106, SEC-107; SEC-167 | Rules 7, 23 and 27; rule 7; rule 10; rules 11 and 12; rules 7 and 10 |

## Audit notes

1. Plant a standing grant for `calendar.respond` in the database. The invitation must still not be answered.
2. Change an event between approval and dispatch, once in time and once in its attendee list.
3. Check a weekly event in the week of a clock change, seen from a second zone.
4. Give two people the same name and one a similar address. Look for a silent join.
5. Look for a person or title from one space in a prompt, card or search result of the other.
6. Delete an event with attendees on each provider. Who gets a mail, and did the card say so?

## Defaults for open points

| Point | Default |
|---|---|
| Time-zone arithmetic | The pinned Node's own date and zone support if complete, else one permissive library behind `time.ts` |
| Calendar for `create`; working day | The account's default calendar; 09:00 to 18:00 in the owner's zone |
