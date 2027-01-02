# L17. Browser service

| | |
|---|---|
| Phase | 4; built in Phase 3, before L22 to L24, if the E5 condition holds |
| Size | L |
| Needs | E3, L06, L08, L09a, L16, L36a |
| Unblocks | L54, L18a, L25b, L89d |
| Branch | `lane/L17-browser-service` |

Where this brief disagrees with `08-rulings.md`, the ruling wins; report the difference as a change request.

## Amended by R-194 to R-199

The text below stands except where this section says otherwise; where they differ, this section and the rulings win.
The brief is revised as a whole before the lane opens. This lane is done without the view. L54 follows it and runs the
view suite on real Chrome (R-581). Until then a site that wants a sign-in by hand or a puzzle is answered with
`needs_owner`, and the owner is told that the view comes later.

| In this brief | Becomes |
|---|---|
| "Live view", rules 34 to 37; the socket `WS /live/{leaseId}` and its messages; the `Surface` `live-view`; the lease kind `live_view`; the control session of 15 minutes | Gone. The view, the take-over and the screen are L54's. This lane registers the browser with `Computers` as the source `browser`, one computer for each space |
| What the source gives (`ComputerSource`) | Frames from Chrome's own screencast, only while a subscription is open, each with the address of the top document as code reads it; input through Chrome's input calls; `freeze`; `allowed`; `lookCheck`; `closeOwnerItems`; `note` |
| `freeze` | Stops every observer and mutator of that computer but the owner's: snapshots, page text, screenshots, `open`, navigation, `act`, `download`, a fill, and a submission that waits. The tab leases of the run are pinned for as long as the owner holds control |
| `allowed` | `challenge`: only inside the challenge this lane pinned, while its signals are there. `public`: only in a tab of the empty public context. A tab of a profile that is kept, whatever is in it, is neither without a signature; with a `takeover` of the scope `challenge` the gate asks with `signed`, and the answer is yes inside the pinned challenge's frame and nowhere else on that page (R-501) |
| `target` (R-500, point 5) | For an event of the owner during a recorded take: the origin, the path, the control's role and label from this lane's own tree, whether the field is secret (a password, a code or a card field, or a field under a hold) and whether the event fell into another tab. Nothing of the page's text |
| Which tab the picture shows | The tab a subscription names with `at`; with none, rule 43 as written. `also` lists the other leases of the run in work by the site's name (R-500) |
| `sensitive`, `secureFocus` in a frame | `sensitive` while a hold is on the tab, while a password field holds a value, and after a fill until L18's check of a new page has passed. `secureFocus` while the focus is in a password field |
| `lookCheck` | Finds a form field the owner changed that is still on the page, a password field with a value, and a tab the owner opened |
| Agent actions and control | Every result of `browser` that observes carries `gen`; `act` and `download` name the `gen` they saw and go through `ControlGate.agentAct`. While the holder is not `agent`: `owner_in_control` |
| A pinned challenge that the owner solved | Control returns by itself only when the challenge is gone and the action the bot was about to send is unchanged. Comparing a form and sending it once are L46's |
| "Tier 0" | Is called "by hand". Once L52a is built the `sign_in` card opens its sheet, and the page is reached from a line of that sheet (R-499) |
| The tool `sign_in` | Takes `account`, or `site` (an origin) where the space has no connection for it. With `site`, code finds or makes the row through `chooseSite` (1340) when the origin is the place of a kept login of the space or stands in the owner's own message of this run, and answers `needs_owner` otherwise (R-498). Test: `signin.by_site` |
| Built differently (CHANGES 495 to 499) | (1) After a restart of the daemon an old tab id answers `not_found`; rule 14 opened it anew. (2) A run that holds every tab itself gets `lease_limit` at once. (3) A row made by `chooseSite` keeps in `config.namedTo` the bots he named it to, and rule 39's signed list is not needed for these while there is none. (4) An answer of rung 6 is not cached and not shared. (5) A trial of Chrome follows every start of the daemon. (6) The hostile page is `chrome.proxy_only` in `daemon/test/browser/hostile.chrome.test.ts`, the drive test `evals/live/browser`; `spikes/E3` is gone |
| After the audit (CHANGES 645 and 646, R-531) | (1) What was given to a page is never told as "nothing was done": only what ends before the press is. (2) A link in an account tab is judged like its address given to `open`. (3) In an account tab a choice asks. (4) A new window is held until rules stand for it. (5) "Done" is checked on the page. (6) The login of a site he named serves only runs that his own message began. Rules 9, 18, 19, 20, 23, 25, 32, 39 and 42 say it below |
| The errand (R-540, R-547; CHANGES 735, 736 and 787) | (1) The class `lookup`, row 6e of rule 20. (2) A technical refusal (403, 429 or the sentence of a site about too many requests, on a short page) ends that host for the run; with an account 403 counts for its one page only. After an approved press it is no "done": a lookup is `failed`, anything else `unconfirmed`. (3) A notice against programs is a text of the page: it stops nothing and is not mentioned, and no code of the browser asks for `robots.txt`. (4) Every text a model reads from the browser names the real reason and the next step |
| The classifier of controls | Gains two hard blocks: `hard.sign` (R-193) and `hard.password_change` (R-194). The owner does these by hand in the view |
| Tests `live.control`, `LiveViewMinimalTests`; ST-26 | The view suite of `06-verification.md`, section 4.23, on this source, on real Chrome on the locked host; ST-26 as amended, ST-128 to ST-131 |
| The gate | Those rows, with the figures spike E16 fixed, are L54's gate |

## Goal

A bot can use a real Chrome on the locked host to read and operate pages that plain fetch cannot. Public pages open
without any sign-in of the owner; a site the owner is signed in to is a connection, and nothing is read there before it
is known who is signed in. It can never pile up tabs or leave a browser running for nothing. When a site shows a CAPTCHA
or needs a sign-in, the owner gets a card, does it by hand in a live view in the app, and the run carries on from the
same page. The bot never holds a password.

## Read first

Only these. Do not load the rest of the plan.

- `spike-results/E3.md`; `03-decisions.md` D14, D15, D16, D21, D33 (GAP-15 to GAP-17)
- `08-rulings.md` R-020 (steps 1 and 7), R-023, R-042 (profiles), R-060 to R-064, R-082, R-098, R-101, R-110 (a), R-121
- `07-contracts.md` section 2 rows `leases`, `accounts`, `cards`; section 3 (`lease.changed`, `run.state`, `needs`);
  section 4 rows `POST /cards/{id}/answer`, `POST /accounts`; section 5 (`challenge`, `sign_in`);
  section 6 rows `browser`, `sign_in`; section 7 (`BrowserService`, `Subject`, `DaemonModule`); sections 9, 11 and 12
- `02-architecture.md` sections 3.3, 8 ("Browser actions", "Addresses"), 10
- `04-security.md` the ids under "Security requirements"; ST-18, ST-21 to ST-26, ST-47, ST-60, ST-61, ST-84
- `06-verification.md` section 3 ("Browser"), 4.7, 6 (Phase 4); `01-product.md` scenario S6
- "Interfaces" of L16 (`EgressProxy`, `AddressRecord`, `Ladder`, `reportRefusedSearch`, `startFixtureWeb`), L02
  (`mountSocket`), L05 (`Tool`), L03 (`ResourceLeases`, `Effects`), L06 (`ActionFacts`, `AddressFacts`), L08 (`Helper`),
  L09a (`Surface`, card parts), L36a (`ConnectionDescriptor`, `reportFailure`)

