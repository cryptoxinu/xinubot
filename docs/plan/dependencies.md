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
| `@eslint/js` | 10.0.1 | MIT | `pnpm lint` | no | L00 | 2026-12-23 |
| `@types/node` | 26.6.12 | MIT | `pnpm typecheck` | no | L00 | 2026-12-23 |
| `@types/ws` | 8.18.1 | MIT | `pnpm typecheck` | no | L02 | 2026-12-23 |
| `ajv` | 8.20.0 | MIT | `pnpm codegen`, for the validators in `proto/gen/ts/`; in the daemon, the shape of a model's structured answer (L04) | yes | L01 | 2026-12-23 |
| `csv-parse` | 7.0.3 | MIT | `daemon/src/documents/csv/read.ts`, in the parser process: the quotes and line ends of a CSV. Refused: `papaparse` (more than we need, and it guesses types) | yes | L45a | 2026-12-24 |
| `esbuild` | 0.28.2 | MIT | `pnpm build` | no | L00 | 2026-12-23 |
| `eslint` | 10.17.0 | MIT | `pnpm lint` | no | L00 | 2026-12-23 |
| `numfmt` | 4.1.5 | MIT | `daemon/src/documents/formats.ts`, in the parser process: how a cell looks in its number format. Its values are never computed with. Not 4.2.0, which was younger than seven days. Refused: `ssf` (no longer kept up) | yes | L45a | 2026-12-24 |
| `pdfjs-dist` | 6.5.438 | Apache-2.0 | `daemon/src/documents/pdf/read.ts`, in the parser process: the text of a page. The build for older engines, which needs no browser. Its optional `@napi-rs/canvas`, a native module for drawing, is not installed (`pnpm-workspace.yaml`). Refused: `unpdf` (the same code, wrapped) | yes | L45a | 2026-12-24 |
| `prettier` | 3.10.3 | MIT | `pnpm lint` | no | L00 | 2026-12-23 |
| `sax` | 1.8.1 | BlueOak-1.0.0 | `daemon/src/documents/xml.ts`, in the parser process: XML as events, in strict mode. Its types are ours. Refused: `saxes` (archived), `fast-xml-parser` (a tree in memory, entities), `htmlparser2` (forgives what must be refused) | yes | L45a | 2026-12-24 |
| `tree-sitter-bash` | 0.25.1 | MIT | `ShellParser` in `daemon/src/tools/shell/parse.ts`: the grammar of bash. Only its WebAssembly file is used and copied beside the bundle; its native build is not run | yes | L07 | 2026-12-23 |
| `typescript` | 6.0.3 | Apache-2.0 | `pnpm typecheck` | no | L00 | 2026-12-23 |
| `typescript-eslint` | 8.76.0 | MIT | `pnpm lint` | no | L00 | 2026-12-23 |
| `web-tree-sitter` | 0.27.3 | MIT | `ShellParser` in `daemon/src/tools/shell/parse.ts`: reads a command before it runs, without a native module | yes | L07 | 2026-12-23 |
| `ws` | 8.23.2 | MIT | `daemon/src/gateway/upgrade.ts` and `cli/src/stream.ts`. Not 8.23.4, which is younger than seven days | yes | L02 | 2026-12-23 |
| `yaml` | 2.9.1 | ISC | the checks in `tools/src/`; in the daemon `policy/rules-files.ts` and `policy/rules-text.ts`, for `rules.yaml` and `grants.yaml` (plain data only: no alias, no tag, no key twice) | yes | L00, L06 | 2026-12-23 |
| `zod` | 4.6.7 | MIT | a peer of the `@ai-sdk` packages; nothing of ours imports it | yes | L04 | 2026-12-23 |

## Native programs and model files

Planned by spike E8 and rule R-299; none is in a manifest yet. L12 adds each to `tools/pinned-tools.json` with its
full digest, and L33 puts them into the signed app. A row here is a decision, not yet a pin. The rows of E22 say where
they are pinned.

| File | Version or source | Licence | Size | What it is behind | Shipped | Lane |
|---|---|---|---|---|---|---|
| `llama-server` with its libraries | llama.cpp, the build E8 measured (10090) or a newer one at least seven days old | MIT | about 50 MB | `Embedder`; a sandboxed child on a Unix socket, never a port | yes, signed with Xinu Host | L12, L33 |
| Bekko A25M, GGUF, Q8_0 | Hugging Face, `hotchpotch/bekko-embedding-v1-a25m-GGUF`; SHA-256 begins `f905325002c0ac60` | MIT | about 137 MB | the vectors of memory | yes, inside the app bundle; never downloaded by an installation | L12, L33 |
| Granite 97M multilingual, GGUF, Q8_0 | Hugging Face, `mykor/granite-embedding-97m-multilingual-r2-GGUF`, a conversion by a third party of weights published under Apache 2.0; SHA-256 begins `25155b89638e501a` | Apache-2.0 | about 100 MB | the other candidate, L12 rule 46 | only if it wins the check; then it is converted from the publisher's own weights in the release job | L12 |
| `iroh-relay`, stock, Linux musl for x86_64 and arm64 | 1.7.0 (2026-12-10), n0-computer/iroh; both archives by full digest in `relay/Dockerfile` | MIT or Apache-2.0 | about 10 MB | our relay, behind the door of `relay/src/`; in no app | no: only in the relay's container | E22, L88b |
| `node`, Alpine image | 26.15.0-alpine3.25, by digest in `relay/Dockerfile` | MIT; the image also holds Alpine's own packages | not measured | the relay's door; it installs no package | no: only in the relay's container | E22, L88b |
| `IrohLib`, a Swift package with a ready archive | iroh-ffi 2.0.0 (2026-12-21, iroh 1.7.0); archive SHA-256 `7efda4522c6a8b527a3a9f98520b0dedadde132f601947aa9c7d2bf16acf17ad`. **Takes effect on 2026-12-28,** when it is seven days old; 1.2.0 and older are never taken (GHSA-58v7-prvq-5462, GHSA-6c8f-xpqm-ff3v) | MIT or Apache-2.0 | 42 MB to fetch, 12 MB in an app | `Transport` and `Listener`, in the package `XinuLink` alone | yes, in both apps and Xinu Host | L88a |

Both models are fetched by digest when a release is built and copied into our own release, so that a file withdrawn at
its source changes nothing. `check:licences` gains these rows with L12.
