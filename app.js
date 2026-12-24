// All text is added as text nodes, never as HTML: request details come from untrusted agents.
function h(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key.startsWith('on')) node[key] = value;
    else if (key === 'class') node.className = value;
    else if (key in node) node[key] = value;
    else node.setAttribute(key, value);
  }
  node.append(...children.flat(3).filter(child => child !== null && child !== undefined && child !== false));
  return node;
}
const root = document.getElementById('root');
const TYPES = {
  quote_request: ['Quote', ['service', 'location']], booking_request: ['Booking', ['service', 'preferred_time', 'date']],
  callback_request: ['Callback', ['reason']], reschedule_request: ['Reschedule', ['booking_reference', 'new_time']],
  cancel_request: ['Cancel', ['booking_reference']], refund_request: ['Refund', ['booking_reference', 'reason']],
  delete_request: ['Delete my details', ['reason']],
};
const CHANGE = new Set(['reschedule_request', 'cancel_request', 'refund_request', 'delete_request']);
const KINDS = { service: 'Services, one per line', price: 'Prices, one per line. “Drain clearing: $150” lets the agent quote it', hours: 'Hours',
  area: 'Service area', booking_rule: 'Booking rules', faq: 'Questions and answers', policy: 'Policies', never_promise: 'Never promise (private)' };
const words = value => String(value).replaceAll('_', ' ');
const when = at => (at ? new Date(at).toLocaleString() : 'never');
let me = {};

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
const button = (label, work, cls = '') => h('button', { type: 'button', class: cls, onclick: run(work) }, label);
const form = (work, ...content) => h('form', { class: 'card', onsubmit: run(work) }, ...content);
const submit = label => h('button', { class: 'primary', type: 'submit' }, label);
const field = (label, value = '', { area, type = 'text' } = {}) => {
  const input = h(area ? 'textarea' : 'input', area ? {} : { type });
  input.value = value ?? '';
  return { input, node: h('label', {}, label, input) };
};
const choice = (label, options, value) => {
  const input = h('select', {}, options.map(([key, text]) => h('option', { value: key }, text)));
  if (value !== undefined) input.value = value;
  return { input, node: h('label', {}, label, input) };
};
const check = (label, checked) => {
  const input = h('input', { type: 'checkbox', checked: Boolean(checked) });
  return { input, node: h('label', {}, input, label) };
};
const values = fields => Object.fromEntries(Object.entries(fields).map(([key, f]) => [key, f.input.value]));
const nodes = fields => Object.values(fields).map(f => f.node);
const list = pairs => h('dl', {}, pairs.flatMap(([k, v]) => [h('dt', {}, k), h('dd', {}, String(v ?? '') || '—')]));
const code = text => h('pre', {}, typeof text === 'string' ? text : JSON.stringify(text, null, 2));
const pill = status => h('span', { class: `pill ${status === 'live' ? 'live' : status === 'needs attention' || status === 'paused' ? 'hot' : ''}` }, status);
const go = hash => { location.hash = hash; };

function frame(active, ...content) {
  const tab = (label, hash) => h('button', { class: active === label ? 'on' : '', onclick: () => go(hash) }, label);
  root.replaceChildren(h('header', { class: 'top' }, h('span', { class: 'mark' }, 'ROSE'), tab('Clients', ''), tab('Requests', 'requests'),
    me.role === 'owner' && !window.DEMO ? tab('Team', 'team') : null, h('span', { class: 'spacer' }),
    button(window.DEMO ? 'Reset demo' : 'Sign out', async () => { await api('logout', {}); go(''); if (window.DEMO) await route(); else signIn(); })),
  h('main', {}, window.DEMO ? h('p', { class: 'muted' }, 'Demo: what you type stays in this browser. Nothing is sent or published anywhere.') : null, ...content));
}

