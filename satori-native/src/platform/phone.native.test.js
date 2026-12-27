// What app.js takes from the phone, as React Native loads it (jest).
import { openOpfsDb } from '../db/opfs.js';
import { phone } from './phone.native.js';

test("the database the app opens is the section's own SQLite", () => {
  expect(phone().db.open).toBe(openOpfsDb);
});
