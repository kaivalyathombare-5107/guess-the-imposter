import { initMotion, burstFromElement, dismissTransition, playAnnouncement, playTransition, startSim, stopSim } from './motion.js';
import { initChat } from './chat.js';

const app = document.querySelector('#app');
const landing = app.innerHTML;
const help = document.querySelector('#help');
const playersDialog = document.querySelector('#players-dialog');

function readInvite() {
  const query = (new URLSearchParams(location.search).get('room') || '').trim();
  const pathMatch = location.pathname.match(/^\/(?:join|room)\/([A-Za-z0-9]{1,12})\/?$/i);
  const raw = query || pathMatch?.[1] || '';
  return raw.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12);
}

let invite = readInvite();
let invitePreview = null;
let inviteError = '';
let page = invite ? 'invite' : 'home';
let seat;
try { seat = JSON.parse(sessionStorage.getItem('one-word-off-seat')); } catch { seat = null; }
if (invite && seat?.code !== invite) seat = null;
let state;
let catalog;
let busy = false;
let pendingGameWrite;
let pollTimer;
let pollController;
let unchangedPolls = 0;
let pollFailures = 0;
let pollLatency = 0;
let countdownTimer;
let countdownEnd = 0;
let rendered = 'home';
let motionScene = '';
let revealed = '';
let cardOpen = false;
let fxScene = '';
let prevSnapshot = null;
let exitArmTimer;
let managedPlayersKey = '';

const symbols = { create: '+', join: '→' };
const POLL_TIMEOUT_MS = 10000;
const REQUEST_TIMEOUT_MS = 12000;
const GAME_WRITE_TIMEOUTS_MS = [8000, 10000, 10000];
const RECONNECTING = 'Connection interrupted. Reconnecting…';
const chat = initChat(document.querySelector('#room-chat'),
  (message, signal) => retryRequest('chat', message, GAME_WRITE_TIMEOUTS_MS, signal), () => schedulePoll(0));
const html = value => String(value ?? '').replace(/[&<>"']/g, char =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);

function shareUrl(code) {
  let base = location.origin;
  const configured = catalog?.publicOrigin;
  if (typeof configured === 'string' && configured) {
    try {
      const parsed = new URL(configured);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        base = parsed.origin;
      }
    } catch { /* fall back to location.origin */ }
  }
  return new URL('/join/' + encodeURIComponent(code), base).href;
}

async function copyText(text, inputEl) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    if (inputEl) {
      inputEl.focus();
      inputEl.select();
      try { return document.execCommand('copy'); } catch { return false; }
    }
    return false;
  }
}

function remember(next) {
  seat = next;
  unchangedPolls = 0;
  pollFailures = 0;
  pollLatency = 0;
  try {
    if (next) sessionStorage.setItem('one-word-off-seat', JSON.stringify(next));
    else sessionStorage.removeItem('one-word-off-seat');
  } catch { /* The game still works if storage is disabled. */ }
}

async function request(action, data, signal, timeoutMs = signal ? null : REQUEST_TIMEOUT_MS) {
  const headers = seat ? { 'X-Room': seat.code, 'X-Seat': seat.token } : {};
  const controller = timeoutMs === null ? null : new AbortController();
  const cancel = () => controller.abort();
  if (controller && signal) {
    if (signal.aborted) cancel();
    else signal.addEventListener('abort', cancel, { once: true });
  }
  const timeout = controller && window.setTimeout(cancel, timeoutMs);
  const requestSignal = controller?.signal ?? signal;
  try {
    const result = await fetch('/api/' + action, data === undefined ? { headers, signal: requestSignal } : {
      method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify(data), signal: requestSignal,
    });
    if (result.status === 204) return null;
    const payload = await result.json().catch(() => null);
    if (!result.ok) throw Object.assign(new Error(payload?.error || `Server error (${result.status}).`), {
      status: result.status, code: payload?.code,
    });
    if (!payload) throw new Error('Invalid server response.');
    return payload;
  } finally {
    if (controller) {
      window.clearTimeout(timeout);
      signal?.removeEventListener('abort', cancel);
    }
  }
}

async function retryRequest(action, data, timeouts, signal) {
  for (let attempt = 0; ; attempt++) {
    if (signal?.aborted) return null;
    try {
      return await request(action, data, signal, timeouts[attempt]);
    } catch (error) {
      if (signal?.aborted) return null;
      const transient = !error.status || error.status >= 500 || error.code === 'room_busy';
      if (!transient || attempt + 1 >= timeouts.length || !navigator.onLine) throw error;
      await new Promise(resolve => window.setTimeout(resolve, 300 * (attempt + 1) + Math.random() * 200));
    }
  }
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
  const options = packs => packs.map(p =>
    `<option value="${html(p.id)}" ${p.id === selected ? 'selected' : ''}>${html(p.name)}</option>`).join('');
  return `<optgroup label="Everyday themes">${options(catalog.packs.filter(p => p.group !== 'work'))}</optgroup>
    <optgroup label="Work themes">${options(catalog.packs.filter(p => p.group === 'work'))}</optgroup>`;
}

