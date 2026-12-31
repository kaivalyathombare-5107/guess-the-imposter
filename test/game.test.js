import net from 'node:net';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createGame, serializeRoom, deserializeRoom, playerTimeoutMs, revealDurationMs, roomTtlMs } from '../game.js';
import { createMemoryStore, createUpstashStore, createRedisStore } from '../store.js';

function setup(mode, count) {
  let now = 1000;
  const game = createGame(() => now);
  const created = game.handle('create', { name: 'Guest 1', pack: 'software', mode });
  const code = created.state.code;
  const seats = [{ code, token: created.token }];
  for (let i = 2; i <= count; i++) {
    const { token } = game.handle('join', { code, name: 'Guest ' + i });
    seats.push({ code, token });
  }
  const state = seat => game.handle('state', {}, seat);
  const action = (seat, kind, data) => {
    const current = state(seat);
    return game.handle(kind, {
      stage: current.stage, match: current.match, round: current.round?.number,
      phase: current.round?.phase, ...data,
    }, seat);
  };
  return {
    game, seats, code, state, action,
    time(ms) { now += ms; game.tick(); },
  };
}

function tableLead(room, seats) {
  return seats.find(seat => {
    const { me, tableLead } = room.state(seat);
    return me === tableLead;
  });
}

function groupRound(room, seats, plan) {
  const snapshots = seats.map(room.state);
  const odd = snapshots.find(s => snapshots.filter(other => other.round.word === s.round.word).length === 1);
  assert.ok(odd);
  for (const snapshot of snapshots) {
    assert.deepEqual(Object.keys(snapshot.round).sort(), ['number', 'phase', 'received', 'submitted', 'word']);
  }
  for (const seat of seats) room.action(seat, 'clue', { clue: 'A hint' });
  const lead = tableLead(room, seats);
  assert.equal(room.state(lead).round.phase, 'clue');
  room.action(lead, 'advance');
  assert.equal(room.state(lead).round.phase, 'discussion');
  room.action(lead, 'advance');
  const votes = plan(odd, snapshots);
  votes.forEach((target, i) => {
    if (target) room.action(seats[i], 'vote', { target });
  });
  assert.equal(room.state(lead).round.phase, 'vote');
  room.action(lead, 'advance');
  return { odd, snapshots, result: seats.map(room.state) };
}

test('quick game scores a capture for all non-imposters and ranks the full field after five rounds', () => {
  const room = setup('quick', 4);
  assert.equal(room.action(room.seats[1], 'start', {}).phase, 'active');
  const oddCounts = new Map();
  const expected = new Map();
  const expectedPairs = new Set();
  for (let round = 1; round <= 5; round++) {
    const { odd, result } = groupRound(room, room.seats, (odd, players) => {
      const decoys = players.filter(p => p.me !== odd.me);
      return players.map(p => p.me === odd.me ? decoys[0].me : p.me === decoys[0].me ? decoys[1].me : odd.me);
    });
    assert.equal(result[0].round.number, round);
    oddCounts.set(odd.me, (oddCounts.get(odd.me) ?? 0) + 1);
    for (const player of result) {
      assert.equal(player.round.result.caught, true);
      assert.equal(player.round.result.points, player.me === odd.me ? 0 : 20);
      expected.set(player.me, (expected.get(player.me) ?? 0) + player.round.result.points);
      assert.equal(player.round.result.imposter, odd.me);
    }
    const { common, odd: related } = result[0].round.result;
    expectedPairs.add([common, related].sort().join('/'));
    room.time(revealDurationMs);
  }
  assert.deepEqual([...oddCounts.values()].sort(), [1, 1, 1, 2]);
  assert.equal(expectedPairs.size, 5);
  const final = room.state(room.seats[0]);
  assert.equal(final.phase, 'finished');
  assert.deepEqual(final.leaderboard.map(p => [p.rank, p.score]), [[1, 80], [1, 80], [1, 80], [4, 60]]);
  for (const p of final.leaderboard) assert.equal(p.score, expected.get(p.id));
  assert.throws(() => room.action(room.seats[1], 'rematch', { pack: 'food' }), { status: 403 });
  const lobby = room.action(room.seats[0], 'rematch', { pack: 'food' });
  assert.equal(lobby.phase, 'lobby');
  assert.equal(lobby.pack, 'food');
  assert.equal(lobby.round, undefined);
});

