/**
 * Whether a bot may pay with a card that the owner keeps (L83). It opens when one real purchase of a small thing that the
 * owner wanted went through under "Ask me" and one under "Always", each paid once with its receipt in the chat, and a search
 * of the database, the logs and the requests to the model of both found no number of the card.
 */
export const CHECKOUT = { open: false };