function inviteScreen() {
  if (!invitePreview) {
    return shell('Invite unavailable', inviteError || 'We could not find that room.',
      `<section class="surface invite-closed">
        <p>${html(inviteError || 'This room link may have expired or been mistyped.')}</p>
        <div class="share-actions">
          <button class="button primary" data-page="create">Create a room <span aria-hidden="true">→</span></button>
          <button class="button outline" data-page="join">Enter a code <span aria-hidden="true">→</span></button>
        </div>
      </section>`, 'DIRECT INVITE', true);
  }
  const tiles = Array.from(invitePreview.code).map(ch => `<span class="code-tile" aria-hidden="true">${html(ch)}</span>`).join('');
  const meta = `<div class="invite-meta">
    ${invitePreview.phase === 'lobby' ? '' : `<span><strong>${html(invitePreview.modeName)}</strong></span><span aria-hidden="true">·</span>`}
    <span>${html(invitePreview.packName)}</span>
    <span aria-hidden="true">·</span>
    <span>${invitePreview.playerCount} / ${invitePreview.maxPlayers} players</span>
  </div>`;
  if (!invitePreview.open) {
    const reason = invitePreview.phase === 'finished'
      ? 'This game has ended. Ask the host to open a rematch.'
      : 'This room is full right now.';
    return shell(`${html(invitePreview.hostName)}'s room`, 'This room is closed to new players.',
      `<section class="surface invite-closed">
        <div class="code-board" role="text" aria-label="Room code ${html(invitePreview.code.split('').join(' '))}">${tiles}</div>
        ${meta}
        <p>${html(reason)}</p>
        <button class="button primary" data-page="create">Create your own room <span aria-hidden="true">→</span></button>
      </section>`, 'DIRECT INVITE', true);
  }
  const caption = invitePreview.phase === 'active' ? 'Pick your name to join the game in progress.'
    : 'Pick your name to jump straight into the lobby.';
  return shell(`${html(invitePreview.hostName)} invited you`, caption,
    `<form class="surface room-entry-form" data-form="join">
      <input type="hidden" name="code" value="${html(invitePreview.code)}">
      <p class="meta">ROOM CODE</p>
      <div class="code-board" role="text" aria-label="Room code ${html(invitePreview.code.split('').join(' '))}">${tiles}</div>
      ${meta}
      <label class="field">Your name<input name="name" required maxlength="24" autocomplete="nickname" placeholder="e.g. Alex" autofocus></label>
      <button class="button primary room-submit" type="submit"><span class="room-submit-label">Join Room</span><span class="room-submit-icon" aria-hidden="true">→</span></button>
      <button class="link-switch" type="button" data-page="join">Use a different room code</button>
    </form>
    <p class="sr-only" role="status"></p>`, 'YOU’RE INVITED', true);
}

