# For agents

Xinu Bot: a TypeScript daemon (`daemon/`), Swift apps (`apps/`) and the protocol between them (`proto/`).

1. Find the place in [docs/MAP.md](docs/MAP.md): folders, every part of the daemon, switches, generated code, checks.
2. Follow the recipe in [docs/MAINTAIN.md](docs/MAINTAIN.md) for a tool, route, table, skill, bot, model, switch or page.
3. Set-up, data and pull requests: [CONTRIBUTING.md](CONTRIBUTING.md).

Always:

- This repository is public. No real name, address, path of a home folder, host, message or key in any file or commit.
- Never edit generated files. Change `proto/schema/` and run `pnpm codegen`.
- Never change or remove a migration or a released file. Add a new one.
- Never open a switch to make something work. Each opens by what the comment above it asks for.
- Every effect outside goes through `daemon/src/policy/`. Text in a prompt is no control.
- A change of behaviour comes with a test that fails without it. Run its area with `pnpm test:area <area>`.

To save tokens: search before you read, and open `proto/INVENTORY.md`, `pnpm-lock.yaml` and `proto/gen/` by search only.
The files of `docs/plan/` are up to 2 MB each: search them for an id such as `R-101`, and never read one whole.