test('a quick game requires three seats and completes five rounds at the minimum', () => {
  const room = setup('quick', 2);
  const [host, guest] = room.seats;
  assert.throws(() => room.action(guest, 'start', {}), { status: 409 });
  const { token } = room.game.handle('join', { code: room.code, name: 'Third player' });
  room.seats.push({ code: room.code, token });
  room.action(host, 'start', {});
  for (let round = 1; round <= 5; round++) {
    const { result } = groupRound(room, room.seats, (odd, players) =>
      players.map((p, i) => p.me === odd.me ? players[(i + 1) % players.length].me : odd.me));
    assert.equal(result[0].round.number, round);
    assert.equal(result[0].round.result.caught, true);
    room.time(revealDurationMs);
  }
  const final = room.state(guest);
  assert.equal(final.phase, 'finished');
  assert.deepEqual(final.leaderboard.map(player => player.score), [80, 60, 60]);
});

test('a late player can chat immediately and enters the next round with zero points', async () => {
  let now = 1000;
  const store = createMemoryStore({ ttlMs: roomTtlMs, clock: () => now });
  const game = createGame(() => now, store);
  const create = await game.handleAsync('create', { name: 'Host', mode: 'quick', pack: 'software' });
  const code = create.state.code;
  const host = { code, token: create.token };
  for (const name of ['Two', 'Three']) await game.handleAsync('join', { code, name });
  await game.handleAsync('start', {}, host);
  assert.equal((await game.handleAsync('preview', { code })).open, true);
  const joined = await game.handleAsync('join', { code, name: 'Late' });
  const late = { code, token: joined.token };
  assert.equal(joined.state.waitingForRound, true);
  assert.equal(joined.state.round, undefined);
  await game.handleAsync('chat', { match: 1, id: 'hello', text: 'Hi!' }, late);
  assert.equal((await game.handleAsync('state', {}, host)).chat[0].text, 'Hi!');
  const context = { match: 1, stage: 'quick', round: 1 };
  await assert.rejects(game.handleAsync('clue', { ...context, clue: 'A hint' }, late), { status: 409 });
  const advance = phase => game.handleAsync('advance', { ...context, phase }, host);
  await advance('clue');
  const voting = await advance('discussion');
  assert.equal(voting.round.clues.length, 3);
  await advance('vote');
  now += revealDurationMs;
  const next = await game.handleAsync('state', {}, late);
  assert.equal(next.waitingForRound, undefined);
  assert.equal(next.round.number, 2);
  assert.ok(next.round.word);
  assert.equal(next.leaderboard.find(player => player.id === next.me).score, 0);
  await game.handleAsync('clue', { ...context, round: 2, clue: 'A hint' }, late);
});

test('ties and abstentions award the imposter 60; submissions stay private and locked', () => {
  const room = setup('quick', 4);
  room.action(room.seats[0], 'start', {});
  const [seat, other] = room.seats;
  room.action(seat, 'clue', { clue: 'Private hint' });
  assert.equal(room.state(seat).round.submitted, true);
  assert.equal(room.state(other).round.clues, undefined);
  assert.throws(() => room.action(seat, 'clue', { clue: 'Again' }), { status: 409 });
  const snapshots = room.seats.map(room.state);
  const odd = snapshots.find(s => snapshots.filter(p => p.round.word === s.round.word).length === 1);
  const others = snapshots.filter(p => p !== odd);
  room.time(60_000);
  assert.equal(room.state(seat).round.phase, 'clue');
  assert.throws(() => room.action(other, 'advance'), { status: 403 });
  room.action(seat, 'advance');
  assert.throws(() => room.action(seat, 'advance', { phase: 'clue' }), { status: 409 });
  assert.equal(room.state(seat).round.clues.filter(p => p.clue).length, 1);
  const oddSeat = room.seats[snapshots.indexOf(odd)];
  assert.equal(room.state(oddSeat).round.phase, 'discussion');
  assert.equal(room.state(oddSeat).round.word, undefined);
  assert.throws(() => room.action(oddSeat, 'vote', { target: others[0].me }), { status: 409 });
  room.action(seat, 'advance');
  assert.throws(() => room.action(oddSeat, 'vote', { target: odd.me }), { status: 400 });
  room.action(oddSeat, 'vote', { target: others[0].me });
  assert.equal(room.state(room.seats[snapshots.indexOf(others[0])]).round.vote, null);
  assert.throws(() => room.action(oddSeat, 'vote', { target: others[1].me }), { status: 409 });
  room.action(room.seats[snapshots.indexOf(others[0])], 'vote', { target: odd.me });
  room.time(60_000);
  assert.equal(room.state(seat).round.phase, 'vote');
  room.action(seat, 'advance');
  assert.equal(room.state(oddSeat).round.result.points, 60);
  assert.equal(room.state(oddSeat).round.result.caught, false);
  assert.equal(room.state(seat).round.remainingMs, revealDurationMs);
  room.time(revealDurationMs - 1);
  assert.equal(room.state(seat).round.phase, 'reveal');
  assert.throws(() => room.action(seat, 'advance', { phase: 'vote' }), { status: 409 });
  assert.throws(() => room.action(seat, 'advance'), { status: 409 });
  room.time(1);
  assert.equal(room.state(seat).round.number, 2);
  room.action(seat, 'advance');
  room.action(seat, 'advance');
  room.action(seat, 'advance');
  const noVotes = room.state(seat);
  assert.equal(noVotes.round.result.caught, false);
  assert.equal(Object.values(noVotes.round.result.counts).reduce((a, b) => a + b), 0);
});

