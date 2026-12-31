import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { createGame, roomTtlMs } from './game.js';
import { createRoomStoreFromEnv } from './store.js';

const store = createRoomStoreFromEnv({ ttlMs: roomTtlMs });
const game = createGame(Date.now, store);
const staticEntries = new Map([
  ['/', ['text/html', 'index.html']],
  ['/style.css', ['text/css', 'style.css']],
  ['/app.js', ['text/javascript', 'app.js']],
  ['/chat.js', ['text/javascript', 'chat.js']],
  ['/motion.js', ['text/javascript', 'motion.js']],
]);
const assetCache = new Map();
const reads = new Set(['catalog', 'state']);
const writes = new Set(['create', 'join', 'start', 'clue', 'vote', 'advance', 'rematch', 'leave', 'chat', 'remove']);

function loadAsset(path) {
  if (!staticEntries.has(path)) return null;
  if (!assetCache.has(path)) {
    const [type, file] = staticEntries.get(path);
    const content = readFileSync(new URL('./public/' + file, import.meta.url));
    const etag = `W/"${createHash('sha256').update(content).digest('base64url')}"`;
    assetCache.set(path, { type, content, gzip: gzipSync(content), etag });
  }
  return assetCache.get(path);
}

function sendAsset(req, res, path) {
  const { type, content, gzip, etag } = loadAsset(path);
  const headers = { 'Cache-Control': 'no-cache', Vary: 'Accept-Encoding', ETag: etag };
  const tags = String(req.headers['if-none-match'] ?? '').split(',').map(tag => tag.trim());
  if (tags.some(tag => tag === '*' || tag.replace(/^W\//, '') === etag.slice(2))) {
    res.writeHead(304, headers);
    return res.end();
  }

  const encodings = String(req.headers['accept-encoding'] ?? '').toLowerCase().split(',')
    .map(value => value.split(';').map(part => part.trim()));
  const encoding = encodings.find(([name]) => name === 'gzip') ?? encodings.find(([name]) => name === '*');
  const quality = encoding?.slice(1).find(param => param.startsWith('q='));
  const compressed = Boolean(encoding && (quality === undefined || Number(quality.slice(2)) > 0));
  const body = compressed ? gzip : content;
  if (compressed) headers['Content-Encoding'] = 'gzip';
  headers['Content-Type'] = type + '; charset=utf-8';
  headers['Content-Length'] = body.length;
  res.writeHead(200, headers);
  return res.end(body);
}

function normalizeOrigin(raw) {
  if (!raw || typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';
  const candidate = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
    return parsed.origin;
  } catch {
    return '';
  }
}

function resolvePublicOrigin(req) {
  const fromEnv =
    normalizeOrigin(process.env.PUBLIC_URL) ||
    normalizeOrigin(process.env.VERCEL_PROJECT_PRODUCTION_URL) ||
    normalizeOrigin(process.env.VERCEL_URL);
  if (fromEnv) return fromEnv;

  const headers = req.headers || {};
  const fwdHost = String(headers['x-forwarded-host'] || '').split(',')[0].trim();
  if (fwdHost && /^[A-Za-z0-9.-]+(?::\d{1,5})?$/.test(fwdHost)) {
    const fwdProto = String(headers['x-forwarded-proto'] || 'https').split(',')[0].trim().toLowerCase();
    const proto = fwdProto === 'http' || fwdProto === 'https' ? fwdProto : 'https';
    return normalizeOrigin(`${proto}://${fwdHost}`);
  }

  return '';
}

async function readBody(req) {
  // On Vercel, req.body may already be parsed as an object or string.
  if (req.body && typeof req.body === 'object' && !Array.isArray(req.body) && !Buffer.isBuffer(req.body)) {
    return req.body;
  }
  if (typeof req.body === 'string') {
    const body = JSON.parse(req.body || '{}');
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new SyntaxError();
    return body;
  }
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

function resolveAction(url) {
  const path = url.pathname;
  if (path.startsWith('/api/')) {
    const raw = path.slice(5).replace(/^\/+|\/+$/g, '');
    if (raw && raw !== 'index.js' && raw !== 'index') return raw;
  }
  return (url.searchParams.get('__action') || '').replace(/^\/+|\/+$/g, '');
}

function stateFeed(params) {
  const sync = params.get('sync');
  if (sync !== null) {
    const parts = sync.split('.');
    if (parts.length !== 5) return { chatLimit: 40 };
    const [revision, structureRevision, rosterRevision, chatAfter, chatMatch] = parts.map(Number);
    return { revision, structureRevision, rosterRevision, chatAfter, chatMatch, chatLimit: 40 };
  }
  return {
    chatMatch: Number(params.get('chatMatch')),
    chatAfter: Number(params.get('chatAfter')),
    chatLimit: Number(params.get('chatLimit')),
    revision: Number(params.get('revision') ?? NaN),
  };
}

export async function handleRequest(req, res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  const url = new URL(req.url || '/', 'http://localhost');
  const path = url.pathname;
  if (req.method === 'GET' && staticEntries.has(path)) {
    return sendAsset(req, res, path);
  }
  if (req.method === 'GET' && /^\/(?:join|room)\/[A-Za-z0-9]{1,12}\/?$/i.test(path)) {
    return sendAsset(req, res, '/');
  }
  const action = resolveAction(url);
  const headers = req.headers || {};
  try {
    if (req.method === 'GET' && action === 'catalog') {
      const payload = await game.handleAsync('catalog', {}, {});
      const publicOrigin = resolvePublicOrigin(req);
      if (publicOrigin) payload.publicOrigin = publicOrigin;
      return json(res, 200, payload);
    }
    if (req.method === 'GET' && action === 'preview') {
      return json(res, 200, await game.handleAsync('preview', { code: url.searchParams.get('code') || '' }));
    }
    if (req.method === 'GET' && reads.has(action)) {
      const feed = stateFeed(url.searchParams);
      const payload = await game.handleAsync(action, feed, { code: headers['x-room'], token: headers['x-seat'] });
      if (payload.unchanged && !payload.chat) {
        res.writeHead(204, { 'Cache-Control': 'no-store' });
        return res.end();
      }
      return json(res, 200, payload);
    }
    if (req.method === 'POST' && writes.has(action)) {
      const data = await readBody(req);
      const feed = url.searchParams.has('sync') ? { ...stateFeed(url.searchParams), chat: false } : undefined;
      return json(res, 200, await game.handleAsync(action, data, { code: headers['x-room'], token: headers['x-seat'] }, feed));
    }
    json(res, 404, { error: 'Page not found.' });
  } catch (error) {
    const status = error.status || (error instanceof SyntaxError ? 400 : 500);
    if (status === 500) console.error(error);
    json(res, status, {
      error: error.status ? error.message : status === 400 ? 'Invalid request.' : 'The server could not finish that request.',
      code: error.status ? error.code : undefined,
    });
  }
}

const isDirectRun = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirectRun) {
  if (store.kind === 'memory') setInterval(game.tick, 60_000).unref();
  const server = createServer(handleRequest);
  server.listen(Number(process.env.PORT || 3000), '0.0.0.0');
}
