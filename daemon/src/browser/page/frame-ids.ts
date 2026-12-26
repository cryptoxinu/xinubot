import type { CDPSession, Frame, Page } from 'playwright-core';

/** The session of a frame of another site. Any other one is `within` that of the page, and the library says so. */
export const sessionOf = (f: Frame): Promise<CDPSession | 'within'> =>
  f
    .page()
    .context()
    .newCDPSession(f)
    .catch((e: unknown) => {
      if (e instanceof Error && e.message.includes('does not have a separate CDP session')) return 'within';
      throw e;
    });

interface Tree {
  frame: { id: string };
  childFrames?: Tree[];
}
const idsIn = ({ frame, childFrames = [] }: Tree): string[] => [frame.id, ...childFrames.flatMap(idsIn)];

/** The names that Chrome has for every frame of a page, those of other sites and what is in them too. */
export async function frameIdsOf(page: Page): Promise<ReadonlySet<string>> {
  const all = page.frames().map(async (f): Promise<string[]> => {
    const session = f === page.mainFrame() ? await page.context().newCDPSession(page) : await sessionOf(f);
    if (session === 'within') return [];
    try {
      return idsIn((await session.send('Page.getFrameTree')).frameTree);
    } finally {
      await session.detach().catch(() => undefined);
    }
  });
  // One frame that has just gone says nothing of the others.
  const said = await Promise.all(all.map((ids) => ids.catch((): string[] => [])));
  return new Set(said.flat());
}
