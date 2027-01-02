import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, extname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

/** LibreOffice, where a trial has put it (`second-program.sh`). Without it the tests of this kind are skipped. */
export const PROGRAM = process.env['SECOND_PROGRAM'];

/** Works out every formula on opening, whoever wrote the file, and trusts no value that is stored in it. */
const SETTINGS = `<?xml version="1.0" encoding="UTF-8"?>
<oor:items xmlns:oor="http://openoffice.org/2001/registry" xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
<item oor:path="/org.openoffice.Office.Calc/Formula/Load"><prop oor:name="OOXMLRecalcMode" oor:op="fuse"><value>0</value></prop></item>
</oor:items>`;
/** Fields parted by a comma, quotes, UTF-8, and each field kept as the text that it is (2), so that none is guessed at. */
const CSV = `CSV:44,34,76,1,${Array.from({ length: 10 }, (_, i) => `${i + 1}/2`).join('/')}`;

/**
 * Opens workbooks in the second program without a window, works them out anew and saves each one once as a workbook.
 * A file that it does not open is not in the answer.
 */
export async function savedAgain(files: ReadonlyMap<string, Buffer>): Promise<Map<string, Buffer>> {
  if (PROGRAM === undefined) throw new Error('SECOND_PROGRAM names no program');
  const folder = mkdtempSync(join(tmpdir(), 'second-'));
  try {
    const [profile, was, now] = ['profile', 'was', 'now'].map((f) => join(folder, f)) as [
      string,
      string,
      string,
    ];
    for (const f of [join(profile, 'user'), was, now]) mkdirSync(f, { recursive: true });
    writeFileSync(join(profile, 'user', 'registrymodifications.xcu'), SETTINGS);
    const paths = [...files].map(([name, bytes]) => {
      const path = join(was, name);
      writeFileSync(path, bytes);
      return path;
    });
    const madeOf = (path: string): string => join(now, `${basename(path, extname(path))}.xlsx`);
    const convert = async (some: readonly string[], how: readonly string[]): Promise<void> => {
      const options = ['--headless', '--norestore', '--nolockcheck', ...how];
      const to = ['--convert-to', 'xlsx:Calc MS Excel 2007 XML', '--outdir', now];
      const user = `-env:UserInstallation=${pathToFileURL(profile).href}`;
      await promisify(execFile)(PROGRAM ?? '', [user, ...options, ...to, ...some], {
        timeout: 300_000,
      }).catch((e: unknown) => {
        // It says so when it could not open one of them.
        if ((e as { code?: unknown }).code !== 1) throw e;
      });
    };
    const isCsv = (path: string): boolean => extname(path) === '.csv';
    for (const [some, how] of [
      [paths.filter((p) => !isCsv(p)), []],
      [paths.filter(isCsv), [`--infilter=${CSV}`]],
    ] as const) {
      if (some.length === 0) continue;
      await convert(some, how);
      // One that does not open ends the work on those behind it.
      for (const path of some) if (!existsSync(madeOf(path))) await convert([path], how);
    }
    return new Map(
      [...files.keys()].flatMap((name): [string, Buffer][] => {
        const path = madeOf(name);
        return existsSync(path) ? [[name, readFileSync(path)]] : [];
      }),
    );
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}