function entryForm() {
  const create = page === 'create';
  return shell(create ? 'Create a room' : 'Join a room',
    create ? 'Choose what your team will play.' : 'Enter the twelve-character code from your host.',
    `<form class="surface room-entry-form" data-form="${page}">
      <label class="field">Your name<input name="name" required maxlength="24" autocomplete="nickname" placeholder="e.g. Sam"></label>
      ${create ? `<label class="field">Word theme<select name="pack">${packOptions('everyday')}</select></label>` :
      `<label class="field">Room code<input class="code-field" name="code" required minlength="12" maxlength="12" value="${html(invite)}" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="ABCD1234EFGH"></label>`}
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

function hostLabel(player) {
  if (!player.host) return '';
  return `<span class="meta">${player.id === state.hostId ? 'HOST' : 'CO-HOST'}</span>`;
}

function manageControl() {
  return state.host ? '<button class="ghost" type="button" data-action="manage-players">Manage players</button>' : '';
}

function renderManagedPlayers() {
  if (!state?.host) {
    playersDialog.close();
    return;
  }
  const key = JSON.stringify([state.hostId, state.players]);
  if (key === managedPlayersKey) return;
  managedPlayersKey = key;
  playersDialog.querySelector('.roster').innerHTML = state.players.map(player => {
    const self = player.id === state.me;
    const canRemove = !self && (!player.host || state.me === state.hostId);
    const name = playerName(player.id);
    return `<li><strong class="list-name">${name}${self ? ' (you)' : ''}</strong>${hostLabel(player)}
      ${canRemove ? `<button class="ghost exit-button" type="button" data-remove="${html(player.id)}" aria-label="Remove ${name}">Remove</button>` : ''}</li>`;
  }).join('');
}

function lobby(enteredRoom) {
  const mode = catalog.modes[state.mode];
  const { min } = catalog.modes.quick;
  const { max } = catalog.modes.tournament;
  const canStart = state.players.length >= min && state.players.length <= max;
  const startCaption = state.players.length > max ? `This room allows up to ${max} players.`
    : canStart ? `Starts as ${mode.name} with ${state.players.length} players. Anyone can start.`
      : `Waiting for at least ${min} players.`;
  const wasPresent = new Set([...app.querySelectorAll('[data-player]')].map(el => el.dataset.player));
  const roster = state.players.map(p => `<li data-player="${p.id}" class="${wasPresent.has(p.id) ? '' : 'arrival'}"><span class="avatar" aria-hidden="true">${html(Array.from(p.name)[0].toUpperCase())}</span>
    <strong class="list-name">${playerName(p.id)}${p.id === state.me ? ' (you)' : ''}</strong>${hostLabel(p)}</li>`).join('');
  const tiles = Array.from(state.code).map(ch => `<span class="code-tile" aria-hidden="true">${html(ch)}</span>`).join('');
  const link = shareUrl(state.code);
  const canShare = typeof navigator.share === 'function';
  return shell('The lobby', packName(),
    `<section class="surface${enteredRoom ? ' room-pass-reveal' : ''}"><p class="meta">ROOM CODE</p>
    <div class="code-board" role="text" aria-label="Room code ${html(state.code.split('').join(' '))}">${tiles}</div>
    <div class="share-box">
      <div class="share-label"><span class="meta">PUBLIC INVITE LINK</span></div>
      <input class="share-link-input" id="share-link-input" type="text" readonly value="${html(link)}" aria-label="Public invite link">
      <div class="share-actions">
        <button class="button outline" type="button" data-action="copy">Copy link <span aria-hidden="true">→</span></button>
        ${canShare ? '<button class="button primary" type="button" data-action="share">Share <span aria-hidden="true">↗</span></button>' : ''}
      </div>
      <p class="share-note">Anyone with this link joins your room directly.</p>
    </div></section>
    <section class="surface"><div class="meta-row"><h2>Players</h2><span class="meta">${state.players.length} / ${max}</span>${manageControl()}</div>
    <ul class="roster">${roster}</ul></section>
    ${button('Start game', 'start', 'primary', !canStart)}
    <p class="caption" style="margin-top:12px">${startCaption}</p>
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
  const title = winners.length === 1 ? winners[0] + ' wins!' : winners.length ? 'Shared first place!' : 'Game complete';
  return shell(title, 'Five rounds complete.',
    `${winners.length ? `<section class="surface winner"><span class="winner-mark" aria-hidden="true">✦</span>
      <h2>${winners.join(', ')}</h2><p class="caption">${rankings[0].score} points · First place</p>
    </section>` : ''}
    ${board(state.mode === 'tournament' ? 'Office final leaderboard' : 'Final leaderboard', rankings)}
    ${state.finalLeaderboard && state.leaderboard ? board('Your table leaderboard', state.leaderboard) : ''}
    ${state.host ? `<form class="surface" data-form="rematch"><label class="field">Play again with<select name="pack">${packOptions(state.pack)}</select></label>
      <button class="button primary" type="submit">Open rematch <span aria-hidden="true">→</span></button></form>` : ''}
    ${manageControl()}<button class="ghost" data-action="leave">Leave room</button>`, 'GAME COMPLETE');
}

function cluePhase(round) {
  const seen = revealed === roundKey();
  const isOpen = seen && cardOpen;
  return `<section class="surface">
    <button class="secret-flip${isOpen ? ' is-open' : ''}" type="button" data-action="reveal-word" data-touch-card="9" aria-pressed="${isOpen}">
      <span class="secret-inner">
        <span class="secret-face secret-front">
          <span class="meta">YOUR SECRET WORD</span>
          <strong>${seen ? 'Tap to peek' : 'Tap to reveal'}</strong>
          <span class="secret-hint">FLIP CARD</span>
        </span>
        <span class="secret-face secret-back">
          <span class="meta">YOUR SECRET WORD</span>
          <strong>${html(round.word)}</strong>
          <span class="secret-hint">TAP TO HIDE</span>
        </span>
      </span>
    </button>
    ${round.submitted ? '<div class="status-box">✓ Clue locked.</div>' : seen ?
    '<form data-form="clue"><label class="field">Your clue<input name="clue" placeholder="A short hint…" required maxlength="40" autocomplete="off"></label><button class="button primary" type="submit">Lock clue <span aria-hidden="true">→</span></button></form>' : ''}
  </section>`;
}

function votePhase(round) {
  const mine = round.clues.find(p => p.id === state.me);
  const choices = round.clues.filter(p => p.id !== state.me).map(p => {
    const initial = html(Array.from(p.name)[0].toUpperCase());
    const chosen = round.vote === p.id;
    const clueText = p.clue ? `“${html(p.clue)}”` : 'No clue';
    return `<button class="button outline vote-choice vote-card ${chosen ? 'chosen' : ''}" data-action="vote" data-target="${p.id}" data-touch-card="7" ${round.vote ? 'disabled' : ''}>
      <span class="vote-card-main">
        <span class="avatar" aria-hidden="true">${initial}</span>
        <span class="vote-card-text">
          <span class="vote-card-name">${playerName(p.id)}</span>
          <span class="vote-card-clue">${clueText}</span>
        </span>
      </span>
      <span class="vote-card-badge" aria-hidden="true">${chosen ? '✓ VOTED' : 'VOTE →'}</span>
    </button>`;
  }).join('');
  return `<section class="surface">
    <div class="your-clue-bar"><span class="meta">YOUR CLUE</span><strong>${mine?.clue ? `“${html(mine.clue)}”` : '—'}</strong></div>
    <h2>Who got the odd word?</h2>
    ${round.vote ? '<p class="status-box" style="margin-bottom:12px">✓ Vote locked.</p>' : ''}
    <div class="vote-deck">${choices}</div>
  </section>`;
}

function discussionPhase(round) {
  const clues = round.clues.map(player =>
    `<li><strong>${playerName(player.id)}</strong><span>${player.clue ? `“${html(player.clue)}”` : 'No clue'}</span></li>`).join('');
  return `<section class="surface"><h2>Revealed clues</h2><ul class="clue-list">${clues}</ul></section>`;
}

function revealPhase(round) {
  const result = round.result;
  const maxVotes = Math.max(1, ...round.clues.map(p => result.counts[p.id] || 0));
  const counts = round.clues.map(p => {
    const tally = result.counts[p.id] || 0;
    const pct = (tally / maxVotes).toFixed(3);
    const isImp = p.id === result.imposter;
    return `<li><div class="vote-row-top"><strong>${playerName(p.id)}${isImp ? ' · Imposter' : ''}</strong><span class="list-end">${tally} ${tally === 1 ? 'vote' : 'votes'}</span></div><div class="vote-bar${isImp ? ' is-imposter' : ''}"><span style="--pct:${pct}"></span></div></li>`;
  }).join('');
  return `<section class="surface"><h2>${playerName(result.imposter) || 'A player who left'} had the odd word.</h2>
    <p class="caption">${result.caught ? 'Every other player earns 20 points.' : 'The imposter earns 60 points.'}</p>
    <div class="result-words"><div data-touch-card="8"><span class="meta">COMMON WORD</span><strong>${html(result.common)}</strong></div>
    <div data-touch-card="8"><span class="meta">ODD WORD</span><strong>${html(result.odd)}</strong></div></div>
    <p class="score-up${result.points ? '' : ' zero'}">${result.points ? '+' + result.points + ' points for you' : '0 points this round'}</p>
    <h2>Votes</h2><ul class="clue-list">${counts}</ul></section>${board('Standings', state.leaderboard)}`;
}

function roundPips(current) {
  return Array.from({ length: 5 }, (_, i) => {
    const n = i + 1;
    const cls = n < current ? 'done' : n === current ? 'current' : '';
    return `<span class="round-pip ${cls}" aria-hidden="true"></span>`;
  }).join('');
}

function exitControl() {
  return `${manageControl()}<button class="ghost exit-button" type="button" data-action="exit-confirm">Exit game</button>`;
}

function activeGame() {
  if (state.waitingForRound) return shell('You’re in', 'You’ll join the next round. Room chat is open while you wait.',
    `<div class="game-exit-row">${exitControl()}</div>`, 'GAME IN PROGRESS');
  if (!state.round && !state.leaderboard) return shell('Game in progress', 'You can use room chat now and play in the next game.',
    `<div class="game-exit-row">${exitControl()}</div>`, 'ROOM OPEN');
  if (!state.round) return shell('Your qualifier is complete', 'Watch for the office final results.',
    `${board('Your table leaderboard', state.leaderboard)}<div class="game-exit-row">${exitControl()}</div>`, 'OFFICE TOURNAMENT');
  const round = state.round;
  if (round.phase === 'done') return shell('Table results', 'Waiting for the other tables to finish.',
    `${board('Your table leaderboard', state.leaderboard)}<div class="game-exit-row">${exitControl()}</div>`, stageName());
  const screens = {
    clue: ['Drop a clue', 'Give a hint without giving away your word.', cluePhase],
    discussion: ['Discuss the clues', 'Open room chat to compare clues before voting.', discussionPhase],
    vote: ['Cast your vote', 'Read the clues and pick another player.', votePhase],
    reveal: [round.result?.caught ? 'Imposter caught!' : 'Imposter escaped!', '', revealPhase],
  };
  const [title, caption, content] = screens[round.phase];
  const next = {
    clue: 'Reveal clues',
    discussion: 'Start voting',
    vote: 'End voting',
  }[round.phase];
  const control = next && (state.me === state.tableLead ? button(next, 'advance') :
    `<p class="caption round-wait">Waiting for ${playerName(state.tableLead)} to advance.</p>`);
  const showProgress = round.phase === 'clue' || round.phase === 'vote';
  const countdown = round.phase === 'reveal'
    ? `<span class="caption" role="timer" id="round-countdown">${round.number < 5 ? 'Next round' : 'Round ends'} in ${Math.ceil(round.remainingMs / 1000)}s</span>`
    : '';
  return shell(title, caption,
    `<div class="surface round-status-wrap"><div class="round-status"><span class="meta">ROUND ${round.number} / 5<span class="round-pips">${roundPips(round.number)}</span></span>
      ${showProgress ? '<span class="caption" id="submission-count"></span>' : countdown}</div>
      ${showProgress ? '<div class="progress-track" aria-hidden="true"><div class="progress-fill" id="submission-bar"></div></div>' : ''}</div>
    ${content(round)}${control || ''}<div class="game-exit-row">${exitControl()}</div>`, `${stageName()} · ${packName()}`);
}

function errorTarget() {
  return (playersDialog.open ? playersDialog : app).querySelector('.error');
}

function errorMessage(message) {
  errorTarget()?.replaceChildren(message);
}

function roundKey() {
  return [state.code, state.match, state.stage, state.round?.number].join('/');
}

function updateSubmissionCount() {
  const count = document.querySelector('#submission-count');
  if (!count) return;
  const { phase, received } = state.round;
  const total = Math.max(1, state.leaderboard.length);
  const label = received + ' of ' + state.leaderboard.length + (phase === 'clue' ? ' clues in' : ' votes in');
  if (count.textContent === label) return;
  count.textContent = label;
  const bar = document.querySelector('#submission-bar');
  if (bar) bar.style.setProperty('--progress', Math.min(1, received / total).toFixed(3));
}

function updateCountdown() {
  window.clearTimeout(countdownTimer);
  const timer = document.querySelector('#round-countdown');
  if (!timer || !countdownEnd) return;
  const remaining = Math.max(0, countdownEnd - performance.now());
  const seconds = Math.ceil(remaining / 1000);
  const next = state.round.number < 5 ? 'Next round' : 'Round ends';
  const label = seconds ? `${next} in ${seconds}s` : 'Advancing…';
  if (timer.textContent !== label) timer.textContent = label;
  if (seconds) countdownTimer = window.setTimeout(updateCountdown, remaining - (seconds - 1) * 1000);
}

function triggerSceneFx(enteredRoom) {
  const sceneId = state ? [roundKey(), state.phase, state.round?.phase].join('/') : page;
  if (sceneId === fxScene && !enteredRoom) return;
  const prev = prevSnapshot;
  fxScene = sceneId;

  if (!state) {
    prevSnapshot = null;
    return;
  }

  const nextSnap = {
    code: state.code,
    phase: state.phase,
    stage: state.stage,
    match: state.match,
    roundNumber: state.round?.number ?? 0,
    roundPhase: state.round?.phase ?? '',
  };
  prevSnapshot = nextSnap;

  // Create/join transitions are fired directly by act() with player context.
  if (enteredRoom || !prev || prev.code !== state.code) return;

  // Rematch: finished -> lobby
  if (prev.phase === 'finished' && state.phase === 'lobby') {
    playAnnouncement('rematch', {
      eyebrow: 'FRESH DECK',
      title: 'Rematch Open',
      sub: catalog.packs.find(p => p.id === state.pack)?.name || 'New category ready',
    });
    return;
  }

  // Game finished: victory / champion transition
  if (prev.phase !== 'finished' && state.phase === 'finished') {
    const rankings = state.finalLeaderboard || state.leaderboard || [];
    const winners = rankings.filter(p => p.rank === 1);
    const iWon = winners.some(p => p.id === state.me);
    const winnerText = winners.map(p => state.players.find(pl => pl.id === p.id)?.name || '').filter(Boolean).join(', ');
    const topScore = rankings[0]?.score ?? 0;
    if (iWon) {
      playAnnouncement('game-win', {
        eyebrow: 'FIVE ROUNDS COMPLETE',
        title: winners.length === 1 ? 'Victory!' : 'Shared First!',
        sub: `${winnerText} · ${topScore} points`,
        badge: `${topScore} PTS`,
      });
    } else {
      playAnnouncement('game-over', {
        eyebrow: 'FIVE ROUNDS COMPLETE',
        title: winners.length === 1 ? `${winnerText} Wins!` : 'Shared First!',
        sub: `${topScore} points · Final leaderboard`,
        badge: 'FINAL',
      });
    }
    return;
  }

  if (state.phase !== 'active' || !state.round) return;

  // Starting the game (lobby -> active round 1) or entering final stage
  if (prev.phase === 'lobby' || (prev.stage && prev.stage !== state.stage)) {
    playAnnouncement('start', {
      eyebrow: stageName(),
      title: state.stage === 'final' ? 'Office Final' : 'Round 1',
      sub: 'Your secret word is ready',
    });
    return;
  }

  // Advancing to next round (2-5)
  if (state.round.number !== prev.roundNumber && state.round.phase === 'clue') {
    playAnnouncement('round', {
      eyebrow: stageName(),
      title: `Round ${state.round.number}`,
      sub: 'Fresh secret words dealt',
    });
    return;
  }

  // Clues revealed -> voting phase
  if (prev.roundPhase !== 'vote' && state.round.phase === 'vote') {
    playAnnouncement('vote', {
      eyebrow: 'CLUES REVEALED',
      title: 'Vote Now',
      sub: 'Spot the odd word',
    });
    return;
  }

  // Round reveal (win / loss tailored per player)
  if (prev.roundPhase !== 'reveal' && state.round.phase === 'reveal') {
    const result = state.round.result;
    if (!result) return;
    const won = result.points > 0;
    const title = result.caught
      ? (won ? 'Imposter Caught!' : 'You Were Caught')
      : (won ? 'Clean Escape!' : 'Imposter Escaped');
    const sub = result.caught
      ? (won ? 'Sharp read by the team.' : 'They spotted the odd word.')
      : (won ? 'You fooled the whole table.' : 'The imposter blended right in.');
    playAnnouncement(won ? 'round-win' : 'round-loss', {
      eyebrow: `ROUND ${state.round.number} RESULT`,
      title,
      sub,
      badge: won ? `+${result.points} PTS` : '0 PTS',
    });
  }
}

function render(enteredRoom = false) {
  document.body.classList.toggle('in-room', Boolean(state));
  if (state) {
    const round = state.round;
    const key = JSON.stringify([state.phase, state.stage, roundKey(), round?.phase, round?.submitted,
      round?.vote, state.host, state.tableLead, state.pack, state.waitingForRound,
      state.leaderboard?.map(player => player.id), state.finalLeaderboard?.map(player => player.id),
      state.phase === 'lobby' ? state.players : null, revealed]);
    if (key !== rendered) {
      const currentRoundKey = roundKey();
      if (revealed !== currentRoundKey) cardOpen = false;
      const scene = [currentRoundKey, state.phase, round?.phase].join('/');
      const clueInput = scene === motionScene ? app.querySelector('[name="clue"]') : null;
      const hadFocus = clueInput && document.activeElement === clueInput;
      app.innerHTML = state.phase === 'lobby' ? lobby(enteredRoom) : state.phase === 'finished' ? finished() : activeGame();
      const nextClueInput = clueInput && app.querySelector('[name="clue"]');
      if (nextClueInput) {
        nextClueInput.value = clueInput.value;
        if (hadFocus) nextClueInput.focus({ preventScroll: true });
      }
      if (scene !== motionScene) app.querySelector('.play-shell').classList.add('scene-enter');
      motionScene = scene;
      rendered = key;
      stopSim();
      triggerSceneFx(enteredRoom);
    }
  } else {
    const pageKey = `${page}/${invite}/${invitePreview?.code ?? ''}/${invitePreview?.phase ?? ''}/${invitePreview?.playerCount ?? ''}/${invitePreview?.open ?? ''}/${inviteError}`;
    if (rendered !== pageKey) {
      app.innerHTML = page === 'home' ? landing : page === 'invite' ? inviteScreen() : entryForm();
      rendered = pageKey;
      motionScene = '';
      fxScene = page;
      prevSnapshot = null;
      if (page === 'home') startSim();
      else stopSim();
    }
  }
  updateSubmissionCount();
}

function accept(next, enteredRoom = false) {
  const phaseChanged = state && (state.phase !== next.phase || state.round?.phase !== next.round?.phase);
  if (next.phase === 'active' && next.round?.phase === 'reveal') {
    const deadline = performance.now() + next.round.remainingMs;
    const sameReveal = state?.code === next.code && state.match === next.match && state.stage === next.stage &&
      state.round?.phase === 'reveal' && state.round.number === next.round.number && countdownEnd;
    countdownEnd = sameReveal ? Math.min(countdownEnd, deadline) : deadline;
  } else {
    countdownEnd = 0;
  }
  state = next;
  render(enteredRoom);
  if (playersDialog.open) renderManagedPlayers();
  chat.update(next);
  updateCountdown();
  if (enteredRoom || phaseChanged) window.scrollTo(0, 0);
  if (enteredRoom) app.querySelector('h1')?.focus({ preventScroll: true });
}

function syncQuery() {
  if (state?.rosterRevision === undefined) return '?sync=';
  return '?sync=' + [state.revision, state.structureRevision, state.rosterRevision, chat.cursor, state.match].join('.');
}

function applyStateUpdate(next) {
  if (!next) return false;
  if (state && next.revision < state.revision) return false;
  if (!next.partial && !next.unchanged) {
    accept({ ...next, players: next.players ?? state.players });
    return true;
  }

  if (next.partial) state.revision = next.revision;
  const { progress } = next;
  const round = state.round;
  const changed = progress && round && (progress.received !== round.received ||
    progress.submitted !== round.submitted || progress.vote !== round.vote);
  if (changed) {
    const ownStatusChanged = progress.submitted !== round.submitted || progress.vote !== round.vote;
    Object.assign(round, progress);
    if (ownStatusChanged) render();
    else updateSubmissionCount();
  }
  if (next.chat?.length) chat.update({ ...state, chat: next.chat });
  return changed || Boolean(next.chat?.length);
}

function confirmGameWrite() {
  const pending = pendingGameWrite;
  if (!pending || !state) return;
  const sameRound = pending.roundKey === roundKey();
  let accepted;
  switch (pending.action) {
    case 'start': accepted = state.match > pending.match && state.phase !== 'lobby'; break;
    case 'advance': accepted = !sameRound || state.round?.phase !== pending.phase; break;
    case 'clue': accepted = sameRound && state.round?.submitted; break;
    case 'vote': accepted = sameRound && state.round?.vote === pending.target; break;
  }
  if (accepted) {
    pending.controller.abort();
    pending.resolve(null);
  }
}

function canPoll() {
  return seat && (!busy || pendingGameWrite) && !pollController && !document.hidden && navigator.onLine;
}

function pollInterval() {
  if (pendingGameWrite) return pollFailures ? 1800 : 1000;
  if (!state && pollFailures) return Math.min(3000, 350 * 2 ** (pollFailures - 1));
  if (pollFailures) return Math.min(8000, 1000 * 2 ** (pollFailures - 1));
  const connection = navigator.connection;
  const slow = connection?.saveData || /^(slow-)?2g$/.test(connection?.effectiveType) || pollLatency > 650;
  const idle = unchangedPolls >= 4;
  if (!state || state.phase === 'finished') return slow ? 3000 : 1500;
  if (slow) return idle ? 2200 : 1000;
  return idle ? 1500 : 450;
}

function schedulePoll(delay = pollInterval()) {
  window.clearTimeout(pollTimer);
  if (canPoll()) pollTimer = window.setTimeout(poll, delay);
}

async function poll() {
  if (!canPoll()) return;
  const started = performance.now();
  const controller = new AbortController();
  pollController = controller;
  const timeout = window.setTimeout(() => {
    controller.abort(new DOMException('State request timed out.', 'TimeoutError'));
  }, POLL_TIMEOUT_MS);
  let moreChat = false;
  try {
    const next = await request('state' + syncQuery(), undefined, controller.signal);
    if (controller.signal.aborted) throw controller.signal.reason;
    const elapsed = performance.now() - started;
    pollLatency = pollLatency ? (pollLatency + elapsed) / 2 : elapsed;
    pollFailures = 0;
    unchangedPolls = applyStateUpdate(next) ? 0 : unchangedPolls + 1;
    confirmGameWrite();
    moreChat = next?.moreChat === true;
    if (errorTarget()?.textContent === RECONNECTING) errorMessage('');
  } catch (error) {
    if (controller.signal.reason?.name === 'AbortError') return;
    if (error.status === 404) {
      playersDialog.close();
      invite = seat.code;
      remember(null);
      pendingGameWrite?.controller.abort();
      pendingGameWrite?.resolve(null);
      state = null;
      chat.update(null);
      updateCountdown();
      dismissTransition();
      page = 'join';
      render();
      errorMessage(error.message);
    } else {
      pollFailures++;
      errorMessage(RECONNECTING);
    }
  } finally {
    window.clearTimeout(timeout);
    pollController = null;
    let delay = pollInterval();
    if (!pollFailures) {
      delay = Math.max(150, delay - (performance.now() - started));
      if (countdownEnd > performance.now()) delay = Math.min(delay, countdownEnd - performance.now() + 40);
      if (moreChat) delay = Math.min(delay, 300);
    }
    schedulePoll(delay);
  }
}

function clearRoomState() {
  playersDialog.close();
  window.clearTimeout(exitArmTimer);
  remember(null);
  state = null;
  countdownEnd = 0;
  updateCountdown();
  chat.update(null);
  dismissTransition();
  prevSnapshot = null;
  invite = '';
  invitePreview = null;
  inviteError = '';
  page = 'home';
  history.replaceState(null, '', '/');
  render();
}

async function act(action, data = {}, control) {
  if (busy) return;
  const recoverableWrite = action === 'clue' || action === 'vote' || action === 'start' || action === 'advance';
  const actingSeat = seat;
  busy = true;
  unchangedPolls = 0;
  window.clearTimeout(pollTimer);
  pollController?.abort();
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
    if (action === 'start') data.match = state.match;
    if (recoverableWrite && state.round) Object.assign(data, {
      round: state.round.number, phase: state.round.phase, stage: state.stage, match: state.match,
    });
    const path = roomEntry ? action : action + syncQuery();
    let next;
    if (recoverableWrite) {
      const pending = { action, roundKey: roundKey(), ...data, controller: new AbortController() };
      const confirmation = new Promise(resolve => { pending.resolve = resolve; });
      pendingGameWrite = pending;
      schedulePoll(900);
      next = await Promise.race([
        retryRequest(path, data, GAME_WRITE_TIMEOUTS_MS, pending.controller.signal),
        confirmation,
      ]);
      if (seat !== actingSeat) return;
    } else {
      next = await request(path, data);
    }
    pollFailures = 0;
    if (roomEntry) {
      remember({ token: next.token, code: next.state.code });
      invite = '';
      invitePreview = null;
      inviteError = '';
      history.replaceState(null, '', '/');
      if (action === 'create') {
        playTransition('create', {
          eyebrow: 'ROOM FORGED',
          title: 'Room Created',
          sub: 'Share your public link to invite players',
          code: next.state.code,
        });
      } else {
        playTransition('join', {
          eyebrow: 'TAKING YOUR SEAT',
          title: 'Entering Room',
          sub: `Welcome, ${String(data.name || '').trim()}`,
          code: next.state.code,
        });
      }
      accept(next.state, true);
    } else if (action === 'leave') {
      clearRoomState();
    } else {
      if (action === 'clue') {
        burstFromElement(control, { count: 22, colors: ['#e3fa9f', '#9aebc9', '#f8f5ff'], speed: 220, gravity: 240, shapes: ['star', 'dot'] });
      } else if (action === 'vote') {
        burstFromElement(control, { count: 20, colors: ['#9aebc9', '#e3fa9f', '#f8f5ff'], speed: 200, gravity: 210, shapes: ['star', 'dot'] });
      }
      applyStateUpdate(next);
    }
  } catch (error) {
    if (action === 'leave') {
      clearRoomState();
      return;
    }
    errorMessage(error.status ? error.message : 'Could not reach the game. Try again.');
  } finally {
    pendingGameWrite = undefined;
    if (control?.isConnected) control.disabled = false;
    if (back?.isConnected) back.disabled = false;
    if (form?.isConnected) {
      form.removeAttribute('aria-busy');
      label.textContent = originalLabel;
      status.textContent = '';
      control.focus({ preventScroll: true });
    }
    busy = false;
    schedulePoll();
  }
}