function authPage(title, fields, label, work) {
  const error = h('p', { class: 'error', role: 'alert' });
  root.replaceChildren(h('div', { class: 'auth-gate', style: 'display:grid;place-items:center;min-height:100vh;padding:20px' },
    h('div', { class: 'auth-experience', style: 'display:grid;overflow:hidden' },
      h('section', { class: 'auth-story' }, h('div', { class: 'auth-brand' }, 'Rose'),
        h('div', { class: 'auth-story-copy' }, h('h2', {}, 'Your business, ', h('em', {}, 'ready for agents.')),
          h('p', {}, 'Set what your agent knows and may do, then answer requests in one place.'))),
      h('section', { class: 'auth-card' }, h('form', { class: 'auth-card-inner', onsubmit: async event => {
        event.preventDefault();
        try { await work(); } catch (failure) { error.textContent = failure.message; }
      } }, h('h1', {}, title), nodes(fields), error, submit(label))))));
}
function signIn() {
  const fields = { email: field('Email', '', { type: 'email' }), password: field('Password', '', { type: 'password' }) };
  authPage('Sign in', fields, 'Sign in', async () => { await api('login', values(fields)); await route(); });
}
function acceptInvite(token) {
  const fields = { password: field('Choose a password (10 or more characters)', '', { type: 'password' }) };
  authPage('Accept your invite', fields, 'Create my sign-in', async () => { await api('accept-invite', { token, ...values(fields) }); go(''); await route(); });
}

async function clients() {
  const items = await api('businesses');
  const fields = { name: field('Business name'), website: field('Website (https://…)'), clientName: field('Client contact name'), clientEmail: field('Client email') };
  frame('Clients', h('h1', {}, 'Clients'),
    items.length ? items.map(b => h('div', { class: 'card row' },
      h('div', {}, h('h3', {}, b.name), h('div', { class: 'muted' }, [b.client.name, b.website].filter(Boolean).join(' · ') || 'No website yet')),
      h('span', { class: 'spacer' }), b.waiting ? h('span', { class: 'muted' }, `${b.waiting} waiting`) : null,
      b.unpublishedChanges ? h('span', { class: 'pill' }, 'unpublished changes') : null, pill(b.status),
      button('Open', async () => go(`business/${b.id}`))))
      : h('p', { class: 'muted' }, 'No clients yet. Add your first one.'),
    me.role === 'client' ? null : form(async () => {
      const made = await api('businesses', values(fields));
      go(`business/${made.id}`);
    }, h('h2', {}, 'Add a client'), h('div', { class: 'grid' }, nodes(fields)), submit('Add client')));
}

const TABS = ['Setup', 'Knowledge', 'Rules', 'Connections', 'Templates', 'Test', 'Publish', 'Health', 'Plan'];
let current = { id: null, tab: 'Setup' };
async function business(id, tab = current.id === id ? current.tab : 'Setup') {
  current = { id, tab };
  const b = await api(`businesses/${id}`);
  const tabs = TABS.filter(name => me.role !== 'client' || !['Connections', 'Plan'].includes(name));
  const panels = { Setup: setupPanel, Knowledge: knowledgePanel, Rules: rulesPanel, Connections: connectionsPanel, Templates: templatesPanel,
    Test: testPanel, Publish: publishPanel, Health: healthPanel, Plan: planPanel };
  // Saves, redraws this tab with what was saved, and says what happened.
  const post = async (path, body, message, next = tab) => {
    const result = await api(`businesses/${id}/${path}`, body);
    await business(id, next);
    if (message) notice(message);
    return result;
  };
  frame('Clients', h('div', { class: 'row' }, h('h1', {}, b.name), h('span', { class: 'spacer' }), pill(b.status)),
    h('div', { class: 'row', style: 'margin-bottom:16px' }, tabs.map(name => button(name, () => business(id, name), name === tab ? 'on' : ''))),
    panels[tab](b, post));
}

