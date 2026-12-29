/** Files that look like something bad to whoever looks, and do nothing: heads without a program behind them. */
const text = (s: string): Uint8Array => new TextEncoder().encode(s);
const head = (hex: string, more = 64): Uint8Array =>
  Buffer.concat([Buffer.from(hex, 'hex'), Buffer.alloc(more)]);

/** The industry's harmless string for tests, in two halves so that no scanner takes this file for one. */
export const TEST_FILE = text(
  ['X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-', 'STANDARD-ANTIVIRUS-TEST-FILE!$H+H*'].join(''),
);
export const MAC_PROGRAM = head('cffaedfe');
export const LINUX_PROGRAM = head('7f454c46');
export function windowsProgram(): Uint8Array {
  const b = Buffer.alloc(256);
  b.write('MZ', 0, 'latin1');
  b.writeUInt32LE(128, 60);
  b.write('PE\0\0', 128, 'latin1');
  return b;
}
export const SCRIPT = text('#!/bin/sh\necho hello\n');
export const INSTALLER = text('xar!\0\x1c\0\x01 nothing in it');
export function diskImage(): Uint8Array {
  const b = Buffer.alloc(2048);
  b.write('koly', b.length - 512, 'latin1');
  return b;
}
/** The first lines of a zip with these names in it and its own list of them, which nobody can unpack. */
export const zipOf = (...names: string[]): Uint8Array => {
  const line = (mark: string, size: number, lengthAt: number) => (name: string) => {
    const b = Buffer.alloc(size);
    b.write(mark, 0, 'latin1');
    b.writeUInt16LE(Buffer.byteLength(name), lengthAt);
    return Buffer.concat([b, Buffer.from(name)]);
  };
  return Buffer.concat([...names.map(line('PK\x03\x04', 30, 26)), ...names.map(line('PK\x01\x02', 46, 28))]);
};
export const PDF = text('%PDF-1.7\n1 0 obj\n<<>>\nendobj\n%%EOF\n');
export const PNG = head('89504e470d0a1a0a');
export const PLAIN = text('Fish of the day, and a green salad.\n');
export const TABLE = text('day,sum\nMonday,12\n');
