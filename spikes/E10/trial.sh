#!/bin/bash
# Builds the worker, runs the spike, and packs what the locked host needs. Run it from the root of the repository, on a
# Mac that is thrown away: it locks the screen at the end. $OUT gets the results.
set -uo pipefail
out="${OUT:?}"; here=spikes/E10; made=$(mktemp -d); trap 'rm -rf "$made"' EXIT
fail=0
sw_vers; sysctl -n machdep.cpu.brand_string hw.ncpu hw.memsize
xcrun swiftc -O -swift-version 5 -target "$(uname -m)-apple-macosx27.0" -o "$made/e10" "$here"/worker/*.swift || exit 1
node --test "$here/spike.test.ts" || fail=1
node --input-type=module -e '
  import { createRequire } from "node:module"; import { cpSync, mkdirSync } from "node:fs"; import { dirname, join } from "node:path"
  const [to] = process.argv.slice(1), tools = createRequire(join(process.cwd(), "tools/package.json")), daemon = createRequire(join(process.cwd(), "daemon/package.json"))
  const { build } = await import(tools.resolve("esbuild"))
  await build({ entryPoints: ["spikes/E10/run.ts"], outfile: join(to, "run.mjs"), bundle: true, platform: "node", format: "esm", target: "node26",
    banner: { js: "import { createRequire as again } from \"node:module\"; const require = again(import.meta.url);" }, external: ["@napi-rs/canvas"],
    nodePaths: ["daemon/node_modules"] })
  const pdf = dirname(daemon.resolve("pdfjs-dist/package.json"))
  for (const name of ["cmaps", "standard_fonts", "wasm"]) cpSync(join(pdf, name), join(to, name), { recursive: true })
' "$made" || exit 1
cp "$here/locked.sh" "$made/"
tar -czf "$out/e10-locked.tar.gz" -C "$made" .
began=$(date '+%Y-%m-%d %H:%M:%S')
node "$made/run.mjs" --tool "$made/e10" --out "$out" --chrome --keep --lock || fail=1
# What the sandbox refused, for the choice of the box.
log show --start "$began" --style compact --predicate 'eventMessage CONTAINS "e10(" AND eventMessage CONTAINS "deny"' 2>/dev/null |
  sed -E 's/^.*deny\([0-9]+\) //; s/\/private\/var\/[^ ]*/PLACE/g' | sort | uniq -c | sort -rn | head -60 > "$out/denied.txt"
cat "$out/denied.txt"
exit $fail
