import net from 'node:net';
import tls from 'node:tls';

const KEY_PREFIX = 'owo:room:';

const GET_IF_CHANGED_LUA = `
local raw = redis.call('GET', KEYS[1])
if not raw then return false end
local nl = string.find(raw, '\\n', 1, true)
if nl and string.sub(raw, 1, nl - 1) == ARGV[1] then return 0 end
return raw
`;

const CAS_SET_LUA = `
local cur = redis.call('GET', KEYS[1])
if not cur then return 0 end
local nl = string.find(cur, '\\n', 1, true)
if not nl then return -1 end
local ver = string.sub(cur, 1, nl - 1)
if ver ~= ARGV[1] then return 0 end
redis.call('SET', KEYS[1], ARGV[2], 'EX', tonumber(ARGV[3]))
return 1
`;

const CAS_DEL_LUA = `
local cur = redis.call('GET', KEYS[1])
if not cur then return 1 end
local nl = string.find(cur, '\\n', 1, true)
if not nl then return -1 end
local ver = string.sub(cur, 1, nl - 1)
if ver ~= ARGV[1] then return 0 end
redis.call('DEL', KEYS[1])
return 1
`;

function normalizeCode(code) {
  if (typeof code !== 'string') return '';
  const cleaned = code.trim().toUpperCase();
  return /^[A-Z0-9]{1,12}$/.test(cleaned) ? cleaned : '';
}

function encodeEnvelope(version, data) {
  return `${version}\n${JSON.stringify(data)}`;
}

function decodeEnvelope(raw) {
  if (typeof raw !== 'string') return null;
  const nl = raw.indexOf('\n');
  if (nl <= 0) return null;
  const version = Number(raw.slice(0, nl));
  if (!Number.isInteger(version) || version < 1) return null;
  return { version, data: JSON.parse(raw.slice(nl + 1)) };
}

function stripQuotes(raw) {
  if (typeof raw !== 'string') return '';
  let value = raw.trim();
  if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
    value = value.slice(1, -1).trim();
  }
  return value;
}

function normalizeHttpUrl(raw) {
  const cleaned = stripQuotes(raw).replace(/\/+$/, '');
  if (!cleaned || /^rediss?:\/\//i.test(cleaned)) return '';
  const candidate = /^https?:\/\//i.test(cleaned) ? cleaned : `https://${cleaned}`;
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return '';
    return parsed.origin + parsed.pathname.replace(/\/+$/, '');
  } catch {
    return '';
  }
}

