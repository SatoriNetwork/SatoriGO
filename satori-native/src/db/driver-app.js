// The driver the app takes, until op-sqlite is in the app: none, and this is what Node sees. Then driver-phone.js becomes
// driver-app.android.js and React Native takes that. Import without the extension.
export const openPhoneDb = () => { throw new Error('The Satori section has no database in this version of the app yet.'); };
