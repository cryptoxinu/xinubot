# E10. File jobs by library

Asks the frameworks of a Mac and our own libraries which file jobs they do, ten times in ten, and what each costs. It
starts no app of a vendor, opens no file but the fixtures it makes itself, and asks nothing beyond this machine.

| File | What it is |
|---|---|
| `worker/` | The worker: draws and reads pages, recognises words, makes a PDF of pictures, prints a page of text |
| `layer.ts`, `census.ts` | Words behind a scan; the second parser for a file that was made of pictures |
| `fixtures.ts` | Every fixture, and the nine leftovers of a blacking out |
| `run.ts` | The runs, the checks and the two tables |
| `trial.sh` | All of it on a Mac that is thrown away. It locks the screen at the end |
| `locked.sh` | The locked half on the host. It builds nothing and refuses to run in another state |

The result is in `docs/plan/spike-results/E10.md`.

## On the host

`trial.sh` leaves `e10-locked.tar.gz`. Unpack it into an empty folder on the host, run `./locked.sh <node>` while the
screen is locked, take `result.json` and remove the folder.
