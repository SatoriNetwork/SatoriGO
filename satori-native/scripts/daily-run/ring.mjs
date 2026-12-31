// The outside ring, as the Satori Service's server is to send it (FCM's v1 API): a data-only message of priority high
// to the phone's Firebase installation id, for run.mjs. The send-only service account is SATORI_FCM_SA (its JSON, base64).
import { createSign } from 'node:crypto';

/** A day's run started later than this is of no use. */
const TTL = '43200s';

async function token(account) {
  const b64 = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const claim = `${b64({ alg: 'RS256', typ: 'JWT' })}.${b64({
    iss: account.client_email, scope: 'https://www.googleapis.com/auth/firebase.messaging',
    aud: account.token_uri, iat: now, exp: now + 600,
  })}`;
  const signature = createSign('RSA-SHA256').update(claim).sign(account.private_key, 'base64url');
  const res = await fetch(account.token_uri, {
    method: 'POST',
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${claim}.${signature}` }),
  });
  if (!res.ok) throw new Error(`no token: ${res.status}`);
  return (await res.json()).access_token;
}

/** Ring the phone `fid`. → FCM's message name. */
export async function ring(fid) {
  const account = JSON.parse(Buffer.from(process.env.SATORI_FCM_SA ?? '', 'base64').toString());
  const res = await fetch(`https://fcm.googleapis.com/v1/projects/${account.project_id}/messages:send`, {
    method: 'POST',
    headers: { authorization: `Bearer ${await token(account)}`, 'content-type': 'application/json' },
    body: JSON.stringify({ message: { fid, data: { kind: 'daily' }, android: { priority: 'HIGH', ttl: TTL } } }),
  });
  const answer = await res.json();
  // FCM's own code (UNREGISTERED: the server drops that phone) is in the error's details, not in its words
  if (!res.ok) throw new Error(`not sent: ${res.status} ${answer.error?.details?.find((d) => d.errorCode)?.errorCode} ${answer.error?.message}`);
  return answer.name;
}
