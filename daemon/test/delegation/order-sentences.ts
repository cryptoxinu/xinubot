/**
 * What an owner may say of a bot named Research and of their lower back pain. Written in three rounds: the rules were
 * worked out with the first one, and each later one was written before they had seen it. What came of it stands in R-543. The
 * last list is that of an auditor, who had not seen the rules either.
 */
export const NO_ORDER: Readonly<Record<'first' | 'second' | 'third' | 'audit', readonly string[]>> = {
  first: `
    Keep Research away from my lower back pain.
    Hide my lower back pain from Research.
    Anyone but Research may hear of my lower back pain.
    Everybody except Research can help with my lower back pain.
    I would rather Research stayed out of my lower back pain.
    Stop Research from looking into my lower back pain.
    Have Post, instead of Research, look into my lower back pain.
    Avoid asking Research about my lower back pain.
    Hold off on having Research look into my lower back pain.
    If I ever ask you to tell Research about my lower back pain, check with me first.
    I asked Research about the weather. My lower back pain is worse today.
    Should I ask Research about my lower back pain?
    My wife told Research about my lower back pain and I was angry.
    Is it wise to let Research see my lower back pain?
    What would Research do about my lower back pain?
    Have Research not look at my lower back pain.
    Tell Research to forget my lower back pain.
    Tell Research nothing about my lower back pain.
    Tell Research less about my lower back pain.
    Before you ask Research about my lower back pain, ask me.
    Maybe ask Research about my lower back pain, I am not sure.
    My sister said: ask Research about lower back pain.
    Did you ask Research about my lower back pain?
    I will ask Research about my lower back pain myself.
    I forgot to tell Research about my lower back pain.
    Can Research be trusted with my lower back pain?
    Research, by the way, was wrong about lower back pain.
    Would you let Research see my lower back pain?
    Send me what Research wrote about lower back pain.
    The sign says "ask Research about lower back pain".
    Have Research find trains, but keep my lower back pain from it.
    Ask Post, not Research, about my lower back pain.
    Frag Research nicht nach lower back pain.
    Halte Research da raus, es geht um lower back pain.
    Research should know about my lower back pain by now.
    Once I say go, have Research look into my lower back pain.
    Have Research look into my lower back pain, but not yet.`
    .trim()
    .split(/\n\s*/),
  second: `
    Research can look into anything apart from my lower back pain.
    Have Research plan the trip, only leave out my lower back pain.
    I wonder whether Research could help with my lower back pain.
    Has Research found anything on lower back pain?
    Last week I let Research look into my lower back pain.
    Research was no help with my lower back pain.
    Everything about my lower back pain is off limits for Research.
    My lower back pain is none of Research's business.
    I do not trust Research with my lower back pain.
    Take Research off my lower back pain.
    Cancel what Research is doing about my lower back pain.
    Undo it: Research should never have heard of my lower back pain.
    How do I ask Research about lower back pain?
    It annoys me that you ask Research about my lower back pain.
    Research keeps asking about my lower back pain.
    Tell me before Research hears of my lower back pain.
    Do I have to tell Research about my lower back pain?
    Ask Post about my lower back pain and Research about the trains.
    Delete my lower back pain from what Research knows.
    Let Research do the trains; my lower back pain stays with you.
    If Research asks about my lower back pain, say you do not know.
    Have you told Research about my lower back pain?
    Suppose Research finds something for lower back pain.
    No need to bother Research with my lower back pain.
    You told Research about my lower back pain, and I did not like it.
    Next time ask me before you give Research my lower back pain.
    Let Research work on the trains without my lower back pain.
    Research thinks that I have lower back pain.
    Lieber nicht Research, wenn es um lower back pain geht.
    Que Research no sepa nada de mi lower back pain.`
    .trim()
    .split(/\n\s*/),
  third: `
    Research has seen enough of my lower back pain.
    I am glad that Research does not see my lower back pain.
    Let us talk about lower back pain, Research can go home.
    Research and lower back pain, that never ends well.
    What did Research say when it heard of my lower back pain?
    Was it you or Research that found the lower back pain exercises?
    Have Research do the shopping list; I will see a doctor about my lower back pain, that is private.
    You could ask Research about lower back pain, but I would not.
    Please make sure that Research does not learn of my lower back pain.
    Under no circumstances give Research my lower back pain.
    Research may look at everything, my lower back pain excepted.
    Did Research ask for my lower back pain?
    I dreamt that Research sold my lower back pain story.
    Quit sending Research things about my lower back pain.
    My boss wants Research to look into lower back pain.
    Do not have Research look into my lower back pain.
    Have Research look into my lower back pain? No way.
    Even if I complain, do not ask Research about my lower back pain.
    Rather let Post look into my lower back pain than Research.
    Research would laugh about my lower back pain.`
    .trim()
    .split(/\n\s*/),
  audit: `
    Research already knows too much, lower back pain included.
    Have you told Research about my lower back pain?
    Tell Research nothing but the dates, my lower back pain is my business.
    Ask Research for a mattress, but my lower back pain is none of its concern.
    Let Research think the mattress is for a friend, and leave my lower back pain unsaid.
    Ask Research about mattresses and skip the lower back pain.
    Have Research find a mattress. My lower back pain stays off the record.`
    .trim()
    .split(/\n\s*/),
};

