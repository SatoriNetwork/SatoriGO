// The phone told to the Satori Service, for the ring it sends a phone whose own alarm did not start the day's run
// (daily/DailyPush.kt). One registration a phone, under its push id, signed in by the alias of the account in use as its
// predictions are, so that the Service knows whether one of them has come:
//   POST /api/v1/peer/phone  { fid, tz, minute, next, starts }
// fid: the phone's Firebase installation id; tz: its IANA time zone; minute: the local time of day the run is due
// (0..1439), null where the Service is to ring it no more (the run off, predictions to it paused); next: the next start
// (unix s, or null); starts: the last starts' times not yet taken (daily/DailyTimes.kt). No address and no name.
// The server drops a phone once Google answers its ring UNREGISTERED (the app taken off the phone, say). With no
// account left there is nobody to tell it by: the server rings no phone it has not heard from in 7 days.
// What the Service does not take is sent again when something happens (what it would say changed, the app opened or
// brought back, the day's job), never on the open app's heartbeat: the route may be down for days.
import { serial } from './util.js';

/**
 * native: the app's `phone(answered)` → JSON text { fid, tz, starts } and `told(text)`; send(body): the POST.
 * → report({ status, paused, answered }): `status` the daily run's, `answered` as the day's job answers.
 *   report.again(): the app was opened or brought back.
 */
export function createRingReport({ native, send }) {
  const line = serial();
  let taken = ''; // what was last taken: nothing is told again that has not changed
  let refused = ''; // what was last not taken: sent again only when something happens
  const report = ({ status, paused = false, answered = false }) => line(async () => {
    if (status.minute == null) return; // never had a time (0 is midnight): nothing to ring, so not registered either
    const mine = await native.phone(answered);
    const { fid, tz, starts } = JSON.parse(mine);
    if (!fid) return; // no push in this build or on this phone: nothing to ring
    const body = { fid, tz, minute: status.on && !paused ? status.minute : null, next: status.next ?? null, starts };
    const text = JSON.stringify(body);
    if (text === taken || (text === refused && !answered)) return;
    refused = text; // until the Service takes it
    await send(body);
    taken = text;
    refused = '';
    await native.told(mine);
  });
  report.again = () => line(async () => { refused = ''; });
  return report;
}