function setupPanel(b, post) {
  const p = b.profile;
  const fields = { name: field('Business name', p.name), website: field('Website', p.website), category: field('Category', p.category),
    location: field('Location', p.location), serviceArea: field('Service area', p.serviceArea), description: field('Description', p.description, { area: true }) };
  return [form(() => post('profile', { baseRevision: b.revision, profile: values(fields) }, 'Saved as a draft. Publish to make it public.'),
    h('h2', {}, 'Identity'), h('div', { class: 'grid' }, nodes(fields)), submit('Save draft')),
  h('div', { class: 'card' }, h('h2', {}, 'Prove the website is yours'), b.proof.url
    ? [h('p', {}, 'Put a text file at this address containing exactly the line below. Claiming works without it; the listing just says “not verified”.'),
      code(b.proof.url), code(b.proof.text), button('Check now', () => post('verify', {}, 'Domain verified.'))]
    : h('p', { class: 'muted' }, 'Add the website and save first.')),
  h('div', { class: 'card' }, h('h2', {}, 'Endpoint and install'), list([['Agent address', b.endpoint], ['Calendar feed', b.calendarUrl]]),
    h('p', { class: 'muted' }, 'The calendar feed lists confirmed bookings. Keep it private. Google Calendar can subscribe to it once this has a public address.'),
    h('p', {}, 'Snippet for the website:'), code(b.snippet), h('p', {}, `Discovery file for ${b.discoveryFile.path}:`), code(b.discoveryFile.body))];
}

function knowledgePanel(b, post) {
  const text = kind => b.knowledge.filter(f => f.kind === kind).map(f => (f.source === 'owner' ? f.text : `${f.text} | ${f.source}`)).join('\n');
  const fields = Object.fromEntries(Object.entries(KINDS).map(([kind, label]) => [kind, field(label, text(kind), { area: true })]));
  return [form(() => post('knowledge', { baseRevision: b.revision, knowledge: values(fields) }, 'Saved as a draft. Publish to make it public.'),
    h('h2', {}, 'Approved facts'), h('p', { class: 'muted' }, 'One fact per line. Add “ | source” to record where it came from. Each fact keeps the date it last changed.'),
    nodes(fields), submit('Save facts')),
  b.knowledge.length ? h('div', { class: 'card' }, h('h2', {}, 'Sources and dates'),
    list(b.knowledge.map(f => [words(f.kind), `${f.text} (${f.source}, ${new Date(f.updatedAt).toLocaleDateString()})`]))) : null];
}

function rulesPanel(b, post) {
  const policy = b.policy;
  const paused = check('Paused: accept, approve and confirm nothing', policy.paused);
  const answers = Object.entries(policy.answers).map(([kind, on]) => [kind, check(`${words(kind)}`, on)]);
  const risk = check('I understand these actions change or remove real bookings, money or records', policy.riskAccepted);
  const rows = Object.entries(TYPES).map(([type, [label]]) => {
    const rule = policy.actions[type];
    const enabled = check(`${label} requests`, rule.enabled);
    if (CHANGE.has(type)) return { type, enabled, node: h('div', {}, enabled.node) };
    const agent = check('The agent may approve or counter within these limits', rule.agentMayDecide);
    const amount = field('Highest amount ($)', rule.maxAmount, { type: 'number' });
    const discount = field('Highest discount (%)', rule.maxDiscountPercent, { type: 'number' });
    const perDay = type === 'booking_request' ? field('Most bookings per day', rule.perDay, { type: 'number' }) : null;
    return { type, enabled, agent, amount, discount, perDay,
      node: h('div', { class: 'card' }, enabled.node, agent.node, h('div', { class: 'grid' }, amount.node, discount.node, perDay?.node)) };
  });
  const to = { name: field('Escalate to (name)', policy.escalation.name), method: field('How (phone, text, email)', policy.escalation.method), contact: field('Number or address', policy.escalation.contact) };
  return h('form', { onsubmit: run(() => {
    const actions = Object.fromEntries(rows.map(r => [r.type, { enabled: r.enabled.input.checked, agentMayDecide: r.agent?.input.checked,
      maxAmount: r.amount?.input.value, maxDiscountPercent: r.discount?.input.value, perDay: r.perDay?.input.value }]));
    return post('policy', { paused: paused.input.checked, riskAccepted: risk.input.checked, actions, escalation: values(to),
      answers: Object.fromEntries(answers.map(([kind, c]) => [kind, c.input.checked])) }, 'Rules saved. They apply now.');
  }) }, h('p', { class: 'muted' }, 'Every action is off until you turn it on. Changes apply at once.'),
  h('div', { class: 'card' }, paused.node),
  h('div', { class: 'card' }, h('h2', {}, 'May answer on its own, from published facts'), h('div', { class: 'grid' }, answers.map(([, c]) => c.node))),
  h('h2', {}, 'Create'), rows.filter(r => !CHANGE.has(r.type)).map(r => r.node),
  h('div', { class: 'card' }, h('h2', {}, 'Change or remove'), h('p', { class: 'error' }, 'Risky. You always decide these, the agent never does.'),
    rows.filter(r => CHANGE.has(r.type)).map(r => r.node), risk.node),
  h('div', { class: 'card' }, h('h2', {}, 'Escalation (private)'), h('div', { class: 'grid' }, nodes(to))), submit('Save rules'));
}

