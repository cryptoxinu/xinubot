# L81. The vault's keys and its screens

| | |
|---|---|
| Phase | 2 |
| Size | L81a: L. L81b: M |
| Needs | L81a: L80a, L09b, L35a, L08. L81b: L81a, L34 |
| Unblocks | L81a: L82, L81b. L81b: nothing |
| Branch | `lane/L81a-vault-screens`, `lane/L81b-vault-restore` |

Where this brief disagrees with `08-rulings.md`, the ruling wins; report the difference as a change request.

## Goal

The owner sees what the vault holds, reads a value on their own device after Face ID, and sets "Always", "Ask me" or
"Never" for an item in one place that looks the same for every kind. The owner key exists from the first signature
after pairing, a backup carries the vault, a restore brings it back, and a lost device opens nothing.

## Slices

| Slice | Phase | Needs | Behaviour rules | Files | Tests | Gate |
|---|---|---|---|---|---|---|
| L81a, keys, list, item, showing, the choice, the masked form | 2 | L80a, L09b, L35a, L08 | 1 to 27 | all but those of L81b | first table | "Gate, L81a" |
| L81b, backup, restore, a lost device, a new key | 2 | L81a, L34 | 28 to 37 | `daemon/src/vault/restore.ts`, `HelperCore/Vault/{Recover,Rewrap}.swift`, `Vault/Recover*.swift` | second table | "Gate, L81b" |

## Read first

Only these. Do not load the rest of the plan.

- `08-rulings.md` R-314 to R-316, R-320, R-321, R-326, R-327; R-265, R-275, R-175 (the choice "Sending forms")
- `04-security.md` SEC-157, SEC-158, SEC-162, SEC-163, SEC-301, SEC-320 to SEC-325, SEC-329; ST-201, ST-205, ST-206
- `07-contracts.md` section 7 (`OwnerBody`), section 13.16
- `01-product.md` section 1.2 and the UI rules of 4.7; "Interfaces" of L09b (secure entry, `ApprovalSigner`), L25
  (`ScreenState`, design tokens), L35a (`KeyVault`, the lock of rule 11), L34 (the recovery key, `backup.key`)
- `spike-results/E15.md`

## What is there already

Read on `build/next` after the vault was merged (L80a). Where the plan and the code differ, the code is the fact.
This part is for L81b; L81a has not started.

| Fact | Where | What follows |
|---|---|---|
| The vault's rows are tables of the one database: `vault_items`, `vault_versions`, `vault_files`, `vault_kept`, `vault_takes`. A value is in none of them, only its envelope | `proto/schema/store.json`, `daemon/src/vault/items.ts` | Rule 28 is true of the built store without a line of code: a set that copies the database copies the vault, sealed. L81b adds only the recovery way in |
| "Forget" is built: the route, the helper's `vault.forget`, and the removal of an item's rows | `POST /vault/items/{id}/forget`, `daemon/src/vault/items.ts` (`forget`) | Rule 34 does not build a second removal. It adds the names of the backup sets that still hold the item, which only L34 knows |
| The helper seals and settles with a key of the host that never leaves it | `vault.seal`, `vault.settle` in `proto/schema/helper.json` | Rule 30 follows from it: on another host those wraps open nothing. `set.sealed_twice` proves it against the built helper's fake |
| A device that is revoked is told to the helper in the same step | `system.device_revoked` | Rule 32 hangs the loss of the wrap on that built call |
| Backup, the recovery key and the drill are not merged (L34), and neither are the vault's keys and screens (L81a) | | L81b opens after both |

The rules 28 to 36 are right as they stand. Rule 37 is new.

## What only the owner can give

| What | When | Without it |
|---|---|---|
| The recovery key, typed from paper by him, in L34's drill | Gate of L81b | The drill is run with a test key, and the gate says that his paper was not tried |
| His Face ID once after a restore, for the items that were on "Always" | After any restore | They stay on "Ask me", which loses nothing |
| Nothing else. Nothing of this slice asks him to choose a setting | | |

## In scope

- **L81a.** The device's vault key and the owner key; `vault_setup` and `vault_choice`; the screens of R-326 for
  iPhone and Mac; showing after Face ID; copy; the composer's lock and the `secret_form` card; "Available offline".
- **L81b.** The vault in a backup set; restore; "Always" after a restore; a revoked device; "Change the vault's key".

## Out of scope

