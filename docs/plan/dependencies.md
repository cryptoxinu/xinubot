# Dependencies

Every direct dependency, with the reason for a version that is not the newest. The test `deps.policy` compares this file
with the manifests. A version must be at least seven days old; an exception names here the vulnerability it fixes.

## Toolchain

| Tool | Version | Note |
|---|---|---|
| Node | 26.15.0 | LTS. Pinned in `.node-version` and `engines`. The same version is the runtime inside Xinu Host: the official build for Apple silicon, pinned by digest in `tools/pinned-tools.json`, fetched by `tools/src/host-app.ts` only. |
| pnpm | 11.29.1 | Pinned in `packageManager`. Not 12: it ships as a native program that an older pnpm cannot switch to, so a clean clone would need a manual step. |
| TypeScript | 6.0.3 | Not 7: `typescript-eslint` 8.76.0 accepts versions below 6.1 only. |
| Runner image | `ubuntu-24.04`, `xcode-27`, `macos-26` | Hosted. `xcode-27` runs macOS 27.0.1. `macos-26` runs only the daemon's tests of a lane, because machines with `xcode-27` are few. |
| Image version | 20261216.0451.1 | The `xcode-27` image when this was written. Hosted images move on by themselves; each run prints its own. |
| Xcode | 27.2 | `/Applications/Xcode_27.2.app`, the newest on the image that is not a release candidate. Simulator: iPhone 17, iOS 27.2. |
| Swift | 6.4 | Comes with Xcode; also `swift-format`. |
| gitleaks | 8.30.1 | MIT. Secret scan. Pinned by digest in `tools/pinned-tools.json`. |
| XcodeGen | 2.49.1 | MIT. Xcode projects. Pinned by digest in `tools/pinned-tools.json`. |

## Packages