function connectionsPanel(b, post) {
  const c = b.connections;
  const lane = choice('Who runs the agent', [['hosted', 'Rose (hosted)'], ['workflow', 'My workflow (n8n, GoHighLevel, Make, Zapier)'], ['own', 'My own MCP server']], b.lane);
  const webhookUrl = field('Webhook: send every request event to', c.webhook?.url);
  const webhookKind = choice('Webhook format', [['generic', 'JSON (n8n, Make, Zapier, GoHighLevel)'], ['slack', 'Slack message']], c.webhook?.kind ?? 'generic');
  const workflowUrl = field('Workflow address (for “My workflow”)', c.workflow?.url);
  const ownUrl = field('MCP server address (for “My own server”)', c.own?.url);
  const status = (name, label) => c[name] ? h('div', { class: 'card' }, h('h3', {}, label),
    list([['Last success', when(c[name].lastSuccessAt ?? c[name].checkedAt)], ['Last error', c[name].lastError ?? 'none'],
      ...(c[name].secret && name !== 'own' ? [['Signing secret', c[name].secret]] : []), ...(c[name].tools ? [['Tools found', c[name].tools.join(', ')]] : [])]),
    name === 'own' ? button('Check my server', () => post('check-own', {}, 'Your server answered and is now listed.'))
      : button('Send a test', () => post('ping', { name }, 'Test sent. See the result above.'))) : null;
  return [form(() => post('connections', { lane: lane.input.value, webhookUrl: webhookUrl.input.value, webhookKind: webhookKind.input.value,
    workflowUrl: workflowUrl.input.value, ownUrl: ownUrl.input.value }, 'Connections saved.'),
  h('h2', {}, 'Connections'), lane.node, webhookUrl.node, webhookKind.node, workflowUrl.node, ownUrl.node,
  h('p', { class: 'muted' }, 'A workflow may reply {"decision":"approve|counter|ask_info","terms":{"amount":100},"message":""}. Your limits still apply.'),
  window.DEMO ? h('p', { class: 'muted' }, 'The demo saves these but sends nothing.') : null, submit('Save connections')),
  status('webhook', 'Webhook'), status('workflow', 'Workflow'), status('own', 'Your MCP server')];
}