| Do not add | Owner |
|---|---|
| A release to anything but the owner's own screen | L82 |
| The approval card for a use, with its line "Always at ..." | L82 (it uses this lane's choice control and wording) |
| Camera, share sheet, imports, "Let bots see the password" | L84 |
| The sign-in sheet and "Fill from Passwords" | L52 |
| A web view, a custom keyboard, a widget that shows an item | nobody |

## Interfaces

```swift
// apps/shared/Packages/XinuKit: Vault
protocol VaultKeys: Sendable {                       // Secure Enclave, this device only, Face ID or Touch ID
  func deviceKey() throws -> PublicKey               // made at first use, never leaves the Enclave
  func open(_ envelope: Envelope, wrap: OwnerWrap, reason: String) async throws -> OpenedItem   // one prompt
  func wrapForHost(_ envelope: Envelope, wrap: OwnerWrap, hostKey: PublicKey) async throws -> HostWrap
}
struct OpenedItem: ~Copyable { /* fields as bytes, overwritten when it is dropped */ }
```

```ts
// OwnerBody kinds, with their cases in the signing vectors
{ kind: 'vault_setup'; ownerPub: string; wraps: { deviceId: string; wrap: string }[] }
{ kind: 'vault_choice'; item: string; version: number; choice: 'always' | 'ask' | 'never';
  places: Place[]; bots: string[] | 'space'; limit?: CardLimit; hostWrap?: string }     // hostWrap only with `always`
{ kind: 'vault_device'; deviceId: string; wrap: string }                                  // a further approving device
{ kind: 'vault_rekey'; ownerPub: string; wraps: { deviceId: string; wrap: string }[]; items: number }
```

Routes: `GET /vault/items`, `GET /vault/items/{id}`, `GET /vault/items/{id}/envelope` (the envelope and this
device's wrap; refused for a `cli` device), `POST /vault/items/{id}/choice` **K** when it widens, `POST /vault/setup`
**K**, `POST /secrets/vault` (the masked form and the lock: typed fields, never a message). Card: `secret_form`. All
in `07-contracts.md`, section 13.16.

**The choice control** is one view, `ChoiceControl`, used by an item, by the approval card of L82 and by "Send
forms": three segments, one sentence under them that changes with the segment, and the rows that belong to "Always"
(places, bots, a card's limits) shown only then.

## Behaviour

### L81a: keys
1. A device makes its vault key in its Secure Enclave the first time the app runs after pairing, bound to the
   fingers or the face enrolled then, with no fallback to a code (SEC-157).
2. The first signature the device gives after pairing also signs `vault_setup`: the app makes the owner key in
   memory, wraps its private half for its own vault key, sends the public half and the wrap, and overwrites the
   private half. One prompt covers both signatures where E15 showed that it can.
3. The helper keeps the owner's public key only from a `vault_setup` whose signature it checked itself. It then
   seals every provisional item again for the owner and drops its own way in (L80 rule 9).
4. A further approving device gets `vault_device` in the signature that enrols it, made by a device that can open
   the owner key.
5. A `cli` device and a device without a sensor have no vault key: they list titles and hints and show no value.

### L81a: the list and an item
6. "Vault" is reached from "You" on iPhone and from the foot of the sidebar on Mac, with back, search and "Add". It is
   one list on both, grouped by kind, headed "Bots may use" over the choices, with search over titles, sites and kinds.
   A row holds the item's face, title, hint and the choice as one word. "Sending forms" is the last group, with one
   row, "Can bots submit forms for you?", that opens a screen of its own. "Add" asks for the kind and its fields. An
   identity document has the plain field `expiry`; the form offers it and never insists. A card's date and limits stand
   on the item, never in the list.
7. The list and an item are drawn from the mirror: titles, kinds, places, hints, the choice, the last use. No value
   and no envelope is in the mirror.
8. An item shows its face and fields, secret ones as dots; a card's date; the sentence of rule 18 and the three pills;
   "This month" for a card; the use line; and behind "...": the log, history, "Available offline", "Let bots see the
   password" and "Remove" as the last line.
9. Empty, loading, offline and error states follow L25's `ScreenState`. Offline, an item says that showing needs the
   host, unless it is kept on this device.
10. "Remove" asks once, with the item's title, and is a purge of that item.

### L81a: showing
11. "Show" asks for Face ID or Touch ID, fetches the envelope, opens it on the device and shows the value for 60
    seconds, with a line that counts down. Nothing of the value goes back to the host.
12. The view that shows a value is kept out of screenshots, recordings and screen sharing in the way E15 found for
    each system, and the app covers its windows when it leaves the foreground.
13. "Copy" puts the value on the pasteboard as concealed, for this device only, for 60 seconds.
14. A value is never in a notice, a widget, a Spotlight entry, a handoff, a state restoration archive or a log of
    the app (R-275).
15. A card's number is shown in groups of four, a code seed as the six digits it gives now, with the seed behind a
    second "Show".
16. The card a bot raises with `show` (R-320) is the same view, opened from chat.
17. "Available offline", off for every item, stores the item's envelope and the wrap in the sealed mirror; a purge
    and a revocation remove them.

### L81a: the choice
18. Every item starts at "Ask me". One sentence says what bots may do with it, made from the item, in which the bot,
    the limit and the place can be tapped; under it three pills, "Always", "Ask me", "Never":
    "Always": "Mara can sign in at netflix.com without asking."; for a card "Mara can pay up to 100 EUR at
    shop.example without asking."; for a thing with no site "Mara can send it to Kim without asking."
    "Ask me": "Mara asks each time."
    "Never": "Only you can open this. Bots can't use it."
    A tap on another pill shows that pill's sentence before anything is signed. With several bots or places the
    sentence names the first and counts the rest: "Mara and 2 others".
19. Moving to "Always" opens the places and the bots, asks for Face ID once, opens the item's key on the device,
    wraps it for the host and signs `vault_choice`. Moving away from "Always" needs only the device and holds at
    the helper before the screen says so.
20. For an item whose use could cost the owner an account or money (a card, a bank login, the main mail account, an
    Apple Account), the sentence for "Always" has one more clause that says so. Nothing is refused, and it is said
    once: the app does not ask again and shows no warning sign afterwards.
21. For a card, "Always" shows the three limits of R-323, each filled in: one purchase 100, a month 500, in the
    currency of the owner's region setting, and the shops the card was used at. Each can be cleared. "This month"
    is the sum of the paid and pending rows of the month that the log beside it shows; a purchase that was asked
    about and not made is a row that says "Not paid".
22. The same control is the body of "Sending forms" for a site or a kind of form (R-175); L46's choice is stored by
    L46 and drawn by this view.
23. In chat, "always use my Amazon login" and "ask me before you use the bank" open the same control on a card,
    filled in. What widens is signed there; what narrows is done at once and said in one line.
23a. **Words** (R-326). A line names what it covers: "Always at bank.example"; who it is for stands on the step it
    opens. The switch for reading names the thing, "Let bots see the password", with "Off: bots can fill it in but
    never see it." under it. Fine print is in plain words. Every target is 44 by 44 points for touch and 24 by 24 for a
    pointer; a picked pill is visible in dark mode; a long title is cut at the end of the row and whole on the item; a
    long address scrolls sideways and is never broken.

### L81a: the masked form and the lock
24. The lock in the composer turns the field into a masked one; what is typed goes to `POST /secrets/vault` with the
    words around it and is never a message, an unsent revision or an outbox row. The thread shows the chip.
25. `ask_secret(kind, fields, why)` is a tool of every bot. It raises a `secret_form` card with masked fields of
    that kind. The card clears itself after 2 minutes and when the app leaves the foreground.
26. A form raised in a run that holds outside content says so in one line and names the bot; its fields can only
    become an item, never text for the run.
27. VoiceOver, Dynamic Type, keyboard and Full Keyboard Access reach every control; a secret field is announced as
    its name and "hidden", never by its value.

### L81b: backup, restore, loss
28. A backup set carries the vault's rows and sealed blobs as it carries the rest of the database. The helper adds
    the recovery way in: the owner key wrapped to the public half that it derived when the recovery key was made.
29. The drill of L34 also opens one made-up item with the key typed from paper.
30. After a restore every item is there and none is released without the device: the old host's wraps open nothing.
    One card lists the items that were on "Always"; one Face ID wraps them for the new host and signs their choices
    again. Until then they behave as "Ask me".
31. With no device left, Xinu Host takes the recovery key from paper, opens the owner key in the helper's memory for at
    most 30 minutes, wraps it for the first device that pairs, and overwrites it. In a hosted installation nobody types
    it at the host. The new phone, on which the recovery key was typed for the proof, opens the recovery wrap itself,
    wraps the owner key for its own key and signs `vault_setup`.
32. A revoked device loses its wrap in the same step that revokes its keys, and the host refuses it envelopes.
33. "Change the vault's key", on the page for a lost device: one Face ID makes a new owner key, wraps every item's
    key for it, signs `vault_rekey`, and the helper drops the old wraps when all items are done. A stop in the
    middle is finished at the next start.
34. A purge of an item removes its envelopes, versions and blobs here, writes the ledger line, and names the backup
    sets that still hold it until they age out (R-267).
35. An export of the vault is the owner's own act on their device: a file sealed with a passphrase they type, never
    plain text, and one line that says where it was written.
36. `docs/operations/loss-export-retirement.md` gains the vault's lines: what a lost phone, a lost Mac and a lost
    host can open, and what to do.
37. **Said to a bot.** "I lost my phone" is answered by a `notice` whose action `open` opens the page for a lost
    device with that device named, where revoking and "Change the vault's key" are his signed acts on a device
    he still holds. The sentence revokes nothing and changes no key, and no bot has a tool that does. "What can
    somebody open with my old phone?" is answered by code from the device's row: its wraps, its state, and the
    lines of rule 36.

## Files

```
apps/shared/Packages/XinuKit/Sources/Vault/{Keys,Envelope,Open}.swift
apps/shared/Packages/XinuFeatures/Sources/Vault/{List,Item,ChoiceControl,Show,SecretForm,ComposerLock}.swift
apps/shared/Packages/XinuFeatures/Tests/VaultTests/
apps/mac/Packages/HelperCore/Sources/Vault/{Setup,Choice}.swift        HelperCore/Vault/{Recover,Rewrap}.swift (L81b)
daemon/src/vault/{routes,choice,setup}.ts    daemon/src/vault/restore.ts (L81b)    daemon/test/vault-screens/
```

## Tests to write first

**L81a**

| Test | Level | Proves |
|---|---|---|
| `keys.setup` | integration | The owner key's private half is in no request, no store and no memory of the app after set-up; the helper refuses a `vault_setup` it did not verify |
| `show.on_device` (ST-201) | journey | A value shown on the fake phone is in no request to the host, no log, no event, no mirror row; the envelope route is refused for a `cli` device and for a revoked one |
| `show.pictures` | UI, both platforms | The view is out of each kind of picture E15 found hideable; the switcher shows the cover |
| `copy.expires` | UI | Concealed, local, gone after 60 seconds |
| `choice.starts_ask` | unit and UI | Every kind starts at "Ask me"; no kind lacks "Always"; the lines are those of rule 18, made from the item's own bot and place; no line reads "Always for this" |
| `card.figures` | unit | "This month" equals the sum of the paid and pending rows shown; a refused purchase reads "Not paid"; the limits are in the region's currency |
| `choice.always_signed` | integration | "Always" without a valid signature is "Ask me" at the helper; a row changed in the database changes nothing |
| `choice.back_at_once` | integration | After "Ask me" the helper holds no wrap and the item has a new key |
| `form.never_a_message` | integration | A canary typed under the lock and on a `secret_form` card is in no message, unsent revision, outbox row or event |
| `screens.states` | UI snapshot | List and item in empty, loading, offline and error, light and dark, the largest text size, a title of 60 characters, an address of 120, 500 items; every target at least 44 points; a picked pill visible in dark |
| `canary.everywhere` | journey | L80's test with this lane's ways in and out |

**L81b**

| Test | Level | Proves |
|---|---|---|
| `restore.none_always` (ST-205) | integration | After a restore on another fake host no item is released without the device, and one signature turns the listed ones on again |
| `restore.paper_only` | integration | With no device: the key from paper opens the owner key for one pairing and is gone after 30 minutes and after the pairing |
| `revoke.wrap_gone` (ST-206) | integration | A revoked device gets no envelope and has no wrap; a re-key leaves no old wrap |
| `rekey.interrupted` | integration | A kill at any item: every item opens with exactly one of the two keys, and the next start finishes |
| `set.sealed_twice` | integration | A set opened with the test key holds no value, and its host wraps open nothing with another host key |
| `lost.said` | integration | Rule 37: the sentence gives one `notice` that opens the page with the device named; no device is revoked and no key changes; a scripted model finds no tool that does either; the question is answered from the row |
| `daemon.vault_restore` | whole daemon | The daemon as `modules.ts` starts it, with the fake helper: three items are sealed, two set to "Always"; a set is made and restored into a new data folder under a helper with another host key; all three are listed, none is released without the device, and one card names the two; after one signature they are on "Always" again; a device revoked in between is refused its envelope; "Forget" on one item names the set that still holds it |

## Gate

**Gate, L81a**

| Command or step | Where | Passes when |
|---|---|---|
| UI tests on both platforms; `pnpm test:area vault-screens` | Local and pull request | All green |
| `canary.everywhere`, `show.on_device` | Pull request | 0 hits |
| R-275's rehearsal with one made-up item, on a locked real iPhone and a real Mac | Local, with the owner | No value in any place that rehearsal lists |
| The owner sets one item to "Always" and back, shows it and copies it | Local | One Face ID for each widening and each showing, none for narrowing |
| `pnpm check` | Pull request | Green |

**Gate, L81b**

| Command or step | Where | Passes when |
|---|---|---|
| `pnpm test:area vault-screens` | Pull request | All green |
| L34's drill with the vault's item | Local, with the owner | The item opens from paper |

## Security requirements

| Id | How |
|---|---|
| SEC-321 | Rules 1 to 5, 19, 30 to 33; `keys.setup`, `choice.always_signed`, `revoke.wrap_gone`. |
| SEC-323 | Rules 11 to 17; `show.on_device`, `show.pictures`, `copy.expires`. |
| SEC-324 | Rules 18 to 23; `choice.*`. |
| SEC-325 | Rules 28 to 35; `restore.*`, `set.sealed_twice`. |
| SEC-329 | Rules 24 to 26; `form.never_a_message`. |

## Audit notes

1. Follow a shown value on the phone from the envelope to the pixels and list where it rests.
2. Change `vault_items.choice` in the database to "always" and ask for a release.
3. Restore a set on a second machine and try to open an item with what that machine holds.
4. Give the screens to someone who knows nothing of this plan, and ask what each button and pill will do before they
   press it. Read the lines of rules 18 and 20 as an owner would: does any of them refuse, frighten or repeat?

## Defaults for open points

| Point | Default |
|---|---|
| A kind of picture E15 could not hide | The screen says so in one line the first time a value is shown on that system |
| The limits filled in for a card | 100 and 500, in the currency of the owner's region; changed on the sheet |
| How long a value stays | 60 seconds, 15 to 120 in Settings |

## Unverified

What L81a could not prove without a signed build on real devices. `docs/operations/vault-rehearsal.md` goes through it,
and `XinuCompat/DeviceFacts.swift` holds the answers.

| What | Question of E15 |
|---|---|
| One face covers a signature of the approval key and an opening with the vault key | Q2, and the iPhone's half of Q3 |
| Which screenshots, recordings and shared screens leave a value out. macOS counts as showing all three | Q6 |
| A copied value goes after 60 seconds and stays on the device | Q7 |
| The helper opens its own key after a restart and the first sign-in, with the screen locked | Q1, its open part |

## Owed

What L81a leaves to others, each with the lane that takes it.

| What | Lane |
|---|---|
| The recovery key. Until it is there a new face, a lost phone or a new pairing closes every item, so the owner enters nothing real | L81b |
| `vault_rekey` has its form and its vector, and nothing makes or takes it yet. A revoked device loses its wrap at once and the owner's key stays the same, so a device that had opened the key before could still open an old copy of an envelope | L81b |
| "Put back" on a chip older than 10 minutes: the device opens the item and gives the text back | L81b |
| A further approving device gets the owner key: `POST /vault/device` stands, and the app calls it in the signature that enrols the device | L35a |
| The mirror that keeps an item "available offline" is not sealed. What it holds is sealed for the owner's key on its own | L35a |
| The host's vault key comes to the device through the daemon and is not bound to the pairing. A daemon that was taken over could name its own key at the moment the owner allows "Always" | L35a |
| Uses, the last use and the log are empty until something is released. The helper's `HelperState.chosen(_:)` is the record that a release goes by, not the row in the database | L82a |
| A choice by words in chat (rule 23), and an item opened from a bot's `show` (rule 16) | L82a |
| People as places need the contacts | L82a |
| What a card paid this month | L83 |
| The row "Sending forms" and what it stores; `ChoiceControl` draws it | L46 |