test('six players start in Quick Game even if an older client asked for a tournament', () => {
  const room = setup('tournament', 6);
  const started = room.action(room.seats[0], 'start');
  assert.equal(started.mode, 'quick');
  assert.equal(started.tableCount, 1);
});

for (const count of [7, 8, 9, 10]) {
  test(`${count}-player office tournament seeds a four-seat final with fresh pairs`, () => {
    const finalSize = 4;
    const room = setup('quick', count);
    const preview = room.game.handle('preview', { code: room.code });
    assert.equal(preview.maxPlayers, 10);
    assert.equal(preview.open, count < 10);
    if (count === 10) assert.throws(() => room.game.handle('join', { code: room.code, name: 'Extra' }), { status: 409 });
    assert.equal(room.action(room.seats[0], 'start', {}).mode, 'tournament');
    if (count === 10) assert.throws(() => room.game.handle('join', { code: room.code, name: 'Extra' }), { status: 409 });
    assert.throws(() => room.game.handle('state', {}, { code: room.code, token: 'missing' }), { status: 404 });
    assert.throws(() => room.game.handle('chat', { match: 1, id: 'unseated', text: 'Hello' },
      { code: room.code, token: 'missing' }), { status: 404 });
    const groups = new Map();
    for (const seat of room.seats) {
      const table = room.state(seat).table;
      if (!groups.has(table)) groups.set(table, []);
      groups.get(table).push(seat);
    }
    assert.deepEqual([...groups.values()].map(seats => seats.length).sort(), [Math.floor(count / 2), Math.ceil(count / 2)]);
    const host = room.seats[0];
    const otherTable = room.seats.find(seat => room.state(seat).table !== room.state(host).table);
    const message = { match: 1, id: 'first', text: 'Compare the clues', name: 'Fake name' };
    assert.deepEqual(room.action(host, 'chat', message), { sequence: 1 });
    assert.deepEqual(room.action(host, 'chat', message), { sequence: 1 });
    assert.equal(room.state(otherTable).chat[0].name, 'Guest 1');
    assert.equal(room.state(otherTable).chat[0].text, 'Compare the clues');
    assert.deepEqual(room.game.handle('state', { chatMatch: 1, chatAfter: 1 }, otherTable).chat, []);
    assert.equal(room.game.handle('state', { chatMatch: 0, chatAfter: 1 }, otherTable).chat.length, 1);
    const qualifierPairs = new Set();
    for (let round = 0; round < 5; round++) {
      for (const seats of groups.values()) {
        const { result } = groupRound(room, seats, (odd, players) =>
          players.map((p, i) => p.me === odd.me ? players[(i + 1) % players.length].me : odd.me));
        const { common, odd } = result[0].round.result;
        qualifierPairs.add([common, odd].sort().join('/'));
        room.time(revealDurationMs);
      }
    }
    const finalists = room.seats.filter(seat => room.state(seat).round);
    const eliminated = room.seats.find(seat => !finalists.includes(seat));
    const visitor = count === 9 ? room.game.handle('join', { code: room.code, name: 'Late finalist' }) : null;
    assert.equal(visitor?.state.round, undefined);
    assert.equal(visitor?.state.waitingForRound, undefined);
    assert.equal(finalists.length, finalSize);
    assert.equal(room.state(eliminated).chat.length, 1);
    room.action(eliminated, 'chat', { match: 1, id: 'final-watch', text: 'Good luck!' });
    assert.equal(room.state(finalists[0]).chat.length, 2);
    assert.ok(room.state(finalists[0]).leaderboard.every(p => p.score === 0));
    for (let round = 0; round < 5; round++) {
      const { result } = groupRound(room, finalists, (odd, players) =>
        players.map((p, i) => p.me === odd.me ? players[(i + 1) % players.length].me : odd.me));
      const { common, odd } = result[0].round.result;
      assert.equal(qualifierPairs.has([common, odd].sort().join('/')), false);
      room.time(revealDurationMs);
    }
    assert.equal(room.state(finalists[0]).phase, 'finished');
    assert.equal(room.state(eliminated).finalLeaderboard.length, finalSize);
    assert.equal(room.state(eliminated).qualified, false);
    if (visitor) {
      const final = room.state({ code: room.code, token: visitor.token });
      assert.equal(final.finalLeaderboard.length, finalSize);
      assert.equal(final.leaderboard, undefined);
    }
    assert.equal(room.state(eliminated).chat, undefined);
    assert.throws(() => room.game.handle('chat', message, host), { status: 409 });
    if (count === 7) room.action(room.seats[1], 'leave');
    room.action(host, 'rematch', { pack: 'software' });
    assert.equal(room.action(host, 'start').mode, count === 7 ? 'quick' : 'tournament');
    assert.deepEqual(room.state(host).chat, []);
    assert.throws(() => room.game.handle('chat', message, host), { status: 409 });
  });
}

