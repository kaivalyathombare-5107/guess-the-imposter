import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { createGame } from './game.js';

const game = createGame();
const assets = new Map([
  ['/', ['text/html', 'index.html']],
  ['/style.css', ['text/css', 'style.css']],
  ['/app.js', ['text/javascript', 'app.js']],
  ['/motion.js', ['text/javascript', 'motion.js']],
].map(([path, [type, file]]) => [path, [type, readFileSync(new URL('./public/' + file, import.meta.url))]]));
const reads = new Set(['catalog', 'state']);
const writes = new Set(['create', 'join', 'start', 'clue', 'vote', 'advance', 'rematch', 'leave']);

async function readBody(req) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 4096) throw Object.assign(new Error('Request too large.'), { status: 413 });
    chunks.push(chunk);
  }
  const body = JSON.parse(Buffer.concat(chunks).toString() || '{}');
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new SyntaxError();
  return body;
}

function json(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(data));
}

const server = createServer(async (req, res) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  const path = req.url.split('?')[0];
  if (req.method === 'GET' && assets.has(path)) {
    const [type, content] = assets.get(path);
    res.writeHead(200, { 'Content-Type': type + '; charset=utf-8', 'Cache-Control': 'no-cache' });
    return res.end(content);
  }
  const action = path.startsWith('/api/') ? path.slice(5) : '';
  try {
    if (req.method === 'GET' && reads.has(action)) {
      return json(res, 200, game.handle(action, {}, { code: req.headers['x-room'], token: req.headers['x-seat'] }));
    }
    if (req.method === 'POST' && writes.has(action)) {
      const data = await readBody(req);
      return json(res, 200, game.handle(action, data, { code: req.headers['x-room'], token: req.headers['x-seat'] }));
    }
    json(res, 404, { error: 'Page not found.' });
  } catch (error) {
    const status = error.status || (error instanceof SyntaxError ? 400 : 500);
    if (status === 500) console.error(error);
    json(res, status, { error: error.status ? error.message : status === 400 ? 'Invalid request.' : 'The server could not finish that request.' });
  }
});

setInterval(game.tick, 60_000).unref();
server.listen(Number(process.env.PORT || 3000), '0.0.0.0');
