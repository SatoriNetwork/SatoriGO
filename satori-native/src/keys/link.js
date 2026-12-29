// The text a wallet signs to link its alias for the Satori Service, alone in its file with nothing imported: the
// wallet writes and signs it (src/services/satoriKeys/turnOn.ts), app.js writes a fresh one to be signed, the wallet
// checks that one against it (src/services/satoriKeys/sectionAsk.ts), and index.js hands it to what reads it.
export const linkMessage = ({ alias, wallet, issued }) =>
  `Satori: link this alias to my wallet\nalias: ${alias}\nwallet: ${wallet}\nissued: ${issued}`;
