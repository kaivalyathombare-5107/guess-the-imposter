import { randomInt, randomUUID } from 'node:crypto';
import { packs } from './packs.js';

export const roundsPerStage = 5;
export const roomCodeLength = 12;
export const roomTtlMs = 2 * 60 * 60 * 1000;
export const modes = {
  quick: { name: 'Quick Game', min: 3, max: 8 },
  tournament: { name: 'Office Tournament', min: 9, max: 64 },
};
const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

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

function reveal(table) {
  const round = table.round;
  const counts = new Map(table.players.map(p => [p.id, 0]));
  for (const id of round.votes.values()) counts.set(id, counts.get(id) + 1);
  const caught = table.players.every(p => p.id === round.imposter || counts.get(p.id) < counts.get(round.imposter));
  const awards = new Map(table.players.map(p => [p.id, caught ? (p.id === round.imposter ? 0 : 20) : (p.id === round.imposter ? 60 : 0)]));
  for (const [id, points] of awards) table.scores.set(id, table.scores.get(id) + points);
  Object.assign(round, { phase: 'reveal', caught, counts, awards });
}

function advance(room, table) {
  const round = table.round;
  if (round.phase === 'clue') {
    round.phase = 'vote';
    return;
  }
  if (round.phase === 'vote') {
    reveal(table);
    return;
  }
  if (round.number < roundsPerStage) {
    openRound(table);
    return;
  }
  round.phase = 'done';
  if (!room.tables.every(table => table.round.phase === 'done')) return;
  if (room.stage !== 'qualifier') {
    room.phase = 'finished';
    return;
  }
  const seats = room.tables.length <= 3 ? 2 : 1;
  const advancing = room.tables.flatMap(table => ranking(table).slice(0, seats).map(p => p.id));
  room.qualifiers = room.tables;
  room.finalists = new Set(advancing);
  openStage(room, 'final', [room.players.filter(p => room.finalists.has(p.id))]);
}

function roundView(table, player) {
  const round = table.round;
  const view = { phase: round.phase, number: round.number };
  if (round.phase === 'clue') Object.assign(view, {
    word: player.id === round.imposter ? round.odd : round.common,
    submitted: round.clues.has(player.id), received: round.clues.size,
  });
  if (round.phase === 'vote' || round.phase === 'reveal') {
    view.clues = table.players.map(p => ({ id: p.id, name: p.name, clue: round.clues.get(p.id) ?? null }));
  }
  if (round.phase === 'vote') Object.assign(view, {
    vote: round.votes.get(player.id) ?? null, received: round.votes.size,
  });
  if (round.phase === 'reveal') view.result = {
    imposter: round.imposter, common: round.common, odd: round.odd, caught: round.caught,
    counts: Object.fromEntries(round.counts), points: round.awards.get(player.id),
  };
  return view;
}

export function createGame(clock = Date.now) {
  const rooms = new Map();

  function locate(code) {
    return rooms.get(typeof code === 'string' ? code.trim().toUpperCase() : '');
  }

  function add(room, name, now) {
    const player = { id: randomUUID(), token: randomUUID(), name };
    room.players.push(player);
    room.touched = now;
    return { token: player.token, state: view(room, player) };
  }

  function view(room, player) {
    const state = {
      code: room.code, mode: room.mode, pack: room.pack, phase: room.phase, stage: room.stage,
      me: player.id, host: room.players[0] === player, hostId: room.players[0]?.id,
      match: room.match, players: room.players.map(({ id, name }) => ({ id, name })),
    };
    const table = room.tables.find(t => t.players.includes(player));
    if (table) Object.assign(state, {
      table: table.number, tableLead: table.lead.id, tableCount: room.tables.length, round: roundView(table, player), leaderboard: ranking(table),
    });
    if (room.qualifiers.length && !table) {
      state.qualified = false;
      state.leaderboard = ranking(room.qualifiers.find(t => t.players.includes(player)));
      if (room.phase === 'finished') state.finalLeaderboard = ranking(room.tables[0]);
    }
    return state;
  }

  function configure(data) {
    if (!Object.hasOwn(modes, data.mode) || !packs.has(data.pack)) fail(400, 'Choose a game mode and a category.');
    return { mode: data.mode, pack: data.pack };
  }

  function handle(action, data = {}, session = {}) {
    const now = clock();
    if (action === 'catalog') return {
      modes, packs: [...packs.values()].map(({ id, name, icon }) => ({ id, name, icon })),
    };
    if (action === 'preview') {
      const room = locate(data.code);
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
        open: room.phase === 'lobby' && room.players.length < modeInfo.max,
      };
    }
    if (action === 'create' || action === 'join') {
      const name = clean(data.name, 24, 'Enter a name of 1–24 characters.');
      if (action === 'join') {
        const room = locate(data.code);
        if (!room) fail(404, 'Room not found. Check the code and try again.');
        if (room.phase !== 'lobby') fail(409, 'This game has started. Ask the host when the next game opens.');
        if (room.players.length >= modes[room.mode].max) fail(409, 'This room is full.');
        return add(room, name, now);
      }
      if (rooms.size >= 500) fail(503, 'All rooms are in use. Try again later.');
      const settings = configure(data);
      let code;
      do { code = Array.from({ length: roomCodeLength }, () => alphabet[randomInt(alphabet.length)]).join(''); }
      while (rooms.has(code));
      const room = { ...settings, code, phase: 'lobby', players: [], tables: [], qualifiers: [], match: 0 };
      rooms.set(code, room);
      return add(room, name, now);
    }

    const room = locate(session.code);
    const player = room?.players.find(p => p.token === session.token);
    if (!player) fail(404, 'Your seat expired. Create or join another room.');
    room.touched = now;

    if (action === 'leave') {
      if (room.phase === 'lobby' || room.phase === 'finished') {
        room.players = room.players.filter(p => p !== player);
        if (!room.players.length) rooms.delete(room.code);
      }
      return {};
    }

    if (action === 'start' || action === 'rematch') {
      if (room.players[0] !== player) fail(403, 'Only the host can do that.');
      if (action === 'rematch') {
        if (room.phase !== 'finished') fail(409, 'Finish this game to play again.');
        if (!packs.has(data.pack)) fail(400, 'Choose a category.');
        room.pack = data.pack;
        room.phase = 'lobby';
        room.stage = undefined;
        room.qualifiers = [];
        room.tables = [];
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
        advance(room, table);
      } else if (action === 'clue') {
        if (round.clues.has(player.id)) fail(409, 'Your clue is already locked.');
        round.clues.set(player.id, clean(data.clue, 40, 'Enter a short clue of up to 40 characters.'));
      } else {
        if (round.votes.has(player.id)) fail(409, 'Your vote is already locked.');
        if (!table.players.some(p => p.id === data.target && p !== player)) fail(400, 'Choose another player at your table.');
        round.votes.set(player.id, data.target);
      }
    }

    return view(room, player);
  }

  function tick() {
    const now = clock();
    for (const room of rooms.values()) {
      if (now - room.touched > roomTtlMs) {
        rooms.delete(room.code);
      }
    }
  }

  return { handle, tick };
}
