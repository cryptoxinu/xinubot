import type { ErrorCode } from '@xinu/proto';

/** Thrown for an answer of the vault that names a code. */
export class VaultRefusal extends Error {
  readonly code: ErrorCode;
  constructor(message: string, code: ErrorCode = 'needs_device') {
    super(message);
    this.code = code;
  }
}
