import type {
  BotShareAnswer,
  NewBotAnswer,
  SharedBotAddRequest,
  SharedBotPreviewAnswer,
  SharedBotPreviewRequest,
} from '@xinu/proto';
import { type InParts, askForShared, previewShared, skillsShown } from '../../bots/share/in.ts';
import { shared } from '../../bots/share/link.ts';
import { shareOf, shownOf } from '../../bots/share/out.ts';
import { XinuError } from '../../errors.ts';
import type { Redactor } from '../../ports.ts';
import { type RouteInput, mount } from '../../routes.ts';
import { Visibility } from '../private.ts';

/** A bot for somebody else: what goes and what stays, a look at one that came, and the wish for it, which the owner signs. */
export function mountBotShare(o: InParts & { redactor: () => Redactor }): void {
  mount<RouteInput, BotShareAnswer>('GET /bots/{slug}/share', {
    handle(t, { params }, c) {
      const bot = o.roster.find(t, params['slug'] ?? '');
      const view = o.home().view(t);
      if (bot === null || view === null) throw new XinuError('not_found', 'no such bot');
      const seen = new Visibility(t, c.deviceId);
      const { bot: out, leftOut } = shareOf(t, {
        ...{ bot, view, now: o.clock.now(), redactor: o.redactor() },
        mayHear: (path) => seen.file(path),
      });
      return {
        status: 200,
        response: { bot: shownOf(out, skillsShown(out, o).skills), ...shared(out), leftOut },
      };
    },
  });
  // No change to the gateway, which would keep the answer: nothing of a stranger's text stays before the owner wants it.
  mount<RouteInput<SharedBotPreviewRequest>, SharedBotPreviewAnswer>('POST /shared-bots/preview', {
    handle: (_, { body }) => ({ status: 200, response: previewShared(body.text, o) }),
  });
  mount<RouteInput<SharedBotAddRequest>, NewBotAnswer>('POST /shared-bots', {
    handle: (t, { body }, c) => ({ status: 200, response: askForShared(t, o, body, c.deviceId) }),
  });
}