function templatesPanel(b, post) {
  const results = h('div', {});
  return [h('div', { class: 'card row' }, h('div', { class: 'muted' }, 'Test cases run against your own rules and save nothing.'), h('span', { class: 'spacer' }),
    button('Run test cases', async () => {
      const tests = await api(`businesses/${b.id}/run-tests`, {});
      results.replaceChildren(h('div', { class: 'card' }, h('h2', {}, `${tests.filter(t => t.pass).length} of ${tests.length} passed`),
        list(tests.map(t => [t.pass ? 'Pass' : 'FAIL', `${t.template}: ${t.name}${t.detail ? ` (${t.detail})` : ''}`]))));
    }, 'primary')), results,
  b.templates.map(t => h('div', { class: 'card' }, h('div', { class: 'row' }, h('h3', {}, t.name), h('span', { class: 'spacer' }), h('span', { class: `pill ${t.on ? 'live' : ''}` }, t.on ? 'on' : 'off')),
    list([['Needs', t.inputs.map(words).join(', ')], ['Rule', t.rules], ['Sends to', b.connections.webhook ? 'Inbox and your webhook' : 'Inbox'], ['Gives', t.output], ['Approval', t.approval]]))),
  me.role === 'client' ? null : cloneCard(b)];
}
function cloneCard(b) {
  const holder = h('div', { class: 'card' }, h('h2', {}, 'Copy this setup to another client'));
  api('businesses').then(items => {
    const others = items.filter(x => x.id !== b.id);
    if (!others.length) return holder.append(h('p', { class: 'muted' }, 'Add another client first.'));
    const target = choice('Copy facts and rules to', others.map(x => [x.id, x.name]));
    holder.append(h('p', { class: 'muted' }, 'This replaces their facts and rules, and leaves them paused until you check them.'), target.node,
      button('Copy setup', async () => { await api(`businesses/${b.id}/clone`, { targetId: target.input.value }); go(`business/${target.input.value}`); }));
  });
  return holder;
}

function testPanel(b, post) {
  const out = h('div', {});
  const call = async (tool, args) => {
    const reply = await api(`businesses/${b.id}/rehearse`, { tool, args });
    out.replaceChildren(h('div', { class: 'card' }, h('h3', {}, `${tool} → ${reply.ok ? 'answered' : 'refused'}`), code(reply.result)));
  };
  const question = field('Ask a question', 'What are your hours?');
  const date = field('Date (YYYY-MM-DD)', '', { type: 'date' });
  const type = choice('They want', Object.entries(TYPES).map(([key, [label]]) => [key, label]));
  const inputs = h('div', { class: 'grid' });
  let facts = {};
  const draw = () => {
    facts = Object.fromEntries(TYPES[type.input.value][1].map(name => [name, field(words(name), '', { type: name === 'date' ? 'date' : 'text' })]));
    inputs.replaceChildren(...nodes(facts));
  };
  type.input.onchange = draw;
  draw();
  const who = { name: field('Customer name', 'Test Customer'), email: field('Customer email', 'test@example.com') };
  const consent = check('The customer agreed to share their contact details', true);
  const key = h('div', {});
  return [h('p', { class: 'muted' }, 'You are calling the same tools a customer’s agent gets. Below each call is the exact answer it would see.'), out,
    form(() => call('get_business', {}), h('h2', {}, 'Look up'), submit('get_business')),
    form(() => call('ask', values({ question })), h('h2', {}, 'Ask'), question.node, submit('ask')),
    form(() => call('check_availability', values({ date })), h('h2', {}, 'Availability'), date.node, submit('check_availability')),
    form(() => call('send_request', { type: type.input.value, details: { ...values(facts), contact: values(who), contact_consent: consent.input.checked } }),
      h('h2', {}, 'Send a request'), type.node, inputs, h('div', { class: 'grid' }, nodes(who)), consent.node,
      h('p', { class: 'muted' }, 'Marked as a test. It appears in Requests, where you can answer it and play the customer.'), submit('send_request')),
    me.role === 'client' || window.DEMO ? null : h('div', { class: 'card' }, h('h2', {}, 'Connect a real agent'),
      h('p', {}, 'Make a key, then add the endpoint to an agent that accepts a key, such as Claude Code. The key is shown once.'),
      button('Make an agent key', async () => {
        const made = await api(`businesses/${b.id}/keys`, { name: 'Test agent' });
        key.replaceChildren(code(`claude mcp add --transport http rose-test ${b.endpoint} --header "Authorization: Bearer ${made.key}"`));
      }, 'primary'), key,
      b.keys.map(k => h('div', { class: 'row', style: 'margin-top:8px' }, h('span', {}, `${k.name}, made ${when(k.createdAt)}`), h('span', { class: 'spacer' }),
        button('Revoke', () => post('revoke-key', { keyId: k.id }, 'Key revoked.')))))];
}

