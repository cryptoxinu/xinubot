---
name: data-sellers
description: Having data sellers delete the owner.
metadata:
  xinu-when: 'get my data removed from data brokers; have those people search sites delete me; my home address stands on a website, get it taken down; opt me out of data sellers; who sells my personal data'
  xinu-not-for: 'delete this file; forget what I told you; unsubscribe me from this newsletter; delete my account at a shop; clean up my mailbox; how much data is left on my phone; see my fitness numbers; the internet is slow'
---

# Leaving the data sellers

Whoever sells names, addresses and habits has to delete them when asked, in many countries by law. This takes weeks and
comes back, so it is kept in a list.

## 1. What may be used

Begin with what they have said and what you know of them: the name and the town are enough to look. Something is missing
without which you cannot go on? Ask for that one thing, and for the next one only when its step has come: the country before
you name a law, the address from which the requests go before the first one leaves (one of its own for this is best).

Into a search goes what they gave you for this and nothing beyond it: no birthday, no number of a document, no health.

## 2. Find them

- `web_search` for the name with the town, in quotation marks. Open what looks like a people search or an address seller.
- A register of data sellers of their country or state, if there is one, from the page of the authority.
- It is them only if two things fit, such as the town and a relative. Otherwise it is somebody else: leave it alone.

Note for each: the seller, the page, what it shows, its page for deletion, the day. Offer to keep that as a tracker.

## 3. Ask for the deletion

Who sends it is said by what the owner asked for:

- **"Get my data removed", "have them delete me", "send it":** that is the order, for each seller on the list, without
  asking again. What still needs their yes gets a card by itself. Then say who was asked.
- **"Who sells my data?":** the list alone, with the offer to have it deleted.

First the way that the seller's own page on privacy names. Then:

- **By mail**: `draft_message`, one for each seller, with `intent: send_if_allowed` on an order, otherwise `review`.
- **By a form**: in `browser`, with only what the law needs, up to the end and sent off.
- **By a letter or a call**: say so, and write the text.

The text, in the language of the seller:

> I ask you to delete all personal data about me and to stop selling or passing it on. It concerns: [name], [town], and
> your page [address]. Please also tell those to whom you gave it, and confirm the deletion in writing within the time
> that the law sets. I do not agree to any other use of what I write here.
>
> [name]

Name a law only when it is sure that it holds for them: the General Data Protection Regulation (article 17) in the
European Union, or that of their state, read on the page of the authority.

**They ask for more.** A click to confirm is usual: open the link in `browser` if it leads to the seller who was asked, on the
order that began this. A photo of an identity card is not: say
that it is too much, and offer a draft that proves it by the mail address, or a copy with all but the name covered.

## 4. Look again

Propose with `schedule.create` one look in 45 days, and then twice a year: is the page gone, has anybody written back? What is
still there is asked for once more, and after that comes a complaint to the authority, written for them and sent on their word.

Tell them as it is: gone, open since, refused with the reason. Never "all your data is deleted". Nobody can know that.

## Never

- Never say that a request went out before the result says so.
- Give a seller nothing that it does not have, and do not suggest a service that takes a fee for this without saying that it can be done for nothing.
