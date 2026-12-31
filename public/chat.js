export function initChat(root, send, refresh) {
  const toggle = root.querySelector('.chat-toggle');
  const panel = root.querySelector('.chat-panel');
  const log = root.querySelector('.chat-log');
  const messages = root.querySelector('.chat-messages');
  const empty = root.querySelector('.chat-empty');
  const badge = root.querySelector('.chat-unread');
  const status = root.querySelector('.chat-status');
  const form = root.querySelector('.chat-form');
  const input = form.elements.message;
  const submit = form.querySelector('button');
  const error = root.querySelector('.chat-error');
  let gameKey = '';
  let match;
  let cursor = 0;
  let unread = 0;
  let pending;
  let retry;

  function confirmMessage() {
    if (!pending) return;
    const { controller, draft } = pending;
    pending = undefined;
    if (input.value === draft) input.value = '';
    retry = undefined;
    submit.disabled = false;
    error.textContent = '';
    controller.abort();
  }

  function showUnread() {
    badge.hidden = unread === 0;
    badge.textContent = unread > 99 ? '99+' : String(unread);
    status.textContent = unread ? `${unread} unread chat message${unread === 1 ? '' : 's'}` : '';
    toggle.setAttribute('aria-label', unread ? `Chat, ${status.textContent}` : 'Chat');
  }

  function show(open, moveFocus = true) {
    panel.hidden = !open;
    toggle.setAttribute('aria-expanded', String(open));
    if (open) {
      unread = 0;
      showUnread();
      log.scrollTop = log.scrollHeight;
    }
    if (moveFocus) (open ? log : toggle).focus({ preventScroll: true });
  }

  toggle.addEventListener('click', () => show(panel.hidden));
  root.querySelector('.chat-close').addEventListener('click', () => show(false));
  panel.addEventListener('keydown', event => {
    if (event.key === 'Escape') show(false);
  });

  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (root.hidden || pending) return;
    const draft = input.value;
    const text = draft.trim();
    if (!text) return;
    if (retry?.text !== text) {
      const id = Array.from(crypto.getRandomValues(new Uint32Array(4)), value => value.toString(16).padStart(8, '0')).join('');
      retry = { id, text };
    }
    const controller = new AbortController();
    pending = { controller, draft };
    submit.disabled = true;
    error.textContent = '';
    try {
      await send({ ...retry, match }, controller.signal);
      if (pending?.controller !== controller) return;
      confirmMessage();
      refresh();
    } catch (failure) {
      if (pending?.controller === controller) {
        error.textContent = failure.status ? failure.message : 'Message could not be confirmed. Tap Send to retry.';
        pending = undefined;
        submit.disabled = false;
      }
    }
  });

  function update(state) {
    const key = state?.phase === 'active' ? `${state.code}/${state.match}` : '';
    if (key !== gameKey) {
      gameKey = key;
      match = key ? state.match : undefined;
      cursor = 0;
      unread = 0;
      retry = undefined;
      pending?.controller.abort();
      pending = undefined;
      messages.replaceChildren();
      empty.hidden = false;
      input.value = '';
      submit.disabled = false;
      error.textContent = '';
      show(false, false);
      showUnread();
      root.hidden = !key;
    }
    if (!key || !state.chat?.length) return;
    const nearBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 40;
    const fragment = document.createDocumentFragment();
    let ownMessage = false;
    const previousUnread = unread;
    for (const message of state.chat) {
      if (message.sequence <= cursor) continue;
      cursor = message.sequence;
      const own = message.playerId === state.me;
      if (own && message.id === retry?.id) confirmMessage();
      const row = document.createElement('li');
      const author = document.createElement('strong');
      const body = document.createElement('p');
      row.classList.toggle('is-own', own);
      author.textContent = own ? 'You' : message.name;
      body.textContent = message.text;
      row.append(author, body);
      fragment.append(row);
      if (own) ownMessage = true;
      else if (panel.hidden) unread++;
    }
    if (!fragment.childNodes.length) return;
    messages.append(fragment);
    empty.hidden = true;
    if (!panel.hidden && (nearBottom || ownMessage)) log.scrollTop = log.scrollHeight;
    if (unread !== previousUnread) showUnread();
  }

  return { update, get cursor() { return cursor; } };
}