app.addEventListener('click', async event => {
  const control = event.target.closest('button');
  if (!control || !catalog) return;
  if (control.dataset.page) {
    if (control.dataset.page === 'home') {
      invite = '';
      invitePreview = null;
      inviteError = '';
      history.replaceState(null, '', '/');
    } else if (control.dataset.page === 'join') {
      invite = '';
      invitePreview = null;
      inviteError = '';
    }
    page = control.dataset.page;
    render();
    window.scrollTo(0, 0);
    return;
  }
  const action = control.dataset.action;
  if (!action) return;
  if (action === 'reveal-word') {
    const currentKey = roundKey();
    const firstReveal = revealed !== currentKey;
    cardOpen = firstReveal ? true : !cardOpen;
    if (firstReveal) {
      revealed = currentKey;
      render();
      const card = app.querySelector('.secret-flip');
      if (card) {
        card.classList.remove('is-open');
        void card.offsetWidth;
        card.classList.add('is-open');
        card.setAttribute('aria-pressed', 'true');
        burstFromElement(card, { count: 24, colors: ['#e3fa9f', '#c1a9ff', '#f8f5ff'], speed: 250, gravity: 220, shapes: ['confetti', 'star', 'dot'] });
      }
      app.querySelector('[name="clue"]')?.focus({ preventScroll: true });
    } else {
      control.classList.toggle('is-open', cardOpen);
      control.setAttribute('aria-pressed', String(cardOpen));
      if (cardOpen) {
        burstFromElement(control, { count: 14, colors: ['#e3fa9f', '#c1a9ff'], speed: 180, gravity: 200, shapes: ['star', 'dot'], size: 4 });
      }
    }
  } else if (action === 'copy') {
    const input = app.querySelector('#share-link-input');
    const ok = await copyText(shareUrl(state.code), input);
    if (ok) {
      control.classList.add('copied');
      control.innerHTML = '✓ Link copied';
      burstFromElement(control, { count: 18, colors: ['#9aebc9', '#e3fa9f'], speed: 190, gravity: 220, shapes: ['star', 'dot'], size: 4.5 });
      window.setTimeout(() => {
        if (control.isConnected) {
          control.classList.remove('copied');
          control.innerHTML = 'Copy link <span aria-hidden="true">→</span>';
        }
      }, 2200);
    } else {
      errorMessage('Select the link above to copy and share with your team.');
    }
  } else if (action === 'share') {
    const url = shareUrl(state.code);
    try {
      await navigator.share({
        title: 'Join my One Word Off game',
        text: `Join room ${state.code} in One Word Off!`,
        url,
      });
      burstFromElement(control, { count: 20, colors: ['#e3fa9f', '#9aebc9'], speed: 210, gravity: 220, shapes: ['star', 'dot'], size: 4.5 });
    } catch (error) {
      if (error?.name !== 'AbortError') {
        const input = app.querySelector('#share-link-input');
        await copyText(url, input);
        errorMessage('Link copied to clipboard.');
      }
    }
  } else if (action === 'manage-players') {
    renderManagedPlayers();
    playersDialog.showModal();
    errorMessage('');
  } else if (action === 'exit-confirm') {
    if (control.dataset.armed === 'true') {
      window.clearTimeout(exitArmTimer);
      void act('leave', {}, control);
      return;
    }
    window.clearTimeout(exitArmTimer);
    control.dataset.armed = 'true';
    control.classList.add('is-armed');
    control.textContent = 'Tap again to exit';
    exitArmTimer = window.setTimeout(() => {
      if (control.isConnected) {
        delete control.dataset.armed;
        control.classList.remove('is-armed');
        control.textContent = 'Exit game';
      }
    }, 3500);
  } else {
    void act(action, action === 'vote' ? { target: control.dataset.target } : {}, control);
  }
});

