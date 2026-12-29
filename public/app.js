const app = document.querySelector('#app');
const landing = app.innerHTML;
const help = document.querySelector('#help');
const invite = (new URLSearchParams(location.search).get('room') || '').slice(0, 5).toUpperCase();
let page = invite ? 'join' : 'home';
let seat;
try { seat = JSON.parse(sessionStorage.getItem('one-word-off-seat')); } catch { seat = null; }
if (invite && seat?.code !== invite) seat = null;
let state;
let catalog;
let busy = false;
let revision = 0;
let rendered = 'home';
let motionScene = '';
let revealed = '';

const symbols = { create: '+', join: '→' };
const html = value => String(value ?? '').replace(/[&<>"']/g, char =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);

function remember(next) {
  seat = next;
  try {
    if (next) sessionStorage.setItem('one-word-off-seat', JSON.stringify(next));
    else sessionStorage.removeItem('one-word-off-seat');
  } catch { /* The game still works if storage is disabled. */ }
}

async function request(action, data) {
  const headers = seat ? { 'X-Room': seat.code, 'X-Seat': seat.token } : {};
  const result = await fetch('/api/' + action, data === undefined ? { headers } : {
    method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify(data),
  });
  const payload = await result.json();
  if (!result.ok) throw Object.assign(new Error(payload.error), { status: result.status });
  return payload;
}

function button(text, action, style = 'primary', disabled = false) {
  return `<button class="button ${style}" data-action="${action}" ${disabled ? 'disabled' : ''}>${text}<span aria-hidden="true">→</span></button>`;
}

function shell(title, caption, body, kicker, back = false) {
  return `<section class="play-shell">${back ? '<button class="ghost" data-page="home">← Home</button>' : ''}
    <div class="screen-head"><p class="eyebrow"><i></i> ${kicker}</p><h1 tabindex="-1">${title}</h1>
    ${caption ? `<p class="caption">${caption}</p>` : ''}</div>${body}<p class="error" role="alert"></p></section>`;
}

function packOptions(selected) {
  return catalog.packs.map(p => `<option value="${p.id}" ${p.id === selected ? 'selected' : ''}>${html(p.name)}</option>`).join('');
}

function entryForm() {
  const create = page === 'create';
  return shell(create ? 'Create a room' : 'Join a room',
    create ? 'Choose what your team will play.' : 'Enter the five-character code from your host.',
    `<form class="surface room-entry-form" data-form="${page}">
      <label class="field">Your name<input name="name" required maxlength="24" autocomplete="nickname" placeholder="e.g. Sam"></label>
      ${create ? `<label class="field">Profession or topic<select name="pack">${packOptions('software')}</select></label>
      <label class="field">Game mode<select name="mode">${Object.entries(catalog.modes).map(([id, mode]) =>
        `<option value="${html(id)}">${html(mode.name)} · ${mode.min}–${mode.max} players</option>`).join('')}</select></label>` :
      `<label class="field">Room code<input class="code-field" name="code" required minlength="5" maxlength="5" value="${html(invite)}" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="ABCDE"></label>`}
      <button class="button primary room-submit" type="submit"><span class="room-submit-label">${create ? 'Create Room' : 'Join Room'}</span><span class="room-submit-icon" aria-hidden="true">${symbols[page]}</span></button>
    </form>
    <p class="sr-only" role="status"></p>`, create ? 'HOST A GAME' : 'TAKE YOUR SEAT', true);
}

function playerName(id) {
  const player = state.players.find(p => p.id === id);
  if (!player) return '';
  const identical = state.players.filter(p => p.name === player.name);
  return html(player.name) + (identical.length > 1 ? ' · ' + (identical.indexOf(player) + 1) : '');
}

function lobby(enteredRoom) {
  const mode = catalog.modes[state.mode];
  const wasPresent = new Set([...app.querySelectorAll('[data-player]')].map(el => el.dataset.player));
  const roster = state.players.map(p => `<li data-player="${p.id}" class="${wasPresent.has(p.id) ? '' : 'arrival'}"><span class="avatar" aria-hidden="true">${html(Array.from(p.name)[0].toUpperCase())}</span>
    <strong class="list-name">${playerName(p.id)}${p.id === state.me ? ' (you)' : ''}</strong>${p.id === state.hostId ? '<span class="meta">HOST</span>' : ''}</li>`).join('');
  return shell('The lobby', `${mode.name} · ${packName()}`,
    `<section class="surface${enteredRoom ? ' room-pass-reveal' : ''}"><p class="meta">ROOM CODE</p><p class="code-display">${state.code}</p>
    ${button('Copy invite link', 'copy', 'outline')}</section>
    <section class="surface"><div class="meta-row"><h2>Players</h2><span class="meta">${state.players.length} / ${mode.max}</span></div>
    <ul class="roster">${roster}</ul></section>
    ${state.host ? button('Start game', 'start', 'primary', state.players.length < mode.min) : ''}
    <p class="caption" style="margin-top:12px">${state.host ? (state.players.length < mode.min ? `Waiting for at least ${mode.min} players.` : 'Ready when you are.') : 'Waiting for the host to start.'}</p>
    <button class="ghost" data-action="leave" style="margin-top:16px">Leave room</button>`, 'ROOM OPEN');
}

function packName() {
  return html(catalog.packs.find(pack => pack.id === state.pack)?.name);
}

function board(title, rankings) {
  const rows = rankings.map(p => `<li><span class="rank-num">${p.rank}</span><strong class="list-name">${playerName(p.id)}${p.id === state.me ? ' (you)' : ''}</strong><span class="list-end">${p.score} pts</span></li>`).join('');
  return `<section class="surface"><h2>${title}</h2><ol class="rank-list">${rows}</ol></section>`;
}

function stageName() {
  return state.stage === 'quick' ? 'QUICK GAME' : state.stage === 'final' ? 'OFFICE FINAL' : 'QUALIFIER · TABLE ' + state.table;
}

function finished() {
  const rankings = state.finalLeaderboard || state.leaderboard;
  const winners = rankings.filter(p => p.rank === 1).map(p => playerName(p.id));
  return shell(winners.length === 1 ? winners[0] + ' wins!' : 'Shared first place!', 'Five rounds complete.',
    `<section class="surface winner"><span class="winner-mark" aria-hidden="true">✦</span>
      <h2>${winners.join(', ')}</h2><p class="caption">${rankings[0].score} points · First place</p>
    </section>
    ${board(state.mode === 'tournament' ? 'Office final leaderboard' : 'Final leaderboard', rankings)}
    ${state.finalLeaderboard ? board('Your table leaderboard', state.leaderboard) : ''}
    ${state.host ? `<form class="surface" data-form="rematch"><label class="field">Play again with<select name="pack">${packOptions(state.pack)}</select></label>
      <button class="button primary" type="submit">Open rematch <span aria-hidden="true">→</span></button></form>` : ''}
    <button class="ghost" data-action="leave">Leave room</button>`, 'GAME COMPLETE');
}

function cluePhase(round) {
  const open = revealed === roundKey();
  return `<section class="surface">
    ${open ? `<div class="secret open"><span class="meta">YOUR SECRET WORD</span><strong>${html(round.word)}</strong></div>` :
    '<button class="secret" data-action="reveal-word"><span class="meta">YOUR SECRET WORD</span><strong>Tap to reveal</strong></button>'}
    ${round.submitted ? '<div class="status-box">✓ Clue locked.</div>' : open ?
    '<form data-form="clue"><label class="field">Your clue<input name="clue" placeholder="A short hint…" required maxlength="40" autocomplete="off"></label><button class="button primary" type="submit">Lock clue <span aria-hidden="true">→</span></button></form>' : ''}
  </section>`;
}

function votePhase(round) {
  const clues = round.clues.map(p => `<li><strong>${playerName(p.id)}${p.id === state.me ? ' (you)' : ''}</strong><span class="list-end">${html(p.clue ?? '—')}</span></li>`).join('');
  const choices = round.clues.filter(p => p.id !== state.me).map(p => `<button class="button outline vote-choice ${round.vote === p.id ? 'chosen' : ''}" data-action="vote" data-target="${p.id}" ${round.vote ? 'disabled' : ''}>${playerName(p.id)} <span aria-hidden="true">${round.vote === p.id ? '✓' : '→'}</span></button>`).join('');
  return `<section class="surface"><h2>The clues</h2><ul class="clue-list">${clues}</ul><h2>Who got the odd word?</h2>
    ${round.vote ? '<p class="status-box">✓ Vote locked.</p>' : ''}${choices}</section>`;
}

function revealPhase(round) {
  const result = round.result;
  const counts = round.clues.map(p => `<li><strong>${playerName(p.id)}${p.id === result.imposter ? ' · Imposter' : ''}</strong><span class="list-end">${result.counts[p.id]}</span></li>`).join('');
  return `<section class="surface"><h2>${playerName(result.imposter)} had the odd word.</h2>
    <p class="caption">${result.caught ? 'Every other player earns 20 points.' : 'The imposter earns 60 points.'}</p>
    <div class="result-words"><div><span class="meta">COMMON WORD</span><strong>${html(result.common)}</strong></div>
    <div><span class="meta">ODD WORD</span><strong>${html(result.odd)}</strong></div></div>
    <p class="score-up arrival">+${result.points} points for you</p>
    <h2>Votes</h2><ul class="clue-list">${counts}</ul></section>${board('Standings', state.leaderboard)}`;
}

function activeGame() {
  if (!state.round) return shell('Your qualifier is complete', 'Watch for the office final results.',
    board('Your table leaderboard', state.leaderboard), 'OFFICE TOURNAMENT');
  const round = state.round;
  if (round.phase === 'done') return shell('Table results', 'Waiting for the other tables to finish.',
    board('Your table leaderboard', state.leaderboard), stageName());
  const screens = {
    clue: ['Drop a clue', 'Give a hint without giving away your word.', cluePhase],
    vote: ['Cast your vote', 'Read the clues and pick another player.', votePhase],
    reveal: [round.result?.caught ? 'Imposter caught!' : 'Imposter escaped!', '', revealPhase],
  };
  const [title, caption, content] = screens[round.phase];
  const next = {
    clue: 'Reveal clues',
    vote: 'End voting',
    reveal: round.number < 5 ? 'Next round' : 'Show leaderboard',
  }[round.phase];
  const control = state.me === state.tableLead ? button(next, 'advance') :
    `<p class="caption round-wait">Waiting for ${playerName(state.tableLead)} to advance.</p>`;
  return shell(title, caption,
    `<div class="surface round-status"><span class="meta">ROUND ${round.number} / 5</span>
      ${round.phase === 'reveal' ? '' : '<span class="caption" id="submission-count"></span>'}</div>
    ${content(round)}${control}`, `${stageName()} · ${packName()}`);
}

function errorMessage(message) {
  app.querySelector('.error')?.replaceChildren(message);
}

function roundKey() {
  return [state.code, state.match, state.stage, state.round?.number].join('/');
}

function updateSubmissionCount() {
  const count = document.querySelector('#submission-count');
  if (!count) return;
  const { phase, received } = state.round;
  count.textContent = received + ' of ' + state.leaderboard.length + (phase === 'clue' ? ' clues in' : ' votes in');
}

function render(enteredRoom = false) {
  if (state) {
    const round = state.round;
    const key = JSON.stringify([state.phase, state.stage, roundKey(), round?.phase, round?.submitted,
      round?.vote, state.host, state.pack, state.phase === 'lobby' ? state.players : null, revealed]);
    if (key !== rendered) {
      app.innerHTML = state.phase === 'lobby' ? lobby(enteredRoom) : state.phase === 'finished' ? finished() : activeGame();
      const scene = [roundKey(), state.phase, round?.phase].join('/');
      if (scene !== motionScene) app.querySelector('.play-shell').classList.add('scene-enter');
      motionScene = scene;
      rendered = key;
    }
  } else if (rendered !== page) {
    app.innerHTML = page === 'home' ? landing : entryForm();
    rendered = page;
    motionScene = '';
  }
  updateSubmissionCount();
}

function accept(next, enteredRoom = false) {
  const previousPhase = state?.round?.phase;
  state = next;
  render(enteredRoom);
  if (enteredRoom || (previousPhase && previousPhase !== next.round?.phase)) window.scrollTo(0, 0);
  if (enteredRoom) app.querySelector('h1')?.focus({ preventScroll: true });
}

async function poll() {
  if (!seat || busy) return;
  const version = revision;
  try {
    const next = await request('state');
    if (version !== revision) return;
    accept(next);
  } catch (error) {
    if (version !== revision) return;
    if (error.status === 404) {
      remember(null);
      state = null;
      page = 'join';
      render();
      errorMessage(error.message);
    } else {
      errorMessage('Connection interrupted. Reconnecting…');
    }
  }
}

async function act(action, data = {}, control) {
  if (busy) return;
  busy = true;
  revision++;
  errorMessage('');
  const roomEntry = action === 'create' || action === 'join';
  const form = roomEntry ? control?.form : null;
  const label = form?.querySelector('.room-submit-label');
  const originalLabel = label?.textContent;
  const status = roomEntry ? app.querySelector('[role="status"]') : null;
  const back = roomEntry ? app.querySelector('[data-page="home"]') : null;
  if (control) control.disabled = true;
  if (back) back.disabled = true;
  if (form) {
    const pending = action === 'create' ? 'Creating room…' : 'Joining room…';
    form.setAttribute('aria-busy', 'true');
    label.textContent = pending;
    status.textContent = pending;
  }
  try {
    if (action === 'clue' || action === 'vote' || action === 'advance') Object.assign(data, {
      round: state.round.number, phase: state.round.phase, stage: state.stage, match: state.match,
    });
    const next = await request(action, data);
    if (roomEntry) {
      remember({ token: next.token, code: next.state.code });
      history.replaceState(null, '', '/');
      accept(next.state, true);
    } else if (action === 'leave') {
      remember(null);
      state = null;
      page = 'home';
      history.replaceState(null, '', '/');
      render();
    } else accept(next);
  } catch (error) {
    errorMessage(error.status ? error.message : 'Could not reach the game. Try again.');
  } finally {
    if (control?.isConnected) control.disabled = false;
    if (back?.isConnected) back.disabled = false;
    if (form?.isConnected) {
      form.removeAttribute('aria-busy');
      label.textContent = originalLabel;
      status.textContent = '';
      control.focus({ preventScroll: true });
    }
    busy = false;
  }
}

app.addEventListener('click', async event => {
  const control = event.target.closest('button');
  if (!control || !catalog) return;
  if (control.dataset.page) {
    page = control.dataset.page;
    render();
    window.scrollTo(0, 0);
    return;
  }
  const action = control.dataset.action;
  if (!action) return;
  if (action === 'reveal-word') {
    revealed = roundKey();
    render();
    app.querySelector('[name="clue"]')?.focus();
  } else if (action === 'copy') {
    try {
      await navigator.clipboard.writeText(new URL('/?room=' + state.code, location.href).href);
      control.textContent = '✓ Invite link copied';
    } catch { errorMessage('Share the room code above with your team.'); }
  } else {
    void act(action, action === 'vote' ? { target: control.dataset.target } : {}, control);
  }
});

app.addEventListener('submit', event => {
  const form = event.target;
  if (!form.dataset.form) return;
  event.preventDefault();
  void act(form.dataset.form, Object.fromEntries(new FormData(form)), event.submitter ?? form.querySelector('button[type="submit"]'));
});

document.querySelector('#help-button').addEventListener('click', () => help.showModal());

try {
  catalog = await request('catalog');
  if (seat) await poll();
  render();
  setInterval(poll, 1000);
} catch {
  app.insertAdjacentHTML('afterbegin', '<p class="error" role="alert">Could not connect. Refresh to try again.</p>');
}