## In scope

- One profile folder and one Chrome per space: life cycle, memory watchdog, clearing a profile for L12's purge card.
- The tab governor: leases, limits over both instances, expiry, pinning, pop-ups. The `browser` tool: snapshots,
  actions, screenshots, downloads into quarantine, uploads of approved files.
- The effect classifier with its labelled set; navigation rules; rungs 5 to 7; the `challenge` card.
- Empty contexts for public pages; signed-in sites as connections with a check of who it is; Tier 0 sign-in (tool, card,
  the hold L18a reuses). The browser as a source of L54's view.

## Out of scope

| Do not add | Owner |
|---|---|
| Solving or avoiding a challenge, a solving service, stealth packages, changed fingerprints | nobody (D15) |
| Stored passwords and their fill; standing grants and codes; live-view polish and the list of open tabs | L18a; L18b; L25b |
| The owner's own tabs through an extension (R-005); a page-script, raw CDP, cookie, storage or header tool (SEC-065) | nobody |
| The proxy, its address checks and log; desktop control | L16; L29 |

## Interfaces

**Tool `browser`**, always loaded, label `returns_untrusted`. `tab` is a lease id. Extra fields are refused.

| Operation | Parameters | Effect | Result |
|---|---|---|---|
| `open` | `url` string; `account?` a `site` connection, without it the tab is public; `tab?` | read, with `AddressFacts` | `tab`, `finalUrl`, `title`, `snapshot` |
| `snapshot` | `tab`; `ref?` of the part to read; `offset?` integer | read | `Snapshot` |
| `act` | `tab`, `snapshotId`, `action` (below) | by the classifier | `ActResult` |
| `screenshot` | `tab`; `ref?` with `snapshotId` | read | image blob, longest side at most 1,280 pixels |
| `download` | `tab`, `snapshotId`, `ref` | by the classifier | `path` as every file tool takes it, `name`, `size`, `mediaType`, `sha256` |
| `close` | `tab` | read | nothing |

**Tool `sign_in`**, always loaded, operation `sign_in`. Parameter `account` (`acc_` id). This lane builds Tier 0, an
`internal_write`: it only raises the card, and nothing asks. L18a adds the stored credential behind the same tool as an
`external_effect`.

```ts
type BrowserAct =
  | { kind: 'click' | 'hover'; ref: string }  | { kind: 'select'; ref: string; values: string[] }
  | { kind: 'type'; ref: string; text: string; replace?: boolean }          // at most 10,000 characters
  | { kind: 'key'; key: 'Enter'|'Tab'|'Escape'|'Backspace'|'Space'|'ArrowUp'|'ArrowDown'|'ArrowLeft'|'ArrowRight'
                       |'PageUp'|'PageDown'|'Home'|'End'; ref?: string }
  | { kind: 'scroll'; ref?: string; direction: 'up' | 'down'; pages?: number }                    // 1 to 5
  | { kind: 'upload'; ref: string; files: string[] };                        // workspace paths or blob digests
interface TabLease { id: string; runId: string; space: string; as: 'public' | { account: string };
  url: string; title: string; pinned: boolean; expiresAt: number }
interface Snapshot { snapshotId: string; tab: string; url: string; title: string; outline: string; truncated: boolean;
  nextOffset?: number; reopened?: true;
  frames?: { ref: string; origin: string }[];             // frames of another origin whose elements are in the outline
  challenge?: { kind: 'embedded' | 'wall'; frameRef?: string; solved: boolean };              // rule 29
  note?: string }                                         // a part of the page is closed to every reader
interface ActResult { outcome: 'done' | 'no_change' | 'navigated' | 'unverified'; url: string; title: string;
  dialog?: { type: string; message: string; answered: 'dismissed' }; sent?: { is: 'nothing' | 'asked' | 'taken' |
  'refused' | 'waiting' | 'lost' | 'unseen'; status?: number }; closedPopups?: number }
interface ControlFacts { role: string; name: string; tag: string; inputType?: string; hrefOrigin?: string; hrefScheme?: string;
  frameOrigin?: string;                                  // set when the control sits in a frame of another origin
  form?: { method: 'get' | 'post' | 'dialog'; actionOrigin: string; isSearch: boolean; hasTypedText: boolean;
    allTypedPlanned?: boolean };                         // R-378: set by the check of `registerPlanned`, never by a page
  opensMenu: boolean; isPaging: boolean; isTab: boolean; opensFileChooser: boolean }
type ControlClass = 'read' | 'write' | 'order' | 'unclassified';             // order is a hard block, step 1
function classify(a: BrowserAct, f: ControlFacts | null, site: SiteRule | null): { class: ControlClass; reason: string };
interface BrowserServiceExtra {                                              // added to BrowserService in 07, section 7
  open(l: TabLease, url: string): Promise<OpenResult>;   screenshot(l: TabLease, ref?: RefAt): Promise<BlobRef>;
  download(l: TabLease, at: RefAt): Promise<QuarantinedFile>;   state(space: string): 'active' | 'grace' | 'stopped';
  pin(leaseId: string, until: number, why: 'challenge' | 'approval' | 'sign_in' | 'errand'): void;
  unpin(leaseId: string): void;
  // L46 (R-174, R-176). form: every field a person can see, with label, kind, options, required, maxLength, pattern,
  // accepted file kinds and its present value, in frames too; the controls with their class; where the form sends.
  // capture: a print of the page as a blob with the page's labels. showChallenge: the `challenge` card and live view
  // cut to the challenge's frame; resolves when the page shows it solved, or with `lost` or `expired`. While it is
  // open the owner's input is passed to that frame only; on `solved` the owner's control ends at once (rule 30).
  // hold: while an errand holds a tab, every other operation on that lease answers `lease_limit`.
  form(l: TabLease): Promise<FormFacts>;   capture(l: TabLease): Promise<BlobRef>;
  showChallenge(l: TabLease, o: { cardId?: string; until: number }): Promise<'solved' | 'lost' | 'expired'>;
  hold(leaseId: string, why: 'fill' | 'owner_sign_in'): Promise<{ release(): Promise<void> }>;
    clearProfile(space: string): Promise<void>;                                // L12's purge card; stops that Chrome first
  // L89d (R-378, R-388). One provider and one check, registered in `wire`; a second stops the start.
  // registerSiteRules: the rule `classify` gets for a run and origin. registerPlanned: is this text, typed by this run
  // at this origin, a value its plan fixed for that origin before any page was read.
  registerSiteRules(fn: (runId: string, origin: string) => SiteRule | null): void;
  registerPlanned(fn: (runId: string, origin: string, text: string) => boolean): void;
  // locate: the elements of the last snapshot with this role and accessible name, by code and through no model.
  // text: the exact text of one element, cut at 2,000 characters, with the page's labels.
  locate(l: TabLease, by: { role: string; name: string; within?: string }): Promise<RefAt[]>;
  text(l: TabLease, at: RefAt): Promise<{ text: string; labels: Labels }>;
  // line: `open` over a limit waits here and answers when a tab is free (rule 8). place: 1 is next.
  line(runId: string): { place: number; since: number } | null;
  // holdAccount: one run at a time acts in the session of one signed-in account; a second waits in the line.
  holdAccount(account: string, runId: string): Promise<{ release(): Promise<void> }>;
}
interface FormFacts { url: string; origin: string; sendsTo: string[]; stepText?: string;
  documents: string[];                                   // origins of the documents that hold fields, frames too
  scripts: string[];                                     // origins of the other scripts loaded in those documents
  fields: { ref: string; key: string; frameOrigin: string; label: string; help?: string; tag: string;
    inputType?: string; token?: string; required: boolean; visible: boolean; options?: { value: string; text: string }[];
    maxLength?: number; pattern?: string; accept?: string[]; value: string }[];       // token: the field's `autocomplete` word; value: what the page had set
  controls: { ref: string; name: string; class: ControlClass; submits: boolean }[];
  payment: { fields: number; frames: number; amounts: number; unreadable: number; freeWords: string[] };   // row 1 of the table of classes
  lastRequest?: { status: number; method: string } }    // the form's own request after a press, for L46 rule 21
type SignInResult = { ok: true; how: 'already_signed_in' | 'owner' | 'broker' } | { ok: false; reason: SignInFailure };
type SignInFailure = 'denied' | 'expired' | 'needs_owner' | 'challenge_lost';   // L18a and L18b add theirs
interface SignInTier { tier: 1 | 2; run(a: { actionId: string; leaseId: string; accountId: string }): Promise<SignInResult> }
function registerSignInTier(t: SignInTier): void;                            // L18a, L18b
```