function publishPanel(b, post) {
  const publish = value => () => post('publish', { baseRevision: b.revision, publish: value }, value ? 'Published.' : 'Taken down.');
  const p = b.preview;
  return [h('div', { class: 'card' }, h('h2', {}, 'Checklist'), list(b.checklist.map(c => [c.done ? 'Done' : 'To do', c.label]))),
    h('div', { class: 'card' }, h('h2', {}, 'Listing preview'), list([['Name', p.name], ['Badge', p.badge], ['Category', p.category], ['Location', p.location],
      ['Service area', p.service_area], ['Website', p.website], ['Description', p.description], ['Services', p.services.map(s => s.name).join(', ')],
      ['Facts', p.policies.join(' · ')], ['Agent address', p.agent_endpoint]]),
    h('p', { class: 'muted' }, 'Limits, escalation contacts and “never promise” lines stay private.'),
    h('p', {}, b.published ? `Published ${when(b.published.publishedAt)}${b.unpublishedChanges ? '. You have unpublished changes.' : '.'}` : 'Not published.'),
    h('div', { class: 'row' }, button(b.published ? 'Publish changes' : 'Publish now', publish(true), 'primary'), b.published ? button('Take down', publish(false)) : null))];
}

function healthPanel(b) {
  const x = b.health;
  return [h('div', { class: 'card' }, h('h2', {}, 'Last 24 hours'), list([['Listing', b.published ? 'published' : 'not published'], ['Last agent call', when(x.lastAgentCall)],
    ['Failed calls', x.failed], ['Blocked unsafe calls', x.blocked], ['Webhook failures', x.webhookFailures],
    ['Alerts', [b.connections.webhook?.lastError && 'Webhook is failing', b.connections.workflow?.lastError && 'Workflow is failing', b.waiting && `${b.waiting} waiting on you`].filter(Boolean).join(', ') || 'none']])),
  h('div', { class: 'card' }, h('h2', {}, 'Log'), b.log.length ? list(b.log.map(e => [when(e.at), `${words(e.kind)}: ${e.detail}`])) : h('p', { class: 'muted' }, 'Nothing yet.'))];
}

function planPanel(b, post) {
  const x = b.billing;
  const fields = { included: field('Requests included per month', x.included, { type: 'number' }), overage: field('Price per extra request ($)', x.overage, { type: 'number' }),
    wholesale: field('Wholesale price per month ($)', x.wholesale, { type: 'number' }), clientPrice: field('Price you charge the client ($)', x.clientPrice, { type: 'number' }) };
  const extra = Math.max(0, b.used - x.included);
  return [form(() => post('billing', values(fields), 'Plan saved.'), h('h2', {}, 'Plan'), h('p', { class: 'muted' }, 'Figures only. Nothing is charged, and prices are not decided.'),
    h('div', { class: 'grid' }, nodes(fields)), submit('Save plan')),
  h('div', { class: 'card' }, h('h2', {}, 'This month'), list([['Requests (tests not counted)', b.used], ['Over the included number', extra],
    ['Client would pay', `$${(x.clientPrice + extra * x.overage).toFixed(2)}`], ['Your margin', `$${(x.clientPrice - x.wholesale).toFixed(2)}`]]))];
}

