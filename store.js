const KEY_PREFIX = 'owo:room:';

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

function normalizeRedisUrl(raw) {
  if (!raw || typeof raw !== 'string') return '';
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return '';
    return parsed.origin + parsed.pathname.replace(/\/+$/, '');
  } catch {
    return '';
  }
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
  const endpoint = normalizeRedisUrl(url);
  if (!endpoint || !token) {
    throw new Error('Upstash Redis URL and token are required.');
  }
  const ttlSeconds = Math.max(60, Math.ceil(ttlMs / 1000));

  async function command(args) {
    const response = await fetchImpl(endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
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

  return {
    kind: 'upstash',
    async get(code) {
      const key = normalizeCode(code);
      if (!key) return null;
      const raw = await command(['GET', KEY_PREFIX + key]);
      return decodeEnvelope(raw);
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

export function createRoomStoreFromEnv({ ttlMs = 2 * 60 * 60 * 1000, clock = Date.now } = {}) {
  const url = process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL || '';
  const token = process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN || '';
  if (url && token) {
    return createUpstashStore({ url, token, ttlMs });
  }
  if (process.env.VERCEL) {
    return {
      kind: 'unconfigured',
      async get() { throw unconfiguredError(); },
      async create() { throw unconfiguredError(); },
      async replace() { throw unconfiguredError(); },
      async remove() { throw unconfiguredError(); },
      async touch() {},
      tick() {},
    };
  }
  return createMemoryStore({ ttlMs, clock });
}

function unconfiguredError() {
  return Object.assign(
    new Error('Shared storage is not configured. Connect Upstash Redis in Vercel Storage (UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN) and redeploy.'),
    { status: 503 },
  );
}