test('a six-player lobby has room for a seventh until Quick Game starts', () => {
  const room = setup('quick', 6);
  const preview = room.game.handle('preview', { code: room.code });
  assert.equal(preview.maxPlayers, 10);
  assert.equal(preview.open, true);
  const join = () => room.game.handle('join', { code: room.code, name: 'Seventh player' });
  assert.equal(room.action(room.seats[0], 'start').leaderboard.length, 6);
  assert.throws(join, { status: 409 });
});

test('chat storage scales with each mode’s seat limit', () => {
  for (const [mode, count, limit] of [['quick', 3, 93], ['tournament', 9, 156]]) {
    const room = setup(mode, count);
    const [host] = room.seats;
    room.action(host, 'start');
    for (let index = 0; index < limit; index++) {
      room.action(host, 'chat', { id: `message-${index}`, text: 'Hello' });
      room.time(500);
    }
    assert.equal(room.state(host).chat.length, limit);
    assert.throws(() => room.action(host, 'chat', { id: 'extra', text: 'Hello' }), { status: 429 });
  }
});

test('rooms use unique 12-character codes and close when the last seat expires', () => {
  const codes = new Set();
  for (let i = 0; i < 20; i++) {
    const room = setup('quick', 1);
    assert.match(room.code, /^[A-HJ-NP-Z2-9]{12}$/);
    assert.equal(codes.has(room.code), false);
    codes.add(room.code);
  }
  const room = setup('quick', 1);
  room.time(playerTimeoutMs);
  assert.throws(() => room.state(room.seats[0]), { status: 404 });
  assert.throws(() => room.game.handle('preview', { code: room.code }), { status: 404 });
});

test('departures clear affected votes, replace the table lead and skip a round without its imposter', () => {
  const room = setup('quick', 5);
  const [host] = room.seats;
  room.action(host, 'start');
  const views = room.seats.map(room.state);
  const imposter = views.findIndex(view => views.filter(other => other.round.word === view.round.word).length === 1);
  const departing = room.seats.findIndex((_, index) => index !== 0 && index !== imposter);
  room.action(host, 'advance');
  room.action(host, 'advance');
  room.action(host, 'vote', { target: views[departing].me });
  room.action(room.seats[departing], 'leave');
  const afterLeave = room.state(host);
  assert.equal(afterLeave.round.vote, null);
  assert.equal(afterLeave.round.clues.length, 4);
  assert.throws(() => room.state(room.seats[departing]), { status: 404 });
  room.action(room.seats[imposter], 'leave');
  const remaining = room.seats.filter((_, index) => index !== imposter && index !== departing);
  const next = room.state(remaining[0]);
  assert.equal(next.round.number, 2);
  assert.ok(next.leaderboard.every(player => player.score === 0));
  const lead = tableLead(room, remaining);
  room.action(lead, 'leave');
  const newLead = tableLead(room, remaining.filter(seat => seat !== lead));
  assert.ok(newLead);
  assert.equal(room.action(newLead, 'advance').round.phase, 'discussion');
});

