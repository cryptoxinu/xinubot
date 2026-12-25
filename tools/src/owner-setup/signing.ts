import { execFileSync } from 'node:child_process';
import { X509Certificate, createPrivateKey, createPublicKey, randomBytes } from 'node:crypto';
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** The one of macOS: what it packs, the `security` of macOS can read. */
const OPENSSL = '/usr/bin/openssl';
const run = (args: readonly string[], input = ''): Buffer =>
  execFileSync(OPENSSL, args, { input, stdio: ['pipe', 'pipe', 'pipe'] });

/** A key that never leaves this folder but in the packed file for GitHub, and the request that Apple signs. */
export interface Request {
  keyFile: string;
  requestFile: string;
}

/** Makes both, or takes those that an earlier try has left. */
export function requestIn(folder: string, name: string): Request {
  const keyFile = join(folder, `${name}.key`);
  const requestFile = join(folder, `${name}.certSigningRequest`);
  if (!existsSync(keyFile) || !existsSync(requestFile)) {
    const args = ['req', '-new', '-newkey', 'rsa:2048', '-nodes', '-sha256', '-subj', `/CN=Xinu Bot ${name}`];
    run([...args, '-keyout', `${keyFile}.new`, '-out', requestFile]);
    // The key comes last under its name, so that half a pair is never taken for one.
    renameSync(`${keyFile}.new`, keyFile);
  }
  return { keyFile, requestFile };
}

const spki = { type: 'spki', format: 'der' } as const;
export function belongsTo(certificate: X509Certificate, r: Request): boolean {
  const own = createPublicKey(createPrivateKey(readFileSync(r.keyFile))).export(spki);
  return certificate.publicKey.export(spki).equals(own);
}

export const teamOf = (c: X509Certificate): string => /^OU=([A-Z0-9]{10})$/m.exec(c.subject)?.[1] ?? '';

/** The certificate with its key, as the workflows take it: base64 of a .p12 file, and its password. */
export function packed(folder: string, c: X509Certificate, r: Request): { file: string; password: string } {
  const [pem, out] = [join(folder, 'certificate.pem'), join(folder, 'packed.p12')];
  const password = randomBytes(24).toString('hex');
  try {
    writeFileSync(pem, c.toString(), { mode: 0o600 });
    run(['pkcs12', '-export', '-inkey', r.keyFile, '-in', pem, '-out', out, '-passout', 'stdin'], password);
    return { file: readFileSync(out).toString('base64'), password };
  } finally {
    rmSync(pem, { force: true });
    rmSync(out, { force: true });
  }
}
