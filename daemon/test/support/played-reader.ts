import { FakeReader } from './fake-reader.ts';

/** In the place of `src/vault/reader/local.ts`, by `reader-in-daemon.ts`. */
export const localReader = (): FakeReader => {
  const answer = process.env['XINU_TEST_READER'];
  return new FakeReader(() => (answer === undefined ? new Promise<string>(() => undefined) : answer));
};
