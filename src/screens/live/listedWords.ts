// A numbered list of recovery words, read the same way on every form that takes words.

export const NUMBERS_UNREAD =
  'The numbers here cannot be read as 1, 2, 3 and so on, one for each word. Type the words in order, without numbers.';

/** A copied list's words without its commas and numbers, in the order of the numbers, whatever order they were
 *  copied in: two columns copied row by row (1, 7, 2, 8) are read 1, 2, 7, 8. That takes a number before every
 *  word ("1." "1)" "1:" "1"), from 1 to the count of words, each once. Any other paste with a digit in it is
 *  null: nothing is guessed, and no number is called a misspelt word. One with no digit comes back as typed. */
export function withoutListMarks(typed: string): string | null {
  if (!/\d/.test(typed)) return typed;
  // Commas may stand between the items. The split leaves each number, then what follows it.
  const [before, ...parts] = typed.replace(/[,;]/g, ' ').split(/(?<=^|\s)(\d{1,2})[.):]?(?=\s|\p{L})/u);
  const count = parts.length / 2;
  const words: string[] = [];
  for (let i = 0; i < parts.length; i += 2) {
    const at = Number(parts[i]) - 1;
    const word = parts[i + 1].trim();
    if (at < 0 || at >= count || words[at] !== undefined || !/^[^\s\d]+$/.test(word)) return null;
    words[at] = word;
  }
  return before.trim() ? null : words.join(' ');
}
