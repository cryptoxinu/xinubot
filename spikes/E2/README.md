# E2: Antigravity's own program, without a sign-in

Brief: `docs/plan/lanes/W18-plans-to-calls.md`, section 5, and R-638. Result: `docs/plan/spike-results/E2.md`, second half.
The first half is about OpenAI's program, whose look is `tools/check-codex.ts`.

Everything here refuses to start anywhere but on a machine of GitHub's. No login is used: by the settings that the maker
documents (`modelProvider`, `GOOGLE_GEMINI_BASE_URL`) the program asks a stand-in of ours, with a key that is made up.

| File | Does |
|---|---|
| `antigravity-pins.json` | The version, and for each platform the address and the sha512 of the maker's own manifest |
| `fetch.ts` | Fetches each package, holds it to its hash before it is unpacked, and says whether the maker offers a newer one |
| `run.sh` | The whole look, on Linux: fetches, then starts `look.ts` in a network that has only the machine itself |
| `look.ts` | Starts `agy acp` in one setup after the other, notes what it offers a model, then calls every tool, offered or not |
| `stand-in.ts` | The model: reads names and sizes from a request, never the maker's texts, and makes one call |
| `acp.ts` | A small client of the Agent Client Protocol |
| `our-tools.mjs` | Two tools of ours as an MCP server; also plays the stranger's server of a hostile project |
| `names.mjs` | Notes each host name that is looked up, for a program that goes round its proxy |
| `signed.sh` | On a Mac: who signed the program. It is not started there |

```
lane-try <name> --run 'bash spikes/E2/run.sh "$OUT" 2>&1 | tee "$OUT/look.txt"'
lane-try <name> --mac --run 'bash spikes/E2/signed.sh'
```

The setup `open` is the proof that the look can see something: there a call has to read, write and run. If it shows
"nothing seen", the other rows say nothing.

For a newer version: change the pins, run it, and compare the row `offers` of each setup with the result file.
