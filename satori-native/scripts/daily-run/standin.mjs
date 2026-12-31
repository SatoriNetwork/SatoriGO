// The Satori Service as the ring's test has it: everything passed on to the real one, but what the phone says of itself
// (POST /api/v1/peer/phone, src/ring.js), which is kept and answered {}. A line of JSON a request, in the file named.
//   node scripts/daily-run/standin.mjs <port> <log>
import { appendFileSync } from 'node:fs';
import { createServer } from 'node:http';

const REAL = 'https://network.satorinet.io';
const [port, log] = process.argv.slice(2);
const keep = (line) => appendFileSync(log, `${JSON.stringify({ at: new Date().toISOString(), ...line })}\n`);

createServer(async (req, res) => {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const body = Buffer.concat(chunks);
  const line = { request: `${req.method} ${req.url}` };
  if (line.request === 'POST /api/v1/peer/phone') {
    // the token the alias's login gave: enough of it to see that there is one
    keep({ ...line, signed: req.headers.authorization?.replace(/^(Bearer .{8}).*/, '$1...') ?? 'no', body: JSON.parse(body) });
    return res.writeHead(200, { 'content-type': 'application/json' }).end('{}');
  }
  const headers = { ...req.headers };
  for (const name of ['host', 'connection', 'content-length', 'accept-encoding']) delete headers[name];
  try {
    const answer = await fetch(REAL + req.url, { method: req.method, headers, body: body.length ? body : undefined });
    keep({ ...line, status: answer.status });
    res.writeHead(answer.status, { 'content-type': answer.headers.get('content-type') ?? 'application/json' });
    res.end(Buffer.from(await answer.arrayBuffer()));
  } catch (err) {
    keep({ ...line, failed: err.message });
    res.writeHead(502).end();
  }
}).listen(Number(port), '127.0.0.1');
