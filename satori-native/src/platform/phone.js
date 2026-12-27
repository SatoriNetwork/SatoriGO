// What app.js takes from the phone. React Native takes phone.native.js; this one is Node's (the tests), which pass their
// own to createApp. Import it without the extension.
export function sayDaily() {
  throw new Error('The Satori section runs only in the app.');
}
export function phone() {
  throw new Error('The Satori section runs only in the app.');
}
