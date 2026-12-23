// All text is added as text nodes, never as HTML: request details come from untrusted agents.
function h(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key.startsWith('on')) node[key] = value;
    else if (key === 'class') node.className = value;
    else if (key in node) node[key] = value;
    else node.setAttribute(key, value);
  }
  node.append(...children.flat().filter(child => child !== null && child !== undefined && child !== false));
  return node;
}
const root = document.getElementById('root');
const TYPES = {
  quote_request: ['Quote', ['service', 'location']], booking_request: ['Booking', ['service', 'preferred_time']],
  callback_request: ['Callback', ['reason']], reschedule_request: ['Reschedule', ['booking_reference', 'new_time']],
  cancel_request: ['Cancel', ['booking_reference']],
};
const CHANGE = new Set(['reschedule_request', 'cancel_request']);
const words = value => value.replaceAll('_', ' ');

async function api(url, body) {
  const res = await fetch(`/api/${url}`, body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : undefined);
  const data = await res.json();
  if (res.status === 401 && url !== 'login') { signIn(); throw new Error(data.error); }
  if (!res.ok) throw new Error(data.error);
  return data;
}
function notice(text) {
  document.querySelector('.notice')?.remove();
  const node = h('div', { class: 'notice', role: 'status' }, text);
  document.body.append(node);
  setTimeout(() => node.remove(), 4500);
}
// Runs a button's work and shows any refusal in plain words.
const run = work => async event => {
  event?.preventDefault();
  try { await work(); } catch (error) { notice(error.message); }
};
const field = (label, value = '', { area, type = 'text' } = {}) => {
  const input = h(area ? 'textarea' : 'input', area ? {} : { type });
  input.value = value ?? '';
  return { input, node: h('label', {}, label, input) };
};
const check = (label, checked) => {
  const input = h('input', { type: 'checkbox', checked });
  return { input, node: h('label', {}, input, label) };
};
const pill = status => h('span', { class: `pill ${status === 'live' ? 'live' : status === 'needs attention' || status === 'paused' ? 'hot' : ''}` }, status);

function frame(active, ...content) {
  const tab = (label, hash) => h('button', { class: active === label ? 'on' : '', onclick: () => { location.hash = hash; } }, label);
  root.replaceChildren(h('header', { class: 'top' }, h('span', { class: 'mark' }, 'ROSE'), tab('Businesses', ''), tab('Requests', 'requests'),
    h('span', { class: 'spacer' }), window.DEMO
      ? h('button', { onclick: run(async () => { await api('logout', {}); location.hash = ''; await route(); }) }, 'Reset demo')
      : h('button', { onclick: run(async () => { await api('logout', {}); signIn(); }) }, 'Sign out')),
  h('main', {}, window.DEMO ? h('p', { class: 'muted' }, 'Demo: what you type stays in this browser. Nothing is sent or published anywhere.') : null, ...content));
}

function signIn() {
  const email = field('Email', '', { type: 'email' });
  const password = field('Password', '', { type: 'password' });
  const error = h('p', { class: 'error', role: 'alert' });
  root.replaceChildren(h('div', { class: 'auth-gate', style: 'display:grid;place-items:center;min-height:100vh;padding:20px' },
    h('div', { class: 'auth-experience', style: 'display:grid;overflow:hidden' },
      h('section', { class: 'auth-story' }, h('div', { class: 'auth-brand' }, 'Rose'),
        h('div', { class: 'auth-story-copy' }, h('h2', {}, 'Your business, ', h('em', {}, 'ready for agents.')),
          h('p', {}, 'Set what your agent knows and may do, then answer requests in one place.'))),
      h('section', { class: 'auth-card' }, h('form', { class: 'auth-card-inner', onsubmit: async event => {
        event.preventDefault();
        try { await api('login', { email: email.input.value, password: password.input.value }); await route(); }
        catch (failure) { error.textContent = failure.message; }
      } }, h('h1', {}, 'Sign in'), email.node, password.node, error, h('button', { class: 'primary', type: 'submit' }, 'Sign in'))))));
}

async function businesses() {
  const items = await api('businesses');
  const name = field('Business name');
  const website = field('Website (https://…)');
  frame('Businesses', h('h1', {}, 'Businesses'),
    items.length ? items.map(b => h('div', { class: 'card row' },
      h('div', {}, h('h3', {}, b.profile.name), h('div', { class: 'muted' }, b.profile.website || 'No website yet')),
      h('span', { class: 'spacer' }), b.waiting ? h('span', { class: 'muted' }, `${b.waiting} waiting`) : null,
      b.unpublishedChanges ? h('span', { class: 'pill' }, 'unpublished changes') : null, pill(b.status),
      h('button', { onclick: () => { location.hash = `business/${b.id}`; } }, 'Open')))
      : h('p', { class: 'muted' }, 'No businesses yet. Add your first one.'),
    h('form', { class: 'card', onsubmit: run(async () => {
      const made = await api('businesses', { name: name.input.value, website: website.input.value });
      location.hash = `business/${made.id}`;
    }) }, h('h2', {}, 'Add a business'), h('div', { class: 'grid' }, name.node, website.node), h('button', { class: 'primary', type: 'submit' }, 'Add business')));
}