| Package | Version | Licence | Interface it sits behind | Shipped | Lane | Date |
|---|---|---|---|---|---|---|
| `@ai-sdk/anthropic` | 4.0.121 | Apache-2.0 | `ModelClient`, in `daemon/src/models/adapters/` | yes | L04 | 2026-12-23 |
| `@ai-sdk/google` | 4.0.141 | Apache-2.0 | `ModelClient`, in `daemon/src/models/adapters/` | yes | L04 | 2026-12-23 |
| `@ai-sdk/openai` | 4.0.136 | Apache-2.0 | `ModelClient`, in `daemon/src/models/adapters/` | yes | L04 | 2026-12-23 |
| `@ai-sdk/openai-compatible` | 3.0.106 | Apache-2.0 | `ModelClient`, in `daemon/src/models/adapters/` | yes | L04 | 2026-12-23 |
| `@ai-sdk/provider` | 4.0.41 | Apache-2.0 | the types of the four above | yes | L04 | 2026-12-23 |
| `@cantoo/pdf-lib` | 2.11.1 | MIT | `daemon/src/documents/make/pdf.ts` and `pdf/change.ts`, in the parser process: writes a PDF, fills a form, takes pages over. Loaded only for these. Refused: `pdf-lib` (no release since 2021), `pdfkit` (cannot open a file that exists) | yes | L45b | 2026-12-24 |
| `@eslint/js` | 10.0.1 | MIT | `pnpm lint` | no | L00 | 2026-12-23 |
| `@matter/general` | 0.18.2 | Apache-2.0 | `HouseDriver` in `daemon/src/house/local/matter/driver.ts`; its `Network` and `Crypto` are given by us, so it opens no socket of its own. The package `@matter/nodejs`, which would, is not taken | yes | L92a | 2026-12-24 |
| `@matter/node` | 0.18.2 | Apache-2.0 | `HouseDriver`, as above: the controller; in `fakes/house` the simulated devices | yes | L92a | 2026-12-24 |
| `@matter/protocol` | 0.18.2 | Apache-2.0 | `HouseDriver`, as above: the fabric and the reports of a subscription | yes | L92a | 2026-12-24 |
| `@matter/types` | 0.18.2 | Apache-2.0 | `HouseDriver`, as above: the clusters and the pairing codes | yes | L92a | 2026-12-24 |
| `@mozilla/readability` | 0.6.0 | Apache-2.0 | `daemon/src/web/fetch/readable.ts`, in the process that reads pages: finds the article of a page | yes | L16 | 2026-12-24 |
| `@pdf-lib/fontkit` | 1.1.1 | MIT | `daemon/src/documents/make/pdf.ts`, in the parser process: puts the used letters of a font into a PDF. `@cantoo/pdf-lib` takes no other; it is old and does one thing. A patch in `patches/` lets it unpack its tables with the zlib of Node: its own `pako` is partly under the Zlib licence, and an override takes it out. The package has no licence text, so the patch adds that of its source, with the names of what is packed into it. The font is the Mac's own Arial, so none is shipped | yes | L45b | 2026-12-24 |
| `@scure/base` | 2.5.1 | MIT | `daemon/src/backup/recovery-key.ts`: bech32 for the text of an age key and Crockford base32 for the recovery key | yes | L34 | 2026-12-24 |
| `@sigstore/bundle` | 5.0.1 | Apache-2.0 | `daemon/src/update/provenance.ts`: reads the proof of where a release was built | yes | L86 | 2026-12-24 |
| `@sigstore/protobuf-specs` | 0.5.2 | Apache-2.0 | `daemon/src/update/provenance.ts`: the shape of the trusted root, which lies in the repository as `trusted-root.json` and is read from no network | yes | L86 | 2026-12-24 |
| `@sigstore/verify` | 4.1.5 | Apache-2.0 | `daemon/src/update/provenance.ts`: checks certificate, log entry and signature of that proof, offline | yes | L86 | 2026-12-24 |
| `@types/node` | 26.6.12 | MIT | `pnpm typecheck` | no | L00 | 2026-12-23 |
| `@types/ws` | 8.18.1 | MIT | `pnpm typecheck` | no | L02 | 2026-12-23 |
| `acorn` | 8.19.2 | MIT | `daemon/src/views/bundle.ts`: reads the script of a page that a bot made, before it is shown | yes | L90c | 2026-12-28 |
| `age-encryption` | 0.3.1 | BSD-3-Clause | `daemon/src/backup/seal.ts` and `recovery-key.ts`: every file of a backup is sealed to one X25519 recipient, as a stream. It brings `@noble/ciphers`, `curves`, `hashes` and `post-quantum` (MIT) | yes | L34 | 2026-12-24 |
| `ajv` | 8.20.0 | MIT | `pnpm codegen`, for the validators in `proto/gen/ts/`; in the daemon, the shape of a model's structured answer (L04) | yes | L01 | 2026-12-23 |
| `csv-parse` | 7.0.3 | MIT | `daemon/src/documents/csv/read.ts`, in the parser process: the quotes and line ends of a CSV. Refused: `papaparse` (more than we need, and it guesses types) | yes | L45a | 2026-12-24 |
| `esbuild` | 0.28.2 | MIT | `pnpm build` | no | L00 | 2026-12-23 |
| `eslint` | 10.17.0 | MIT | `pnpm lint` | no | L00 | 2026-12-23 |
| `htmlparser2` | 10.1.0 | MIT | `daemon/src/connectors/mail/extract.ts`: reads the tags of a mail one after another, without a tree. The same version is already there through `linkedom` | yes | L20a | 2026-12-25 |
| `linkedom` | 0.18.15 | ISC | `daemon/src/web/fetch/readable.ts`: reads HTML into a tree without a browser. It runs no script. Its parser is given `domutils` 4.1.2 by an override in `pnpm-workspace.yaml`, because its own range takes one with two high advisories; the override goes when the parser takes a repaired one itself | yes | L16 | 2026-12-24 |
| `numfmt` | 4.1.5 | MIT | `daemon/src/documents/formats.ts`, in the parser process: how a cell looks in its number format. Its values are never computed with. Not 4.2.0, which was younger than seven days. Refused: `ssf` (no longer kept up) | yes | L45a | 2026-12-24 |
| `pdfjs-dist` | 6.5.438 | Apache-2.0 | `daemon/src/web/fetch/pdf.ts`, in the page reader, and `daemon/src/documents/pdf/read.ts`, in the parser process: the text of a page. The build for older engines, which needs no browser. Tests alone also run its box for scripts (`daemon/test/documents/support/viewer.ts`), as the judge of the totals of a form; the daemon never does. Its readers of scanned pictures (`jbig2.wasm`, of PDFium, BSD-3-Clause, and `openjpeg.wasm`, BSD-2-Clause) lie beside the bundle with their licences; they tell whether somebody has signed on a scan (R-548). Of its fonts for forms that only name theirs, the Foxit ones (`standard_fonts/Foxit*.pfb`, BSD-3-Clause, of PDFium) lie beside the bundle too, for the cut-out pictures. Its Liberation fonts (GPL-2.0 with exceptions) are not shipped; Arial of the Mac serves instead. Its optional `@napi-rs/canvas`, a native module for drawing, is not installed (`pnpm-workspace.yaml`). Refused: `unpdf` (the same code, wrapped) | yes | L16, L45a | 2026-12-24 |
| `playwright-core` | 1.66.0 | Apache-2.0 | `daemon/src/browser/chrome/` and `daemon/src/browser/page/`: starts the Chrome that is on the Mac and drives it over a pipe. It downloads no browser: the package has no install step, and the installers in it are not shipped | yes | L17 | 2026-12-24 |
| `prettier` | 3.10.3 | MIT | `pnpm lint` | no | L00 | 2026-12-23 |
| `sax` | 1.8.1 | BlueOak-1.0.0 | `daemon/src/documents/xml.ts`, in the parser process: XML as events, in strict mode. Its types are ours. Refused: `saxes` (archived), `fast-xml-parser` (a tree in memory, entities), `htmlparser2` (forgives what must be refused) | yes | L45a | 2026-12-24 |
| `semver` | 7.8.6 | ISC | `daemon/src/tools/packages/semver.ts`: which version of a package of npm a range lets through, by the rules of npm itself. It was in the lock file already, for another package. Its types are ours | yes | L27b | 2026-12-26 |
| `tldts` | 7.6.9 | MIT | `daemon/src/trackers/domains.ts`: which part of a domain somebody has registered, so that a change of a booking is known to come from the company that booked it. The public suffix list lies in the package and is read from there; nothing is fetched. Pinned with `tldts-core` 7.6.9 by their hashes in `pnpm-lock.yaml` (`sha512-+fZ1JHVP1v8QVngQV2sh6E3gajCG6xB3rw8gteAud/JzE7zQn8THIA44Dtgz5maH7sjXpc6MHa5d7Q3QWBlCiQ==`, `sha512-Zg/E+Ea4gdr/IyTKRb6oZIR5e5DmtHZxwaYZTd1reO0zF68TgmFBbBlVmmewzmT+qpFZ9U9jKKR/eLlThcBhjQ==`). Refused: `psl` 1.15.0, whose list is of 2024 | yes | L93 | 2026-12-26 |
| `tree-sitter-bash` | 0.25.1 | MIT | `ShellParser` in `daemon/src/tools/shell/parse.ts`: the grammar of bash. Only its WebAssembly file is used and copied beside the bundle; its native build is not run | yes | L07 | 2026-12-23 |
| `typescript` | 6.0.3 | Apache-2.0 | `pnpm typecheck` | no | L00 | 2026-12-23 |
| `typescript-eslint` | 8.76.0 | MIT | `pnpm lint` | no | L00 | 2026-12-23 |
| `web-tree-sitter` | 0.27.3 | MIT | `ShellParser` in `daemon/src/tools/shell/parse.ts`: reads a command before it runs, without a native module | yes | L07 | 2026-12-23 |
| `ws` | 8.23.4 | MIT | `daemon/src/gateway/upgrade.ts`, `cli/src/stream.ts`, and for calls `daemon/src/calls/lines/wire.ts` (out to a voice) and `daemon/src/calls/lines/door.ts` (the phone service comes in). Of 2026-12-18; not older: GHSA-8862-65x6-997w, GHSA-25qv-j4h4-x525 | yes | L02 | 2026-12-31 |
| `yaml` | 2.9.1 | ISC | the checks in `tools/src/`; in the daemon `policy/rules-files.ts` and `policy/rules-text.ts`, for `rules.yaml` and `grants.yaml` (plain data only: no alias, no tag, no key twice) | yes | L00, L06 | 2026-12-23 |
| `zod` | 4.6.7 | MIT | a peer of the `@ai-sdk` packages; nothing of ours imports it | yes | L04 | 2026-12-23 |

