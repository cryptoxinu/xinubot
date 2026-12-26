# E28: a provider that only reads, for money

The brief is `docs/plan/lanes/E28-money-provider.md`, the result `docs/plan/spike-results/E28.md`, and the owner's part is
`OWNER-STEPS.md`. **Nothing has run yet:** the scripts need the owner's word on the broker and the banks, and keys that only
the owner can make. The tests run against a provider that is made up.

| File | Asks | What it shows |
|---|---|---|
| `tastytrade.ts` | `api.cert.tastyworks.com`, the sandbox | Each read of the list once; one order with the reading grant, which has to be refused |
| `plaid.ts` | `sandbox.plaid.com`, the sandbox | Each read of the list on an invented connection; one step towards a transfer; for each bank that is named, whether it signs in at its own page |
| `plaid-plan.ts` | `production.plaid.com`, one call | Whether the plan holds transfers (R-615, point 3). It reads, names no account and moves nothing. Only the owner starts it, at a screen, and answers `yes` first |
| `common.ts` | | The keys, the list of addresses and calls, and the writer of the result |

    spikes/E28/run.sh tastytrade
    spikes/E28/run.sh plaid "Name of a bank" "Name of another"
    spikes/E28/run.sh plaid-plan
    node --test spikes/E28/*.test.ts

`run.sh` asks for each key without showing it and hands it over in the environment. A key stands in no file, no command
and no history. It needs the Node version of `.node-version` and nothing else.

The lines that are printed are the result. They hold names of calls and fields, yes and no, and days. A bank is "bank 1".

| Ends with | Means |
|---|---|
| 0 | Every read answered, and the write was refused for the scope or the plan |
| 1 | It ran, and something of that is missing; the lines say what |
| 2 | It could not run: a key is missing or wrong, or there was no answer |

## How to read a result

- **At tastytrade only a 403 counts.** An order can also be refused for its price or its ticker, and that says nothing about the scope.
- **At Plaid the sandbox will probably let the transfer through,** since almost every product is switched on there whatever the
  plan is. Then `plaid.ts` ends with 1, and `plaid-plan.ts` has the last word.
- **No rows, no fields.** A new practice account at tastytrade has no positions and no orders. The names of their fields then
  come from the first real report that the owner reads.
- **The days are those of the invented data** and not the reach at a real bank.
- If an order did go through at the sandbox: it is one share at one cent, it rests, and the sandbox empties itself every 24 hours.

Another broker gets a script of its own when it is named.
