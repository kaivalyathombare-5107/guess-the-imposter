import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createGame } from '../game.js';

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
  assert.throws(() => room.action(room.seats[1], 'start', {}), { status: 403 });
  room.action(room.seats[0], 'start', {});
  assert.throws(() => room.game.handle('join', { code: room.code, name: 'Late' }), { status: 409 });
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
    room.action(room.seats[0], 'advance');
  }
  assert.deepEqual([...oddCounts.values()].sort(), [1, 1, 1, 2]);
  assert.equal(expectedPairs.size, 5);
  const final = room.state(room.seats[0]);
  assert.equal(final.phase, 'finished');
  assert.deepEqual(final.leaderboard.map(p => [p.rank, p.score]), [[1, 80], [1, 80], [1, 80], [4, 60]]);
  for (const p of final.leaderboard) assert.equal(p.score, expected.get(p.id));
  const lobby = room.action(room.seats[0], 'rematch', { pack: 'food' });
  assert.equal(lobby.phase, 'lobby');
  assert.equal(lobby.pack, 'food');
  assert.equal(lobby.round, undefined);
});

test('a quick game requires three seats and completes five rounds at the minimum', () => {
  const room = setup('quick', 2);
  const [host, guest] = room.seats;
  assert.throws(() => room.action(host, 'start', {}), { status: 409 });
  const { token } = room.game.handle('join', { code: room.code, name: 'Third player' });
  room.seats.push({ code: room.code, token });
  room.action(host, 'start', {});
  for (let round = 1; round <= 5; round++) {
    const { result } = groupRound(room, room.seats, (odd, players) =>
      players.map((p, i) => p.me === odd.me ? players[(i + 1) % players.length].me : odd.me));
    assert.equal(result[0].round.number, round);
    assert.equal(result[0].round.result.caught, true);
    room.action(host, 'advance');
  }
  const final = room.state(guest);
  assert.equal(final.phase, 'finished');
  assert.deepEqual(final.leaderboard.map(player => player.score), [80, 60, 60]);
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
  room.time(60_000);
  assert.equal(room.state(seat).round.phase, 'reveal');
  assert.throws(() => room.action(seat, 'advance', { phase: 'vote' }), { status: 409 });
  room.action(seat, 'advance');
  room.action(seat, 'advance');
  room.action(seat, 'advance');
  const noVotes = room.state(seat);
  assert.equal(noVotes.round.result.caught, false);
  assert.equal(Object.values(noVotes.round.result.counts).reduce((a, b) => a + b), 0);
});

for (const [count, finalSize] of [[9, 4], [64, 8]]) {
  test(`${count}-player office tournament seeds a ${finalSize}-seat final with fresh pairs`, () => {
    const room = setup('tournament', count);
    room.action(room.seats[0], 'start', {});
    assert.throws(() => room.game.handle('state', {}, { code: room.code, token: 'missing' }), { status: 404 });
    const groups = new Map();
    for (const seat of room.seats) {
      const table = room.state(seat).table;
      if (!groups.has(table)) groups.set(table, []);
      groups.get(table).push(seat);
    }
    const qualifierPairs = new Set();
    for (let round = 0; round < 5; round++) {
      for (const seats of groups.values()) {
        assert.ok(seats.length >= 4 && seats.length <= 8);
        const { result } = groupRound(room, seats, (odd, players) =>
          players.map((p, i) => p.me === odd.me ? players[(i + 1) % players.length].me : odd.me));
        const { common, odd } = result[0].round.result;
        qualifierPairs.add([common, odd].sort().join('/'));
        room.action(tableLead(room, seats), 'advance');
      }
    }
    const finalists = room.seats.filter(seat => room.state(seat).round);
    assert.equal(finalists.length, finalSize);
    assert.ok(room.state(finalists[0]).leaderboard.every(p => p.score === 0));
    for (let round = 0; round < 5; round++) {
      const { result } = groupRound(room, finalists, (odd, players) =>
        players.map((p, i) => p.me === odd.me ? players[(i + 1) % players.length].me : odd.me));
      const { common, odd } = result[0].round.result;
      assert.equal(qualifierPairs.has([common, odd].sort().join('/')), false);
      room.action(tableLead(room, finalists), 'advance');
    }
    const eliminated = room.seats.find(seat => !finalists.includes(seat));
    assert.equal(room.state(finalists[0]).phase, 'finished');
    assert.equal(room.state(eliminated).finalLeaderboard.length, finalSize);
    assert.equal(room.state(eliminated).qualified, false);
  });
}

test('rooms use unique 12-character codes and expire after two hours of inactivity', () => {
  const codes = new Set();
  for (let i = 0; i < 20; i++) {
    const room = setup('quick', 1);
    assert.match(room.code, /^[A-HJ-NP-Z2-9]{12}$/);
    assert.equal(codes.has(room.code), false);
    codes.add(room.code);
  }
  const room = setup('quick', 1);
  room.time(2 * 60 * 60 * 1000);
  assert.equal(room.state(room.seats[0]).code, room.code);
  room.time(2 * 60 * 60 * 1000 + 1);
  assert.throws(() => room.state(room.seats[0]), { status: 404 });
});

