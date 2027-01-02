import type { LinkChoiceRequest, LinkMoreRequest, LinkView, SignedOperation } from '@xinu/proto';
import { XinuError } from '../../errors.ts';
import { type RouteInput, mount } from '../../routes.ts';
import type { Parts } from '../parts.ts';

const ok = (response: LinkView): { status: number; response: LinkView } => ({ status: 200, response });

/**
 * The page "Connection" (R-353, R-354, R-363). A device sends a choice over the way that it has tried with a signed
 * `/hello`; that this Mac is at the chosen relay as well is known from Xinu Host.
 */
export function mountLink(p: Parts): void {
  const { link, linkChanged: after } = p;

  mount<RouteInput, LinkView>('GET /link', { handle: (t) => ok(link.view(t)) });
  mount<RouteInput<LinkChoiceRequest>, LinkView>('PUT /link/choice', {
    handle: (t, { body }) => ok(link.choose(t, body.choice, body.rev)),
    after,
  });
  mount<RouteInput<LinkMoreRequest>, LinkView>('POST /link/more', {
    handle: (t, { body }) => ok(link.more(t, body.month, body.rev)),
    after,
  });
  mount<RouteInput<SignedOperation>, LinkView>('PUT /link/relay', {
    handle(t, _q, { signed }) {
      if (signed?.kind !== 'link_relay')
        throw new XinuError('approval_mismatch', 'the signature is for something else');
      const { url, billDay } = signed;
      return ok(
        link.relay(t, {
          ...(url === undefined ? {} : { url }),
          ...(billDay === undefined ? {} : { billDay }),
        }),
      );
    },
    after,
  });
}
