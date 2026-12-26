import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

/**
 * The scripts of a form as a viewer runs them: pdf.js, which Firefox has, with its own library of functions for forms, in
 * its own box. It is the judge from outside for all that we work out, as nothing of ours is in it. Only forms of the tests
 * come here: what ships runs no script of any form.
 */
interface FieldObject {
  id: string;
  type: string;
  value?: unknown;
}
interface Sandbox {
  create(data: object): void;
  dispatchEvent(event: object): void;
  nukeSandbox(): void;
}
interface Told {
  id?: string;
  siblings?: string[] | null;
  command?: string;
  value?: unknown;
  formattedValue?: unknown;
}

const textOf = (value: unknown): string =>
  typeof value === 'string' || typeof value === 'number' ? String(value) : '';

export interface Viewed {
  /** What it saves. */
  held: string;
  /** What it shows. */
  shown: string;
}
/** Types these values one after the other, and gives what each field with a text then holds and shows. */
export async function typedInViewer(
  bytes: Buffer,
  typed: Readonly<Record<string, string>>,
): Promise<Map<string, Viewed>> {
  const all = globalThis as Record<string, unknown>;
  for (const name of ['DOMMatrix', 'Path2D', 'ImageData']) all[name] ??= class Nothing {};
  // @ts-expect-error The worker has no types. It is only handed on.
  all['pdfjsWorker'] ??= await import('pdfjs-dist/legacy/build/pdf.worker.mjs');
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  // @ts-expect-error Nor has the box.
  const { QuickJSSandbox } = (await import('pdfjs-dist/legacy/build/pdf.sandbox.mjs')) as {
    QuickJSSandbox: (folder: string) => Promise<Sandbox>;
  };
  const task = getDocument({ data: new Uint8Array(bytes), verbosity: 0 });
  const pdf = await task.promise;
  const objects = (await pdf.getFieldObjects()) as unknown as Map<string, FieldObject[]>;
  const now = new Map<string, Viewed>();
  const names = new Map<string, string>();
  for (const [name, list] of objects)
    for (const o of list) {
      names.set(o.id, name);
      if (o.type === 'text') now.set(name, { held: textOf(o.value), shown: textOf(o.value) });
    }
  const said: string[] = [];
  all['window'] = {
    ...{ URL, console, setTimeout, clearTimeout, setInterval, clearInterval },
    alert: (text: string) => void said.push(text),
    CustomEvent: class {
      readonly detail: Told;
      constructor(_: string, o: { detail: Told }) {
        this.detail = o.detail;
      }
    },
    dispatchEvent: ({ detail }: { detail: Told }) => {
      if (detail.command === 'error') said.push(String(detail.value));
      const name = names.get(detail.id ?? '');
      const field = name === undefined ? undefined : now.get(name);
      if (name === undefined || field === undefined || detail.value === undefined) return;
      const held = textOf(detail.value);
      now.set(name, { held, shown: detail.formattedValue == null ? held : textOf(detail.formattedValue) });
    },
  };
  const folder = join(dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json')), 'wasm');
  // The box is fetched as in a browser. Here it is a file of the package, and nothing else can be asked for.
  const fetched = globalThis.fetch;
  globalThis.fetch = () =>
    Promise.resolve(
      new Response(readFileSync(join(folder, 'quickjs-eval.wasm')), {
        headers: { 'content-type': 'application/wasm' },
      }),
    );
  const box = await QuickJSSandbox(`${pathToFileURL(folder).href}/`).finally(() => {
    globalThis.fetch = fetched;
  });
  try {
    box.create({
      ...{ objects, calculationOrder: await pdf.getCalculationOrderIds() },
      appInfo: { platform: 'linux', language: 'en-US' },
      docInfo: { actions: await pdf.getJSActions(), numPages: pdf.numPages, title: '', URL: '' },
    });
    for (const [name, value] of Object.entries(typed)) {
      const id = objects.get(name)?.find((o) => o.type === 'text')?.id;
      assert.ok(id !== undefined, name);
      const event = { id, name: 'Keystroke', value, willCommit: true, commitKey: 1 };
      box.dispatchEvent({
        ...event,
        selStart: value.length,
        selEnd: value.length,
        change: '',
        keyDown: false,
      });
    }
  } finally {
    box.nukeSandbox();
    await task.destroy();
  }
  assert.deepEqual(said, [], 'the viewer has nothing to complain about');
  return now;
}
