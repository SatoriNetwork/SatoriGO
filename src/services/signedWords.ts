/** How far a payment of a shared wallet is with its signatures, said the same of one on Evrmore and of a Safe. Never
 *  "1 of 1 signed": beside its members or owners a total reads as how many of them there are. */
export const signedWords = (needs: number, has: number) => `Needs ${needs} signature${needs > 1 ? 's' : ''}, has ${has}`;
