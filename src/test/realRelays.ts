// Real Nostr relays (strfry, under our rules: 64 KB a note, 500 a filter, nothing dated over 900 s ahead), for the
// tests that have the layer written to them and read from them. NOSTR_RELAYS names two, and a test skips itself
// when it is empty. One is made with
//   docker run -d --name <name> -p 7777 -v /app/strfry-db satori-relay-strfry:latest
// and `docker port <name>` says where it is reached:
//   NOSTR_RELAYS="ws://<host>:<port>,ws://<host>:<port>" npx vitest run <test>
// They keep what they are told, so a test makes its own keys each run.
export const RELAYS = (process.env.NOSTR_RELAYS ?? '').split(',').filter(Boolean);