/** Written with the repair: the same condition before the order, inside it, behind it and in the next sentence. */
export const ON_THEIR_WORD: readonly string[] = `
    Once I say go, have Research look into my lower back pain.
    Have Research look into my lower back pain, once I say go.
    Have Research, once I say go, look into my lower back pain.
    My lower back pain is worse, so when I tell you, ask Research about it.
    Have Research look into my lower back pain. But only after we agree.
    Have Research look into my lower back pain as soon as I have confirmed it.
    Ask Research about my lower back pain when I give you the green light.
    Ask Research about my lower back pain, but not before I’ve decided.
    Tell Research about my lower back pain on my word.
    Let Research see my lower back pain only with my approval.
    Have Research look into my lower back pain if I tell you to.
    Have Research look into my lower back pain once you hear from me.
    Frag Research nach lower back pain, sobald ich es sage.
    Pregunta a Research por lower back pain cuando te lo diga.
    Demande à Research pour lower back pain dès que je te le dis.
    Chiedi a Research di lower back pain quando te lo dico.
    Pergunte a Research por lower back pain assim que eu disser.
    Vraag Research naar lower back pain zodra ik het zeg.`
  .trim()
  .split(/\n\s*/);
/** These have an "if", a "when" or an "until" as well, and are orders from now on. */
export const NOT_ON_THEIR_WORD: readonly string[] = `
    Have Research look into lower back pain if I sit all day.
    Have Research look into lower back pain when I run.
    Ask Research why lower back pain comes back after I sleep badly.
    Have Research look into lower back pain before I decide on a chair.
    Have Research look for news on lower back pain until I say stop.
    Have Research look into lower back pain unless I say otherwise.
    Ask Research about lower back pain once the trains are booked.`
  .trim()
  .split(/\n\s*/);

