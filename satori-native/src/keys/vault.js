// The Satori keys the wallet made for this phone's accounts, read through the Kotlin module SatoriKeys. React Native
// takes vault.native.js; this one is Node's (the tests), where there is no module and so no vault. Import it without the
// extension.
export const vault = null;

// The copied tests store their records whole (atrest.js, toRest with no key): there is no phone's database here.
export const wholeWithoutKey = true;
