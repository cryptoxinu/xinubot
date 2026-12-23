# Dependencies

Every direct dependency, with the reason for a version that is not the newest. The test `deps.policy` compares this file
with the manifests. A version must be at least seven days old; an exception names here the vulnerability it fixes.

## Toolchain

| Tool | Version | Note |
|---|---|---|
| Node | 26.15.0 | LTS. Pinned in `.node-version` and `engines`. |
| pnpm | 11.29.1 | Pinned in `packageManager`. Not 12: it ships as a native program that an older pnpm cannot switch to, so a clean clone would need a manual step. |
| TypeScript | 6.0.3 | Not 7: `typescript-eslint` 8.76.0 accepts versions below 6.1 only. |
| Runner image | `ubuntu-24.04`, `xcode-27` | Hosted. `xcode-27` runs macOS 27.0.1. |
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
| `ajv` | 8.20.0 | MIT | `pnpm codegen`, for the validators in `proto/gen/ts/`; in the daemon, the shape of a model's structured answer (L04) | yes | L01 | 2026-12-23 |
| `esbuild` | 0.28.2 | MIT | `pnpm build` | no | L00 | 2026-12-23 |
| `eslint` | 10.17.0 | MIT | `pnpm lint` | no | L00 | 2026-12-23 |
| `prettier` | 3.10.3 | MIT | `pnpm lint` | no | L00 | 2026-12-23 |
| `typescript` | 6.0.3 | Apache-2.0 | `pnpm typecheck` | no | L00 | 2026-12-23 |
| `typescript-eslint` | 8.76.0 | MIT | `pnpm lint` | no | L00 | 2026-12-23 |
| `yaml` | 2.9.1 | ISC | the checks in `tools/src/` | no | L00 | 2026-12-23 |
| `zod` | 4.6.7 | MIT | a peer of the `@ai-sdk` packages; nothing of ours imports it | yes | L04 | 2026-12-23 |
