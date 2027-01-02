import type { NewBotAnswer, NewBotRequest, StartersAnswer } from '@xinu/proto';
import { type OwnBotParts, askForBot, starterBots } from '../../bots/own-bot.ts';
import { type RouteInput, mount } from '../../routes.ts';

/** A bot that the owner makes in an app: the ones to begin from, and the wish, which holds when it is signed. */
export function mountNewBots(o: OwnBotParts): void {
  mount<RouteInput, StartersAnswer>('GET /starters', {
    handle: () => ({ status: 200, response: { starters: starterBots() } }),
  });
  mount<RouteInput<NewBotRequest>, NewBotAnswer>('POST /bots', {
    // Whether a plan can be used here is known only when its program has been looked at.
    prepare: async ({ body: { only } }) => void (only === undefined ? null : await o.agents()?.known()),
    handle: (t, { body }, c) => ({ status: 200, response: askForBot(t, o, body, c.deviceId) }),
  });
}