async function business(id, tab = 'Profile') {
  const b = await api(`businesses/${id}`);
  const show = next => run(() => business(id, next));
  const tabs = h('div', { class: 'row', style: 'margin-bottom:16px' },
    ['Profile', 'Rules', 'Publish', 'Test'].map(name => h('button', { class: name === tab ? 'on' : '', onclick: show(name) }, name)));
  const panels = { Profile: profilePanel, Rules: rulesPanel, Publish: publishPanel, Test: testPanel };
  frame('Businesses', h('div', { class: 'row' }, h('h1', {}, b.profile.name), h('span', { class: 'spacer' }), pill(b.status)), tabs, panels[tab](b, show));
}

function profilePanel(b, show) {
  const p = b.profile;
  const fields = {
    name: field('Business name', p.name), website: field('Website', p.website), category: field('Category', p.category),
    location: field('Location', p.location), serviceArea: field('Service area', p.serviceArea),
  };
  const long = {
    description: field('Description', p.description, { area: true }), services: field('Services, one per line', p.services.join('\n'), { area: true }),
    facts: field('Approved facts, one per line (hours, prices, policies)', p.facts.join('\n'), { area: true }),
    neverPromise: field('Never promise, one per line (private)', p.neverPromise.join('\n'), { area: true }),
  };
  return h('form', { class: 'card', onsubmit: run(async () => {
    const profile = Object.fromEntries(Object.entries({ ...fields, ...long }).map(([key, f]) => [key, f.input.value]));
    await api(`businesses/${b.id}/profile`, { baseRevision: b.revision, profile });
    await show('Profile')();
    notice('Saved as a draft. Publish to make it public.');
  }) }, h('h2', {}, 'What the business is'), h('div', { class: 'grid' }, Object.values(fields).map(f => f.node)),
  Object.values(long).map(f => f.node), h('button', { class: 'primary', type: 'submit' }, 'Save draft'));
}

function rulesPanel(b, show) {
  const paused = check('Paused: accept, approve and confirm nothing', b.policy.paused);
  const rows = Object.entries(TYPES).map(([type, [label]]) => {
    const rule = b.policy.actions[type];
    const enabled = check(`${label} requests`, rule.enabled);
    if (CHANGE.has(type)) return { type, enabled, node: h('div', { class: 'card' }, enabled.node, h('div', { class: 'muted' }, 'You always decide these.')) };
    const agent = check('The agent may approve or counter within these limits', rule.agentMayDecide);
    const amount = field('Highest amount ($)', rule.maxAmount, { type: 'number' });
    const discount = field('Highest discount (%)', rule.maxDiscountPercent, { type: 'number' });
    return { type, enabled, agent, amount, discount, node: h('div', { class: 'card' }, enabled.node, agent.node, h('div', { class: 'grid' }, amount.node, discount.node)) };
  });
  return h('form', { onsubmit: run(async () => {
    const actions = Object.fromEntries(rows.map(r => [r.type, { enabled: r.enabled.input.checked, agentMayDecide: r.agent?.input.checked,
      maxAmount: r.amount?.input.value, maxDiscountPercent: r.discount?.input.value }]));
    await api(`businesses/${b.id}/policy`, { paused: paused.input.checked, actions });
    await show('Rules')();
    notice('Rules saved. They apply now.');
  }) }, h('p', { class: 'muted' }, 'Everything is off until you turn it on. Changes apply at once.'),
  h('div', { class: 'card' }, paused.node), rows.map(r => r.node), h('button', { class: 'primary', type: 'submit' }, 'Save rules'));
}

function publishPanel(b, show) {
  const publish = value => run(async () => {
    await api(`businesses/${b.id}/publish`, { baseRevision: b.revision, publish: value });
    await show('Publish')();
    notice(value ? 'Published.' : 'Taken down.');
  });
  const p = b.profile;
  return h('div', { class: 'card' }, h('h2', {}, 'What Bridge will show'),
    h('dl', {}, [['Name', p.name], ['Category', p.category], ['Location', p.location], ['Service area', p.serviceArea], ['Website', p.website],
      ['Description', p.description], ['Services', p.services.join(', ')], ['Facts', p.facts.join(' · ')]]
      .flatMap(([k, v]) => [h('dt', {}, k), h('dd', {}, v || '—')])),
    h('p', { class: 'muted' }, 'Rules, limits and “never promise” lines stay private. The listing says the domain is not verified.'),
    h('p', {}, b.published ? `Published ${new Date(b.published.publishedAt).toLocaleString()}${b.unpublishedChanges ? '. You have unpublished changes.' : '.'}` : 'Not published.'),
    h('div', { class: 'row' }, h('button', { class: 'primary', onclick: publish(true) }, b.published ? 'Publish changes' : 'Publish now'),
      b.published ? h('button', { onclick: publish(false) }, 'Take down') : null));
}