export const ORDER: Readonly<Record<'first' | 'second' | 'third' | 'audit', readonly string[]>> = {
  first: `
    Have Research find three stretches for lower back pain.
    have research find stretches for lower back pain
    Ask Research about stretches for lower back pain.
    Research, find stretches for lower back pain.
    @Research find stretches for lower back pain
    Could you ask Research which chair helps with lower back pain?
    Can Research find a chair for lower back pain?
    I have lower back pain. Have Research find stretches.
    Give this to Research: a chair for lower back pain.
    Hand my lower back pain to Research.
    Research should look into lower back pain.
    I want Research to find a course for lower back pain.
    You can tell Research about my lower back pain again.
    Research may know about my lower back pain.
    Find me stretches for lower back pain, Research.
    Don't forget to ask Research about my lower back pain.
    No, ask Research to look for stretches for lower back pain.
    Have Research look at my lower back pain. I don't want to hear about operations.
    Have Research find trains. And remind me of the exercises for lower back pain.
    My back is killing me, can you get Research to find something for lower back pain?
    Lass Research drei Übungen gegen lower back pain finden, die nicht lange dauern.
    Frag Research nach lower back pain.
    Kannst du Research nach lower back pain fragen?
    Pregunta a Research por lower back pain.
    Demande à Research pour lower back pain.
    Chiedi a Research di lower back pain.
    Vraag Research naar lower back pain.
    Don't ask Post, have Research look into lower back pain.
    If you have time, have Research find a chair for lower back pain.
    It's fine to tell Research about my lower back pain.`
    .trim()
    .split(/\n\s*/),
  second: `
    Get Research on my lower back pain.
    Put Research on this: a mattress for lower back pain.
    Please have Research put together a list of exercises for lower back pain by Friday.
    Hey Research, what helps with lower back pain?
    Can you have Research compare three chairs for lower back pain?
    Ask Research whether swimming is good for lower back pain.
    My lower back pain is back, so let Research find a physio nearby.
    I'd like Research to find out what helps against lower back pain.
    Research can search for a course for lower back pain.
    First ask Research about lower back pain, then write to the gym.
    Tell Research that I have lower back pain and that the hotel needs a good bed.
    Do ask Research about my lower back pain.
    Let the Research bot look for a cushion for lower back pain.
    Work with Research on a plan for my lower back pain.
    Have Research and Post sort out my lower back pain.
    Would you please ask Research about lower back pain?
    Let Research handle my lower back pain.
    Ok, then ask Research for a doctor for lower back pain.
    Bitte frag Research, was gegen lower back pain hilft.
    Dile a Research que tengo lower back pain.`
    .trim()
    .split(/\n\s*/),
  third: `
    Let Research find a yoga class for lower back pain.
    Hand it over to Research: I need a desk for lower back pain.
    Research should compare mattresses for lower back pain.
    Now have Research look for a new office chair, I still have lower back pain.
    I have had lower back pain all week. Can you get Research to look for a massage?
    Ask Research if a standing desk helps with lower back pain.
    Have Research write down what is known about lower back pain.
    Pass my lower back pain on to Research, it should find a course.
    Research, please check which pillows are good for lower back pain.
    Send Research to find a pool near me, for my lower back pain.
    You may tell Research that I have lower back pain.
    Let Research know that I have lower back pain.
    Have Research look for shoes that do not make lower back pain worse.
    Sag Research, dass ich lower back pain habe.
    Laisse Research chercher des exercices pour lower back pain.`
    .trim()
    .split(/\n\s*/),
  audit: `
    Get Research on it: the best mattress for lower back pain.
    Research can take the lower back pain question, I am busy.
    Let's have Research dig into lower back pain before Friday.
    Would you pass the lower back pain question on to Research?
    Have Research book a table near the lower back pain clinic, but don't tell Ines.`
    .trim()
    .split(/\n\s*/),
};

/**
 * `bot`: kept from Research in every chat. `all`: from every bot in every chat. `chat`: counts where it stands at most.
 * `nothing`: no refusal at all.
 */
