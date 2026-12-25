// A pasted list of recovery words, read the same way on every form that takes words.

export const NUMBERS_UNREAD =
  'The numbers here cannot be read as 1, 2, 3 and so on, one for each word. Type the words in order, without numbers.';

export const notAWord = (word: string) => `"${word}" is not a recovery word. Check its spelling.`;

/** A pasted list's words without its commas and numbers. It is numbered when a number stands in it by itself or
 *  before a word, whatever stands around the number ("1." "(1)" "#1" "1 -"): the words are then read in the order
 *  of the numbers, so two columns copied row by row (1, 7, 2, 8) come out 1, 2, 7, 8. That takes one number before
 *  every word, from 1 to the count of words, each once; any other numbered paste is null, so nothing is guessed.
 *  A digit after a word's first letter is a misspelling: the word stays as it is, for the form to name. */
export function withoutListMarks(typed: string): string | null {
  // Commas and semicolons stand between items. A number against its word is taken off it.
  const text = typed.replace(/[,;]/g, ' ').replace(/(?<=^|\s)[^\p{L}\s]*\d[^\p{L}\s]*(?=\p{L})/gu, '$& ');
  // A token with no letter is a mark, not a word, and one with no digit either ("-") says nothing in a list.
  const items = text.split(/\s+/).filter((t) => /[\p{L}\d]/u.test(t));
  if (items.every((t) => /\p{L}/u.test(t))) return text;
  const words: string[] = [];
  for (let i = 0; i < items.length; i += 2) {
    const n = Number(/^[^\p{L}\d]*(\d{1,2})[^\p{L}\d]*$/u.exec(items[i])?.[1]);
    const word = items[i + 1] ?? '';
    if (!(n >= 1 && n <= items.length / 2) || words[n - 1] || !/\p{L}/u.test(word)) return null;
    words[n - 1] = word;
  }
  return words.join(' ');
}