async function requests() {
  const items = await api('requests');
  const card = r => {
    const act = (action, extra = {}) => async () => {
      await api(`requests/${r.id}`, { action, version: r.version, ...extra });
      await requests();
    };
    const amount = field('Amount ($)', r.offer?.terms.amount, { type: 'number' });
    const note = field('Note or question', '');
    const terms = () => ({ ...(amount.input.value === '' ? {} : { amount: Number(amount.input.value) }), ...(note.input.value ? { note: note.input.value } : {}) });
    const send = (action, label, cls = '') => button(label, () => act(action, { terms: terms(), ...(note.input.value ? { message: note.input.value } : {}) })(), cls);
    const customer = (label, action, extra) => button(label, act(action, { asCustomer: true, ...extra }));
    const open = !['confirmed', 'rejected', 'withdrawn', 'expired'].includes(r.state);
    const { contact, contact_consent, ...facts } = r.details;
    return h('div', { class: 'card' },
      h('div', { class: 'row' }, h('h3', {}, `${TYPES[r.type][0]} · ${r.businessName}`), h('span', { class: 'spacer' }),
        r.test ? h('span', { class: 'pill' }, 'test') : null,
        h('span', { class: `pill ${r.state === 'waiting_on_business' ? 'hot' : r.state === 'confirmed' ? 'live' : ''}` }, words(r.state))),
      list([...Object.entries(facts).map(([k, v]) => [words(k), v]), ['customer', `${contact?.name ?? ''} ${contact?.email ?? contact?.phone ?? ''}`],
        ...(r.offer ? [['on offer', Object.entries(r.offer.terms).map(([k, v]) => `${k}: ${v}`).join(', ') || 'as requested']] : [])]),
      h('div', { class: 'muted' }, r.events.map(e => `${e.actor} ${words(e.action)}${e.message ? `: “${e.message}”` : ''}`).join(' → ')),
      r.state === 'waiting_on_business' ? [h('div', { class: 'grid' }, amount.node, note.node), h('div', { class: 'row' },
        send('approve', 'Approve', 'primary'), send('counter', 'Counter'), send('ask_info', 'Ask for info'), button('Reject', act('reject')))]
        : open ? h('div', { class: 'row', style: 'margin-top:12px' }, button('Reject', act('reject'))) : null,
      r.test && open ? h('div', { class: 'row', style: 'margin-top:12px' }, h('span', { class: 'muted' }, 'Play the customer:'),
        r.state === 'approved' ? customer('Confirm', 'confirm', { offerId: r.offer.offerId }) : null,
        r.state === 'countered' ? customer('Accept counter', 'accept_counter', { offerId: r.offer.offerId }) : null,
        r.state === 'info_needed' ? customer('Send answer', 'provide_info', { message: 'Here is the information.' }) : null,
        customer('Withdraw', 'withdraw')) : null);
  };
  frame('Requests', h('div', { class: 'row' }, h('h1', {}, 'Requests'), h('span', { class: 'spacer' }), button('Refresh', requests)),
    items.length ? items.map(card) : h('p', { class: 'muted' }, 'No requests yet. Send a test one from a client’s Test tab.'));
}

async function team() {
  const [people, items] = await Promise.all([api('team'), api('businesses')]);
  const email = field('Email', '', { type: 'email' });
  const role = choice('They are', [['client', 'A client (their business only)'], ['member', 'A teammate (all clients)']]);
  const which = choice('Their business', items.map(b => [b.id, b.name]));
  const link = h('div', {});
  frame('Team', h('h1', {}, 'Team and client access'),
    h('div', { class: 'card' }, list(people.map(p => [p.role, p.email]))),
    form(async () => {
      const made = await api('team', { email: email.input.value, role: role.input.value, businessId: which.input.value });
      link.replaceChildren(h('p', {}, 'Send them this link yourself. It works once, for 7 days, and lets them set a password.'), code(made.link));
    }, h('h2', {}, 'Invite someone'), email.node, role.node, which.node, submit('Make invite link'), link));
}

async function route() {
  const [page, id] = location.hash.slice(1).split('/');
  if (page === 'invite') return acceptInvite(id);
  try {
    me = await api('me');
    if (page === 'requests') await requests();
    else if (page === 'team') await team();
    else if (page === 'business') await business(id);
    else await clients();
  } catch (error) {
    if (!document.querySelector('.auth-gate')) notice(error.message);
  }
}
window.onhashchange = route;
route();
