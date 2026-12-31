import { randomInt, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { packs } from './packs.js';

export const roundsPerStage = 5;
export const revealDurationMs = 5000;
export const roomCodeLength = 12;
export const roomTtlMs = 2 * 60 * 60 * 1000;
export const playerTimeoutMs = 2 * 60 * 1000;
export const modes = {
  quick: { name: 'Quick Game', min: 3, max: 6 },
  tournament: { name: 'Office Tournament', min: 7, max: 10 },
};
const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const TABLE_MAX_PLAYERS = 8;
const CHAT_MESSAGES_PER_SEAT = 1000 / 64;

function modeForCount(count) {
  return count < modes.tournament.min ? 'quick' : 'tournament';
}

function roomCapacity(room) {
  return room.phase === 'lobby' ? modes.tournament.max : modes[room.mode].max;
}

function shuffle(values) {
  const items = [...values];
  for (let i = items.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [items[i], items[j]] = [items[j], items[i]];
  }
  return items;
}

function fail(status, message, code) {
  throw Object.assign(new Error(message), { status, code });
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

function finishRound(table) {
  const round = table.round;
  if (round.number < roundsPerStage && table.players.length + (table.waiting?.length ?? 0) >= 2) {
    openRound(table);
    return;
  }
  round.phase = 'done';
}

function completeStage(room) {
  if (room.phase !== 'active' || !room.tables.every(table => table.round.phase === 'done')) return;
  const seats = room.tables.length <= 3 ? 2 : 1;
  const advancing = room.stage === 'qualifier'
    ? room.tables.flatMap(table => ranking(table).slice(0, seats).map(p => p.id))
    : [];
  if (advancing.length < 2) {
    room.phase = 'finished';
    delete room.chat;
    return;
  }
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
      finishRound(table);
    } else {
      continue;
    }
    changed = true;
  }
  if (changed) completeStage(room);
  return changed;
}

function removePlayers(room, removed) {
  const ids = new Set([...removed].map(player => player.id));
  room.players = room.players.filter(player => !removed.has(player));
  for (const table of [...room.tables, ...room.qualifiers]) {
    if (table.waiting) table.waiting = table.waiting.filter(player => !removed.has(player));
    if (!table.players.some(player => removed.has(player))) continue;
    table.players = table.players.filter(player => !removed.has(player));
    table.rotation = table.rotation.filter(player => !removed.has(player));
    if (removed.has(table.lead)) table.lead = table.players[0];
    const round = table.round;
    for (const player of removed) {
      table.scores.delete(player.id);
      round.clues.delete(player.id);
      round.counts?.delete(player.id);
      round.awards?.delete(player.id);
    }
    for (const [voter, target] of round.votes) {
      if (ids.has(voter) || ids.has(target)) round.votes.delete(voter);
    }
    if (room.phase === 'active' && round.phase !== 'done' &&
        (table.players.length < 2 || round.phase !== 'reveal' && ids.has(round.imposter))) {
      finishRound(table);
    }
  }
  for (const id of ids) room.finalists?.delete(id);
  completeStage(room);
}

function isHost(room, player) {
  return room.players[0] === player || player.coHost === true;
}

function markRoomChanged(room, rosterChanged = false) {
  room.structureRevision = ++room.revision;
  if (rosterChanged) room.rosterRevision = room.revision;
}