## Swift packages

| Package | Version | Licence | Interface it sits behind | Shipped | Lane | Date |
|---|---|---|---|---|---|---|
| `GRDB.swift` | 7.12.1 | MIT | `XinuStore` | yes | L09a | 2026-12-23 |

## Native programs and model files

The program and the model of memory (R-299) are pinned with their full digests in `tools/pinned-tools.json`, for the
platform `host-app`, which no install fetches; `tools/src/host-app.ts` fetches them there and puts them into the app, and
`tools/src/host-contents.ts` names every file that has to be in it and refuses any other. The licences of all that
the app carries lie in it, in `daemon/licences/`. The rows of E22
say where they are pinned.

| File | Version or source | Licence | Size | What it is behind | Shipped | Lane |
|---|---|---|---|---|---|---|
| `llama-server` with its libraries | llama.cpp b10090 (2026-07-22), the build that E8 measured; the archive `llama-b10090-bin-macos-arm64.tar.gz`. Newer ones are not taken without a new measurement. The Linux archive of the same build is fetched by `evals/live/skills/fetch-embedder.ts` alone, for measurements on GitHub | MIT | 11 MB to fetch, 24 MB on disk, of which the embedder needs `llama-server`, `libllama-server-impl`, `libllama-common`, `libllama`, `libmtmd` and the `libggml` files | `Embedder`; a sandboxed child on a Unix socket, never a port | yes, signed with Xinu Host | L12, L33 |
| Bekko A25M, GGUF, Q8_0 | Hugging Face, `hotchpotch/bekko-embedding-v1-a25m-GGUF`, revision `e66a79c`; SHA-256 begins `f905325002c0ac60` | MIT | 137 MB | the vectors of memory | yes, inside the app bundle; never downloaded by an installation | L12, L33 |
| `gh`, the command line of GitHub | 2.108.0 (2026-12-16), by digest in `tools/pinned-tools.json` | MIT | 14 MB to fetch | `scripts/verify-release.sh`: checks the proof of where an image was built | in the kit for the install, not in the app | L33 |
| Granite 97M multilingual, GGUF, Q8_0 | Hugging Face, `mykor/granite-embedding-97m-multilingual-r2-GGUF`, revision `45ce642`; SHA-256 begins `25155b89638e501a` | Apache-2.0 | 115 MB | the other candidate of L12 rule 46. **Not taken** (2026-12-24): of the lane's 40 paraphrases it found 34 and Bekko 35, and it holds everything for near, so that all 12 messages of small talk brought rows with them | no; only `evals/memory/run.ts --model granite` reads it | L12 |
| Qwen3.5-4B, GGUF, Q4_K_M | Hugging Face, `unsloth/Qwen3.5-4B-GGUF` at `e87f176479d0` (2026-03-02), a conversion by a third party of weights published under Apache 2.0; SHA-256 `00fe7986ff5f6b463e62455821146049db6f9313603938a70800d1fb69ef11a4`, the row `qwen3.5-4b` of `tools/pinned-tools.json` | Apache-2.0 | 2.74 GB | `VaultReader` in `daemon/src/vault/reader/`: reads messages for secrets; a sandboxed child of its own on a Unix socket, with the `llama-server` above | no: too big for a release. The administrator's installer fetches it once by digest, or takes a copy from a disk (R-299a); the daemon never does. Without it code reads alone and Health says so | L80b, L33 |
| `iroh-relay`, stock, Linux musl for x86_64 and arm64 | 1.7.0 (2026-12-10), n0-computer/iroh; both archives by full digest in `relay/Dockerfile` | MIT or Apache-2.0 | about 10 MB | our relay, behind the door of `relay/src/`; in no app | no: only in the relay's container | E22, L88b |
| `node`, Alpine image | 26.15.0-alpine3.25, by digest in `relay/Dockerfile` | MIT; the image also holds Alpine's own packages | not measured | the relay's door; it installs no package | no: only in the relay's container | E22, L88b |
| `IrohLib`, a Swift package with a ready archive | iroh-ffi 2.0.0 (2026-12-21, iroh 1.7.0); archive SHA-256 `7efda4522c6a8b527a3a9f98520b0dedadde132f601947aa9c7d2bf16acf17ad`. Pinned in `XinuLink/Package.swift` by its revision, whose manifest names that digest. Seven days old on 2026-12-28, and still the newest then; no published notice concerns it. 1.2.0 and older are never taken (GHSA-58v7-prvq-5462, GHSA-6c8f-xpqm-ff3v). `check:vulns` asks its makers about it and about iroh, iroh-relay and noq | MIT or Apache-2.0, the part for relays BSD-3-Clause; the text is in `tools/licences/iroh.txt` | 42 MB to fetch, 12 MB in an app | `LinkCarrier`, in the target `LinkReal` of `XinuLink` alone | yes, in both apps and Xinu Host | L88a |
| `@anthropic-ai/claude-agent-sdk` with the packages this Mac needs | npm, 0.3.358 (read 2026-12-24); the exact version and sha512 of every package, and the one platform binary (`darwin-arm64`), are pinned in `daemon/src/runtime/claude-plan/sdk-pins.json` (93 packages for this Mac). **Fetched by the installation on the owner's order, not shipped by us**; no "latest" and no version the registry reports is ever accepted | © Anthropic PBC, all rights reserved; use under the Claude Code legal terms (code.claude.com/docs/en/legal-and-compliance) | about 356 MB on disk (the platform binary is most of it) | the Claude-on-subscription runtime (L39), unmodified vendor files, loaded only from `runtimes/claude/<version>/` | no: fetched by `xinu runtime install claude` through the one guarded egress, never in any app | L39 |
| `@openai/codex` for this Mac (`darwin-arm64`, `darwin-x64`) | npm, 0.180.0 (read 2026-12-25), source tag `rust-v0.180.0`; the exact version, the sha512 of each package, the digest of the laid-down tree and of the program are pinned in `daemon/src/runtime/codex-plan/codex-pins.json`. **Fetched by the installation on the owner's order, not shipped by us**; no "latest", and its own update is off. **Who raises it:** a change of this repository that puts in the new pins and passes `tools/check-codex.ts` on a runner for each platform (digests, the protocol without a login, the look at the real tool list), after the terms were read again; an installation gets it with a Xinu update that the owner signs (L86) | Apache-2.0 | 389 MB (Apple chip) or 413 MB (Intel) on disk | OpenAI's models on the owner's ChatGPT plan (L32), unmodified, only from `runtimes/codex/<version>/` | no: fetched by `xinu runtime install codex` or at the first sign-in through the one guarded egress, never in any app | L32 |
| Antigravity CLI for this Mac (`darwin-arm64`, `darwin-x64`) | 1.6.4 (read 2026-12-27) from the address that the maker's release service names; the exact address and sha512 of each package and the digest of the laid-down tree are pinned in `daemon/src/runtime/antigravity-plan/antigravity-pins.json`. **Fetched by the installation on the owner's order, not shipped by us, and not at all while its switch is off**; its own update is off. **Who raises it:** a change of this repository with new pins, after `tools/check-antigravity.ts` on a Mac runner, `spikes/E2` for the list of tools and the form of its record, and a new reading of the terms; an installation gets it with a Xinu update that the owner signs (L86) | © Google LLC, all rights reserved; use under the terms of Antigravity (antigravity.google/terms) | 315 MB (Apple chip) or 331 MB (Intel) on disk | Google's models on the owner's Google plan (L32, R-638, R-714), unmodified, only from `runtimes/antigravity/<version>/` | no: fetched at the first sign-in through the one guarded egress, never in any app | L32 |

