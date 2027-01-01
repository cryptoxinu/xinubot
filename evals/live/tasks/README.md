# One paid sitting

Run `node evals/src/live.ts --suite tasks --cap 5` without keys. The estimate replays scripted worlds. Each provisional line names the unavailable builder or prerequisite. Only a scripted run that did its whole job counts as measured. The cases with a real Chrome or a command of the shell are measured on a Mac and are provisional elsewhere. The workflow refuses payment until all cases can prove the right and wrong runs.

For the attended half keep paid extra use off. Use a fresh random round name, the same for both halves. The protected live environment needs a private `XINU_TASK_APPROVAL` value with four colon-separated fields, in order.

1. The round name, 8 to 64 letters, digits, underscores or hyphens.
2. The approved limit in microdollars, exactly `10000000`.
3. The first eligible run number of the live workflow, usually the next number at approval. This anchors the history even if a run is deleted.
4. A fresh, private 32-byte random signing key encoded in hexadecimal.

Keep that approval unchanged throughout the sitting. Never put its value in a workflow input. Each paid dispatch requires attempt one, a fresh run ID and an unbroken workflow history from the approved number. The workflow downloads the signed task-ledger artifact from every earlier invocation under that name. Missing or inconsistent records stop payment. Never replace an unreadable record with zero. Reconcile the provider invoice before considering any new approval.

Each request must fit the remaining $2 case allowance, its job cap and the remaining sitting allowance. The request is charged against all three before it leaves, including a framing allowance, possible cache writes, pictures and maximum reply. The signed ledger stores cumulative exposure, including unresolved requests. A known smaller bill frees the difference. Job caps include 25% over the measured estimate and never exceed $5. The task score has its own smaller per-run budget.

Use `task_round=paid` with the attended half or `task_round=all` for one complete key-backed round. The gate matches the same commit, round and seed, then checks the combined score once. No paid retry merges results with a previous attempt.