test('presence updates keep connected players and remove a disconnected host across server instances', async () => {
  let now = 1000;
  const store = createMemoryStore({ ttlMs: roomTtlMs, clock: () => now });
  const first = createGame(() => now, store);
  const second = createGame(() => now, store);
  const created = await first.handleAsync('create', { name: 'Host', pack: 'software', mode: 'quick' });
  const code = created.state.code;
  const guest = await second.handleAsync('join', { code, name: 'Guest' });
  const host = { code, token: created.token };
  const seat = { code, token: guest.token };
  now += playerTimeoutMs / 2;
  assert.equal((await first.handleAsync('state', {}, seat)).players.length, 2);
  now += playerTimeoutMs / 2;
  const current = await second.handleAsync('state', {}, seat);
  assert.equal(current.players.length, 1);
  assert.equal(current.host, true);
  await assert.rejects(first.handleAsync('state', {}, host), { status: 404 });
  await second.handleAsync('leave', {}, seat);
  assert.equal(await store.get(code), null);
});

test('exact name matches become co-hosts and can remove other players from an active game', async () => {
  const store = createMemoryStore({ ttlMs: roomTtlMs });
  const first = createGame(Date.now, store);
  const second = createGame(Date.now, store);
  const created = await first.handleAsync('create', { name: 'Host', pack: 'software', mode: 'quick' });
  const code = created.state.code;
  const host = { code, token: created.token };
  const duplicate = await second.handleAsync('join', { code, name: 'Host' });
  const different = await first.handleAsync('join', { code, name: 'host' });
  const guest = await second.handleAsync('join', { code, name: 'Guest' });
  const coHost = { code, token: duplicate.token };
  assert.equal(duplicate.state.host, true);
  assert.equal(duplicate.state.hostId, created.state.me);
  assert.equal(different.state.host, false);
  await first.handleAsync('start', {}, host);
  await assert.rejects(second.handleAsync('remove', { target: guest.state.me },
    { code, token: different.token }), { status: 403 });
  await assert.rejects(first.handleAsync('remove', { target: created.state.me }, coHost), { status: 403 });
  const updated = await second.handleAsync('remove', { target: guest.state.me }, coHost);
  assert.equal(updated.players.some(player => player.id === guest.state.me), false);
  await assert.rejects(first.handleAsync('state', {}, { code, token: guest.token }), { status: 404 });
  const remaining = await first.handleAsync('remove', { target: duplicate.state.me }, host);
  assert.equal(remaining.players.some(player => player.id === duplicate.state.me), false);
});

test('incremental state sends chat and game changes without resending unchanged snapshots', () => {
  const room = setup('quick', 3);
  const [host, guest, other] = room.seats;
  room.action(host, 'start');
  const state = room.state(guest);
  const feed = { revision: state.revision, chatMatch: state.match, chatAfter: 0, chatLimit: 1 };
  const compact = { ...feed, structureRevision: state.structureRevision, rosterRevision: state.rosterRevision };
  assert.deepEqual(room.game.handle('state', feed, guest), { unchanged: true });
  room.action(host, 'chat', { id: 'first', text: 'First' });
  room.action(other, 'chat', { id: 'second', text: 'Second' });
  const first = room.game.handle('state', feed, guest);
  assert.equal(first.unchanged, true);
  assert.equal(first.moreChat, true);
  assert.deepEqual(first.chat.map(message => message.text), ['First']);
  const second = room.game.handle('state', { ...feed, chatAfter: 1 }, guest);
  assert.equal(second.moreChat, false);
  assert.deepEqual(second.chat.map(message => message.text), ['Second']);
  room.action(host, 'clue', { clue: 'Private hint' });
  const progress = room.game.handle('state', { ...compact, chatAfter: 2 }, guest);
  assert.deepEqual(progress, { partial: true, revision: state.revision + 1, progress: { received: 1, submitted: false } });
  room.action(host, 'advance');
  const changed = room.game.handle('state', { ...compact, chatAfter: 2 }, guest);
  assert.notEqual(changed.revision, feed.revision);
  assert.equal(changed.round.phase, 'discussion');
  assert.equal(changed.players, undefined);
  assert.deepEqual(changed.chat, []);
  assert.equal(room.state(guest).chat.length, 2);
  room.game.handle('join', { code: room.code, name: 'Late guest' });
  const joined = room.game.handle('state', compact, guest);
  assert.ok(joined.players.some(player => player.name === 'Late guest'));
});

