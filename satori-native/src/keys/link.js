// The text a wallet signs to link its alias for the Satori Service, alone in its file with nothing imported: the
// wallet signs it (src/services/satoriPage/turnOn.ts) and index.js hands it to what reads it.
export const linkMessage = ({ alias, wallet, issued }) =>
  `Satori: link this alias to my wallet\nalias: ${alias}\nwallet: ${wallet}\nissued: ${issued}`;
