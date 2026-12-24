# E1. Provider probe

Asks the real providers what the model layer (`daemon/src/models/`) assumes about them. It has not run yet: it needs
keys and costs money. Until it has, everything it would settle is unverified, and there is no `spike-results/E1.md`.

It drives the product's own client and adapters, so a case that passes here passes in the daemon. The cases are in
`evals/live/models/`; the `models` suite of `live.yml` runs the same ones.

## Start it

1. Make a key for this project at each provider and set a spending limit there. This limit is needed: the cap below
   counts with a guess of the tokens in a request, so requests under way can pass it by the error of that guess.
2. Store each one. The command asks for the key, so that it is in no file and no shell history:
   `security add-generic-password -s xinu-spike-e1 -a <provider> -w`, with `anthropic`, `openai`, `google` or `ambient`.
3. Use the Node version of `.node-version` and run `pnpm install` once.
4. See what it would do; this sends nothing and reads no key: `node spikes/E1/probe.ts`
5. Begin small: `node spikes/E1/probe.ts --provider anthropic --part contract --role background --cap 1 --go`
6. Then all of it, with a file outside the repository:
   `node spikes/E1/probe.ts --quiet --out ~/e1-result.json --go`

| Option | Meaning |
|---|---|
| `--provider` | One or more of the four, or of the settings file. All without it |
| `--part` | `contract` (must pass), `study` (records what a provider does), `cache` (the ten-turn trace) |
| `--role` | `background` (all cases), `main` and `writing` (the short set) |
| `--cap` | Dollars for the whole run, at most 5, which is the default. It warns at 80 percent |
| `--quiet` | Adds the turns after 4 and after 10 quiet minutes, so 14 minutes more |
| `--settings` | A JSON file with other models, prices or servers. A key in it is refused |
| `--out` | Writes the results. Ids, numbers and codes only; no prompt, answer, header or key. The one exception is a refusal in `K01` whose words are not known: it is told as `unknown, look at it`, with the vendor's message, shortened and without keys |

Exit code 0: every case that was asked for ran and passed on every provider. A case counts only when a request left and
a meaningful answer, or the refusal it expects, came back. An outage, a silence, a skipped case and an answer that says
nothing are `incomplete`. In `H02`, `K01` and `K02` each request has to show what it was made for: a forced tool is
called, a level of effort gives words and a count of tokens, or the vendor refuses that control by its name. 1: something failed, is incomplete, is missing, was not run or had no key. At the cap nothing more is sent, also nothing cheaper. 2: it could
not start.

## Settings file

For a server on this machine, or to choose the models (by default the cheapest, the middle and the dearest one that has
a price). Prices are dollars for a million tokens, in and out, for models that the catalogue does not price:

```json
{ "providers": [
  { "slug": "local", "wire": "openai_compatible", "baseUrl": "http://127.0.0.1:11434/v1", "auth": "none",
    "models": [{ "id": "<model>", "contextTokens": 32768, "maxOutputTokens": 4096, "capabilities": [] }],
    "prices": { "<model>": [0, 0] } },
  { "slug": "anthropic", "roles": { "background": "<model>", "main": "<model>", "writing": "<model>" } }
] }
```

## What it settles

| Question of the brief | Where |
|---|---|
| Q1, Q7 baseline and models of each class | `B01` to `B10`, `H01`, `H03`, `S01` |
| Q2 optional capabilities | `O01` pictures, `O02` the cache trace, `O04` reasoning |
| Q3 no subscription token | The tests `subscription_token.refused` and `keys.not_in_environment`; they need no key |
| Q4 cache share, life, recovery | `O02`; the marks and least sizes themselves come from the vendors' pages |
| Q5 growing, changed and rebuilt history | `H01`, `H02`, `H03` |
| Q6 forced tool choice, reasoning off, levels, tight limits | `K01`, `K02` |
| The longest single answer: whether one request reaches the published output limit. No case asks this yet, since it is dear; until it is shown, the limit in `vendor-models.json` is the vendor's word | by hand, see Afterwards |
| Rule 27 of L04 | row 1 `H02`; 2, 3 and 4 `K01` and `K02`; 5 `B03`; 6 `K01` (`five_marks`) and `O02` |

It tries only the Vercel AI SDK packages, which D06 names. A provider's own search (O03) is
left to L16, and its row says `pending`. The cost it reports counts the `K01` requests, and each refusal that the vendor
does not document as free, at their worst case.

## Afterwards

The last line counts the refusals that were taken as free and what they would have cost. If an invoice charges for them,
empty `TAKEN_AS_FREE` in `daemon/src/models/vendor-list.ts`.

If a vendor's single answer ends below its published output limit, cap `maxOutputTokens` to what one answer gives in
`daemon/data/vendor-models.json`.

Write `docs/plan/spike-results/E1.md` from the table, correct `daemon/data/vendor-models.json` and rule 27 where a row is
disproved, delete the Keychain items (`security delete-generic-password -s xinu-spike-e1 -a <provider>`), and delete
this folder.