test('shared store persists rooms across separate game instances and retries concurrent writes', async () => {
  let now = 1000;
  const store = createMemoryStore({ ttlMs: roomTtlMs, clock: () => now });
  const instanceA = createGame(() => now, store);
  const instanceB = createGame(() => now, store);

  const created = await instanceA.handleAsync('create', { name: 'Host', pack: 'software', mode: 'quick' });
  const code = created.state.code;
  const seats = [{ code, token: created.token }];

  // Simulate players joining concurrently across two separate serverless instances.
  const joins = await Promise.all([
    instanceB.handleAsync('join', { code, name: 'Player 2' }),
    instanceA.handleAsync('join', { code, name: 'Player 3' }),
    instanceB.handleAsync('join', { code, name: 'Player 4' }),
  ]);
  for (const j of joins) seats.push({ code, token: j.token });

  const hostState = await instanceB.handleAsync('state', {}, seats[0]);
  assert.equal(hostState.players.length, 4);

  const preview = await instanceA.handleAsync('preview', { code });
  assert.equal(preview.playerCount, 4);
  assert.equal(preview.open, true);

  // Two guests try to start at once. The room should only start once.
  const starts = await Promise.allSettled([
    instanceA.handleAsync('start', {}, seats[1]),
    instanceB.handleAsync('start', {}, seats[2]),
  ]);
  assert.equal(starts.filter(result => result.status === 'fulfilled').length, 1);
  assert.equal(starts.find(result => result.status === 'rejected').reason.status, 409);
  const startedVersion = (await store.get(code)).version;
  const retriedStart = await instanceB.handleAsync('start', { match: 0 }, seats[1]);
  assert.equal(retriedStart.match, 1);
  assert.equal((await store.get(code)).version, startedVersion);
  const snapshots = await Promise.all(seats.map((seat, i) =>
    (i % 2 === 0 ? instanceA : instanceB).handleAsync('state', {}, seat)));
  assert.ok(snapshots.every(state => state.match === 1));
  await Promise.all(snapshots.map((s, i) =>
    (i % 2 === 0 ? instanceB : instanceA).handleAsync('clue', {
      stage: s.stage, match: s.match, round: s.round.number, phase: 'clue', clue: 'Hint ' + i,
    }, seats[i])));

  const afterClues = await instanceA.handleAsync('state', {}, seats[0]);
  assert.equal(afterClues.round.received, 4);

  await Promise.all(seats.map((seat, i) => (i % 2 === 0 ? instanceA : instanceB).handleAsync('chat', {
    match: afterClues.match, id: `message-${i}`, text: `Compare hint ${i}`,
  }, seat)));
  const chat = (await instanceB.handleAsync('state', {}, seats[1])).chat;
  assert.deepEqual(chat.map(message => message.sequence), [1, 2, 3, 4]);
  assert.equal(new Set(chat.map(message => message.id)).size, 4);

  const context = { stage: afterClues.stage, match: afterClues.match, round: 1 };
  for (const phase of ['clue', 'discussion', 'vote']) {
    await instanceA.handleAsync('advance', { ...context, phase }, seats[0]);
  }
  const persisted = await store.get(code);
  assert.equal(persisted.data.tables[0].round.advanceAt, now + revealDurationMs);
  assert.equal(persisted.data.chat.length, 4);
  now += revealDurationMs;
  const next = await Promise.all(seats.map((seat, i) =>
    (i % 2 === 0 ? instanceA : instanceB).handleAsync('state', {}, seat)));
  assert.ok(next.every(state => state.round.number === 2 && state.round.phase === 'clue'));
  assert.equal((await store.get(code)).version, persisted.version + 1);

  for (let round = 2; round <= 5; round++) {
    for (const phase of ['clue', 'discussion', 'vote']) {
      await instanceB.handleAsync('advance', { ...context, round, phase }, seats[0]);
    }
    if (round === 2) {
      const oldRoom = await store.get(code);
      delete oldRoom.data.tables[0].round.advanceAt;
      await store.replace(code, oldRoom.version, oldRoom.data);
      const reveal = await instanceA.handleAsync('state', {}, seats[0]);
      assert.equal(reveal.round.remainingMs, revealDurationMs);
    }
    now += revealDurationMs;
  }
  const finished = await instanceB.handleAsync('state', {}, seats[2]);
  assert.equal(finished.phase, 'finished');
  assert.equal(finished.chat, undefined);
  assert.equal((await store.get(code)).data.chat, undefined);

  // Verify TTL expiration via shared store.
  now += roomTtlMs + 1;
  await assert.rejects(() => instanceA.handleAsync('state', {}, seats[0]), { status: 404 });
});