app.addEventListener('click', event => {
  if (event.target.matches('#share-link-input')) {
    event.target.select();
  }
});

app.addEventListener('submit', event => {
  const form = event.target;
  if (!form.dataset.form) return;
  event.preventDefault();
  void act(form.dataset.form, Object.fromEntries(new FormData(form)), event.submitter ?? form.querySelector('button[type="submit"]'));
});

playersDialog.addEventListener('click', event => {
  const control = event.target.closest('button[data-remove]');
  if (!control || busy || !state?.host) return;
  const target = state.players.find(player => player.id === control.dataset.remove);
  if (target && window.confirm(`Remove ${target.name} from the room?`)) {
    void act('remove', { target: target.id }, control);
  }
});

document.querySelector('#help-button').addEventListener('click', () => help.showModal());

initMotion();

async function loadInvitePreview(code) {
  if (!code) return;
  try {
    invitePreview = await request('preview?code=' + encodeURIComponent(code));
    inviteError = '';
  } catch (error) {
    invitePreview = null;
    inviteError = error.status ? error.message : 'Could not load room details. Try again.';
  }
}

try {
  catalog = await retryRequest('catalog', undefined, [5000, 5000, 5000]);
  if (seat) {
    await poll();
  } else if (invite) {
    await loadInvitePreview(invite);
  }
  render();
  document.addEventListener('visibilitychange', () => schedulePoll(0));
  window.addEventListener('focus', () => schedulePoll(0));
  window.addEventListener('online', () => schedulePoll(0));
  window.addEventListener('offline', () => {
    window.clearTimeout(pollTimer);
    pollController?.abort();
  });
} catch (error) {
  const detail = error?.status ? ` (${error.status}: ${html(error.message)})` : '';
  app.insertAdjacentHTML('afterbegin', `<p class="error" role="alert">Could not connect${detail}. Refresh to try again.</p>`);
}
