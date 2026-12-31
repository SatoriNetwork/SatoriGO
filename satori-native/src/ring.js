// The phone told to the Satori Service, for the ring it sends a phone whose own alarm did not start the day's run
// (daily/DailyPush.kt). One registration a phone, under its push id, signed in by the alias of the account in use as its
// predictions are, so that the Service knows whether one of them has come:
//   POST /api/v1/peer/phone  { fid, tz, minute, next, starts }
// fid: the phone's Firebase installation id; tz: its IANA time zone; minute: the local time of day the run is due
// (0..1439), null where the Service is to ring it no more (the run off, predictions to it paused); next: the next start
// (unix s, or null); starts: the last starts' times not yet taken (daily/DailyTimes.kt). No address and no name.
// The server drops a phone once Google answers its ring UNREGISTERED: with no account left there is nobody to tell it
// by, so the phone takes itself off Google's push at the next ring (daily/Daily.kt `rung`).
// Only with Play services 26.12 or later is that sure to reach Google: on an older one the library deletes the old-style
// token alone, and a send to the id was still accepted minutes later (seen on an emulator with 26.11).
import { serial } from './util.js';

/**
 * native: the app's `phone(answered)` → JSON text { fid, tz, starts } and `told(text)`; send(body): the POST.
 * → report({ status, paused, answered }): `status` the daily run's, `answered` as the day's job answers.
 */
export function createRingReport({ native, send }) {
  const line = serial();
  let last = ''; // what was last taken: nothing is told again that has not changed
  return ({ status, paused = false, answered = false }) => line(async () => {
    const mine = await native.phone(answered);
    const { fid, tz, starts } = JSON.parse(mine);
    if (!fid) return; // no push in this build or on this phone: nothing to ring
    const body = { fid, tz, minute: status.on && !paused ? status.minute : null, next: status.next ?? null, starts };
    const text = JSON.stringify(body);
    if (text === last) return;
    await send(body);
    last = text;
    await native.told(mine);
  });
}