function parseRedisUrl(raw) {
  const cleaned = stripQuotes(raw);
  if (!/^rediss?:\/\//i.test(cleaned)) return null;
  try {
    const parsed = new URL(cleaned);
    const dbMatch = parsed.pathname.match(/^\/(\d+)$/);
    return {
      useTls: parsed.protocol === 'rediss:',
      host: parsed.hostname,
      port: Number(parsed.port || 6379),
      username: parsed.username ? decodeURIComponent(parsed.username) : '',
      password: parsed.password ? decodeURIComponent(parsed.password) : '',
      db: dbMatch ? Number(dbMatch[1]) : 0,
    };
  } catch {
    return null;
  }
}

function encodeResp(args) {
  const chunks = [Buffer.from(`*${args.length}\r\n`, 'utf8')];
  for (const arg of args) {
    const buf = Buffer.from(String(arg), 'utf8');
    chunks.push(Buffer.from(`$${buf.length}\r\n`, 'utf8'), buf, Buffer.from('\r\n', 'utf8'));
  }
  return Buffer.concat(chunks);
}

function parseRespValue(buf, offset = 0) {
  if (offset >= buf.length) return null;
  const lineEnd = buf.indexOf('\r\n', offset);
  if (lineEnd === -1) return null;
  const type = String.fromCharCode(buf[offset]);
  const line = buf.toString('utf8', offset + 1, lineEnd);
  const next = lineEnd + 2;

  if (type === '+') return { value: line, error: null, next };
  if (type === '-') return { value: null, error: new Error(`Redis error: ${line}`), next };
  if (type === ':') return { value: Number(line), error: null, next };
  if (type === '$') {
    const len = Number(line);
    if (len === -1) return { value: null, error: null, next };
    const end = next + len;
    if (end + 2 > buf.length) return null;
    return { value: buf.toString('utf8', next, end), error: null, next: end + 2 };
  }
  if (type === '*') {
    const count = Number(line);
    if (count === -1) return { value: null, error: null, next };
    const items = [];
    let cursor = next;
    for (let i = 0; i < count; i++) {
      const parsed = parseRespValue(buf, cursor);
      if (!parsed) return null;
      if (parsed.error) return { value: null, error: parsed.error, next: parsed.next };
      items.push(parsed.value);
      cursor = parsed.next;
    }
    return { value: items, error: null, next: cursor };
  }
  return { value: null, error: new Error(`Unexpected Redis reply prefix: ${type}`), next };
}

function buildRedisStore({ kind, ttlMs, command }) {
  const ttlSeconds = Math.max(60, Math.ceil(ttlMs / 1000));
  return {
    kind,
    async get(code) {
      const key = normalizeCode(code);
      if (!key) return null;
      const raw = await command(['GET', KEY_PREFIX + key]);
      return decodeEnvelope(raw);
    },
    async getIfChanged(code, version) {
      const key = normalizeCode(code);
      if (!key) return null;
      const raw = await command(['EVAL', GET_IF_CHANGED_LUA, '1', KEY_PREFIX + key, String(version)]);
      return raw === 0 ? { unchanged: true } : decodeEnvelope(raw);
    },
    async create(code, data) {
      const key = normalizeCode(code);
      if (!key) return false;
      const res = await command(['SET', KEY_PREFIX + key, encodeEnvelope(1, data), 'EX', String(ttlSeconds), 'NX']);
      return res === 'OK';
    },
    async replace(code, expectedVersion, data) {
      const key = normalizeCode(code);
      if (!key) return false;
      const res = await command([
        'EVAL', CAS_SET_LUA, '1', KEY_PREFIX + key,
        String(expectedVersion), encodeEnvelope(expectedVersion + 1, data), String(ttlSeconds),
      ]);
      if (res === -1) throw new Error('Corrupt room record in shared storage.');
      return res === 1;
    },
    async remove(code, expectedVersion) {
      const key = normalizeCode(code);
      if (!key) return true;
      const res = await command([
        'EVAL', CAS_DEL_LUA, '1', KEY_PREFIX + key, String(expectedVersion),
      ]);
      if (res === -1) throw new Error('Corrupt room record in shared storage.');
      return res === 1;
    },
    async touch(code) {
      const key = normalizeCode(code);
      if (!key) return;
      await command(['EXPIRE', KEY_PREFIX + key, String(ttlSeconds)]);
    },
    tick() {
      // Redis expires inactive keys automatically via EX TTL.
    },
  };
}

export function createMemoryStore({ ttlMs = 2 * 60 * 60 * 1000, clock = Date.now } = {}) {
  const entries = new Map();

  function readEntry(key) {
    const entry = entries.get(key);
    if (!entry) return null;
    if (clock() >= entry.expiresAt) {
      entries.delete(key);
      return null;
    }
    return entry;
  }

  return {
    kind: 'memory',
    async get(code) {
      const key = normalizeCode(code);
      if (!key) return null;
      const entry = readEntry(key);
      if (!entry) return null;
      return { version: entry.version, data: structuredClone(entry.data) };
    },
    async create(code, data) {
      const key = normalizeCode(code);
      if (!key || readEntry(key)) return false;
      entries.set(key, { version: 1, data: structuredClone(data), expiresAt: clock() + ttlMs });
      return true;
    },
    async replace(code, expectedVersion, data) {
      const key = normalizeCode(code);
      if (!key) return false;
      const entry = readEntry(key);
      if (!entry || entry.version !== expectedVersion) return false;
      entries.set(key, { version: expectedVersion + 1, data: structuredClone(data), expiresAt: clock() + ttlMs });
      return true;
    },
    async remove(code, expectedVersion) {
      const key = normalizeCode(code);
      if (!key) return true;
      const entry = readEntry(key);
      if (!entry) return true;
      if (entry.version !== expectedVersion) return false;
      entries.delete(key);
      return true;
    },
    async touch(code) {
      const key = normalizeCode(code);
      if (!key) return;
      const entry = readEntry(key);
      if (entry) entry.expiresAt = clock() + ttlMs;
    },
    tick() {
      const now = clock();
      for (const [key, entry] of entries) {
        if (now >= entry.expiresAt) entries.delete(key);
      }
    },
  };
}

export function createUpstashStore({ url, token, ttlMs = 2 * 60 * 60 * 1000, fetchImpl = fetch } = {}) {
  const endpoint = normalizeHttpUrl(url);
  const cleanToken = stripQuotes(token);
  if (!endpoint || !cleanToken) {
    throw new Error('Upstash Redis REST URL (https://...) and token are required.');
  }

  async function command(args) {
    const response = await fetchImpl(endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${cleanToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(args),
      signal: AbortSignal.timeout(5000),
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok || payload.error) {
      const detail = payload.error || `HTTP ${response.status}`;
      throw new Error(`Shared storage error: ${detail}`);
    }
    return payload.result;
  }

  return buildRedisStore({ kind: 'upstash', ttlMs, command });
}

export function createRedisStore({ url, ttlMs = 2 * 60 * 60 * 1000, timeoutMs = 5000 } = {}) {
  const config = parseRedisUrl(url);
  if (!config || !config.host) {
    throw new Error('A valid redis:// or rediss:// URL is required.');
  }

  async function command(args) {
    return new Promise((resolve, reject) => {
      const socket = config.useTls
        ? tls.connect({ host: config.host, port: config.port, servername: config.host })
        : net.connect({ host: config.host, port: config.port });

      const queue = [];
      if (config.password) {
        queue.push(config.username ? ['AUTH', config.username, config.password] : ['AUTH', config.password]);
      }
      if (config.db > 0) queue.push(['SELECT', String(config.db)]);
      queue.push(args);

      let buffer = Buffer.alloc(0);
      let step = 0;
      let settled = false;

      const finish = (err, value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        socket.destroy();
        if (err) reject(err);
        else resolve(value);
      };

      const timer = setTimeout(() => finish(new Error('Shared storage connection timed out.')), timeoutMs);
      const sendNext = () => {
        if (step < queue.length) socket.write(encodeResp(queue[step]));
      };

      socket.on('error', err => finish(new Error(`Shared storage error: ${err.message}`)));
      socket.on(config.useTls ? 'secureConnect' : 'connect', sendNext);
      socket.on('data', chunk => {
        buffer = Buffer.concat([buffer, chunk]);
        while (!settled) {
          const parsed = parseRespValue(buffer, 0);
          if (!parsed) return;
          buffer = buffer.subarray(parsed.next);
          if (parsed.error) return finish(parsed.error);
          step++;
          if (step >= queue.length) return finish(null, parsed.value);
          sendNext();
        }
      });
      socket.on('close', () => {
        if (!settled) finish(new Error('Shared storage closed the connection unexpectedly.'));
      });
    });
  }

  return buildRedisStore({ kind: 'redis', ttlMs, command });
}

function makeErrorStore(message) {
  const makeErr = () => Object.assign(new Error(message), { status: 503 });
  return {
    kind: 'unconfigured',
    async get() { throw makeErr(); },
    async create() { throw makeErr(); },
    async replace() { throw makeErr(); },
    async remove() { throw makeErr(); },
    async touch() {},
    tick() {},
  };
}

export function createRoomStoreFromEnv({ ttlMs = 2 * 60 * 60 * 1000, clock = Date.now } = {}) {
  const restUrl = process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL || '';
  const restToken = process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN || '';
  const httpEndpoint = normalizeHttpUrl(restUrl);
  const cleanToken = stripQuotes(restToken);

  if (httpEndpoint && cleanToken) {
    return createUpstashStore({ url: httpEndpoint, token: cleanToken, ttlMs });
  }

  const redisCandidate = [
    process.env.REDIS_URL,
    process.env.KV_URL,
    restUrl,
  ].find(raw => parseRedisUrl(raw));
  if (redisCandidate) {
    return createRedisStore({ url: redisCandidate, ttlMs });
  }

  if (restUrl || restToken || process.env.REDIS_URL || process.env.KV_URL) {
    return makeErrorStore('Invalid shared storage configuration. Set either REDIS_URL (redis:// or rediss://) or UPSTASH_REDIS_REST_URL (https://...) + UPSTASH_REDIS_REST_TOKEN in Vercel.');
  }

  if (process.env.VERCEL) {
    return makeErrorStore('Shared storage is not configured. Connect Redis / Upstash Redis in Vercel Storage and redeploy.');
  }
  return createMemoryStore({ ttlMs, clock });
}
