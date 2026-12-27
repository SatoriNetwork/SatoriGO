// What Node sees where the app takes driver-app.android.js: no database, so a test gives its own (driver-node.js).
// Import without the extension.
export const openPhoneDb = () => { throw new Error("The phone's database is not in Node."); };
