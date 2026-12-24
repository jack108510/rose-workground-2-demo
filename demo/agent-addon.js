// The only new screens in the old Workground: a Requests tab, and an agent card under Settings.
// Text is always added as text, never as HTML: request details come from untrusted agents.
(() => {
  const el = (tag, props = {}, ...kids) => {
    const node = document.createElement(tag);
    Object.entries(props).forEach(([k, v]) => { if (k.startsWith('on') || k in node) node[k] = v; else node.setAttribute(k, v); });
    node.append(...kids.flat().filter(Boolean));
    return node;
  };
  const token = () => localStorage.getItem('wildroseDashboardToken') || '';
  const api = async (op, body = {}) => {
    const res = await fetch(`/agent-api/${op}`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token()}` }, body: JSON.stringify(body) });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error);
    return data;
  };
  const words = text => String(text).replaceAll('_', ' ');
  const message = el('p', { className: 'ra-message', role: 'status' });
  const act = (work, after) => async () => {
    message.textContent = '';
    try { await work(); await after(); } catch (error) { message.textContent = error.message; alert(error.message); }
  };
  const button = (label, onclick, primary) => el('button', { type: 'button', className: primary ? 'ra-button ra-primary' : 'ra-button', onclick }, label);

  // ---- Requests tab ----
  const panel = el('section', { className: 'ra-panel', hidden: true, 'aria-label': 'Requests' });
  const tab = el('button', { type: 'button', className: 'section-tab ra-tab' }, 'Requests');
  async function drawRequests() {
    const { requests, business } = await api('state');
    const card = r => {
      const amount = el('input', { type: 'number', placeholder: 'Amount ($)', value: r.offer?.terms.amount ?? '' });
      const note = el('input', { placeholder: 'Note or question' });
      const move = (action, extra = {}) => act(() => api('act', { id: r.id, action, version: r.version, ...extra }), drawRequests);
      const answer = (label, action, primary) => button(label, () => move(action, {
        terms: { ...(amount.value ? { amount: Number(amount.value) } : {}), ...(note.value ? { note: note.value } : {}) }, ...(note.value ? { message: note.value } : {}) })(), primary);
      const open = !['confirmed', 'rejected', 'withdrawn', 'expired'].includes(r.state);
      const { contact, contact_consent, ...facts } = r.details;
      return el('article', { className: 'ra-card' },
        el('h3', {}, `${words(r.type)} · ${words(r.state)}${r.test ? ' · test' : ''}`),
        el('p', {}, [...Object.entries(facts).map(([k, v]) => `${words(k)}: ${v}`), `${contact?.name ?? ''} ${contact?.email ?? contact?.phone ?? ''}`].join(' · ')),
        r.offer && el('p', {}, `On offer: ${Object.entries(r.offer.terms).map(([k, v]) => `${k} ${v}`).join(', ') || 'as requested'}`),
        r.state === 'waiting_on_business' && el('div', { className: 'ra-row' }, amount, note, answer('Approve', 'approve', true), answer('Counter', 'counter'), answer('Ask for info', 'ask_info')),
        open && el('div', { className: 'ra-row' }, button('Reject', move('reject')),
          r.test && r.state === 'approved' && button('Customer confirms', move('confirm', { asCustomer: true, offerId: r.offer.offerId })),
          r.test && r.state === 'countered' && button('Customer accepts', move('accept_counter', { asCustomer: true, offerId: r.offer.offerId }))));
    };
    panel.replaceChildren(el('div', { className: 'ra-inner' },
      el('div', { className: 'ra-row' }, el('h2', {}, 'Requests from customer agents'), button('Refresh', act(async () => {}, drawRequests))),
      !business.published && el('p', {}, 'Your agent is not published yet. Turn it on under Settings.'),
      message,
      ...(requests.length ? requests.map(card) : [el('p', {}, 'No requests yet.')])));
  }
  // While Requests is open it is the only tab marked; closing it gives the mark back.
  let under = null;
  const show = on => {
    if (on && panel.hidden) { under = document.querySelector('.section-tab.active:not(.ra-tab)'); under?.classList.remove('active'); }
    if (!on && !panel.hidden && !document.querySelector('.section-tab.active:not(.ra-tab)')) under?.classList.add('active');
    panel.hidden = !on;
    tab.classList.toggle('active', on);
    const header = document.querySelector('header.top');
    if (header) panel.style.setProperty('--ra-top', `${header.getBoundingClientRect().bottom}px`);
  };
  tab.onclick = event => { event.stopPropagation(); show(true); drawRequests().catch(error => { panel.textContent = error.message; }); };

  // ---- Agent card in Settings ----
  async function agentCard(card) {
    const { business } = await api('state');
    const p = business.policy;
    const box = (label, checked) => { const input = el('input', { type: 'checkbox', checked }); return [input, el('label', {}, input, ` ${label}`)]; };
    const number = (label, value) => { const input = el('input', { type: 'number', value: value ?? '' }); return [input, el('label', {}, label, input)]; };
    const [quote, quoteRow] = box('Accept quote requests', p.actions.quote_request.enabled);
    const [booking, bookingRow] = box('Accept booking requests', p.actions.booking_request.enabled);
    const [callback, callbackRow] = box('Accept callback requests', p.actions.callback_request.enabled);
    const [paused, pausedRow] = box('Pause everything', p.paused);
    const [max, maxRow] = number('Agent may quote a listed price up to ($)', p.actions.quote_request.maxAmount);
    const [perDay, perDayRow] = number('Most bookings per day', p.actions.booking_request.perDay);
    const out = el('pre', { className: 'ra-out' });
    const again = () => agentCard(card);
    const rules = () => api('rules', { paused: paused.checked, quote: quote.checked, booking: booking.checked, callback: callback.checked, maxAmount: max.value, perDay: perDay.value });
    card.replaceChildren(el('h3', {}, 'Customer agents'),
      el('p', {}, 'What Claude, ChatGPT and other customer agents may ask your business for. Everything is off until you turn it on.'),
      quoteRow, bookingRow, callbackRow, maxRow, perDayRow, pausedRow,
      el('div', { className: 'ra-row' }, button('Save', act(rules, again), true),
        button(business.published ? 'Publish latest facts' : 'Publish to agents', act(async () => { await rules(); await api('publish'); }, again), true),
        button('Send a test quote', act(async () => { await rules(); await api('test'); }, async () => { tab.click(); }))),
      el('p', {}, business.published ? `Live at ${business.endpoint} with ${business.factCount} facts from your saved business knowledge.` : 'Not published. Publishing uses your saved business name, website and business knowledge.'),
      el('div', { className: 'ra-row' }, button('Make a test key for Claude Code', act(async () => {
        const made = await api('key');
        out.textContent = `claude mcp add --transport http rose-test ${business.endpoint} --header "Authorization: Bearer ${made.key}"`;
      }, async () => {}))), out, message);
  }
  function placeCard() {
    const active = document.querySelector('.section-tab.active:not(.ra-tab)')?.dataset.section;
    const messages = document.getElementById('messages');
    if (active !== 'Settings' || !token() || !messages || messages.querySelector('.ra-agent')) return;
    const card = el('section', { className: 'ra-card ra-agent' }, el('h3', {}, 'Customer agents'));
    // Under the Settings heading when there is one.
    let after = messages.querySelector('h1, h2');
    while (after && after.parentElement !== messages && !after.parentElement.querySelector('.settings-nav, [class*="settings"] nav, nav')) after = after.parentElement;
    if (after) after.after(card); else messages.prepend(card);
    agentCard(card).catch(error => card.append(el('p', {}, error.message)));
  }

  const nav = document.querySelector('nav.sections');
  if (!nav) return;
  nav.querySelector('[data-section="Settings"]').before(tab);
  // Before the old page's own handler, so it sets the mark on whichever tab was picked.
  nav.addEventListener('click', event => { if (!event.target.closest('.ra-tab')) show(false); }, true);
  document.body.append(panel);
  new MutationObserver(placeCard).observe(document.getElementById('messages'), { childList: true });
})();