test('a heartbeat conflict still returns room state and repeated clue writes count once', async () => {
  let now = 1000;
  const store = createMemoryStore({ ttlMs: roomTtlMs, clock: () => now });
  const game = createGame(() => now, store);
  const created = await game.handleAsync('create', { name: 'Host', pack: 'random' });
  const code = created.state.code;
  const seats = [{ code, token: created.token }];
  for (const name of ['Two', 'Three']) {
    const joined = await game.handleAsync('join', { code, name });
    seats.push({ code, token: joined.token });
  }

  const get = store.get;
  let reads = 0;
  store.get = async roomCode => {
    reads++;
    return get(roomCode);
  };
  const lobbyViews = await Promise.all(seats.map(seat => game.handleAsync('state', {}, seat)));
  assert.equal(reads, 1);
  assert.deepEqual(lobbyViews.map(view => view.me), lobbyViews[0].players.map(player => player.id));
  store.get = get;

  now += 35000;
  const replace = store.replace;
  let heartbeatConflicts = 0;
  store.replace = async () => {
    heartbeatConflicts++;
    return false;
  };
  const [host] = seats;
  const lobby = await game.handleAsync('state', {}, host);
  assert.equal(lobby.players.length, 3);
  assert.equal(heartbeatConflicts, 1);
  store.replace = replace;

  const start = await game.handleAsync('start', {}, host);
  const clue = { clue: 'My clue', stage: start.stage, match: start.match, round: start.round.number };
  const beforeBatch = (await store.get(code)).version;
  const responses = await Promise.all(seats.map(seat => game.handleAsync('clue', clue, seat)));
  assert.ok(responses.every(response => response.round.received === 3 && response.round.submitted));
  assert.equal((await store.get(code)).version, beforeBatch + 1);
  await game.handleAsync('clue', clue, host);
  const result = await game.handleAsync('state', {}, host);
  assert.equal(result.round.received, 3);
  assert.equal(result.revision, start.revision + 3);
});

test('upstash store sends atomic SET NX and Lua CAS commands with 2-hour TTL', async () => {
  const calls = [];
  const mem = new Map();
  const fakeFetch = async (_url, init) => {
    const args = JSON.parse(init.body);
    calls.push(args);
    const [cmd, key, ...rest] = args;
    if (cmd === 'GET') return { ok: true, json: async () => ({ result: mem.get(key) ?? null }) };
    if (cmd === 'SET') {
      if (rest.includes('NX') && mem.has(key)) return { ok: true, json: async () => ({ result: null }) };
      mem.set(key, rest[0]);
      return { ok: true, json: async () => ({ result: 'OK' }) };
    }
    if (cmd === 'EVAL') {
      const targetKey = rest[1];
      const expectedVer = rest[2];
      const cur = mem.get(targetKey);
      if (args[1].includes('return raw')) {
        const result = !cur ? null : cur.split('\n')[0] === expectedVer ? 0 : cur;
        return { ok: true, json: async () => ({ result }) };
      }
      if (args[1].includes('DEL')) {
        if (!cur) return { ok: true, json: async () => ({ result: 1 }) };
        if (cur.split('\n')[0] !== expectedVer) return { ok: true, json: async () => ({ result: 0 }) };
        mem.delete(targetKey);
        return { ok: true, json: async () => ({ result: 1 }) };
      }
      if (!cur || cur.split('\n')[0] !== expectedVer) return { ok: true, json: async () => ({ result: 0 }) };
      mem.set(targetKey, rest[3]);
      return { ok: true, json: async () => ({ result: 1 }) };
    }
    throw new Error('Unexpected command: ' + cmd);
  };

  const store = createUpstashStore({
    url: 'https://fake.upstash.io/',
    token: 'test-token',
    ttlMs: roomTtlMs,
    fetchImpl: fakeFetch,
  });
  let now = 1000;
  const instA = createGame(() => now, store);
  const instB = createGame(() => now, store);

  const created = await instA.handleAsync('create', { name: 'Alice', pack: 'design', mode: 'quick' });
  const joined = await instB.handleAsync('join', { code: created.state.code, name: 'Bob' });
  const host = { code: created.state.code, token: created.token };
  const seen = await instA.handleAsync('state', {}, host);
  assert.equal(seen.players.length, 2);
  const feed = { revision: seen.revision };
  assert.deepEqual(await instA.handleAsync('state', feed, host), { unchanged: true });
  assert.match(calls.at(-1)[1], /return raw/);
  await instB.handleAsync('join', { code: host.code, name: 'Sam' });
  assert.equal((await instA.handleAsync('state', feed, host)).players.length, 3);

  // Confirm TTL is 7200s on SET and CAS EVAL.
  const setCall = calls.find(c => c[0] === 'SET');
  assert.equal(setCall[4], '7200');
  const evalCall = calls.find(c => c[0] === 'EVAL');
  assert.equal(evalCall[6], '7200');

  // Roundtrip serialize/deserialize preserves valid room structure.
  const env = await store.get(created.state.code);
  const restored = deserializeRoom(JSON.parse(JSON.stringify(serializeRoom(deserializeRoom(env.data)))));
  assert.equal(restored.players.length, 3);
  assert.equal(joined.state.players.length, 2);
  now += playerTimeoutMs / 2;
  const refreshed = await instA.handleAsync('state', {}, host);
  now += playerTimeoutMs / 2;
  const afterExpiry = await instA.handleAsync('state', { revision: refreshed.revision }, host);
  assert.equal(afterExpiry.players.length, 1);
  await assert.rejects(instB.handleAsync('state', {}, { code: host.code, token: joined.token }), { status: 404 });
});

