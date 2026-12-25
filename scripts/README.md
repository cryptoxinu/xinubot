Host measurements, run by hand.

`pnpm host:measure --out <folder>` takes what only the host can show: memory after a start and after ten turns, an hour
at rest, the growth of the data folder and ten starts. The owner or the builder runs it on the host, in the account of
Xinu Host, from a checkout after `pnpm install` and `pnpm build`, with the `xinu` client paired. It asks before each
step, says what the ten turns cost at most, at the dearest model with a known price, and leaves out what is answered with anything but `y`. A whole run takes
about two hours. The folder has to be outside every repository. `pnpm evals:gate --phase 1 --host <folder>
--live <folder>` then prints pass or fail, and only that goes into `PROGRESS.md`. It wants a run of `pnpm evals` and one
on the host at the same commit, and the files that `live.yml` has left.

The time of a start is taken from outside: it includes the client's own start, so the real one is a little shorter.
