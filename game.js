import { randomInt, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { packs } from './packs.js';

export const roundsPerStage = 5;
export const revealDurationMs = 5000;
export const roomCodeLength = 12;
export const roomTtlMs = 2 * 60 * 60 * 1000;
export const modes = {
  quick: { name: 'Quick Game', min: 3, max: 8 },
  tournament: { name: 'Office Tournament', min: 9, max: 64 },
};
const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const CHAT_MESSAGE_LIMIT = 1000;

function shuffle(values) {
  const items = [...values];
  for (let i = items.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [items[i], items[j]] = [items[j], items[i]];
  }
  return items;
}

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

function clean(value, length, message) {
  if (typeof value !== 'string') fail(400, message);
  const cleaned = value.trim().replace(/\s+/g, ' ');
  if (!cleaned || cleaned.length > length) fail(400, message);
  return cleaned;
}

function ranking(table) {
  const ranked = table.players.map(p => ({
    id: p.id, name: p.name, score: table.scores.get(p.id), seed: table.seed.get(p.id),
  })).sort((a, b) => b.score - a.score || a.seed - b.seed);
  return ranked.map(({ seed, ...p }, i) => ({
    ...p, rank: ranked.findIndex(other => other.score === p.score) + 1,
  }));
}

function openRound(table) {
  for (const player of table.waiting ?? []) {
    table.players.push(player);
    table.rotation.push(player);
    table.scores.set(player.id, 0);
    table.seed.set(player.id, table.seed.size);
  }
  delete table.waiting;
  const number = table.round.number + 1;
  const [common, odd] = shuffle(table.pairs[number - 1]);
  table.round = {
    number, common, odd, imposter: table.rotation[(number - 1) % table.players.length].id,
    phase: 'clue', clues: new Map(), votes: new Map(),
  };
}

function openStage(room, stage, groups) {
  room.stage = stage;
  room.tables = groups.map((players, index) => {
    const table = {
      number: index + 1, players, lead: players.includes(room.players[0]) ? room.players[0] : players[0],
      rotation: shuffle(players),
      scores: new Map(players.map(p => [p.id, 0])),
      seed: new Map(shuffle(players).map((p, index) => [p.id, index])),
      pairs: shuffle(stage === 'final' ? room.deck.slice(5) : room.deck.slice(0, 5)),
      round: { number: 0 },
    };
    openRound(table);
    return table;
  });
}

function reveal(table, now) {
  const round = table.round;
  const counts = new Map(table.players.map(p => [p.id, 0]));
  for (const id of round.votes.values()) counts.set(id, counts.get(id) + 1);
  const caught = table.players.every(p => p.id === round.imposter || counts.get(p.id) < counts.get(round.imposter));
  const awards = new Map(table.players.map(p => [p.id, caught ? (p.id === round.imposter ? 0 : 20) : (p.id === round.imposter ? 60 : 0)]));
  for (const [id, points] of awards) table.scores.set(id, table.scores.get(id) + points);
  Object.assign(round, { phase: 'reveal', caught, counts, awards, advanceAt: now + revealDurationMs });
}

function finishRound(room, table) {
  const round = table.round;
  if (round.number < roundsPerStage) {
    openRound(table);
    return;
  }
  round.phase = 'done';
  if (!room.tables.every(table => table.round.phase === 'done')) return;
  if (room.stage !== 'qualifier') {
    room.phase = 'finished';
    delete room.chat;
    return;
  }
  const seats = room.tables.length <= 3 ? 2 : 1;
  const advancing = room.tables.flatMap(table => ranking(table).slice(0, seats).map(p => p.id));
  room.qualifiers = room.tables;
  room.finalists = new Set(advancing);
  openStage(room, 'final', [room.players.filter(p => room.finalists.has(p.id))]);
}

function advanceExpiredRounds(room, now) {
  if (room.phase !== 'active') return false;
  let changed = false;
  for (const table of room.tables) {
    const round = table.round;
    if (round.phase !== 'reveal') continue;
    if (round.advanceAt === undefined) {
      // Rooms saved before the countdown was added still get a full reveal.
      round.advanceAt = now + revealDurationMs;
    } else if (round.advanceAt <= now) {
      finishRound(room, table);
    } else {
      continue;
    }
    changed = true;
  }
  return changed;
}

function roundView(table, player, now) {
  const round = table.round;
  const view = { phase: round.phase, number: round.number };
  if (round.phase === 'clue') Object.assign(view, {
    word: player.id === round.imposter ? round.odd : round.common,
    submitted: round.clues.has(player.id), received: round.clues.size,
  });
  if (round.phase === 'discussion' || round.phase === 'vote' || round.phase === 'reveal') {
    view.clues = table.players.map(p => ({ id: p.id, name: p.name, clue: round.clues.get(p.id) ?? null }));
  }
  if (round.phase === 'vote') Object.assign(view, {
    vote: round.votes.get(player.id) ?? null, received: round.votes.size,
  });
  if (round.phase === 'reveal') {
    view.remainingMs = Math.max(0, round.advanceAt - now);
    view.result = {
      imposter: round.imposter, common: round.common, odd: round.odd, caught: round.caught,
      counts: Object.fromEntries(round.counts), points: round.awards.get(player.id),
    };
  }
  return view;
}

function serializeRound(round) {
  if (!round) return null;
  const out = {
    number: round.number,
    common: round.common,
    odd: round.odd,
    imposter: round.imposter,
    phase: round.phase,
    clues: round.clues ? Object.fromEntries(round.clues) : {},
    votes: round.votes ? Object.fromEntries(round.votes) : {},
  };
  if (round.caught !== undefined) out.caught = round.caught;
  if (round.counts) out.counts = Object.fromEntries(round.counts);
  if (round.awards) out.awards = Object.fromEntries(round.awards);
  if (round.advanceAt !== undefined) out.advanceAt = round.advanceAt;
  return out;
}

function deserializeRound(data) {
  if (!data) return null;
  const round = {
    number: data.number,
    common: data.common,
    odd: data.odd,
    imposter: data.imposter,
    phase: data.phase,
    clues: new Map(Object.entries(data.clues || {})),
    votes: new Map(Object.entries(data.votes || {})),
  };
  if (data.caught !== undefined) round.caught = data.caught;
  if (data.counts) round.counts = new Map(Object.entries(data.counts));
  if (data.awards) round.awards = new Map(Object.entries(data.awards));
  if (data.advanceAt !== undefined) round.advanceAt = data.advanceAt;
  return round;
}

function serializeTable(table) {
  return {
    number: table.number,
    playerIds: table.players.map(p => p.id),
    leadId: table.lead?.id,
    waitingIds: table.waiting?.map(p => p.id),
    rotationIds: table.rotation.map(p => p.id),
    scores: Object.fromEntries(table.scores),
    seed: Object.fromEntries(table.seed),
    pairs: table.pairs,
    round: serializeRound(table.round),
  };
}

function deserializeTable(data, playerById) {
  return {
    number: data.number,
    players: data.playerIds.map(id => playerById.get(id)).filter(Boolean),
    lead: playerById.get(data.leadId),
    waiting: data.waitingIds?.map(id => playerById.get(id)).filter(Boolean),
    rotation: data.rotationIds.map(id => playerById.get(id)).filter(Boolean),
    scores: new Map(Object.entries(data.scores || {})),
    seed: new Map(Object.entries(data.seed || {})),
    pairs: data.pairs || [],
    round: deserializeRound(data.round),
  };
}

export function serializeRoom(room) {
  const out = {
    code: room.code,
    mode: room.mode,
    pack: room.pack,
    phase: room.phase,
    match: room.match,
    touched: room.touched,
    players: room.players.map(({ id, token, name }) => ({ id, token, name })),
    tables: room.tables.map(serializeTable),
    qualifiers: room.qualifiers.map(serializeTable),
  };
  if (room.stage !== undefined) out.stage = room.stage;
  if (room.deck) out.deck = room.deck;
  if (room.finalists) out.finalists = [...room.finalists];
  if (room.chat?.length) out.chat = room.chat;
  return out;
}

export function deserializeRoom(data) {
  const players = (data.players || []).map(({ id, token, name }) => ({ id, token, name }));
  const playerById = new Map(players.map(p => [p.id, p]));
  const room = {
    code: data.code,
    mode: data.mode,
    pack: data.pack,
    phase: data.phase,
    match: data.match,
    touched: data.touched,
    players,
    tables: (data.tables || []).map(t => deserializeTable(t, playerById)),
    qualifiers: (data.qualifiers || []).map(t => deserializeTable(t, playerById)),
  };
  if (data.stage !== undefined) room.stage = data.stage;
  if (data.deck) room.deck = data.deck;
  if (data.finalists) room.finalists = new Set(data.finalists);
  if (data.phase === 'active' && data.chat) room.chat = data.chat;
  return room;
}

function generateCode() {
  return Array.from({ length: roomCodeLength }, () => alphabet[randomInt(alphabet.length)]).join('');
}

const TOUCH_INTERVAL_MS = 5 * 60 * 1000;
const MAX_CAS_RETRIES = 6;

export function createGame(clock = Date.now, store = null) {
  const rooms = new Map();

  function locate(code) {
    return rooms.get(typeof code === 'string' ? code.trim().toUpperCase() : '');
  }

  function add(room, name, now) {
    const player = { id: randomUUID(), token: randomUUID(), name };
    room.players.push(player);
    if (room.phase === 'active' && room.stage !== 'final') {
      const tableSize = table => table.players.length + (table.waiting?.length ?? 0);
      const table = room.tables
        .filter(table => table.round.number < roundsPerStage && tableSize(table) < modes.quick.max)
        .sort((a, b) => tableSize(a) - tableSize(b))[0];
      if (table) (table.waiting ??= []).push(player);
    }
    room.touched = now;
    return { token: player.token, state: view(room, player, now) };
  }

  function view(room, player, now, feed) {
    const state = {
      code: room.code, mode: room.mode, pack: room.pack, phase: room.phase, stage: room.stage,
      me: player.id, host: room.players[0] === player, hostId: room.players[0]?.id,
      match: room.match, players: room.players.map(({ id, name }) => ({ id, name })),
    };
    const table = room.tables.find(t => t.players.includes(player));
    if (table) Object.assign(state, {
      table: table.number, tableLead: table.lead.id, tableCount: room.tables.length, round: roundView(table, player, now), leaderboard: ranking(table),
    });
    if (!table) {
      const qualifier = room.qualifiers.find(t => t.players.includes(player));
      if (qualifier) {
        state.qualified = false;
        state.leaderboard = ranking(qualifier);
      }
      if (room.tables.some(t => t.waiting?.includes(player))) state.waitingForRound = true;
      if (room.phase === 'finished') state.finalLeaderboard = ranking(room.tables[0]);
    }
    if (feed && room.phase === 'active') {
      const cursor = feed.chatMatch === room.match && Number.isSafeInteger(feed.chatAfter) && feed.chatAfter >= 0
        ? feed.chatAfter : 0;
      state.chat = room.chat ? room.chat.slice(cursor) : [];
    }
    return state;
  }

  function configure(data) {
    if (!Object.hasOwn(modes, data.mode) || !packs.has(data.pack)) fail(400, 'Choose a game mode and a category.');
    return { mode: data.mode, pack: data.pack };
  }

  function previewPayload(room) {
    if (!room) fail(404, 'Room not found. Check the link or code and try again.');
    const packInfo = packs.get(room.pack);
    const modeInfo = modes[room.mode];
    return {
      code: room.code,
      mode: room.mode,
      modeName: modeInfo.name,
      pack: room.pack,
      packName: packInfo.name,
      phase: room.phase,
      playerCount: room.players.length,
      maxPlayers: modeInfo.max,
      hostName: room.players[0]?.name ?? 'Host',
      open: room.phase !== 'finished' && room.players.length < modeInfo.max,
    };
  }

  function applyJoin(room, data, now) {
    const name = clean(data.name, 24, 'Enter a name of 1–24 characters.');
    if (!room) fail(404, 'Room not found. Check the code and try again.');
    advanceExpiredRounds(room, now);
    if (room.phase === 'finished') fail(409, 'This game has ended. Ask the host to open a rematch.');
    if (room.players.length >= modes[room.mode].max) fail(409, 'This room is full.');
    return add(room, name, now);
  }

  function requirePlayer(room, session) {
    const player = room?.players.find(p => p.token === session.token);
    if (!player) fail(404, 'Your seat expired. Create or join another room.');
    return player;
  }

  function sendChat(room, data, player, now) {
    if (room.phase !== 'active' || data.match !== room.match) fail(409, 'This game has ended or moved on.');
    if (typeof data.id !== 'string' || !/^[a-zA-Z0-9-]{1,64}$/.test(data.id)) fail(400, 'Invalid message ID.');
    const message = clean(data.text, 300, 'Enter a message of 1–300 characters.');
    const chat = room.chat ??= [];
    const duplicate = chat.find(entry => entry.playerId === player.id && entry.id === data.id);
    if (duplicate) {
      if (duplicate.text !== message) fail(409, 'This message ID was already used.');
      return { result: { sequence: duplicate.sequence }, unchanged: true };
    }
    if (chat.length >= CHAT_MESSAGE_LIMIT) fail(429, 'This room has reached its chat limit.');
    const last = chat.findLast(entry => entry.playerId === player.id);
    if (last && now - last.sentAt < 500) fail(429, 'Wait a moment before sending another message.');
    const sequence = chat.length + 1;
    chat.push({ sequence, id: data.id, playerId: player.id, name: player.name, text: message, sentAt: now });
    return { result: { sequence } };
  }

  function applyMemberAction(room, action, data, player, now) {
    room.touched = now;
    if (action === 'chat') return sendChat(room, data, player, now);

    if (action === 'leave') {
      let deleted = false;
      const playing = room.phase === 'active' && (room.tables.some(t => t.players.includes(player)) ||
        room.qualifiers.some(t => t.players.includes(player)));
      if (!playing) {
        for (const table of room.tables) {
          if (table.waiting) table.waiting = table.waiting.filter(p => p !== player);
        }
        room.players = room.players.filter(p => p !== player);
        if (!room.players.length) deleted = true;
      }
      return { result: {}, deleted };
    }

    if (action === 'start' || action === 'rematch') {
      if (action === 'rematch') {
        if (room.players[0] !== player) fail(403, 'Only the host can open a rematch.');
        if (room.phase !== 'finished') fail(409, 'Finish this game to play again.');
        if (!packs.has(data.pack)) fail(400, 'Choose a category.');
        room.pack = data.pack;
        room.phase = 'lobby';
        room.stage = undefined;
        room.qualifiers = [];
        room.tables = [];
        delete room.chat;
      } else {
        if (room.phase !== 'lobby') fail(409, 'This game has already started.');
        const { min, max } = modes[room.mode];
        if (room.players.length < min || room.players.length > max) fail(409, 'Invite more players to start.');
        const players = shuffle(room.players);
        const size = Math.ceil(players.length / 8);
        const groups = Array.from({ length: size }, () => []);
        players.forEach((p, i) => groups[i % size].push(p));
        room.match++;
        room.phase = 'active';
        room.deck = shuffle(packs.get(room.pack).pairs).slice(0, 10);
        openStage(room, room.mode === 'quick' ? 'quick' : 'qualifier', groups);
      }
    }

    if (action === 'clue' || action === 'vote' || action === 'advance') {
      const table = room.tables.find(t => t.players.includes(player));
      const round = table?.round;
      const expectedPhase = action === 'advance' ? data.phase : action;
      if (room.phase !== 'active' || !round || data.stage !== room.stage ||
          data.match !== room.match || data.round !== round.number ||
          round.phase !== expectedPhase || round.phase === 'done') {
        fail(409, 'This round has moved on.');
      }
      if (action === 'advance') {
        if (table.lead !== player) fail(403, 'Only the table lead can advance the round.');
        if (round.phase === 'clue') round.phase = 'discussion';
        else if (round.phase === 'discussion') round.phase = 'vote';
        else if (round.phase === 'vote') reveal(table, now);
        else fail(409, 'The next round starts automatically.');
      } else if (action === 'clue') {
        if (round.clues.has(player.id)) fail(409, 'Your clue is already locked.');
        round.clues.set(player.id, clean(data.clue, 40, 'Enter a short clue of up to 40 characters.'));
      } else {
        if (round.votes.has(player.id)) fail(409, 'Your vote is already locked.');
        if (!table.players.some(p => p.id === data.target && p !== player)) fail(400, 'Choose another player at your table.');
        round.votes.set(player.id, data.target);
      }
    }

    return { result: view(room, player, now), deleted: false };
  }

  function handle(action, data = {}, session = {}) {
    const now = clock();
    if (action === 'catalog') return {
      modes, packs: [...packs.values()].map(({ id, name, icon }) => ({ id, name, icon })),
    };
    if (action === 'preview') return previewPayload(locate(data.code));
    if (action === 'create') {
      const name = clean(data.name, 24, 'Enter a name of 1–24 characters.');
      if (rooms.size >= 500) fail(503, 'All rooms are in use. Try again later.');
      const settings = configure(data);
      let code;
      do { code = generateCode(); } while (rooms.has(code));
      const room = { ...settings, code, phase: 'lobby', players: [], tables: [], qualifiers: [], match: 0 };
      rooms.set(code, room);
      return add(room, name, now);
    }
    if (action === 'join') return applyJoin(locate(data.code), data, now);

    const room = locate(session.code);
    const player = requirePlayer(room, session);
    advanceExpiredRounds(room, now);
    if (action === 'state') {
      room.touched = now;
      return view(room, player, now, data);
    }
    const { result, deleted } = applyMemberAction(room, action, data, player, now);
    if (deleted) rooms.delete(room.code);
    return result;
  }

  async function handleAsync(action, data = {}, session = {}) {
    if (!store) return handle(action, data, session);
    const now = clock();
    if (action === 'catalog') return {
      modes, packs: [...packs.values()].map(({ id, name, icon }) => ({ id, name, icon })),
    };
    if (action === 'preview') {
      const entry = await store.get(data.code);
      return previewPayload(entry ? deserializeRoom(entry.data) : null);
    }
    if (action === 'create') {
      const name = clean(data.name, 24, 'Enter a name of 1–24 characters.');
      const settings = configure(data);
      for (let attempt = 0; attempt < 8; attempt++) {
        const code = generateCode();
        const room = { ...settings, code, phase: 'lobby', players: [], tables: [], qualifiers: [], match: 0 };
        const result = add(room, name, now);
        if (await store.create(code, serializeRoom(room))) return result;
      }
      fail(503, 'Could not allocate a unique room code. Try again.');
    }
    const roomCode = action === 'join' ? data.code : session.code;
    for (let attempt = 0; attempt < MAX_CAS_RETRIES; attempt++) {
      const entry = await store.get(roomCode);
      const room = entry ? deserializeRoom(entry.data) : null;
      if (action === 'join') {
        const result = applyJoin(room, data, now);
        if (await store.replace(room.code, entry.version, serializeRoom(room))) return result;
      } else {
        const player = requirePlayer(room, session);
        let version = entry.version;
        if (advanceExpiredRounds(room, now)) {
          room.touched = now;
          if (!await store.replace(room.code, version, serializeRoom(room))) continue;
          version++;
        }
        if (action === 'state') {
          if (now - room.touched >= TOUCH_INTERVAL_MS) {
            room.touched = now;
            await store.replace(room.code, version, serializeRoom(room)).catch(() => {});
          }
          return view(room, player, now, data);
        }
        const { result, deleted, unchanged } = applyMemberAction(room, action, data, player, now);
        if (unchanged) return result;
        const committed = deleted
          ? await store.remove(room.code, version)
          : await store.replace(room.code, version, serializeRoom(room));
        if (committed) return result;
        if (action === 'chat' && attempt + 1 < MAX_CAS_RETRIES) {
          await delay(randomInt(5, 31) * (attempt + 1));
        }
      }
    }
    fail(409, 'Busy room — please try that again.');
  }

  function tick() {
    if (store) {
      store.tick();
      return;
    }
    const now = clock();
    for (const room of rooms.values()) {
      if (now - room.touched > roomTtlMs) {
        rooms.delete(room.code);
      } else advanceExpiredRounds(room, now);
    }
  }

  return { handle, handleAsync, tick };
}