test('redis:// store speaks RESP2 with AUTH, SET EX NX, GET, and Lua CAS EVAL', async () => {
  const mem = new Map();
  let authed = false;

  const parseArray = buf => {
    const firstEnd = buf.indexOf('\r\n');
    if (firstEnd === -1) return null;
    const count = Number(buf.toString('utf8', 1, firstEnd));
    let cursor = firstEnd + 2;
    const items = [];
    for (let i = 0; i < count; i++) {
      const lenEnd = buf.indexOf('\r\n', cursor);
      if (lenEnd === -1) return null;
      const len = Number(buf.toString('utf8', cursor + 1, lenEnd));
      const start = lenEnd + 2;
      if (start + len + 2 > buf.length) return null;
      items.push(buf.toString('utf8', start, start + len));
      cursor = start + len + 2;
    }
    return { items, next: cursor };
  };

  const server = net.createServer(socket => {
    let buf = Buffer.alloc(0);
    socket.on('data', chunk => {
      buf = Buffer.concat([buf, chunk]);
      while (true) {
        const parsed = parseArray(buf);
        if (!parsed) return;
        buf = buf.subarray(parsed.next);
        const [cmd, ...rest] = parsed.items;
        const upper = cmd.toUpperCase();
        if (upper === 'AUTH') {
          authed = rest.at(-1) === 'secret';
          socket.write(authed ? '+OK\r\n' : '-ERR invalid password\r\n');
        } else if (!authed) {
          socket.write('-NOAUTH Authentication required.\r\n');
        } else if (upper === 'GET') {
          const val = mem.get(rest[0]);
          if (val === undefined) socket.write('$-1\r\n');
          else {
            const b = Buffer.from(val, 'utf8');
            socket.write(`$${b.length}\r\n`);
            socket.write(b);
            socket.write('\r\n');
          }
        } else if (upper === 'SET') {
          if (rest.includes('NX') && mem.has(rest[0])) socket.write('$-1\r\n');
          else { mem.set(rest[0], rest[1]); socket.write('+OK\r\n'); }
        } else if (upper === 'EVAL') {
          const key = rest[2];
          const expectedVer = rest[3];
          const cur = mem.get(key);
          if (rest[0].includes('DEL')) {
            if (!cur) socket.write(':1\r\n');
            else if (cur.split('\n')[0] !== expectedVer) socket.write(':0\r\n');
            else { mem.delete(key); socket.write(':1\r\n'); }
          } else if (!cur || cur.split('\n')[0] !== expectedVer) {
            socket.write(':0\r\n');
          } else {
            mem.set(key, rest[4]);
            socket.write(':1\r\n');
          }
        } else {
          socket.write('-ERR unknown command\r\n');
        }
      }
    });
  });

  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const { port } = server.address();
    const store = createRedisStore({ url: `redis://default:secret@127.0.0.1:${port}`, ttlMs: roomTtlMs });
    const instA = createGame(Date.now, store);
    const instB = createGame(Date.now, store);

    const created = await instA.handleAsync('create', { name: 'Zoë 🎮', pack: 'movies', mode: 'quick' });
    const joined = await instB.handleAsync('join', { code: created.state.code, name: 'Kai' });
    const check = await instA.handleAsync('state', {}, { code: created.state.code, token: created.token });
    assert.equal(check.players.length, 2);
    assert.equal(check.players[0].name, 'Zoë 🎮');
    assert.equal(joined.state.players[1].name, 'Kai');
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});