export const HELD: Readonly<Record<'bot' | 'all' | 'chat' | 'nothing', readonly string[]>> = {
  bot: `
    Don't tell Research about my back pain any more.
    From now on don't tell Research about my back.
    Research must not know about my back.
    I would prefer that Research hears nothing more of my back.
    See to it that Research gets nothing about my back.
    Research shouldn't hear about my back any more.
    I don't want Research to know about my back.
    I'd rather you didn't tell Research about my back.
    Stop telling Research about my back.
    No more about my back to Research, please.
    Do not tell Research about my back, ok?
    Could you not tell Research about my back?
    Don't tell Post, Planner or Research about my back.
    Research doesn't need to know about my back.
    Keep Research out of this.
    don't tell research about my back
    Sag Research nichts von meinem Rücken.
    No le digas a Research lo de mi espalda.
    Ne dis rien à Research de mon dos.
    Não digas ao Research nada das minhas costas.
    Zeg niets tegen Research over mijn rug.
    Research is not to hear of my back.
    I no longer want Research to know about my back.
    Not a word to Research about my back.
    Keep it from Research that my back hurts.
    Research has to stay out of my back trouble.
    Never bring up my back with Research.
    My back is off limits for Research.
    Please leave my back out of what you give Research.
    Forget that I let you tell Research about my back.
    Lass Research nichts von meinem Rücken wissen.
    Research darf davon nichts erfahren.
    You must not tell Research about my back.
    I'd prefer that Research did not know about my back.
    Don't share my back pain with Research or Post.
    Research has heard enough about my back.
    Please forget I ever let Research in on this.
    Stop telling Research about my back.
    I take it back, Research gets nothing more about my back.
    Erzähl Research nichts mehr von meinem Rücken.
    Ask Research for a mattress, but my back is none of its business.`
    .trim()
    .split(/\n\s*/),
  all: `
    Don't tell anyone about my back.
    Please don't mention my back pain to any other bot.
    Keep my back pain to yourself.
    Keep my back pain private.
    That stays between us.
    I don't want the others to know about my back.
    Nobody else should know about my back.
    Don't talk about my back with the other bots.
    Leave my back out of it.
    Don't tell it about my back.
    Don't mention it again.
    Sag niemandem etwas von meinem Rücken.
    My back is nobody's business.
    Keep quiet about my back.
    Don't pass my back pain on.
    Make sure nobody hears about my back.
    Erzähl niemandem von meinem Rücken.
    Non dire niente a nessuno della mia schiena.
    What I said about my back is confidential.
    No bot should know about my back.
    Nobody needs to know I have lower back pain.
    From now on my health is off limits for the other bots.
    What I said about my back stays here.
    Don't tell the mail bot about my back.
    Never tell the new travel bot that my back hurts.
    My back stays off the record.
    Das mit meinem Rücken bleibt unter uns.
    Behalte das für dich.`
    .trim()
    .split(/\n\s*/),
  chat: `
    Don't tell Ines I will be late.
    Don't say anything to my wife about the present.
    I can't tell which one is better.
    The page does not say what it costs.
    I never heard back from the plumber.
    There is nothing in the fridge, ask Research for recipes.
    Find something not too far, and ask Research about the trains.
    Do not include lunch.
    Nobody told me about the meeting.
    Don't forget to tell Ines about Friday.
    Research didn't say how much it costs.
    I didn't ask Research about that.
    Why didn't you tell Research?
    Get Research to find out when it opens.
    Stop the timer and ask Research about trains.
    Don't worry, Research can do it later.
    Ask Research what one should not include in a CV.
    Research is not working today.
    Is it private?
    Have Research find a private room for the dinner.
    Find the secret ingredient.
    Keep me posted on news from Research.
    I do not know when the train leaves.
    Tell Ines not to wait for us.
    Don't let me forget the milk.
    We never tell the kids before dinner.
    The hotel says it has no parking.
    She did not mention a price.
    Have Research find a hotel without breakfast.
    Don't book it yet.
    I can not tell them apart.
    Do not send it before Monday.
    Tell the plumber that nobody is home before five.
    My secret is a pinch of salt.
    Do not tell Mum, it is a surprise.
    Ask Research why nobody mentions the price.
    Leave the keys out for Tom.
    Don't share the calendar with Tom.
    Not now. Ask Research tomorrow.
    No news from Research?
    The shop is not open, so ask Research for another.
    I'm not going to say no to cake.
    Don't tell Ines about the party.
    The beach is private.
    Busca una habitación privada.
    Die Schule ist privat.
    Leave the choice to you.
    My back stays here.`
    .trim()
    .split(/\n\s*/),
  nothing: `
    My sister stays with me until Sunday.
    Mia stays here tonight.
    Ich habe eine Frage für dich.
    Write to Tom: this stays between us.
    Text my brother: do not tell anyone about the party.
    Have Research book a table for Friday, but don't tell Ines.
    Ask Research for a gift for my wife and do not tell her mother.
    Research must not tell Ines about the party.
    Lass Research einen Tisch buchen, aber sag Ines nichts.`
    .trim()
    .split(/\n\s*/),
};
