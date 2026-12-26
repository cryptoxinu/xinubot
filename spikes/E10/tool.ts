import { execFile } from "node:child_process";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { inflateRawSync } from "node:zlib";

export interface Facts {
  fault?: string;
  /** Seconds of the processor and megabytes, of the worker alone. */
  cpu: number;
  peak: number;
  /** Seconds that passed. */
  wall: number;
  sizes?: [number, number][];
  [more: string]: unknown;
}
export interface Ran {
  facts: Facts;
  file(name: string): Buffer;
  json<T>(name: string): T;
}
export type Box = "strict" | "strict and fonts" | "no network" | "none";

const SYSTEM = `
(allow file-read*
  (subpath "/System") (subpath "/usr/lib") (subpath "/usr/share") (subpath "/Library/Apple") (subpath "/Library/Fonts")
  (literal "/") (literal "/dev/null") (literal "/dev/random") (literal "/dev/urandom"))
(allow file-read-metadata (path-ancestors (param "TOOL")) (path-ancestors (param "JOB")))
(allow file-read* (literal (param "TOOL")) (subpath (param "JOB")))
(allow file-write* (subpath (param "OUT")))
(allow file-write-data (literal "/dev/null"))
(allow process-exec (literal (param "TOOL")))
(allow sysctl-read)
(deny sysctl-read (sysctl-name-prefix "kern.proc"))
(deny process-info*)
(allow process-info* (target same-sandbox))`;
const PROFILES: Record<Exclude<Box, "none">, string> = {
  strict: `(version 1)(deny default)${SYSTEM}`,
  "strict and fonts": `(version 1)(deny default)${SYSTEM}
(allow mach-lookup (global-name "com.apple.fonts") (global-name "com.apple.FontObjectsServer"))
(allow iokit-open (iokit-user-client-class "IOSurfaceRootUserClient"))`,
  // For a reader of the system that needs its services: no network, no other program, no file of the owner.
  "no network": `(version 1)(allow default)(deny network*)
(deny process-exec*)(allow process-exec (literal (param "TOOL")))
(deny file-write*)(allow file-write* (subpath (param "OUT")) (literal "/dev/null"))
(deny file-read* (subpath (param "HOME")) (subpath "/Volumes"))
(allow file-read-metadata (path-ancestors (param "TOOL")) (path-ancestors (param "JOB")))
(allow file-read* (literal (param "TOOL")) (subpath (param "JOB")))`,
};

/** Runs one operation of the worker in a folder of its own, which is gone afterwards. */
export class Worker {
  readonly #tool: string;
  readonly #root: string;
  constructor(tool: string) {
    this.#tool = realpathSync(tool);
    this.#root = realpathSync(mkdtempSync(join(tmpdir(), "e10-")));
  }
  get root(): string {
    return this.#root;
  }
  close(): void {
    rmSync(this.#root, { recursive: true, force: true });
  }
  async run(
    operation: string,
    ask: object,
    files: Record<string, Buffer>,
    box: Box,
  ): Promise<Ran> {
    const job = mkdtempSync(join(this.#root, "job-"));
    const out = join(job, "out");
    mkdirSync(out);
    try {
      for (const [name, bytes] of Object.entries(files))
        writeFileSync(join(job, name), bytes);
      writeFileSync(join(job, "ask.json"), JSON.stringify(ask));
      const began = performance.now();
      const { said, status } = await this.#start([operation, job], box, {
        JOB: job,
        OUT: out,
      });
      const wall = (performance.now() - began) / 1000;
      const facts = {
        cpu: 0,
        peak: 0,
        ...lastLine(said, status),
        wall,
      } as Facts;
      const kept = join(this.#root, "kept");
      rmSync(kept, { recursive: true, force: true });
      cpSync(out, kept, { recursive: true });
      const held = new Map<string, Buffer>();
      const file = (name: string): Buffer => {
        const bytes = held.get(name) ?? readFileSync(join(kept, name));
        held.set(name, bytes);
        return bytes;
      };
      // What is asked for later is read now, as the next run clears the folder.
      for (const name of readdirSync(kept, { withFileTypes: true }))
        if (name.isFile()) file(name.name);
      return {
        facts,
        file,
        json: <T>(name: string) => JSON.parse(file(name).toString("utf8")) as T,
      };
    } finally {
      rmSync(job, { recursive: true, force: true });
    }
  }
  async ask(operation: string): Promise<Record<string, unknown>> {
    const { said, status } = await this.#start([operation], "none", {});
    return lastLine(said, status);
  }
  #start(
    args: string[],
    box: Box,
    places: Record<string, string>,
  ): Promise<{ said: string; status: string }> {
    const given = { TOOL: this.#tool, HOME: homedir(), ...places };
    const [file, all] =
      box === "none"
        ? [this.#tool, args]
        : [
            "/usr/bin/sandbox-exec",
            [
              ...["-p", PROFILES[box]],
              ...Object.entries(given).flatMap(([k, v]) => ["-D", `${k}=${v}`]),
              ...[this.#tool, ...args],
            ],
          ];
    return new Promise((done) => {
      const env = {
        PATH: "/usr/bin:/bin",
        HOME: homedir(),
        TMPDIR: tmpdir(),
        LANG: "en_US.UTF-8",
      };
      execFile(
        file,
        all,
        { env, timeout: 120_000, maxBuffer: 1e7 },
        (e, stdout, stderr) => {
          const why =
            e === null
              ? "ended"
              : `${e.signal ?? e.code ?? "fault"}: ${stderr.slice(-300)}`;
          done({ said: stdout, status: why });
        },
      );
    });
  }
}
function lastLine(said: string, status: string): Record<string, unknown> {
  const line = said.trim().split("\n").at(-1) ?? "";
  try {
    return JSON.parse(line) as Record<string, unknown>;
  } catch {
    return { fault: `it said nothing (${status})` };
  }
}

/** How two pictures of a page differ: the share of dots, and the largest step between two dots. */
export interface Difference {
  share: number;
  most: number;
}
/** A step that no eye sees and that a second drawing of the same page may have. */
export const STEP = 16;
export function difference(
  a: { bytes: Buffer; size: [number, number] },
  b: { bytes: Buffer; size: [number, number] },
  apart: (x: number, y: number) => boolean = () => false,
): Difference {
  if (a.size[0] !== b.size[0] || a.size[1] !== b.size[1])
    return { share: 1, most: 255 };
  const [x, y] = [inflateRawSync(a.bytes), inflateRawSync(b.bytes)];
  const [wide, high] = a.size;
  if (x.length !== wide * high * 3 || y.length !== x.length)
    return { share: 1, most: 255 };
  if (x.equals(y)) return { share: 0, most: 0 };
  let [count, most] = [0, 0];
  for (let i = 0; i < x.length; i += 3) {
    const step = Math.max(
      Math.abs((x[i] ?? 0) - (y[i] ?? 0)),
      Math.abs((x[i + 1] ?? 0) - (y[i + 1] ?? 0)),
      Math.abs((x[i + 2] ?? 0) - (y[i + 2] ?? 0)),
    );
    if (step === 0) continue;
    const dot = i / 3;
    if (apart(dot % wide, Math.floor(dot / wide))) continue;
    most = Math.max(most, step);
    if (step > STEP) count++;
  }
  return { share: count / (wide * high), most };
}