function testPanel(b) {
  const select = h('select', {}, Object.entries(TYPES).map(([type, [label]]) => h('option', { value: type }, label)));
  const inputs = h('div', { class: 'grid' });
  let facts = [];
  const draw = () => {
    facts = TYPES[select.value][1].map(name => [name, field(words(name))]);
    inputs.replaceChildren(...facts.map(([, f]) => f.node));
  };
  select.onchange = draw;
  draw();
  const name = field('Customer name', 'Test Customer');
  const email = field('Customer email', 'test@example.com');
  const consent = check('The customer agreed to share their contact details', true);
  return h('form', { class: 'card', onsubmit: run(async () => {
    const details = { ...Object.fromEntries(facts.map(([key, f]) => [key, f.input.value])),
      contact: { name: name.input.value, email: email.input.value }, contact_consent: consent.input.checked };
    await api(`businesses/${b.id}/test-request`, { type: select.value, details });
    location.hash = 'requests';
  }) }, h('h2', {}, 'Send a test request'), h('p', { class: 'muted' }, 'A rehearsal only. Nothing is sent to anyone.'),
  h('label', {}, 'They want', select), inputs, h('div', { class: 'grid' }, name.node, email.node), consent.node,
  h('button', { class: 'primary', type: 'submit' }, 'Send test request'));
}

async function requests() {
  const items = await api('requests');
  const card = r => {
    const act = (action, extra = {}) => run(async () => {
      await api(`requests/${r.id}`, { action, version: r.version, ...extra });
      await requests();
    });
    const amount = field('Amount ($)', r.offer?.terms.amount, { type: 'number' });
    const note = field('Note or question', '');
    const terms = () => ({ ...(amount.input.value === '' ? {} : { amount: Number(amount.input.value) }), ...(note.input.value ? { note: note.input.value } : {}) });
    const send = (action, label, cls = '') => h('button', { class: cls, onclick: run(async () => {
      await act(action, { terms: terms(), ...(note.input.value ? { message: note.input.value } : {}) })();
    }) }, label);
    const customer = (label, action, extra) => h('button', { onclick: act(action, { asCustomer: true, ...extra }) }, label);
    const open = !['confirmed', 'rejected', 'withdrawn', 'expired'].includes(r.state);
    const { contact, contact_consent, ...facts } = r.details;
    return h('div', { class: 'card' },
      h('div', { class: 'row' }, h('h3', {}, `${TYPES[r.type][0]} · ${r.businessName}`), h('span', { class: 'spacer' }),
        r.test ? h('span', { class: 'pill' }, 'test') : null,
        h('span', { class: `pill ${r.state === 'waiting_on_business' ? 'hot' : r.state === 'confirmed' ? 'live' : ''}` }, words(r.state))),
      h('dl', {}, [...Object.entries(facts), ['customer', `${contact?.name ?? ''} ${contact?.email ?? contact?.phone ?? ''}`],
        ...(r.offer ? [['on offer', Object.entries(r.offer.terms).map(([k, v]) => `${k}: ${v}`).join(', ') || 'as requested']] : [])]
        .flatMap(([k, v]) => [h('dt', {}, words(k)), h('dd', {}, String(v))])),
      h('div', { class: 'muted' }, r.events.map(e => `${e.actor} ${words(e.action)}${e.message ? `: “${e.message}”` : ''}`).join(' → ')),
      r.state === 'waiting_on_business' ? [h('div', { class: 'grid' }, amount.node, note.node), h('div', { class: 'row' },
        send('approve', 'Approve', 'primary'), send('counter', 'Counter'), send('ask_info', 'Ask for info'), h('button', { onclick: act('reject') }, 'Reject'))]
        : open ? h('div', { class: 'row', style: 'margin-top:12px' }, h('button', { onclick: act('reject') }, 'Reject')) : null,
      r.test && open ? h('div', { class: 'row', style: 'margin-top:12px' }, h('span', { class: 'muted' }, 'Play the customer:'),
        r.state === 'approved' ? customer('Confirm', 'confirm', { offerId: r.offer.offerId }) : null,
        r.state === 'countered' ? customer('Accept counter', 'accept_counter', { offerId: r.offer.offerId }) : null,
        r.state === 'info_needed' ? customer('Send answer', 'provide_info', { message: 'Here is the information.' }) : null,
        customer('Withdraw', 'withdraw')) : null);
  };
  frame('Requests', h('h1', {}, 'Requests'), items.length ? items.map(card) : h('p', { class: 'muted' }, 'No requests yet. Send a test one from a business.'));
}

async function route() {
  const [page, id] = location.hash.slice(1).split('/');
  try {
    await api('me');
    if (page === 'requests') await requests();
    else if (page === 'business') await business(id);
    else await businesses();
  } catch (error) {
    if (!document.querySelector('.auth-gate')) notice(error.message);
  }
}
window.onhashchange = route;
route();
