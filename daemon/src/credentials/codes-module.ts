import type { Operation, SignedOperation } from '@xinu/proto';
import { type CodeReader, registerCodeRule } from '../connectors/shared/codes.ts';
import { XinuError } from '../errors.ts';
import type { DaemonModule } from '../host.ts';
import { type RouteInput, mount } from '../routes.ts';
import { CodeSources } from './codes.ts';

declare module '../host.ts' {
  interface PortMap {
    signInCodes: Pick<CodeSources, 'read' | 'mark' | 'find'>;
    /** The codes in the owner's texts, where a Mac of theirs gives them. */
    textCodes: CodeReader;
  }
}

/** Reads the code of a sign-in where the owner has signed that it may be read (L18b, R-492). */
export function codesModule(): DaemonModule {
  return {
    name: 'credentials_codes',
    core: false,
    requires: ['audit'],
    wire(h) {
      const sources = new CodeSources({
        ...{ clock: h.clock, log: h.log, store: () => h.store, audit: () => h.port('audit') },
        readers: () => [h.optional('mail')?.codes, h.optional('textCodes')].filter((x) => x != null),
      });
      registerCodeRule(sources);
      h.provide('signInCodes', sources);

      mount<RouteInput<SignedOperation>, object>('POST /accounts/{id}/code-source', {
        handle(t, { params, body }, c) {
          const { signed } = c;
          if (signed?.kind !== 'code_source')
            throw new XinuError('approval_mismatch', 'the signature is for another kind of act');
          sources.accept(t, params['id'] ?? '', signed, body.authority, c.deviceId);
          return { status: 200, response: {} };
        },
      });
      mount<RouteInput<Operation>, object>('DELETE /accounts/{id}/code-source', {
        handle(t, { params }, c) {
          sources.stop(t, params['id'] ?? '', c.deviceId);
          return { status: 200, response: {} };
        },
      });
    },
  };
}
