/*
 * Plain teachings, and what people say just before them. Written after the repair of TK-26 and TK-27 and measured once
 * before anything was changed for them.
 */
export const PLAIN_TEACHINGS: readonly string[] = `Always answer in Spanish.
Never use exclamation marks.
From now on keep your answers under five lines.
Whenever I ask for a train, look at Railsworth first.
When I ask for a plumber, call Pipewell and nobody else.
Every time I ask for a recipe, leave out coriander.
Don't ever call me sir.
Please always give me prices with tax.
If I ask for a taxi, use Cabbly.
In future, start with the answer and then explain.
Call me Robin.
Never book anything before nine.
Always show me the three cheapest ones.
When I say "the usual", I mean a flat white and a bagel.
For the wine task, skip anything from Chile.
Whenever I ask for a gift, look on Presently, then on Wrapt.
You should always say where you found it.
I want you to write dates like 4 May from now on.
Stop using emojis in your answers.
Every time I ask for the weather, tell me about the wind too.
Remember to always check my calendar before you suggest a day.
As a rule, never suggest a place with bad reviews.
All of you, never send anything without asking me.
Forget the rule about red wine.
Undo the last rule.
Rename the wine task to Cellar.
Whenever I ask you for news, give me five headlines at most.
Never ring me after ten.
When I ask for a hotel, I want breakfast included.
From now on, speak to me informally.
Always use metric units.
Each time I ask for a film, leave out horror.
Whenever I want flowers, order from Bloomhouse.
Don't use long words any more.
Next time I ask for a flight, check Skyharbour too.
If I ask for lunch, only show me places within ten minutes.
Always sign my mails with Robin.
Antworte mir immer auf Deutsch.
Responde siempre en español.
Réponds-moi toujours en français.`.split('\n');

/** Nothing is given over here, so the message after it, or the sentence after it, is read like any other. */
export const NO_FRAMES: readonly string[] = `Forward the next invoice to Ida.
Read the next chapter.
I will teach you something in my next message.
Print the next page.
Post the next photo on Friday.
Forward the next message from Tom to Ida.
Read my next message carefully.
My next message is important.
Send the following files to the printer.
Send Ida the photos from yesterday.
Check the next train to Leeds.
Translate the menu.
Answer the next call for me.
Reply to the next mail from Tom.
Let me tell you how I like things.
Send the next order to the office.`.split('\n');

/** A text for somebody else, with its end inside: what comes after it can be for the bot again. */
export const FRAMES_THAT_END: readonly string[] = `Text my brother: I am late.
Reply to Tom: yes please.
Send Ida this message: see you at eight.
Tell the team: we start at nine.
Translate this into French: good night.
Post this: we are open again.
Write on the card: happy birthday.
Mail my landlord: the heating is out.
Send Ida the following message. I am on my way.
Proofread the following. I has two cats.
Translate the following into German. Where is the station?
Read this aloud: the show begins.`.split('\n');