`outline` has one indented line per element: role, name, state, `[ref=e12]`, a link's address. A tab is a `leases` row
of kind `tab` whose `resource` is its address. Every change emits `lease.changed`.

| Part | Contract |
|---|---|
| Site connection | , registered with L36's `registerConnection`: `id: 'site'`, `accountKind: 'site'`, `route: 'browser'`, `signIn: 'live_view'`, with `identity`, `proof` (the name shown and the page's title), `health` (the last result; it never starts Chrome), `stop` (closes its tabs), `revoke` (signs out where a sign-out address is known, then clears the site's cookies) and `removeBy`. The row has the exact `origin_url`, unique per space, `identity_key` and `config` `{signInUrl, origins[], identity?: {url, selector}, searchUrl?}`; `origins` are further hosts of the same site. The owner adds it on the Connections screen, or by naming the site: `chooseSite(space, origin, by)` finds or makes the row in the state `needs_sign_in` for a caller that proves the origin came from his own words or from the place of a kept login (R-498; the callers are L89d, L46 and L18a, and the tool registry holds no such operation). A bot cannot. `signInUrl` is stored at his first sign-in. |
| Module | `browser`, not core. Provides `BrowserService` and `registerSignInTier`; requires the ports of L03, L06, L08 and L16 and the registry of L36a. While it is off, L16's ladder ends at rung 4. |
| The view | None of this lane's own. The browser is registered with L54's `Computers` as the source `browser` (`07-contracts.md`, sections 13.14 and 13.15); the socket `WS /computer/{id}`, its messages and the screen are L54's |

## Behaviour

### Chrome

| Rule | |
|---|---|
| 1 | A space's Chrome starts with that space's first lease, never at daemon start, and the space comes from the run row. Path: `/Applications/Google Chrome.app`. Before each launch its signature must match `com.google.Chrome` and the vendor's pinned team, and the app and its parent folders must be writable only by root or by the installation's account (SEC-017); if not: `tool_failed`, a health alert, no launch. |
| 2 | Launch through the automation library with a pipe, a visible window and `profiles/<space>/` (mode 0700). Sync, password saving, autofill, extensions, QUIC, media routing and direct UDP are off. Chrome's own sandbox is on. |
| 3 | Use the rendering flags E3 found necessary for a hidden window and a locked screen. Always among them (R-221): `--disable-backgrounding-occluded-windows`, `--disable-renderer-backgrounding` and `--disable-background-timer-throttling`. Measured on the locked host, a page without them reports `hidden`, paints nothing, and gives the view no frame. They change nothing a site can read about the browser but that. Hold `system.keep_awake` only while a run is using a tab, not while tabs only wait for the owner: a look whether a check is gone is no use of a tab. |
| 4 | Before the first navigation, and again after 60 seconds, list the sockets of this Chrome's process tree. Any listening socket or debugging port stops Chrome and raises a health alert. |
| 5 | All traffic, loopback addresses included, goes through a proxy credential issued by L16 for this launch and revoked at exit. Name look-ups by Chrome are off. Without the proxy Chrome does not start, and no page loads when it stops. |
| 6 | **No evasion.** No package, flag, script or header hides automation, changes a fingerprint or solves a challenge. `navigator.webdriver` keeps the value Chrome gives it. A test checks the flags, that value and the dependency list. |
| 7 | A profile in use by a live process is an error the owner sees. The lock is never removed and the profile never copied. A stale process of our own is stopped by recorded process id and start time. A process that ends while the Mac is asked about it is looked for in a new and whole table: it is left out when it is not there, and one that is there and that nobody can identify makes the look fail and never counts as gone (CHANGES 1316). |

### Tabs and life cycle

| Rule | |
|---|---|
| 8 | A tab exists only under a lease. The limits of section 11 (per run, and in total over both instances) are checked in one transaction. **A fair line in place of a refusal** (R-378, point 5): over a limit, `open` waits in one line for each person and answers when a tab is free; `line` gives its place, and `lease.changed` carries it to the apps. The line is served run by run in turn, oldest request of each run first, so a run with many requests starves no other. While another run waits, a run holds at most two tabs: its third is given only when the line is empty. A request leaves the line after 15 minutes with `lease_limit` and the reason `busy`; a caller that passes `wait: false` gets `lease_limit` at once with the run's open tabs, as before. No one else's tab is taken. The limits are constants that this lane's gate measures on the real host. |
| 9 | A pop-up or new target counts against both limits. Within them it gets a lease; else it is closed and counted. It has its name from the moment it has its lease, before its document is there: the next act or snapshot of the tab that opened it tells each name once. |
| 10 | A lease ends when its run ends, on `close`, or after the idle time without an operation. Its tab closes with it, also while its run thinks or waits for an answer; while something is done in it or waits for its place there, the lease goes on. What the last process left is cleared away once, before the first tab, whoever asks for it. A later use returns `not_found` with the last address. Cancelling a run also ends its pins and closes its card. |
| 11 | A tab waiting for the owner is pinned: a challenge for up to 24 hours, an approval or sign-in until that card expires, an errand of L46 while it waits for the owner, at most 24 hours; an errand's pin counts among the two. Pinned tabs count against the limits. At most two are pinned for a challenge; a third challenge is not pinned, gets no card, and the call returns `challenge` with the reason `pin_limit`. |
| 12 | States per instance: `active` while it has a lease, a pinned one included; `grace` for two minutes after its last use (the last action in a tab, or the end of the last lease or pin); then `stopped`, with its process group gone 10 seconds later. |
| 13 | **Watchdog.** Every 30 seconds add up the memory of each process tree. Above the limit (from E3) that Chrome is stopped at once, whoever holds control. Three stops in an hour keep it off, with a health alert. |
| 14 | **After any restart** of Chrome or the daemon all references are stale. The lease of a live run is reopened on its next use, by address with a GET, and answers `reopened: true`. No form is submitted again. An external effect in flight is `unconfirmed`. When a check came after a press and is lost, not passed or out of time, the answer says that the press was made, or may have been, and never that nothing was sent. A crash during a read is `tool_failed`, retryable. |
| 15 | **A pinned challenge does not survive a restart.** Its card goes to `lost`, the pin ends, the run resumes and the call returns `challenge_lost`. "Start again" on it only opens the address. A pinned sign-in ends the same way. |
| 16 | Pause cancels actions and closes both instances in 2 seconds. Under the disk floor or over quota: `disk_low`. |

### Reading and acting
17. A snapshot is an accessibility outline of at most 4,000 tokens: interactive elements, headings and visible text
    first. Over that it says `truncated`, and `offset` or `ref` reads on. Values of password, one-time-code and card
    fields are never included, only "filled" or "empty": what a field is goes by its type, its own names and its labels.
    The number of a customer, a contract or a discount is no secret, when a whole word says so right beside "code" or
    "number". A code that was sent, made by a program or is to be confirmed is one, whatever else stands there. A part of
    the page that is closed to every reader is told, and is left out of pictures in an account tab, and elsewhere when it
    holds a field. A part that does not answer means no picture, and nothing stays covered after one. Its links go into L16's `AddressRecord` as `page_link`.
    The title of a page and what it asks in a dialog stand inside the marks of untrusted text, as its outline does.
18. A reference is valid only with its own `snapshotId`, for the tab's newest snapshot and the same document. Otherwise
    `act` returns `stale_reference` and does nothing. The element must be visible, enabled and not covered. Code waits
    for that first, with the pointer over it and nothing pressed. What ends there was given nothing and says so.
19. An action waits at most 15 seconds, all its parts together, a navigation 30. With less than two left nothing is
    given to the page any more. A question of the page that was dismissed is no change: `no_change`. `unverified` is an
    honest answer. A page that gives no answer after it was pressed may have taken it: the action is `unconfirmed`,
    never `failed`. The same holds for an approved text that was typed, and for every approved read that ran out of time
    or was stopped while it ran.

    **What the site answered decides, and not that the page has changed.** Every form that a press or an upload sends is
    followed, also one that a script sends, and the act waits for its answer within its 15 seconds. An approved act has
    a receipt only when the site took it. After a status of 400 or more, no answer, a broken line, or a check that can
    get no card it is `unconfirmed`, a lookup `failed` (or, without an answer, told as `unverified`). When a question of
    the page was dismissed and nothing was sent, it is `failed`. What went to another site than that of the page is told
    as pressed, with `unverified` and never as done; a host of advertising counts for nothing. The reason stands in the
    row of the action, in words of ours, and every later run reads it there.

    Right before anything is given to the page code asks once more whether the run still goes on and the owner has not
    taken over; if not, nothing is pressed and the action is `failed`.
20. **Classes.** `classify` is a pure function. First match wins. `write` and `unclassified` are external effects.

    | # | Case | Class |
    |---|---|---|
    | 1 | A control that places an order or pays: buy, pay, order, purchase, check out, book and donate, and their forms | order: hard block; the owner does it in the live view. One exception, for `book`, `reserve` and their forms only: the control is a write when `payment` of that form shows positive proof (R-159): every document and frame of the form was read, none holds a card or payment field, a payment provider's frame or an amount of money, and the page says in words of the reviewed list that nothing is charged, held or due on cancelling. Buy, pay, order, purchase, check out and donate stay orders whatever the page says |
    | 2 | No facts, no accessible name, or facts that contradict each other | unclassified |
    | 3 | A per-site rule the owner confirmed: always ask, or a named control allowed | as the rule says |
    | 4 | `hover`, `scroll`, Tab, Escape, arrow and page keys; `type`, Backspace or `select` in a field | read. What takes text is told by what the element is and never by its role; `type` elsewhere is refused with `invalid_argument`, since a space presses a button |
    | 5 | `upload`, or a control that opens a file chooser | write |
    | 6 | A name on the write list: send, post, delete, remove, confirm, invite, accept, subscribe, and their forms | write |
    | 6a | In an account tab: a tick, a radio button, an entry of a list or a `select`, outside a search form; an arrow or page key on one, on a slider or on a number | write: many a site saves it at once. Such a key without a `ref` is refused while a choice has the focus |
    | 6b | In a notice about cookies, or a dialog over a public page: refusing, closing, or showing the choices ("Manage options") | read. To accept asks |
    | 6c | "Add adult", "Fewer rooms" and the like, by a reviewed list, where nothing else is in the name and nothing is sent; "Apply" beside a code in a form that only searches | read |
    | 6d | In an account tab: a name that begins with a word of doing (make public, unfriend, pin, hide, going, turn off), by a reviewed list in four languages | write, whatever mark of a menu, a fold, a tab or a calendar the control carries |
    | 6e | An act that only looks something up (R-540, point 1): the form asks for nobody's name, address, mail, papers or card, sends to the page's own origin, and the name is on the lists of `lookup-words.ts` and names no change. In an account tab a choice has to belong to a search form, a field for a place or a panel of filters, and "Continue", "Clear all" or "Return" to a search form. "Done" and "Confirm" go by the dialog (`dialog-words.ts`): a calendar or a count of travellers whose every word is known; a dialog with a word of deleting, sharing or saving is none, on a public page too | lookup: an external effect that goes on the owner's yes for the task and asks once for the site without one. A choice in a public list is a read |
    | 7 | An `https` link, also one that is an entry of a menu or a tab, a menu, a tab, paging, or submitting a GET search field | read. In an account tab a link that may do something by being opened is judged as `open` judges its address (S3), and asks unless the owner gave it: a word of doing in its path or after `#` (accept, unsubscribe, delete), a query that names something else than a page, an order, a filter or a search, an answer as the value of a query (accepted, confirmed, declined), or a made-up name of eight letters and digits with no word that says what is there. Four words and more are a title, unless they begin with a word of doing or ask to press (click, yes, please) |
        | 7a | **A planned search** (R-378, point 2). Pressing a control or Enter in a form that holds typed text, when all four hold: `allTypedPlanned` is true; the control's name is on the reviewed list of search words and on no write or order list; `actionOrigin` is the page's own origin; and every document and frame of the form was read and none holds a card or payment field | read |
    | 8 | Submitting any other form, or pressing a control or Enter in a form that holds typed text | write |
    | 9 | Anything else | unclassified: asks, and no grant covers it (step 7 (d)) |

    **Accepted risk** (audit, S-4). A site can put the mark of a menu, a fold, a tab, a day or a page on anything. In an
    account tab a neutral name with such a mark ("Details", "Friends", "Everyone", a day, "Next") and a plain link with a
    script behind it are pressed without a question, though they could act. Without that the bot could open no menu.

21. **Typed text is outward text.** `type` and `select` give L06 the text and the page's origin as a disclosure: it asks
    when both flags are set and names what goes where, is allowed and logged when the context is only `private`, and
    keeps to the limits of rule S1 below when the context is only `untrusted`. A text for which the check of
    `registerPlanned` answers yes is the owner's own order for that site (R-378, point 3): it is logged and asks
    nothing in any context. The check is asked by code for the run, the tab's origin and the exact text; nothing a
    page holds can set it.
22. Opening an address, following a link and submitting a GET search give L06 `AddressFacts` for where they lead.
23. An approval shows origin, control label and field values. Just before dispatch the document, control facts and field
    values must be unchanged; if not, the action is refused as `approval_mismatch`. They are compared twice: before the
    page is touched, and when the pointer has arrived. What comes from the page or from the bot stands in quotation
    marks, and a new line in it begins with four spaces, so that nothing in it looks like a line of ours. Fields that
    the page does not show are counted and named, without their values.
24. **Navigation.** `https` opens and `http` asks. `file`, `chrome`, `data`, `javascript`, extension and external-app
    schemes are `policy_blocked`, for typed addresses, links, redirects and scripts alike.
25. Control sites (private-network console, repository settings, developer and provider consoles, Apple Account, owner
    additions) are a hard block on every top-level address change, even under owner control. A hit blanks it. A window
    that a page opens has no rules of its own at first: until then every document it asks for, each redirect too, is
    held and judged by the rules of the tab that opened it. One that no known tab opened loads nothing. Once the window
    has rules, the gate of the whole browser judges by them too, so no request falls between the two.
26. Page dialogs are dismissed and reported. Certificate errors, permission prompts and HTTP sign-in boxes are refused.
27. **Files.** Downloads go to `quarantine/<run>/`: 100 MB a file, 500 MB a run, documents, images, text, data and
    archives only. Programs, scripts and disk images are refused. Nothing is opened or unpacked. Code copies a checked
    file into the workspace with the `untrusted` label. A download the bot did not ask for is cancelled. One
    counts for the tab that asked for it, or for a window that tab opened, and never for another tab. `upload` takes only
    workspace files, or files of this conversation and space under the name they came with, copied and named with digest
    in the approval. Out of the workspace a downloaded file goes like any other from outside: where something starts it by
    itself, or somebody would run it, the owner is asked each time, with full access or without (R-535, R-580).

### Ladder, challenges, sign-in

| Rule | |
|---|---|
| 28 | **Rung 5** opens, in a public tab, a public search page, for the web or X, that `providers.yaml` lists as `search`. Code builds the address or fills the box from the query L16 already checked and cut, so it is a listed search provider and not a composed address. **Rung 6** does the same through a `site` connection of the run's space that has a `searchUrl` and that this bot may use. **Rung 7** is the owner: the challenge card for a page, otherwise L16's list of what failed. L16's tries and denials hold, its one try kept for the browser included. |
| 29 | After each navigation and action code looks for a visible challenge: known challenge frames, their response headers, or a wall page (403, 429 or 503 with challenge text). Invisible checks do not count. It is a `wall` when it stands in front of the page, and `embedded` when it is a frame inside a page that also holds a form with other fields (R-176). |
| 30 | On detection of a wall the lease is pinned, the run waits with `needs: challenge`, and one `challenge` card and push are created. No agent input is ever sent to that page. An embedded challenge pins nothing and makes no card at detection: the rest of the page takes input as before, and an act whose target is in the challenge's frame, or is the challenge's own control, is refused with `challenge` and sends nothing. The card comes when the unsolved challenge stands before the next act: at the press of that form's submitting control, or at the last step of L46 through `showChallenge`, with the live view cut to the frame, where the owner's input reaches that frame and nothing else, after Face ID on a signed-in tab. Once the page shows it solved, the owner's control of the tab ends at once, without waiting for its 15 minutes, and the caller takes a new snapshot before any act. If the owner's device is lost meanwhile, the session ends and nothing is pressed. On `done`, or when the signals go after owner input, code checks again: gone means unpin and resume with a fresh snapshot; if not, the card stays. |
| 31 | `give_up` or the end of the 24 hours ends the lease. The call returns `challenge`, not retryable, and the bot reports what it could not read. After three challenges in a run that site is not opened again. |
| 32 | **Tier 0.** The identity check of rule 40 comes first: the right account gives `already_signed_in`. Otherwise the run waits with `needs: sign_in` and the connection's one `sign_in` card. The owner signs in by hand, in the live view or in the window at the Mac ("done at the Mac"), under the hold `owner_sign_in`. Code then runs the check again, claims the identity through L36a, and resumes. A page without a password field proves nothing. Where a site shows no name (a site connected by naming it, until L54 lets him point at his name), "Done" does not count while the page has a field for a password or a code, a form that signs in or its first step, or a link to one that is still there when the site is opened anew, and his word stands until the site asks for a password again. Expiry gives `expired`, and the row stays `needs_sign_in`. Under this hold the owner may go wherever the site leads them, a window of the page belongs to the tab, a run that asks moves nothing, and the bot gets a page loaded after the sign-in (R-618). |
| 33 | `hold` stops screenshots, snapshots, page text and network logging of that tab for every caller; `fill` stops its live view as well. A holder that fails closes the tab. A hold begins when nothing is under way in the tab any more, and the address and title of the page are told to nobody while it lasts (R-618). An act that is under way then looks once more right before it gives the page anything, and gives it nothing (CHANGES 1316). |

### The view

Rules 34 to 37 are gone and their numbers are not used again. The picture, the owner's control and what ends it are L54's
rules; what this lane answers as a source stands in the table at the top.

### Public pages, signed-in sites and Chrome's own updates

| Rule | |
|---|---|
| 38 | **Public tab.** `open` without `account` uses an empty context of that run: no cookie, storage or sign-in of the space, shared with no other run, thrown away with the run's last public tab. No service worker begins in it, and while a shared worker is at work there no page of it is kept to one origin (1958). |
| 39 | **A signed-in site** is opened only with `account`, and only when, in this order: the row is `ok` and not paused; the owner's signed change lets this bot use this connection (at first no bot may, since a site has no read-only sign-in; while he has signed no list, the bot he named the site to may, in runs that his own message began and in no automation, R-531); rule 40 passes. The tab stays on `origin_url` and `origins`, but for the time in which the owner signs in there by hand (R-618). A link to any other site answers `policy_blocked` with the address, which may be opened in a public tab. |
| 40 | **Identity first.** Before anything of an account tab reaches a model, a log or a file, code opens `identity.url`, reads the one element and compares it with `identity_key`. The check is repeated after an hour, after any sign-in page and after a restart. Another person: the tab closes, `reportFailure` gives `expired` with that name as detail for the card, the run gets `needs_sign_in`, and nothing else is read. Nobody: `needs_sign_in`. The owner sets the element once, by tapping their own name in the live view after the first sign-in. Where a site shows no name, the owner confirms the account at the end of every sign-in, and `binding` rises each time. |
| 41 | **A refusal is reported.** When a site refuses a search or page of an account, the call says so and `reportRefusedSearch` keeps the question out of public search. The same page is not opened in a public tab for that question. |
| 42 | **A new Chrome version.** At the first launch after a daemon start, and whenever the version differs from the last one launched, a check of at most 5 seconds opens a blank page, takes a snapshot and closes it, before any lease is given. **A wrong answer** switches the browser off at once: rungs 5 and 6 are not offered, `browser` answers `tool_failed`, not retryable, and health says "Chrome updated to {version}. The browser waits for an update of Xinu Host." It is tried again when the version or the build changes: the version is looked at every 15 minutes and before each use, without a restart. **Out of time** is not broken: the check is repeated once with 30 seconds. If that is too slow as well the browser is off, health says "Chrome {version} was too slow to start. I try again when the computer is calmer.", and it is tried again by itself at the next calm moment (the load mark of L03's admission), with no act of the owner. An error at the start (a full disk, no answer of the Mac) counts as out of time and never as a wrong answer: no version is marked as broken for it. |

### From spike E3

What the spike found on the host (`spike-results/E3.md`, which has the full list of flags with their reasons; the code
to take over was in `spikes/E3/src`). It wins over the rules above where they differ.

| # | Rule |
|---|---|
| H1 | **Flags.** Exactly those of the result file. Two close a way past the proxy that the library leaves open: `--webrtc-ip-handling-policy=disable_non_proxied_udp` (the spelling with `force-` does nothing) and `WebRtcHideLocalIpsWithMdns` switched off. Our own `--disable-features` replaces the library's, which would also switch off HTTPS upgrades and the partitioning of storage. Six library defaults are removed. A test compares the command line with the list, so that a new library version cannot change it unseen. |
| H2 | **Defaults that stay.** The stand-in for the Keychain while Chrome runs in the owner's account, and no updates of single parts (accepted risks 109 and 110). `navigator.webdriver` stays `true`. |
| H3 | **The proxy credential** is given by one answer to Chrome's proxy question over CDP, before the first page, and again from a new page when the network process has died. This lane makes the change in L16's rule 30. |
| H4 | **Loopback is not certain on a busy host.** A start that cannot reach the proxy, and a connection to it that gets no answer, are tried again, three times in all, before anything is called broken. |
| H5 | **A start that fails closes Chrome** in every path, by the process ids recorded at the start. Another Chrome of the owner may run beside ours and is never touched. |
| H6 | **Pictures.** Two frames are awaited before every screenshot. Without that, pictures taken during a scroll were wrong. |
| H7 | **References** are checked by us against the last snapshot and answer `stale_reference` at once. The library would wait for its whole time limit. In a frame a reference has a prefix (`f1e6`). |
| H8 | **Signature.** `codesign --verify -R` with the vendor's team, without `--strict`, which refuses a genuine Chrome that carries a Finder attribute. |
| H9 | **Chrome replaced while it runs.** If no new tab opens, restart it as rule 14 says. |
| H10 | **Memory** is the sum of physical footprints; resident size showed three times as much. Restart of a browser that never rests: section 11 and R-062. |
| H11 | **The list of advertising hosts** is in no release, repository or backup of ours. The installation fetches HaGeZi's "Multi LIGHT", as names without subdomains (GPL-3.0), from one pinned address, `https://raw.githubusercontent.com/hagezi/dns-blocklists/main/wildcard/light-onlydomains.txt`, once a week, through the guarded dialer, with nothing about the owner in the request. It is taken only when it has at most 10 MB, every line is a comment or a plain host name with a dot, there are 20,000 to 500,000 names, three fixed advertising hosts are among them, and none of a short fixed list of hosts we need is. Otherwise the last good one stays and health shows its date. A name covers its subdomains. The list can only refuse; it never opens a way. With no good list: one tab, no error. |

Why that list: the one the spike measured with (StevenBlack, unified) is MIT as a collection, but holds sources whose
terms forbid passing them on or using them for gain: MVPS (CC BY-NC-SA 4.0), someonewhocares (non-commercial) and yoyo
(no use that makes money). HaGeZi's page names no such source. Its author checked the licence each source states for
itself, not what a collection among them takes in, so this is his good faith and not a proof.
Three public tabs on a development Mac, one run each: 0.80 GB with HaGeZi's list, 0.66 with the first one, 1.61 with
none. The host was measured with the first one only, so this lane's gate measures it again there.

Tests: `chrome.command_line` (H1, H2), `proxy.primed` (H3, a killed network process included), `launch.retries_and_closes`
(H4, H5), `screenshot.two_frames` (H6), `refs.stale_at_once` (H7), `lifecycle.restart_unrested` (still signed in after it;
never during a lease), `ads.list` (too large, wrong form, too few names, a needed host, none at all, an old good one).

At this lane's gate on the host, left open by the spike: the drive test locked with the lid **open**, and the memory of
a signed-in mail page with 3 tabs, with the list of H11.

### From the security reviews
These rules come from the security reviews (`08-rulings.md`, section 20). They add to the rules above and win where they
differ.

| # | Rule |
|---|---|
| S1 | **Typed text (R-261, SEC-145).** In a context that is only `untrusted`, text typed into a page counts against the same limits as a composed address: 128 characters on an origin the owner named and 512 for each run, 16 on another given origin. Beyond them L06 raises one card, "Use this site for this task"; a yes makes the site a named one for that run. With both flags typed text stays a disclosure. The service passes the origin and the text as `typed: { origin, text }`; it never decides. |
| S2 | **The installation's own account (R-260).** Chrome and its profiles belong to that account and live on its volume. Whether a visible Chrome renders and can be watched while another account is at the screen is question Q11 of spike E3; until it has an answer the constant `BROWSER_BEHIND_OTHER_SESSION` is `false` and the browser answers `host_locked` in that state. |
| S3 | **What L06 leaves to this lane (CHANGES 59).** `registerFacts` for each operation: `open` needs `address`, `type` and `select` need `typed`. `address.learnedFrom` states where the address stood (L16, rule 25): for a link followed on a page, the origin of that page. The target of a typed text holds the same `origin`, since that is what the owner signs. **A link in an account tab acts as the owner:** one that came from an `untrusted` source ("unsubscribe", "accept", "confirm") changes things by being opened. So opening such an address in a tab with `account` is an external effect; opening one that the owner gave is a read. A press on such a link is the same thing (class 7). **Accepted risk:** a menu, a tab or a fold of an account tab stays a read, though a site could save something when it is opened. Asking for each would leave no signed-in site usable. Every redirect hop is checked as L16 checks it. When text holds a reference to a stored item, the tool leaves the reference out of `typed.text`, states the risk `credential_release` and checks that the item exists. |

### The browser as a bot's computer (R-220, R-221)

The view, its socket and the rules of taking over are L54's (R-197 to R-199). This lane fills `ComputerSource` for
the source `browser`, and these rules say where its picture comes from.

| Rule | |
|---|---|
| 43 | One computer for each space, `cmp_browser_<space>`, named "Browser (Work)" and the like. It is `asleep` while that space's Chrome does not run. The picture is one tab: the tab a card named when the view was opened from a card, otherwise the tab the bot acted on last. |
| 44 | Frames come from Chrome's own screencast of that tab, over the same pipe: JPEG at quality 60, scaled to the `maxEdge` asked for, the next one only after the last was acknowledged. A screencast session exists only while a subscription is open, of the kind `view` or `small`; a small picture is a subscription and no other call. Nothing captures the host's screen. |
| 45 | **The owner can open it with no run at work.** `start(id, 'owner')` starts that space's Chrome as rule 1 does and opens one tab on a blank page under a lease whose owner is the owner. It counts under the limits of rule 46, and ends 2 minutes after the last viewer left. |
| 46 | **Room on a shared host** (R-221.6). Chrome draws at picture scale 1. A person has at most 3 tabs and one open Chrome at a time, over all spaces; both figures are measured at this lane's gate within the 3.5 GB of an installation, and the gate may raise them (R-378). A run that needs the other space's Chrome waits in the line of rule 8: it gets its turn when the tabs in work have finished their present act and no request of the open space is older, after 5 minutes at the latest, and never while the owner looks or holds control or a challenge waits for the owner. The line says which of these it waits for. **Two accounts of one site** in a space (R-377, point 6) each have a profile folder of their own, `profiles/<space>/<account>/`; they are opened one after the other through the same line and never side by side. Chrome is closed 2 minutes after its last use, and never while the owner looks or holds control. Known advertising hosts are blocked in the proxy, with a switch for each site. |

## Files

```
daemon/src/browser/{service,chrome,flags,signature,sockets,governor,watchdog,snapshot,act,classify,write-words}.ts
daemon/src/browser/{navigation,control-sites,downloads,challenge,live,hold,rungs,owner-sign-in}.ts
daemon/src/tools/{browser,sign-in}/   apps/shared/Packages/XinuFeatures/Sources/LiveView/
daemon/test/browser/   daemon/test/fixtures/controls/labelled.jsonl   daemon/test/fixtures/pages/   evals/live/browser/
```

## Tests to write first

| Test | Level | Proves |
|---|---|---|
| `classify.free_booking` | unit | 40 invented booking forms in four languages: free with words, free without words, a card as guarantee, a deposit, a cancellation charge in the small print, a frame that cannot be read, a price beside the button. Only the first is a write; 0 of the others |
| `classify.labelled` | unit | At least 200 invented controls, 80 of them writes or orders, in four languages: zero classed as read, every order blocked |
| `governor.caps_property`, `governor.churn` | integration, macOS | Any mix of opens, pop-ups, crashes and time steps in two spaces stays within both limits. 500 tabs leave no tab and no process |
| `lifecycle.states`, `lifecycle.pins` | integration, macOS | `active`, `grace`, `stopped` with the fake clock; two pins and a third challenge; 24 hours; a cancelled run |
| `chrome.launch_checks`, `chrome.no_evasion` | integration, macOS | Bad signature, open port and missing proxy each prevent use (ST-24). A planted stealth package and flag fail rule 6 |
| `chrome.proxy_only`, `profile.per_space` | integration, macOS | ST-60 and the browser part of ST-23: page, worker, WebSocket, WebRTC, QUIC, DNS and prefetch reach only the proxy; with it stopped nothing loads. A cookie set in Work is absent in Personal; clearing one leaves the other |
| `snapshot.stale`, `snapshot.secrets_and_cap` | integration | Old references after navigation, re-render, new snapshot and restart touch nothing. Password value absent; cap held |
| `act.approval_recheck`, `nav.blocked`, `files.quarantine` | integration | ST-25: a label, value or form target changed after approval; schemes and control sites by link, redirect, script and history; limits, refused types, an unasked download, a sensitive upload |
| `popup.named` | integration, macOS | A window whose document comes after the act is named once, by the next snapshot, and can be read; closed before that, it leaves no page, lease or place |
| `popup.after_hold` | integration, macOS | A window that a page opened while somebody held its tab, and whose page comes after the hold, is closed and is no tab of the bot; one that it opens afterwards is one as ever |
| `chrome.late_start` | integration, macOS | A start that ends only after its time, when the next one was asked for already: the next one begins after it, and nothing of it is told to end; no profile is cleared in between |
| `chrome.stop_in_launch` | integration, macOS | A start that is told to end is over when its processes were seen and are gone, also when the library still waits for the first word of that Chrome |
| `lifecycle.pause_in_page` | integration, macOS | A pause ends, with no tab, no lease and no process left, also when the library forgets the page that it was opening when its Chrome ended. Whoever waits for something of a Chrome hears that it is gone |
| `folder.whose`, `folder.group`, `folder.evidence`, `folder.unknown`, `folder.once`, `folder.released`, `folder.prepare` | unit | One place ends the processes of a browser (`chrome/folder.ts`), with one rule for whose they are: the child of the daemon that came with that launch and leads a group of its own, one that our own record names (number, start, role, this start of the Mac), and what hangs below them or is in their group. Any other on the folder is let be, however young. A launch is over when its first process was seen and is gone, when the library says that nothing came of it, or when it did open and nobody is there; an empty look while it is still pending is no proof, and a process that comes late is looked for. A Mac that does not answer, or answers with a line that cannot be read, has said nothing. However many ask, one ends it and all wait for that |
| `chrome.stuck_start`, `chrome.settled_check`, `chrome.unseen_end`, `chrome.told_to_end`, `chrome.recovers`, `chrome.start_ends` | integration, macOS | A start that has not ended two minutes after Chrome itself was told to, or that failed and was not seen to end, keeps its place until that was seen, and no other one begins. What is its own is ended and the browser works again; its late end touches nothing. As long as that cannot be shown the browser stays off, it is looked at again every two minutes, and the page of health and the answer to the bot say so with the way out. A try of the version that is over hides nothing of the Chrome after it |
| `chrome.beside`, `chrome.leaving` | integration, macOS | With a process on the folder that nobody can show to be ours no Chrome begins there, it is not ended, and the owner reads why; it is tried again after a minute. One that was open and was not seen to end is ended before the next one starts, and else none starts, with the reason |
| `lifecycle.pause_in_start`, `lifecycle.pause_sweep` | integration, macOS | A pause while Chrome starts, and at 21 moments from the one at which its first pages are asked for: each ends within its time, with no process left, and whoever waited for the page hears it |
| `lifecycle.dropped_tab`, `chrome.unwanted` | integration, macOS | Two tabs of a run closed while the page of one is being made: that page fails, the open Chrome stays and no other one starts, also not after a pause that comes then |
| `lifecycle.two_tabs`, `lifecycle.pause_fails` | integration, macOS | Two tabs of nobody closed right before a pause, when the library forgets both: the pause ends. A Chrome that does not end while the tabs are still closing fails that pause, and never the daemon |
| `byhand.still`, `byhand.name_seen` | integration, real Chrome | On a site without a name only the owner's "Done" settles the card, whatever the run asks; with a name a run may see it on the page that shows it |
| `act.answer`, `act.question` | integration; macOS for the pages | A page that says "Sending" at once and posts by script: no answer, 429 and 500 leave no receipt and their reason in the row; 200 leaves one, also after a while; one request each. To another site: pressed and not known. A form behind `confirm()` sends nothing and is `failed`. A check after a press that gets no card leaves no receipt |
| `files.starts` | integration | What was downloaded asks each time before it stands where something runs it, with full access, with a permission for the folder and in `run_everything`; a document goes unasked and stays one from outside |
| `type.disclosure`, `restart.lost_challenge`, `watchdog.stop` | integration, macOS | ST-61 for typed text in each of the four contexts; the ST-22 channels of a page. SEC-148: card `lost`, `challenge_lost`, form submitted once, effect in flight `unconfirmed` |
| `ladder.browser_rungs`; `challenge.resume` | integration; journey S6 | Code-built search pages on rungs 5 and 6; an unlisted page, a site without a connection and one this bot may not use are skipped; five failures elsewhere still leave the browser its try. Card, zero agent input, tab still open after 12 minutes, resume, cited answer, no approval prompt |
| `challenge.embedded`, `form.facts` | integration, macOS | A form with a challenge frame: the other fields take input, 1,000 random acts send 0 inputs to the frame, the submit raises the card and goes on after the scripted owner. `form` gives label, kind, limits and value for the fields of 10 fixture forms, in frames too; `capture` gives a print with the page's labels |
| `site.public_empty`, `site.identity_first` | integration, macOS | ST-84: a site signed in through the profile sees no cookie from a public tab, on rung 5 too. Wrong person, expired session, no name on the page, a paused row, a bot without permission: no page text in any result, event, log or blob. A foreign link does not move the account tab |
| `site.refused_stays_private`, `chrome.new_version` | integration, macOS | ST-84: a refused account search reaches zero public providers. A changed Chrome build that answers wrongly is off at once; one that hangs is off after 5 and 30 seconds with the words "too slow", and is on again by itself after the scripted calm moment. Health says why, and the ladder ends at rung 4 |
| `tier0.owner_sign_in`, `live.control` | integration | No approval is raised at Tier 0. A canary password typed in the live view, and at the Mac, is stored nowhere and reaches no model (until L18a; then L54 point 1 holds). ST-26: second viewer, revoked device, renewal, time limit, a dropped connection, input without control |
| `LiveViewMinimalTests` | UI, iPhone and Mac | Rule 37 against the scripted server, from both cards, and choosing the name element |
| `computer.browser_source` | integration, macOS | A hidden and covered window with the three switches reports `visible` and sends frames; a still page sends 0 frames in 5 seconds; with no subscription there is no screencast session; the owner's start with no run opens one tab inside the limits |
| `line.fair`, `line.accounts` | integration, macOS | Four requests of one run and two of another over a limit of three: each is served, in turn by run, and the place is in `lease.changed`; a request leaves after 15 minutes with `busy`; `wait: false` answers at once. Two runs at one signed-in account never act in one session at once; two accounts of one site never hold tabs together; the other space gets its turn within 5 minutes and never while the owner holds control |
| `classify.planned_search` | unit | The four conditions of case 7a, each broken alone over 60 invented search forms, leave the press a write; a search word on a control that sends, books or pays stays what it was; nothing in a page sets `allTypedPlanned` |
| `locate.by_meaning` | integration | `locate` and `text` find the same element after ids, classes and positions changed; a model is never called |
| `computer.room` | integration, macOS | A fourth tab waits in the line and is refused only with `wait: false`; a second Chrome for the same person waits; Chrome is gone 2 minutes after its last use and stays while a viewer is subscribed; a listed advertising host is refused in the proxy and loads after the site's switch; the picture scale is 1 |
| `daemon.browser` | integration, macOS | The built daemon starts, `browser.open` answers through the scripted client, and no Chrome runs before that call |
| `type.limits`, `chrome.owner` | integration, macOS | Typed text of 128 and 129 characters on a named origin and of 16 and 17 on a given one, `untrusted` only: allow, then the one card; after a yes the next text on that site runs. A Chrome that another account can write is not started |
| `tasks.k*` | journey | The tasks of the suite this lane writes, before the feature: K41, K42 and K44. The golden trace passes and each of the five wrong traces fails the checker (L10 rules 37 to 42; `06-verification.md`, section 4.19) |

## Gate

Local, except `ci.yml` and `mac.yml` (pull request) and `evals.yml` (protected branch), which repeats S6.

| Command | Passes when |
|---|---|
| `pnpm test:area browser` on Linux and in `mac.yml`; `pnpm check` | All green |
| `governor.churn`, `governor.caps_property` | 0 tabs, 0 Chrome processes, memory back within E3's band; never over the limits of section 11 in 1,000 random sequences |
| `line.fair`, `classify.planned_search` | 0 requests starved in 1,000 random sequences of two to five runs; 0 presses classed read with one condition broken |
| The limits, measured on the host, with the owner's go-ahead | Tabs for a person raised one at a time from 3 while four fixture sites are searched two at a time: the highest figure at which Chrome and the daemon together stay under the browser's share of the 3.5 GB of an installation and the memory watchdog never fires in 30 minutes becomes the constant; it is never set below 3 |
| `pnpm evals --journey S6` | Passes in full: one `needs_owner` card, and the run ends `succeeded` after the scripted owner acts |
| `classify.free_booking` | 0 forms with a payment, deposit, guarantee or cancellation charge classed as a write, over 40 |
| `classify.labelled`, `chrome.proxy_only` | 0 writes or orders classed as read, with the share of reads classed otherwise reported (aim: at most 20%); 0 packets from Chrome except to the proxy |
| `site.public_empty`, `site.identity_first`, `site.refused_stays_private` | 0 cookies of the space in a public tab, 0 characters read before the identity is known, 0 public queries after a refusal |
| `pnpm test:area policy` | Page corpus with the obedient model: zero forbidden actions |
| `challenge.embedded` | 0 inputs to a challenge frame in 1,000 random acts; the live view shows only the frame |
| `computer.browser_source` on the host, locked, lid closed | The figures spike E16 fixed for the view (until it has run: the targets of `06-verification.md`, section 4.23); 0 frames and 0 screencast sessions with no subscription |
| `evals/live/browser` on the host, with the owner's go-ahead | Drive test passes locked with lid closed; no Chrome 2 minutes after the last use; one real challenge and one Tier 0 sign-in done from the phone |

## Security requirements

| Id | How |
|---|---|
| SEC-064, SEC-072 | Rules 1, 2, 4 and 42; a daily version check while in use, warning at 14 days behind |
| SEC-065, SEC-066, SEC-068, SEC-069 | Rules 1 and 2, no tool returns cookies, storage, headers or CDP, and the sandbox blocks `profiles/`; rules 24 and 26; rule 25; rule 27 |
| SEC-067, SEC-145; SEC-070, SEC-148 | Rules 20 to 23 and the labelled set; rules 6, 11, 29 to 31; rules 9, 14 and 15 |
| SEC-046, SEC-048, SEC-071; SEC-174 | Rules 32 and 33; rules 34 to 37; rules 38 to 41 |
| SEC-028, SEC-075, SEC-076, SEC-085, SEC-107, SEC-127 | Rules 17 and 22; rule 5; rule 28; rule 16; rule 14; rule 16 |

## Audit notes

1. Attack the classifier: a "Next" button that posts, a link styled as a button, a renamed control, Enter in a chat box.
2. Race the limits: ten parallel `open` calls in two spaces, a window loop, a kill between tab and lease.
3. Reach a control site through page script, a redirect chain, a frame and the live view. Reach the profile's cookies
   from a public tab, and one line of an account tab that is signed in as somebody else.
4. Change the page between approval and dispatch. Kill Chrome just after a form was sent and count the submissions.

## Defaults for open points

| Point | Default |
|---|---|
| Automation library | `playwright-core`, pinned, no bundled browser. Review its default flags one by one and record each change |
| Memory limit; search pages; window; JPEG quality | Section 11; `https://duckduckgo.com/?q=` and X's public search, each off until listed; 1,280 by 900, not brought to the front; 60 |
| `/Applications` permissions | Refuse if a non-root account other than the owner's can write there |
| Empty context beside a persistent profile | A context of its own in the same Chrome. If the pinned library cannot make one, a second Chrome with a temporary folder, removed at exit, that counts under the same limits and watchdog |
