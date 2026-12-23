/** How many amounts on a shared wallet's or a payment channel's address are in no figure shown of
 *  it, since the wallet cannot read them; null when there are none. */
export function leftOutWords(count: number): string | null {
  if (!count) return null;
  return count === 1
    ? '1 amount paid into it cannot be read by this app. It is not counted, and cannot be spent from here.'
    : `${count} amounts paid into it cannot be read by this app. They are not counted, and cannot be spent from here.`;
}