function maintainRoom(room, now) {
  let initialized = false;
  for (const player of room.players) {
    if (player.lastSeen !== undefined) continue;
    player.lastSeen = now;
    initialized = true;
  }
  const absent = room.players.filter(player => now - player.lastSeen >= playerTimeoutMs);
  if (absent.length) removePlayers(room, new Set(absent));
  const changed = advanceExpiredRounds(room, now) || absent.length > 0;
  if (changed) markRoomChanged(room, absent.length > 0);
  return changed || initialized;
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
    revision: room.revision,
    structureRevision: room.structureRevision,
    rosterRevision: room.rosterRevision,
    touched: room.touched,
    players: room.players.map(({ id, token, name, lastSeen, coHost }) => ({ id, token, name, lastSeen, coHost })),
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
  const players = (data.players || []).map(({ id, token, name, lastSeen, coHost }) => ({ id, token, name, lastSeen, coHost }));
  const playerById = new Map(players.map(p => [p.id, p]));
  const room = {
    code: data.code,
    mode: data.mode,
    pack: data.pack,
    phase: data.phase,
    match: data.match,
    revision: data.revision ?? 0,
    structureRevision: data.structureRevision ?? data.revision ?? 0,
    rosterRevision: data.rosterRevision ?? data.revision ?? 0,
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

const PRESENCE_INTERVAL_MS = 20 * 1000;
const MAX_CAS_RETRIES = 12;
const SUBMISSION_BATCH_MS = 35;

function nextHeartbeat(player) {
  return player.lastSeen + PRESENCE_INTERVAL_MS + (Number.parseInt(player.id.slice(0, 2), 16) || 0) * 40;
}

export function createGame(clock = Date.now, store = null) {
  const rooms = new Map();
  const readHints = new Map();
  const stateReads = new Map();
  const submissions = new Map();

  function readState(code, version) {
    const key = JSON.stringify([code, version]);
    const existing = stateReads.get(key);
    if (existing) return existing;
    const reading = (version === undefined ? store.get(code) : store.getIfChanged(code, version))
      .finally(() => stateReads.delete(key));
    stateReads.set(key, reading);
    return reading;
  }

  function rememberRead(room, version, now) {
    if (!store.getIfChanged) return;
    let deadline = now + PRESENCE_INTERVAL_MS;
    for (const player of room.players) deadline = Math.min(deadline, player.lastSeen + playerTimeoutMs);
    for (const table of room.tables) {
      if (table.round.phase === 'reveal') deadline = Math.min(deadline, table.round.advanceAt ?? now);
    }
    const presence = new Map(room.players.map(player => [player.token, nextHeartbeat(player)]));
    readHints.delete(room.code);
    readHints.set(room.code, {
      deadline, presence, version, revision: room.revision, match: room.match, chatLength: room.chat?.length ?? 0,
    });
    if (readHints.size > 32) readHints.delete(readHints.keys().next().value);
  }

  function locate(code) {
    return rooms.get(typeof code === 'string' ? code.trim().toUpperCase() : '');
  }

  function add(room, name, now) {
    const player = {
      id: randomUUID(), token: randomUUID(), name, lastSeen: now,
      coHost: name === room.players[0]?.name,
    };
    room.players.push(player);
    markRoomChanged(room, true);
    if (room.phase === 'active' && room.stage !== 'final') {
      const tableSize = table => table.players.length + (table.waiting?.length ?? 0);
      const table = room.tables
        .filter(table => table.round.number < roundsPerStage && tableSize(table) < TABLE_MAX_PLAYERS)
        .sort((a, b) => tableSize(a) - tableSize(b))[0];
      if (table) (table.waiting ??= []).push(player);
    }
    room.touched = now;
    return { token: player.token, state: view(room, player, now) };
  }

  function view(room, player, now, feed) {
    const cursor = feed && feed.chatMatch === room.match && Number.isSafeInteger(feed.chatAfter) && feed.chatAfter >= 0
      ? feed.chatAfter : 0;
    const limit = Number.isSafeInteger(feed?.chatLimit) && feed.chatLimit > 0 ? Math.min(feed.chatLimit, 50) : undefined;
    const chatEnd = limit === undefined ? undefined : cursor + limit;
    const chat = feed && feed.chat !== false && room.phase === 'active' ? room.chat?.slice(cursor, chatEnd) ?? [] : undefined;
    const moreChat = chat && chatEnd < room.chat?.length;
    if (feed?.revision === room.revision) {
      return chat?.length ? { unchanged: true, chat, moreChat } : { unchanged: true };
    }
    const table = room.tables.find(t => t.players.includes(player));
    if (feed && feed.structureRevision === room.structureRevision) {
      const round = table?.round;
      const patch = { partial: true, revision: room.revision };
      if (round?.phase === 'clue') patch.progress = { received: round.clues.size, submitted: round.clues.has(player.id) };
      if (round?.phase === 'vote') patch.progress = { received: round.votes.size, vote: round.votes.get(player.id) ?? null };
      if (chat?.length) patch.chat = chat;
      if (moreChat) patch.moreChat = true;
      return patch;
    }
    const state = {
      code: room.code, mode: room.phase === 'lobby' ? modeForCount(room.players.length) : room.mode,
      pack: room.pack, phase: room.phase, stage: room.stage,
      me: player.id, host: isHost(room, player), hostId: room.players[0]?.id,
      match: room.match, revision: room.revision, structureRevision: room.structureRevision, rosterRevision: room.rosterRevision,
    };
    if (!feed || feed.rosterRevision !== room.rosterRevision) {
      state.players = room.players.map(member => ({
        id: member.id, name: member.name, host: isHost(room, member),
      }));
    }
    if (table) Object.assign(state, {
      table: table.number, tableLead: table.lead?.id, tableCount: room.tables.length, round: roundView(table, player, now), leaderboard: ranking(table),
    });
    if (!table) {
      const qualifier = room.qualifiers.find(t => t.players.includes(player));
      if (qualifier) {
        state.qualified = false;
        state.leaderboard = ranking(qualifier);
      }
      if (room.tables.some(t => t.waiting?.includes(player))) state.waitingForRound = true;
      if (room.phase === 'finished') {
        const finalTable = room.tables.find(t => t.players.length);
        state.finalLeaderboard = finalTable ? ranking(finalTable) : [];
      }
    }
    if (chat) state.chat = chat;
    if (moreChat) state.moreChat = true;
    return state;
  }

  function configure(data) {
    if (!packs.has(data.pack)) fail(400, 'Choose a word theme.');
    return { pack: data.pack };
  }

  function previewPayload(room) {
    if (!room) fail(404, 'Room not found. Check the link or code and try again.');
    const packInfo = packs.get(room.pack);
    const mode = room.phase === 'lobby' ? modeForCount(room.players.length) : room.mode;
    const maxPlayers = roomCapacity(room);
    return {
      code: room.code,
      mode,
      modeName: modes[mode].name,
      pack: room.pack,
      packName: packInfo.name,
      phase: room.phase,
      playerCount: room.players.length,
      maxPlayers,
      hostName: room.players[0]?.name ?? 'Host',
      open: room.phase !== 'finished' && room.players.length < maxPlayers,
    };
  }

  function applyJoin(room, data, now) {
    const name = clean(data.name, 24, 'Enter a name of 1–24 characters.');
    if (!room) fail(404, 'Room not found. Check the code and try again.');
    if (room.phase === 'finished') fail(409, 'This game has ended. Ask the host to open a rematch.');
    if (room.players.length >= roomCapacity(room)) fail(409, 'This room is full.');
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
    const limit = Math.floor(modes[room.mode].max * CHAT_MESSAGES_PER_SEAT);
    if (chat.length >= limit) fail(429, 'This room has reached its chat limit.');
    const last = chat.findLast(entry => entry.playerId === player.id);
    if (last && now - last.sentAt < 500) fail(429, 'Wait a moment before sending another message.');
    const sequence = chat.length + 1;
    chat.push({ sequence, id: data.id, playerId: player.id, name: player.name, text: message, sentAt: now });
    return { result: { sequence } };
  }

  function applyMemberAction(room, action, data, player, now, feed) {
    const isSubmission = action === 'clue' || action === 'vote';
    if (!isSubmission) {
      room.touched = now;
      player.lastSeen = now;
    }
    if (action === 'chat') return sendChat(room, data, player, now);

    if (action === 'leave') {
      removePlayers(room, new Set([player]));
      markRoomChanged(room, true);
      return { result: {}, deleted: !room.players.length };
    }

    if (action === 'remove') {
      if (!isHost(room, player)) fail(403, 'Only a host can remove players.');
      const target = room.players.find(member => member.id === data.target);
      if (!target) fail(404, 'That player has already left the room.');
      if (target === player) fail(400, 'Use Leave room to remove your own seat.');
      if (isHost(room, target) && player !== room.players[0]) fail(403, 'Only the primary host can remove a co-host.');
      removePlayers(room, new Set([target]));
      markRoomChanged(room, true);
      return { result: view(room, player, now, feed), deleted: false };
    }

    if (action === 'start' || action === 'rematch') {
      if (action === 'rematch') {
        if (!isHost(room, player)) fail(403, 'Only a host can open a rematch.');
        if (room.phase !== 'finished') fail(409, 'Finish this game to play again.');
        if (!packs.has(data.pack)) fail(400, 'Choose a category.');
        room.pack = data.pack;
        room.phase = 'lobby';
        delete room.mode;
        room.stage = undefined;
        room.qualifiers = [];
        room.tables = [];
        delete room.chat;
      } else {
        if (data.match !== undefined && data.match !== room.match) {
          if (data.match === room.match - 1 && room.phase !== 'lobby') {
            return { result: view(room, player, now, feed), unchanged: true };
          }
          fail(409, 'This lobby has moved on.');
        }
        if (room.phase !== 'lobby') fail(409, 'This game has already started.');
        if (room.players.length < modes.quick.min) fail(409, 'Invite more players to start.');
        const max = roomCapacity(room);
        if (room.players.length > max) fail(409, `This room allows up to ${max} players.`);
        room.mode = modeForCount(room.players.length);
        const players = shuffle(room.players);
        const tableCount = room.mode === 'tournament' ? 2 : 1;
        const groups = Array.from({ length: tableCount }, () => []);
        players.forEach((p, i) => groups[i % tableCount].push(p));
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
        const clue = clean(data.clue, 40, 'Enter a short clue of up to 40 characters.');
        if (round.clues.get(player.id) === clue) return { result: view(room, player, now, feed), unchanged: true };
        if (round.clues.has(player.id)) fail(409, 'Your clue is already locked.');
        round.clues.set(player.id, clue);
      } else {
        if (round.votes.has(player.id) && round.votes.get(player.id) === data.target) {
          return { result: view(room, player, now, feed), unchanged: true };
        }
        if (round.votes.has(player.id)) fail(409, 'Your vote is already locked.');
        if (!table.players.some(p => p.id === data.target && p !== player)) fail(400, 'Choose another player at your table.');
        round.votes.set(player.id, data.target);
      }
    }

    if (isSubmission) {
      room.touched = now;
      player.lastSeen = now;
      room.revision++;
    } else markRoomChanged(room);
    return { result: view(room, player, now, feed), deleted: false };
  }

  function handle(action, data = {}, session = {}) {
    const now = clock();
    if (action === 'catalog') return {
      modes, packs: [...packs.values()].map(({ id, name, icon, group }) => ({ id, name, icon, group })),
    };
    if (action === 'create') {
      const name = clean(data.name, 24, 'Enter a name of 1–24 characters.');
      if (rooms.size >= 500) fail(503, 'All rooms are in use. Try again later.');
      const settings = configure(data);
      let code;
      do { code = generateCode(); } while (rooms.has(code));
      const room = { ...settings, code, phase: 'lobby', players: [], tables: [], qualifiers: [], match: 0, revision: 0 };
      rooms.set(code, room);
      return add(room, name, now);
    }
    const publicRoom = action === 'join' || action === 'preview';
    let room = locate(publicRoom ? data.code : session.code);
    if (!publicRoom) requirePlayer(room, session);
    if (room) {
      maintainRoom(room, now);
      if (!room.players.length) {
        rooms.delete(room.code);
        room = null;
      }
    }
    if (action === 'preview') return previewPayload(room);
    if (action === 'join') return applyJoin(room, data, now);
    const player = requirePlayer(room, session);
    if (action === 'state') {
      room.touched = now;
      player.lastSeen = now;
      return view(room, player, now, data);
    }
    const { result, deleted } = applyMemberAction(room, action, data, player, now);
    if (deleted) rooms.delete(room.code);
    return result;
  }

  async function handleAsync(action, data = {}, session = {}, feed) {
    if (!store) return handle(action, data, session);
    if (action !== 'clue' && action !== 'vote') return handleStored(action, data, session, feed);
    const code = typeof session.code === 'string' ? session.code.trim().toUpperCase() : '';
    if (!code || !session.token) fail(404, 'Your seat expired. Create or join another room.');
    const existing = submissions.get(code);
    const queue = existing ?? [];
    const result = new Promise((resolve, reject) => queue.push({ action, data, session, feed, resolve, reject }));
    if (!existing) {
      submissions.set(code, queue);
      void drainSubmissions(code, queue);
    }
    return result;
  }

  async function drainSubmissions(code, queue) {
    while (queue.length) {
      await delay(SUBMISSION_BATCH_MS);
      const batch = queue.splice(0, 10);
      try {
        const outcomes = await submitBatch(code, batch);
        for (const [index, outcome] of outcomes.entries()) {
          if (outcome.error) batch[index].reject(outcome.error);
          else batch[index].resolve(outcome.result);
        }
      } catch (error) {
        for (const request of batch) request.reject(error);
      }
    }
    submissions.delete(code);
  }

  async function submitBatch(code, batch) {
    for (let attempt = 0; attempt < MAX_CAS_RETRIES; attempt++) {
      const now = clock();
      const entry = await store.get(code);
      const room = entry ? deserializeRoom(entry.data) : null;
      let changed = room ? maintainRoom(room, now) : false;
      const outcomes = batch.map(request => {
        try {
          const player = requirePlayer(room, request.session);
          const submission = applyMemberAction(room, request.action, request.data, player, now, request.feed);
          if (!submission.unchanged) changed = true;
          return { player, feed: request.feed };
        } catch (error) {
          return { error };
        }
      });
      if (changed) {
        const committed = room.players.length
          ? await store.replace(code, entry.version, serializeRoom(room))
          : await store.remove(code, entry.version);
        if (!committed) {
          await delay(randomInt(15, 75) * Math.min(attempt + 1, 5));
          continue;
        }
      }
      return outcomes.map(outcome => outcome.error ? outcome : { result: view(room, outcome.player, now, outcome.feed) });
    }
    fail(409, 'Busy room — please try that again.', 'room_busy');
  }

  async function handleStored(action, data, session, feed) {
    if (action === 'catalog') return {
      modes, packs: [...packs.values()].map(({ id, name, icon, group }) => ({ id, name, icon, group })),
    };
    if (action === 'create') {
      const now = clock();
      const name = clean(data.name, 24, 'Enter a name of 1–24 characters.');
      const settings = configure(data);
      for (let attempt = 0; attempt < 8; attempt++) {
        const code = generateCode();
        const room = { ...settings, code, phase: 'lobby', players: [], tables: [], qualifiers: [], match: 0, revision: 0 };
        const result = add(room, name, now);
        if (await store.create(code, serializeRoom(room))) return result;
      }
      fail(503, 'Could not allocate a unique room code. Try again.');
    }
    const publicRoom = action === 'join' || action === 'preview';
    const roomCode = publicRoom ? data.code : session.code;
    for (let attempt = 0; attempt < MAX_CAS_RETRIES; attempt++) {
      const now = clock();
      const hint = action === 'state' ? readHints.get(roomCode) : undefined;
      const canCheckVersion = hint && data.revision === hint.revision && now < hint.deadline &&
        now < hint.presence.get(session.token) && (!hint.chatLength ||
          data.chatMatch === hint.match && Number.isSafeInteger(data.chatAfter) && data.chatAfter >= hint.chatLength);
      // Each caller deserializes its own copy and validates its own seat.
      const entry = action === 'state' && attempt === 0
        ? await readState(roomCode, canCheckVersion ? hint.version : undefined)
        : await store.get(roomCode);
      if (entry?.unchanged) return { unchanged: true };
      let room = entry ? deserializeRoom(entry.data) : null;
      let version = entry?.version;
      if (!publicRoom) requirePlayer(room, session);
      if (room && maintainRoom(room, now)) {
        const deleted = !room.players.length;
        const committed = deleted
          ? await store.remove(room.code, version)
          : await store.replace(room.code, version, serializeRoom(room));
        if (!committed) {
          await delay(randomInt(15, 60));
          continue;
        }
        if (deleted) room = null;
        version++;
      }
      if (action === 'preview') return previewPayload(room);
      if (action === 'join') {
        const result = applyJoin(room, data, now);
        if (await store.replace(room.code, version, serializeRoom(room))) return result;
      } else {
        const player = requirePlayer(room, session);
        if (action === 'state') {
          if (now >= nextHeartbeat(player)) {
            room.touched = now;
            player.lastSeen = now;
            if (await store.replace(room.code, version, serializeRoom(room))) version++;
            else return view(room, player, now, data);
          }
          rememberRead(room, version, now);
          return view(room, player, now, data);
        }
        const { result, deleted, unchanged } = applyMemberAction(room, action, data, player, now, feed);
        if (unchanged) return result;
        const committed = deleted
          ? await store.remove(room.code, version)
          : await store.replace(room.code, version, serializeRoom(room));
        if (committed) return result;
        if (attempt + 1 < MAX_CAS_RETRIES) {
          await delay(randomInt(15, 75) * Math.min(attempt + 1, 5));
        }
      }
    }
    fail(409, 'Busy room — please try that again.', 'room_busy');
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
      } else {
        maintainRoom(room, now);
        if (!room.players.length) rooms.delete(room.code);
      }
    }
  }

  return { handle, handleAsync, tick };
}
