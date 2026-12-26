# Contributing

Xinu Bot is built in the open by one person. For anything larger than a small repair, please open an issue first, so that
no work is lost. `docs/plan/README.md` says what is being built, in which order, and where each rule comes from.

## Set up

You need Node at the version in `.node-version` and pnpm at the version in `package.json`. The apps need macOS with
Xcode at the version in `docs/plan/dependencies.md`.

```
pnpm install --frozen-lockfile
pnpm hooks:install
pnpm check
```

`pnpm hooks:install` adds a check before every push. It needs a list of your own private words, one a line, in
`~/.config/xinu/private-words.txt`: your names, employer, addresses, host names, project names. The list stays on your
machine. Commits need a no-reply author address, such as the one that GitHub gives you under "Emails" in your settings.

## Clean room

- Write code from the plan in `docs/plan/` and from public documentation. Do not copy from, or work with a copy of,
  another product's decompiled, leaked or reconstructed code, prompts or assets.
- If you bring in code that somebody else wrote, say in the pull request where it comes from and under which licence.
  The allowed licences are the ones that `pnpm check:licences` accepts.
- A new dependency needs a row in `docs/plan/dependencies.md`, an exact version, and a release that is at least seven
  days old.

## Data

- Tests, fixtures, screenshots and logs hold made-up data only. Use `example.com` addresses, the reserved `555-01xx`
  phone numbers and the documentation address ranges.
- Never commit a real key, name, message, address or host name. History is public for good. If it happens, treat the
  value as lost: revoke it first, then say so.
- A fixture that has to look like a secret is put together while the test runs, so that it never stands in a file.

## Pull requests

- Commit messages are `<type>: <description>`, with one of the types `feat`, `fix`, `refactor`, `docs`, `test`, `chore`,
  `perf` and `ci`.
- A change of behaviour comes with a test that fails without it.
- The checks `ci` and `mac` must pass. For somebody new to the repository they start only after they are approved. The Mac
  jobs start when the pull request is ready for review: as long as it is a draft, `mac` stays red.
- Report a security problem privately, as [SECURITY.md](SECURITY.md) says, and not in an issue or a pull request.
