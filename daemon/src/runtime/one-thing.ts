/** What can join a second wish to the first, in the languages that code reads. */
const JOINS =
  /(?<![\p{L}\p{N}])(?:and|then|also|plus|but|or|while|so|please|und|dann|danach|außerdem|sowie|aber|oder|bitte)(?![\p{L}\p{N}])/iu;
/** A sign inside the words that can do the same. The one in "5:30", "1,200" or "follow-up" joins nothing. */
const SIGNS = /[;…()[\]\n\r—]|[,:](?!\d)|[.!?](?=\s+\S)|\s[-–+&/]\s/u;
/** Whoever says more in one breath may have said two things, and dictation writes no comma. */
const MOST_WORDS = 12;

/**
 * Whether words that stand in the open place of a sentence, such as the text of a reminder or the name of a list, are surely
 * one thing (R-689). Code that answers before a model takes them as they are, so whatever else they hold would be lost in
 * silence. The whole sentence is surely understood, or it goes to the model: "buy milk and eggs" does as well, which costs one
 * request, and a second order that nobody heard costs more.
 */
export const isOneThing = (words: string): boolean => {
  const said = words.trim();
  return !JOINS.test(said) && !SIGNS.test(said) && said.split(/\s+/u).length <= MOST_WORDS;
};