Both models are fetched by digest when a release is built and copied into our own release, so that a file withdrawn at
its source changes nothing. `check:licences` gains these rows with L12.

## Services

Search services and page readers, chosen by L16. Terms and prices were read on 2026-12-23 at the pages of each service.
None is asked without a key or an entry that the owner listed. Prices live in the price book, dated.

| Service | Behind | Price | Terms that matter |
|---|---|---|---|
| Tavily | `daemon/src/web/providers/free.ts` | 1,000 searches a month free | it may train on what it is sent; the guide for its key has to tell the owner |
| Exa | `daemon/src/web/providers/paid.ts` | 7 dollars for 1,000 searches | none found that forbids keeping results |
| xAI, X search | `daemon/src/web/providers/xai.ts` | 5 dollars for 1,000 posts, 10 for 1,000 profiles, and tokens | no cap of its own; at most 20 names; without `store: false` it keeps an answer for 30 days. Address `https://api.grok.com/v1`, model `grok-4.7`; read again on 2026-12-24 at docs.grok.com: `/docs/api-reference`, `/developers/tools/x-search`, `/docs/models` |
| Anthropic and OpenAI, their own search | `daemon/src/web/providers/model.ts` | 10 dollars for 1,000 searches, and tokens | as for their models |
| Jina Reader | `daemon/src/web/fetch/reader.ts` | free without a key, 20 requests a minute | off until the owner lists it as a `reader`; no key is sent until it has a price and a reservation |
| HaGeZi's Multi LIGHT, names of advertising hosts | L17, rule H11 | free | GPL-3.0: fetched by each installation, in no release of ours. His page has a disclaimer that whoever downloads accepts; the guide for the browser names it. Read 2026-12-24 |
| Brave Search | not taken | | forbids keeping its results |
