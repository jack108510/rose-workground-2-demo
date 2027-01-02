// All of Workground's behaviour. Storage and the outside world are passed in, so the server and the browser demo share it.
import { apply, createRequest, FINAL, REQUEST_TYPES } from './requests.mjs';
import { clean, fail, KINDS, normalizeKnowledge, normalizePolicy, normalizeProfile, adminCall, riskyCall, StoreError } from './records.mjs';
import { LABELS, labelOf, readSite, siteRows, siteUrl, tidyPlain } from './site.mjs';
import { createDesk, normalizeBooking } from './booking.mjs';
import { runTemplateTests, TEMPLATES, templateInfo } from './templates.mjs';
import { publishedBusinessFacts } from './brought/rose-business-grounding.js';

export { StoreError };
const DAY = 24 * 60 * 60_000;
const uid = prefix => `${prefix}_${globalThis.crypto.randomUUID()}`;
const token = prefix => `${prefix}_${[...globalThis.crypto.getRandomValues(new Uint8Array(24))].map(b => b.toString(16).padStart(2, '0')).join('')}`;
const hex = buffer => [...new Uint8Array(buffer)].map(b => b.toString(16).padStart(2, '0')).join('');
const utf8 = text => new TextEncoder().encode(text);
export const sha256 = async text => hex(await crypto.subtle.digest('SHA-256', utf8(text)));
export async function sign(secret, text) {
  const key = await crypto.subtle.importKey('raw', utf8(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return hex(await crypto.subtle.sign('HMAC', key, utf8(text)));
}
const words = text => String(text).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
// Refusals by the rules are "blocked"; everything else that goes wrong is a failed call.
const BLOCKED = new Set(['action_disabled', 'paused', 'not_allowed', 'agent_limit', 'unauthorized', 'rate_limited', 'full', 'taken', 'outside_rules']);

// The amount in a price line, when it is one flat price. "From $90" or "$90 per hour" is not a quote.
export function flatPrice(text) {
  const amounts = String(text).match(/\$\s?[\d,]+(?:\.\d{1,2})?/g) ?? [];
  if (amounts.length !== 1 || /\b(from|starts?|starting|per|hourly|hour|hr|each|minimum|min|up to|about|around|approx\w*|plus|between|to|extra|off|deposit|fee)\b|[+/%~]|\$\s?[\d,.]+\s*[-–]/i.test(text)) return null;
  return Number(amounts[0].replace(/[$,\s]/g, ''));
}

export function createCore({ repo, io, ai = null, tools = null, clock = Date.now, baseUrl = '' }) {
  const stamp = () => new Date(clock()).toISOString();
  const pending = new Set();
  const background = promise => { pending.add(promise); promise.catch(error => console.error(error)).finally(() => pending.delete(promise)); };

  function log(businessId, kind, detail, extra = {}) {
    repo.put('log', uid('log'), { business: businessId, at: clock(), kind, detail: clean(detail, 300), ...extra });
    // Routine lookups are capped on their own, so they cannot push refusals and changes out of the log.
    const mine = repo.all('log').filter(([, e]) => e.business === businessId && (e.kind === 'agent_call') === (kind === 'agent_call'));
    for (const [id] of mine.slice(0, Math.max(0, mine.length - 500))) repo.del('log', id);
  }
  const reading = new Map();
  const desk = createDesk({ repo, tools, clock, uid, log });
  const logFor = id => repo.all('log').map(([, e]) => e).filter(e => e.business === id).reverse();
  const requestsFor = id => repo.all('requests').map(([, r]) => r).filter(r => r.business === id || r.businessId === id);

  // ---- who may see what ----
  const businessesFor = who => repo.all('businesses').map(([, b]) => b)
    .filter(b => b.agency === who.agency && (who.role !== 'client' || b.id === who.businessId));
  // Someone else's id looks the same as a missing one.
  const owned = (who, id) => businessesFor(who).find(b => b.id === id) || fail(404, 'not_found', 'Business not found');
  const staff = who => { if (who.role === 'client') fail(403, 'not_allowed', 'Only the agency can do that'); };
  const save = business => { repo.put('businesses', business.id, business); return business; };

  // ---- expiry is written when a request is next read ----
  function settle(business, request) {
    if (FINAL.has(request.state) || clock() < request.expiresAt) return request;
    const expired = apply(business.policy, request, { action: 'expire', actor: 'system', version: request.version }, clock());
    repo.put('requests', expired.id, expired);
    return expired;
  }
  const settled = business => requestsFor(business.id).map(r => settle(business, r));

  // ---- public listing ----
  const endpointFor = b => (b.lane === 'own' && b.connections.own?.checkedAt ? b.connections.own.url : `${baseUrl}/a/${b.slug}/mcp`);
  const origin = website => { try { return new URL(website).origin; } catch { return null; } };
  const badge = (b, p) => (b.domain.verified && b.domain.verified === origin(p.website) ? 'Domain verified' : 'Published by the business, domain not verified');
  function listing(b, p = b.published) {
    const of = kind => p.knowledge.filter(f => f.kind === kind).map(f => f.text);
    return { slug: b.slug, status: 'approved', badge: badge(b, p), name: p.name, category: p.category, location: p.location,
      service_area: p.serviceArea, website: p.website, description: p.description, services: of('service').map(name => ({ name })),
      policies: p.knowledge.filter(f => !['service', 'never_promise'].includes(f.kind) && b.policy.answers[f.kind]).map(f => f.text),
      source: 'workground', last_verified_at: (p.publishedAt ?? stamp()).slice(0, 10), actions: ['get_business'], agent_endpoint: endpointFor(b) };
  }
  const writeFeed = () => io.publishFeed(repo.all('businesses').map(([, b]) => b).filter(b => b.published).map(b => listing(b)));

  // ---- status, health, checklist ----
  const month = at => new Date(at).toISOString().slice(0, 7);
  function summary(b) {
    const requests = settled(b);
    const waiting = requests.filter(r => r.state === 'waiting_on_business').length;
    const broken = Object.values(b.connections).some(c => c?.lastError);
    const testing = requests.length || repo.all('keys').some(([, k]) => k.business === b.id && !k.revoked);
    const status = b.policy.paused ? 'paused' : waiting || broken ? 'needs attention' : b.published ? 'live' : testing ? 'testing' : 'draft';
    return { id: b.id, name: b.profile.name, website: b.profile.website, client: b.client, status, waiting,
      unpublishedChanges: Boolean(b.published) && b.revision !== b.published.revision,
      used: requests.filter(r => !r.test && month(r.createdAt) === month(clock())).length, billing: b.billing };
  }
  function checklist(b) {
    const has = kind => b.knowledge.some(f => f.kind === kind);
    const p = b.profile;
    return [['Website, category and location filled in', p.website && p.category && p.location], ['At least one service', has('service')],
      ['Hours or prices', has('hours') || has('price')], ['At least one action turned on', Object.values(b.policy.actions).some(a => a.enabled)],
      ['Someone to escalate to', b.policy.escalation.contact], ['A test request was tried', requestsFor(b.id).length > 0],
      ['Domain verified', b.domain.verified && b.domain.verified === origin(p.website)]].map(([label, done]) => ({ label, done: Boolean(done) }));
  }
  function detail(who, id) {
    const b = owned(who, id);
    const since = clock() - DAY;
    const entries = logFor(b.id);
    const count = kind => entries.filter(e => e.kind === kind && e.at > since).length;
    const endpoint = endpointFor(b);
    const connections = who.role === 'client' ? { webhook: b.connections.webhook && { ...b.connections.webhook, secret: undefined } } : b.connections;
    const full = { ...b, ...summary(b), connections, endpoint,
      snippet: `<link rel="mcp-server" href="${endpoint}">`,
      discoveryFile: { path: '/.well-known/rose-agent.json', body: { name: b.profile.name, mcp: endpoint } },
      calendarUrl: `${baseUrl}/calendar/${b.calendarToken}.ics`,
      proof: { url: b.profile.website ? `${new URL(b.profile.website).origin}/.well-known/rose-workground.txt` : '', text: b.domain.token },
      preview: listing(b, { ...b.profile, knowledge: b.knowledge, publishedAt: b.published?.publishedAt }),
      checklist: checklist(b), templates: TEMPLATES.map(t => templateInfo(t, b)),
      keys: repo.all('keys').map(([, k]) => k).filter(k => k.business === b.id && !k.revoked).map(({ hash, ...k }) => k),
      health: { lastAgentCall: entries.find(e => e.kind === 'agent_call')?.at ?? null, failed: count('failed_call'), blocked: count('blocked'),
        webhookFailures: count('webhook_failed') },
      log: entries.slice(0, 60) };
    if (who.role === 'client') { delete full.billing; delete full.used; full.keys = []; }
    return full;
  }

  // ---- connections ----
  async function deliver(businessId, name, payload) {
    const connection = repo.get('businesses', businessId)?.connections[name];
    if (!connection?.url) return null;
    const body = JSON.stringify(connection.kind === 'slack'
      ? { text: `Rose: ${payload.event} · ${payload.business.name}${payload.request ? ` · ${REQUEST_TYPES[payload.request.type].label} is ${payload.request.state.replaceAll('_', ' ')}` : ''}` }
      : payload);
    const time = String(Math.floor(clock() / 1000));
    const headers = { 'content-type': 'application/json', 'x-rose-timestamp': time, 'x-rose-signature': `sha256=${await sign(connection.secret, `${time}.${body}`)}` };
    let result, error;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        result = await io.send(connection.url, { headers, body });
        if (result.status >= 200 && result.status < 300) { error = null; break; }
        error = `The connected tool answered ${result.status}`;
      } catch (failure) { error = failure.message; }
    }
    const current = repo.get('businesses', businessId);
    const latest = current.connections[name];
    if (latest?.url === connection.url) {
      Object.assign(latest, error ? { lastError: error, lastErrorAt: stamp() } : { lastError: null, lastSuccessAt: stamp() });
      save(current);
    }
    log(businessId, error ? 'webhook_failed' : 'webhook', `${name} ${payload.event}${error ? `: ${error}` : ''}`);
    return error ? null : result;
  }
  const notify = (b, event, request) => ({ event, business: { id: b.id, slug: b.slug, name: b.profile.name }, request });

  // The hosted agent only quotes a price the owner wrote as "Service: $N", and only inside the set limit.
  function hostedDecision(b, request) {
    if (request.type !== 'quote_request') return null;
    for (const fact of (b.published?.knowledge ?? b.knowledge).filter(f => f.kind === 'price')) {
      const match = /^(.+?)\s*[:=]\s*\$\s?([\d,]+(?:\.\d{1,2})?)$/.exec(fact.text);
      if (match && words(match[1]) === words(request.details.service)) {
        return { decision: 'approve', terms: { amount: Number(match[2].replaceAll(',', '')), note: 'Listed price' } };
      }
    }
    return null;
  }
  // When the wording differs from the price list, the AI picks which listed price fits. The amount still comes from the list,
  // and the limit is checked again when the offer is made.
  async function aiDecision(b, requestId) {
    const request = repo.get('requests', requestId);
    if (!ai || request?.type !== 'quote_request') return;
    const prices = b.published?.knowledge ?? b.knowledge;
    const listed = prices.filter(f => f.kind === 'price' && flatPrice(f.text) !== null);
    if (!listed.length) return;
    // Who the customer is stays here; only the job is sent.
    const { contact, contact_consent, ...job } = request.details;
    const answers = request.events.filter(e => e.action === 'provide_info' && e.message).map(e => e.message);
    let match;
    try { match = await ai.matchPrice(b, listed, { ...job, ...(answers.length ? { answers } : {}) }); }
    catch (error) { return log(b.id, 'audit', `AI could not help, left for the business: ${error.message}`); }
    // Rules, prices and the request may have changed while it was thinking.
    const now = repo.get('businesses', b.id);
    if (now.lane !== 'hosted' || now.policy.paused || !now.policy.actions.quote_request.agentMayDecide) return;
    const fact = match?.id && (now.published?.knowledge ?? now.knowledge).find(f => f.id === match.id);
    if (fact) return decideAsAgent(b.id, requestId, { decision: 'approve', terms: { amount: flatPrice(fact.text), note: `Listed price: ${fact.text}` } });
    if (match?.question && !request.events.some(e => e.action === 'ask_info')) return decideAsAgent(b.id, requestId, { decision: 'ask_info', message: match.question });
    log(b.id, 'audit', 'Left for the business (no listed price clearly fits)');
  }
  function decideAsAgent(businessId, requestId, answer) {
    const b = repo.get('businesses', businessId);
    const request = repo.get('requests', requestId);
    if (!request || request.state !== 'waiting_on_business') return;
    if (!['approve', 'counter', 'ask_info'].includes(answer?.decision)) return log(businessId, 'audit', `Left for the business (${clean(answer?.decision, 40) || 'no decision'})`);
    try {
      const next = apply(b.policy, request, { action: answer.decision, actor: 'agent', version: request.version,
        terms: answer.decision === 'ask_info' ? undefined : answer.terms, message: answer.message }, clock());
      repo.put('requests', next.id, next);
      log(businessId, 'audit', `agent ${answer.decision}`);
      background(deliver(businessId, 'webhook', notify(b, 'request.updated', next)));
    } catch (error) { log(businessId, 'blocked', `agent ${answer.decision}: ${error.message}`, { code: error.code }); }
  }
  async function route(b, request, created = true) {
    if (created) background(deliver(b.id, 'webhook', notify(b, 'request.created', request)));
    if (b.lane === 'workflow') {
      background(deliver(b.id, 'workflow', notify(b, 'request.decide', request)).then(result => {
        let answer; try { answer = JSON.parse(result?.body); } catch { return; }
        decideAsAgent(b.id, request.id, answer);
      }));
    } else if (b.lane === 'hosted') {
      if (!b.policy.actions[request.type].agentMayDecide) return;
      const answer = hostedDecision(b, request);
      if (answer) decideAsAgent(b.id, request.id, answer);
      else await aiDecision(b, request.id);
    }
  }

  // ---- bookings per day ----
  const booked = (b, date) => settled(b).filter(r => r.type === 'booking_request' && r.details.date === date && ['approved', 'confirmed'].includes(r.state)).length;
  function roomFor(b, date, except) {
    const limit = b.policy.actions.booking_request.perDay;
    if (limit === undefined) return null;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date ?? '')) fail(400, 'invalid', 'Missing: date (YYYY-MM-DD)');
    const used = booked(b, date) - (except ? 1 : 0);
    return Math.max(0, limit - used);
  }
  function move(b, request, input) {
    if (request.type === 'booking_request' && ['approve', 'confirm', 'accept_counter'].includes(input.action)
      && roomFor(b, request.details.date, request.state === 'approved') === 0) fail(409, 'full', 'That day is full');
    const next = apply(b.policy, request, input, clock());
    repo.put('requests', next.id, next);
    return next;
  }

  // ---- what a customer's agent can do ----
  const publicRequest = r => ({ request_id: r.id, type: r.type, state: r.state, version: r.version,
    offer: r.offer && { offer_id: r.offer.offerId, terms: r.offer.terms }, expires_at: new Date(r.expiresAt).toISOString(),
    history: r.events.map(e => ({ actor: e.actor, action: e.action, message: e.message })) });
  // Someone holding a test key may try a draft. Everyone else sees only what was published.
  const visible = (b, trusted) => b.published ?? (trusted ? { ...b.profile, knowledge: b.knowledge } : fail(404, 'not_found', 'This business is not published'));

  const TOOLS = {
    get_business: { description: 'Who this business is and which requests it accepts.', input: {}, run: ({ b, p }) => ({
      name: p.name, category: p.category, location: p.location, service_area: p.serviceArea, website: p.website, description: p.description,
      verification: badge(b, p), paused: b.policy.paused,
      ...(desk.services(b) && !b.policy.paused ? { bookable_services: desk.services(b), booking: 'Use find_times, then hold_time, then confirm_booking. Use cancel_booking to cancel.' } : {}),
      actions: Object.entries(REQUEST_TYPES).filter(([type]) => type !== 'custom_request' && b.policy.actions[type]?.enabled && !b.policy.paused)
        .map(([type, t]) => ({ type, needs: [...t.facts, ...(type === 'booking_request' && b.policy.actions[type].perDay !== undefined ? ['date'] : []), 'contact {name, email or phone}', 'contact_consent: true'] }))
        // The owner's own routes: each one is a custom_request with its route named.
        .concat(b.policy.paused ? [] : (b.policy.custom ?? []).filter(c => c.enabled).map(c => ({ type: 'custom_request', route: c.id, title: c.title, ...(c.about ? { about: c.about } : {}),
          needs: [`route: "${c.id}"`, ...c.fields.map(f => `${f.name} (${f.label})`), 'contact {name, email or phone}', 'contact_consent: true'] }))) }) },
    ask: { description: 'Ask about services, prices, hours, area or policies. Uses only facts the business published.', input: { question: 'string' }, run: async ({ b, p, args }) => {
      const question = clean(args.question, 500);
      if (!question) fail(400, 'invalid', 'Missing: question');
      const facts = p.knowledge.filter(f => f.kind !== 'never_promise' && b.policy.answers[f.kind]);
      if (ai && facts.length) {
        try {
          const said = await ai.answer(b, facts, question);
          if (said) return { answered: true, answer: said.answer, facts: facts.filter(f => said.ids.includes(f.id)).map(f => ({ fact: f.text, kind: f.kind, source: f.source, last_updated: f.updatedAt })) };
        } catch (error) { log(b.id, 'audit', `AI could not answer, used matching: ${error.message}`); }
      }
      // Each fact is matched with its kind in front, so "what are your prices" finds price lines.
      const found = publishedBusinessFacts({ publishedConfig: { status: 'published', publishedAt: p.publishedAt ?? stamp(),
        context: facts.map(f => ({ id: f.id, text: `${KINDS[f.kind]}: ${f.text}`, reviewedAt: f.updatedAt })) } }, question, 5);
      const answers = found.map(({ id }) => facts.find(f => f.id === id)).map(f => ({ fact: f.text, kind: f.kind, source: f.source, last_updated: f.updatedAt }));
      return answers.length ? { answered: true, facts: answers }
        : { answered: false, facts: [], next: b.policy.actions.callback_request.enabled ? 'Offer to send a callback_request.' : 'Say the business has not published that.' };
    } },
    check_availability: { description: 'Places left on a date (YYYY-MM-DD).', input: { date: 'string' }, run: ({ b, args }) => {
      const remaining = roomFor(b, args.date);
      return remaining === null ? { date: args.date, known: false, next: 'No daily limit is set. Send a booking_request and the business will answer.' }
        : { date: args.date, known: true, open: remaining > 0 && !b.policy.paused, remaining };
    } },
    send_request: { description: 'Send a quote, booking, callback, change or custom request. Get get_business first for the needed details.', keyed: true,
      input: { type: 'string', details: 'object' }, run: async ({ b, caller, args }) => {
        const type = clean(args.type, 40);
        const open = settled(b).filter(r => r.keyId === caller.keyId && !FINAL.has(r.state)).length;
        if (!caller.rehearsal && open >= 20) fail(429, 'rate_limited', 'Too many open requests');
        const request = { ...createRequest(b.policy, { businessId: b.id, type, details: args.details ?? {} }, clock()), keyId: caller.keyId, test: caller.rehearsal === true };
        if (type === 'booking_request' && roomFor(b, request.details.date) === 0) fail(409, 'full', 'That day is full');
        repo.put('requests', request.id, request);
        log(b.id, 'audit', `customer agent sent ${type}`);
        await route(b, request);
        return publicRequest(repo.get('requests', request.id));
      } },
    get_request: { description: 'Check the status and current offer of a request you sent.', keyed: true, input: { request_id: 'string' },
      run: ({ b, caller, args }) => publicRequest(mine(b, caller, args.request_id)) },
    respond: { description: 'Answer as the customer: confirm, accept_counter, customer_counter, provide_info or withdraw. Confirm only after the customer agrees.', keyed: true,
      input: { request_id: 'string', action: 'string', version: 'number', offer_id: 'string', message: 'string' }, run: async ({ b, caller, args }) => {
        if (!['confirm', 'accept_counter', 'customer_counter', 'provide_info', 'withdraw'].includes(args.action)) fail(403, 'not_allowed', 'A customer cannot do that');
        const next = move(b, mine(b, caller, args.request_id), { action: args.action, actor: 'customer', version: args.version, offerId: args.offer_id, message: args.message || undefined });
        log(b.id, 'audit', `customer ${args.action}`);
        background(deliver(b.id, 'webhook', notify(b, 'request.updated', next)));
        // With the missing detail in hand, the agent gets another look at a quote.
        if (args.action === 'provide_info' && b.lane === 'hosted') await route(b, next, false);
        return publicRequest(repo.get('requests', next.id));
      } },
  };
  // A key can only see the requests it sent.
  function mine(b, caller, id) {
    const request = repo.get('requests', clean(id, 80));
    if (!request || request.businessId !== b.id || request.keyId !== caller.keyId) fail(404, 'not_found', 'Request not found');
    return settle(b, request);
  }
  // What this business's server offers a customer's agent. Real booking appears only when the owner has set it up,
  // and then takes the place of the plain count of places left.
  const offered = b => (desk.services(b) ? { ...Object.fromEntries(Object.entries(TOOLS).filter(([name]) => name !== 'check_availability')), ...desk.TOOLS } : TOOLS);
  const builtIn = b => Object.entries(b ? offered(b) : TOOLS).map(([name, t]) => ({ name, description: t.description,
    inputSchema: { type: 'object', properties: Object.fromEntries(Object.entries(t.input).map(([k, type]) => [k, { type }])), ...(t.required ? { required: t.required } : {}) },
    annotations: { readOnlyHint: !t.writes && !['send_request', 'respond'].includes(name) } }));

  // ---- the business's connected apps ----
  const waysOf = async toolkit => {
    if (!/^[a-z0-9_-]{1,60}$/.test(String(toolkit ?? ''))) fail(400, 'invalid', 'Pick a tool');
    if (!tools?.ways) fail(503, 'unavailable', 'Tools cannot be connected here');
    try { return await tools.ways(toolkit); } catch { fail(502, 'unavailable', 'That tool\'s ways to connect could not be loaded. Try again.'); }
  };
  // Every call has one of three settings: allow, ask (the owner approves each use) or block.
  // Nothing is allowed or asked until the owner says so, by name. Calls an app adds later start as blocked.
  const MODES = ['allow', 'ask', 'block'];
  const allowedIn = (b, toolkit) => (b.apps?.connected.includes(toolkit) ? b.apps.allowed[toolkit] ?? [] : []);
  const askedIn = (b, toolkit) => (b.apps?.connected.includes(toolkit) ? b.apps.ask?.[toolkit] ?? [] : []);
  const modeOf = (b, toolkit, slug) => (allowedIn(b, toolkit).includes(slug) ? 'allow' : askedIn(b, toolkit).includes(slug) ? 'ask' : 'block');
  // The gatekeeper. Every agent call to an app is decided here and nowhere else; anything unclear is refused.
  function decide(b, caller, slug) {
    if (!caller?.apps) return { mode: 'block', why: 'not_allowed' };
    const toolkit = b.apps?.connected.find(k => modeOf(b, k, slug) !== 'block');
    if (!toolkit) return { mode: 'block', why: 'not_allowed' };
    if (b.policy.paused) return { mode: 'block', why: 'paused', toolkit };
    return { mode: modeOf(b, toolkit, slug), toolkit };
  }
  const CHECK = { name: 'check_approval', description: 'See whether the business owner approved a call that was waiting for approval, and get its result once it has run.',
    inputSchema: { type: 'object', properties: { approval_id: { type: 'string' } }, required: ['approval_id'] }, annotations: { readOnlyHint: true } };
  async function appTools(b) {
    if (!tools || !b.apps) return [];
    const offered = (k, slug) => modeOf(b, k, slug) !== 'block';
    const lists = await Promise.all(b.apps.connected.filter(k => allowedIn(b, k).length || askedIn(b, k).length).map(async toolkit => {
      try { return (await tools.catalog(toolkit)).filter(t => offered(toolkit, t.slug)).map(t => ({ ...t, mode: modeOf(b, toolkit, t.slug) })); }
      catch (error) { log(b.id, 'failed_call', `${toolkit}: ${error.message}`); return []; }
    }));
    const list = lists.flat().map(t => ({ name: t.slug,
      description: t.mode === 'ask' ? `${t.description} The business owner approves each use of this call: it returns an approval_id first; check it with check_approval.` : t.description,
      inputSchema: { ...t.input, type: 'object' }, annotations: { title: t.name, readOnlyHint: t.kind === 'read', destructiveHint: t.kind === 'delete' } }));
    return list.length && b.apps.connected.some(k => askedIn(b, k).length) ? [...list, CHECK] : list;
  }
  // Only keys the owner made for the business's own agents reach its apps. A customer's agent never does, key or not.
  const toolList = async (business, caller) => {
    const b = business && repo.get('businesses', business.id);
    if (!caller?.apps) return builtIn(b);
    // The business's own agents get exactly what the owner allowed, with nothing preset beside it.
    return b && !b.policy.paused ? appTools(b) : [];
  };
  const appCalls = new Map();
  const APPROVAL_TTL = 60 * 60 * 1000;
  async function runApp(b, toolkit, slug, args) {
    if (!tools) fail(503, 'unavailable', 'Connected apps are not available right now');
    let out;
    try { out = await tools.run({ userId: b.apps.userId, toolkit, slug, args }); }
    catch (error) { fail(502, 'app_failed', error.message); }
    if (!out.ok) fail(502, 'app_failed', out.error);
    const text = JSON.stringify(out.data ?? null);
    return text.length > 200_000 ? { truncated: true, text: text.slice(0, 200_000) } : { data: out.data ?? null };
  }
  // A waiting call that nobody answered in time is refused, never run late.
  const freshApproval = a => (a.state === 'waiting' && clock() > a.expiresAt ? { ...a, state: 'expired' } : a);
  const approvalsFor = id => repo.all('approvals').map(([, a]) => freshApproval(a)).filter(a => a.business === id).sort((x, y) => y.createdAt - x.createdAt);
  async function callApp(business, caller, slug, args) {
    // Read fresh: a permission taken away a moment ago must already count.
    const b = repo.get('businesses', business.id);
    const { mode, toolkit, why } = decide(b, caller, slug);
    if (why === 'paused') fail(403, 'paused', 'This business has paused its server');
    if (mode === 'block') fail(403, 'not_allowed', 'The business has not allowed that tool');
    if (JSON.stringify(args).length > 50_000) fail(400, 'invalid', 'Too much input');
    const recent = (appCalls.get(caller.keyId) ?? []).filter(at => clock() - at < 60_000);
    if (recent.length >= 30) fail(429, 'rate_limited', 'Too many calls. Wait a minute.');
    appCalls.set(caller.keyId, [...recent, clock()]);
    if (mode === 'allow') return { result: await runApp(b, toolkit, slug, args), kind: 'agent_call' };
    // Ask: keep the exact call. The owner approves this call, and this call is what runs; the agent cannot change it afterwards.
    if (approvalsFor(b.id).filter(a => a.state === 'waiting' && a.keyId === caller.keyId).length >= 20) fail(429, 'rate_limited', 'Too many calls are already waiting for the owner');
    const approval = { id: uid('apr'), business: b.id, keyId: caller.keyId, toolkit, slug, args, state: 'waiting', createdAt: clock(), expiresAt: clock() + APPROVAL_TTL };
    repo.put('approvals', approval.id, approval);
    return { kind: 'held', result: { status: 'waiting_for_owner', approval_id: approval.id,
      message: 'The business owner must approve this call before it runs. Tell your user it is waiting, and check it later with check_approval. It is refused if not approved within an hour.' } };
  }
  function checkApproval(b, caller, id) {
    const found = repo.get('approvals', clean(id, 80));
    // A key only ever sees its own waiting calls.
    if (!found || found.business !== b.id || found.keyId !== caller.keyId) fail(404, 'not_found', 'No such approval');
    const a = freshApproval(found);
    const said = { waiting: 'Still waiting for the owner.', denied: 'The owner said no. Do not try this call again without asking your user.', expired: 'Nobody approved it in time, so it did not run.', done: 'Approved and run.', failed: 'Approved, but the app refused it.' }[a.state];
    return { approval_id: a.id, status: a.state, message: said, ...(a.state === 'done' ? { result: a.result } : {}), ...(a.state === 'failed' ? { error: a.error } : {}) };
  }

  async function callTool(b, caller, name, args = {}) {
    try {
      if (caller.apps) {
        if (name === CHECK.name) return { ok: true, result: checkApproval(b, caller, args?.approval_id) };
        if (!/^[A-Za-z0-9_-]{1,120}$/.test(name ?? '')) fail(404, 'not_found', 'Unknown tool');
        const { result, kind } = await callApp(b, caller, name, args && typeof args === 'object' && !Array.isArray(args) ? args : {});
        log(b.id, kind, name);
        return { ok: true, result };
      }
      // Read fresh, so a rule changed a moment ago already counts. Someone can always look at or cancel what they booked.
      b = repo.get('businesses', b.id) ?? b;
      const set = { ...offered(b), get_booking: desk.TOOLS.get_booking, cancel_booking: desk.TOOLS.cancel_booking };
      const tool = Object.hasOwn(set, name) ? set[name] : fail(404, 'not_found', 'Unknown tool');
      if (Object.hasOwn(desk.TOOLS, name)) {
        if (b.policy.paused && !['get_booking', 'cancel_booking'].includes(name)) fail(403, 'paused', 'This business has paused its server');
        if (caller.rehearsal && tool.writes) fail(403, 'not_allowed', 'A practice run cannot touch the real calendar');
      }
      if (tool.keyed && !caller.keyId) fail(401, 'unauthorized', 'This needs an agent key');
      const p = visible(b, Boolean(caller.keyId));
      const result = await tool.run({ b, p, caller, args: args && typeof args === 'object' ? args : {} });
      log(b.id, caller.rehearsal ? 'audit' : 'agent_call', caller.rehearsal ? `you tried ${name}` : name);
      return { ok: true, result };
    } catch (error) {
      if (!error.code) throw error;
      log(b.id, BLOCKED.has(error.code) ? 'blocked' : 'failed_call', `${name}: ${error.message}`, { code: error.code });
      return { ok: false, result: { error: error.code, message: error.message } };
    }
  }

  return {
    toolList, callTool, detail, writeFeed,
    // Deletes, moves money or reaches other people: such a call is never suggested as freely allowed.
    risky: riskyCall,
    // About who can get in or how the account is run: never put in a suggestion.
    admin: adminCall,
    idle: async () => { while (pending.size) await Promise.allSettled([...pending]); },
    bySlug: slug => repo.all('businesses').map(([, b]) => b).find(b => b.slug === slug),
    async keyFor(business, secret) {
      const hash = await sha256(secret);
      const found = repo.all('keys').find(([, k]) => k.hash === hash && k.business === business.id && !k.revoked && !k.job); // keys from the short-lived staff jobs no longer work
      return found ? { keyId: found[0], apps: found[1].apps === true } : null;
    },
    // ---- the business's own website, read so Rose knows the business ----
    site(who, id) {
      const b = owned(who, id), s = b.site;
      return { reading: reading.has(id), site: s ? structuredClone(s) : null };
    },
    // What agents may say, for the owner to check: what they approved before, then anything new that was found.
    review(who, id, notes = []) {
      const b = owned(who, id), key = r => `${r.label}:${r.text.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()}`, before = b.reviewed;
      const rows = (before?.rows ?? []).map(r => ({ ...r })), seen = new Set([...rows.map(key), ...(before?.left ?? [])]);
      for (const r of [...notes.map(n => ({ label: labelOf(n.kind), text: clean(n.text.replaceAll('\n', ' '), 480), source: 'Rose' })), ...siteRows(b.site)])
        if (r.text && !seen.has(key(r))) { seen.add(key(r)); rows.push({ ...r, ...(before ? { isNew: true } : {}) }); }
      return { rows, host: b.site?.readAt ? b.site.host : '', error: b.site?.error ?? '', approvedAt: before?.at ?? null };
    },
    // Before the first approval the list is tidied: sorted into sections, one short line each, repeats merged, and
    // nothing about how agents connect. With AI when there is one; the result is kept until the lines change.
    async tidyReview(who, id, notes = []) {
      const out = this.review(who, id, notes);
      if (out.approvedAt || !out.rows.length) return out;
      const text = JSON.stringify(out.rows.map(r => [r.label, r.text, r.source]));
      let h = 2166136261; for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619) >>> 0;
      const key = `${h.toString(36)}.${text.length}`, b = owned(who, id);
      if (b.tidied?.key === key) return { ...out, rows: b.tidied.rows };
      let rows = tidyPlain(out.rows);
      if (ai?.tidy) { try { rows = await ai.tidy(b, rows, Object.keys(LABELS)); } catch (error) { log(id, 'audit', `AI could not tidy the info, used plain tidying: ${error.message}`); } }
      save({ ...owned(who, id), tidied: { key, rows } });
      return { ...out, rows };
    },
    // The owner approved this list. It becomes exactly what agents are told, and goes live.
    approve(who, id, input, notes = []) {
      const offered = this.review(who, id, notes).rows, b = owned(who, id), key = r => `${r.label}:${r.text.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()}`;
      const rows = (Array.isArray(input) ? input : []).filter(r => Object.hasOwn(LABELS, r?.label) && typeof r.text === 'string').map(r => ({ label: r.label, text: clean(r.text.replace(/\s+/g, ' ').replaceAll('|', '/'), 480), source: clean(String(r.source || 'owner').replaceAll('|', '/'), 100) })).filter(r => r.text).slice(0, 200);
      if (!rows.some(r => r.label !== 'Never promise')) fail(400, 'invalid', 'Keep at least one thing agents may say');
      const kept = new Set(rows.map(key)), of = label => rows.filter(r => r.label === label).map(r => r.text).join('. ');
      const lines = {};
      for (const r of rows) (lines[LABELS[r.label]] ??= []).push(`${['About', 'Hours', 'Address', 'Phone', 'Email', 'Service area', 'How to book', 'Privacy'].includes(r.label) ? `${r.label}: ` : ''}${r.text} | ${r.source}`);
      const over = Object.entries(lines).find(([, l]) => l.length > 60);
      if (over) fail(400, 'invalid', 'That is more than 60 lines of one kind. Remove a few');
      // What the owner took out or reworded is not offered again.
      const left = [...new Set([...(b.reviewed?.left ?? []), ...offered.map(key).filter(k => !kept.has(k))])].slice(-400);
      const saved = save({ ...b, profile: normalizeProfile({ ...b.profile, description: of('About'), location: of('Address'), serviceArea: of('Service area') }), reviewed: { rows, left, at: clock() },
        knowledge: normalizeKnowledge(Object.fromEntries(Object.entries(lines).map(([k, l]) => [k, l.join('\n')])), b.knowledge, clock()), revision: b.revision + 1 });
      log(id, 'audit', 'information approved');
      return this.publish(who, id, { baseRevision: saved.revision });
    },
    toolDirectory: async () => (tools?.directory ? tools.directory() : []),
    async disconnectApp(who, id, toolkit) {
      const b = owned(who, id);
      if (!b.apps?.connected.includes(toolkit)) fail(404, 'not_found', 'That tool is not connected');
      if (!tools?.disconnect) fail(503, 'unavailable', 'Tools cannot be disconnected here');
      try { await tools.disconnect({ userId: b.apps.userId, toolkit }); } catch (error) { fail(502, 'unavailable', `It could not be disconnected: ${error.message}`); }
      log(id, 'audit', `${toolkit} disconnected`);
    },
    // A big logo is made small once, by the owner's page, and only the small one is kept.
    saveLogo(who, id, logo) {
      const b = owned(who, id);
      if (!b.site?.logo || typeof logo !== 'string' || logo.length > 90_000 || !/^data:image\/png;base64,iVBORw0KGgo[A-Za-z0-9+/]+=*$/.test(logo)) fail(400, 'invalid', 'That is not a small PNG picture');
      save({ ...b, site: { ...b.site, logo } });
    },
    // Reads again when the address changed, monthly, or an hour after a failure. `now` is the owner asking for it.
    readWebsite(who, id, address, { now = false } = {}) {
      const b = owned(who, id), url = siteUrl(address), s = b.site;
      if (reading.has(id)) return reading.get(id);
      if (!url || !ai?.readSite || !io.readPage) return null;
      const age = s ? clock() - (s.triedAt ?? 0) : Infinity;
      if (now ? age < 60_000 : s?.url === url && (s.error ? age < 60 * 60_000 : s.v === 3 && age < 30 * DAY)) return null;
      const work = (async () => {
        let next;
        try {
          const found = await readSite(url, io.readPage);
          let logo = '';
          for (const link of io.readImage ? found.logos : []) { logo = await io.readImage(link).catch(() => ''); if (logo) break; }
          // A logo that cannot be fetched this time does not take away the one from before.
          logo ||= (s?.host === found.host && s.logo) || '';
          next = { ...await ai.readSite(b, found), v: 3, logo, url, host: found.host, pages: found.pages.length, readAt: clock(), triedAt: clock(), error: '' };
        } catch (error) {
          // What was read before from the same address is still worth having.
          next = { ...(s?.url === url ? s : { url, host: new URL(url).hostname.replace(/^www\./, '') }), triedAt: clock(), error: clean(error.message, 200) };
        }
        const latest = repo.get('businesses', id);
        if (latest) save({ ...latest, site: next });
        log(id, 'audit', next.error ? `website not read: ${next.error}` : `website read: ${next.host}`);
      })().finally(() => reading.delete(id));
      reading.set(id, work);
      background(work);
      return work;
    },
    // ---- booking, for the owner ----
    calendars: async (who, id) => desk.calendars(owned(who, id)),
    saveBooking(who, id, input) {
      const b = owned(who, id), booking = normalizeBooking(input);
      if (booking.on && !b.apps?.connected.includes('googlecalendar')) fail(409, 'conflict', 'Connect Google Calendar first');
      save({ ...b, booking });
      log(id, 'audit', booking.on ? 'booking rules saved, on' : 'booking rules saved, off');
      return booking;
    },
    booking(who, id) { return { rules: owned(who, id).booking ?? null, bookings: desk.list(id).slice(0, 50) }; },
    answerBooking: async (who, id, { booking, approve }) => desk.answer(owned(who, id), booking, approve === true),
    cancelBooking: async (who, id, { booking }) => desk.cancel(owned(who, id), booking),
    logBlocked: (businessId, text, code) => log(businessId, 'blocked', text, { code }),

    // ---- each MCP server's own tool sign-ins ----
    // Every MCP server signs in to its tools as its own Composio user, so one server's connections are never another's.
    // Only an account's first server can still be on the account's sign-ins from before; it stays so until the owner moves it.
    appsOf(who, id) { const b = owned(who, id); return { own: b.apps?.own === true, userId: b.apps?.userId ?? '', connected: b.apps?.connected ?? [] }; },
    ownApps(who, id) {
      const b = owned(who, id);
      if (b.apps?.own) return [];
      const old = b.apps?.userId ?? '', lost = old ? b.apps?.connected ?? [] : [];
      // Bookings already made stay in the old calendar, so cancelling them keeps using the old sign-in.
      if (old) for (const [key, x] of repo.all('bookings')) if (x.business === id && !x.calUser) repo.put('bookings', key, { ...x, calUser: old });
      save({ ...b, apps: { own: true, userId: `wg2-${id}`, connected: [], allowed: {}, ask: {} }, ...(b.booking?.on && lost.includes('googlecalendar') ? { booking: { ...b.booking, on: false } } : {}) });
      if (lost.length) log(id, 'audit', `connects its own tools now; stopped using ${lost.join(', ')} from the account`);
      return lost;
    },
    async ownConnections(who, id) {
      const b = owned(who, id);
      if (!b.apps?.own || !tools?.connections) return null;
      try { return await tools.connections(b.apps.userId); } catch { return null; }
    },
    toolWays: async toolkit => waysOf(toolkit),
    // What the owner types goes to Composio once, from here. It is never saved, logged or sent back.
    async connectApp(who, id, { toolkit, mode, values }) {
      const b = owned(who, id);
      if (!b.apps?.own) fail(409, 'conflict', 'Connect this MCP server\'s tools separately first');
      if (!tools?.connect) fail(503, 'unavailable', 'Tools cannot be connected here');
      const way = (await waysOf(toolkit)).find(w => w.mode === mode) ?? fail(400, 'invalid', 'That is not a way to connect this tool');
      const given = values && typeof values === 'object' ? values : {}, sent = {};
      for (const f of way.fields) {
        const v = (!f.hidden && typeof given[f.name] === 'string' ? given[f.name].trim() : '') || (f.required ? f.value ?? '' : '');
        if (v.length > 4000) fail(400, 'invalid', `${f.label} is too long`);
        if (!v && f.required) fail(400, 'invalid', `Fill in ${f.label}`);
        if (v) sent[f.name] = v;
      }
      try { return await tools.connect({ userId: b.apps.userId, toolkit, mode, values: sent }); }
      catch { fail(502, 'unavailable', way.oauth ? 'The sign-in could not be started. Try again.' : 'It did not connect. Check what you typed and try again.'); }
    },
    // Which apps this account has connected, as the Rose server reports them. An app that is gone loses its permissions.
    setApps(who, id, { userId, connected }) {
      const b = owned(who, id);
      const same = b.apps?.userId === userId;
      const keep = list => Object.fromEntries(Object.entries(same ? list ?? {} : {}).filter(([toolkit]) => connected.includes(toolkit)));
      const next = { ...(b.apps?.own ? { own: true } : {}), userId, connected, allowed: keep(b.apps?.allowed), ...(b.apps?.ask || !same ? { ask: keep(b.apps?.ask) } : {}) };
      if (JSON.stringify(next) !== JSON.stringify(b.apps)) save({ ...b, apps: next });
    },
    async apps(who, id) {
      const b = owned(who, id);
      return Promise.all((b.apps?.connected ?? []).map(async toolkit => {
        try { return { toolkit, tools: tools ? (await tools.catalog(toolkit)).map(({ input, ...t }) => ({ ...t, description: t.description.slice(0, 200), allowed: allowedIn(b, toolkit).includes(t.slug), mode: modeOf(b, toolkit, t.slug) })) : null }; }
        catch (error) { return { toolkit, tools: null, error: error.message }; }
      }));
    },
    setPaused(who, id, paused) {
      const b = owned(who, id);
      save({ ...b, policy: { ...b.policy, paused } });
      log(id, 'audit', paused ? 'server paused' : 'server resumed');
    },
    // The old two-way switch: allowed, or blocked.
    allowTools(who, id, { toolkit, slugs, allowed }) {
      if (typeof allowed !== 'boolean') fail(400, 'invalid', 'Pick at least one tool call');
      return this.setModes(who, id, { toolkit, slugs, mode: allowed ? 'allow' : 'block' });
    },
    async setModes(who, id, { toolkit, slugs, mode }) {
      owned(who, id);
      if (!Array.isArray(slugs) || !slugs.length || slugs.length > 2500 || !MODES.includes(mode)) fail(400, 'invalid', 'Pick at least one tool call');
      // Blocking must work even when the app service is down.
      const real = mode !== 'block' ? new Set((await (tools ?? fail(503, 'unavailable', 'Connected apps are not available right now')).catalog(toolkit)).map(t => t.slug)) : null;
      const b = owned(who, id);
      if (!b.apps?.connected.includes(toolkit)) fail(404, 'not_found', 'That app is not connected');
      if (real && !slugs.every(s => real.has(s))) fail(400, 'invalid', 'That app has no such tool call');
      const allow = new Set(allowedIn(b, toolkit)), ask = new Set(askedIn(b, toolkit));
      for (const slug of slugs) {
        allow.delete(slug); ask.delete(slug);
        if (mode === 'allow') allow.add(slug); else if (mode === 'ask') ask.add(slug);
      }
      save({ ...b, apps: { ...b.apps, allowed: { ...b.apps.allowed, [toolkit]: [...allow] }, ask: { ...(b.apps.ask ?? {}), [toolkit]: [...ask] } } });
      log(id, 'audit', `${{ allow: 'allowed', ask: 'set to ask first', block: 'blocked' }[mode]} ${slugs.length === 1 ? slugs[0] : `${slugs.length} ${toolkit} calls`}`);
    },
    // Many calls of one app at once, each with its own setting: the owner's "Apply all". All or nothing.
    async applyModes(who, id, { toolkit, modes }) {
      owned(who, id);
      const entries = modes && typeof modes === 'object' && !Array.isArray(modes) ? Object.entries(modes) : [];
      if (!entries.length || entries.length > 2500 || !entries.every(([, m]) => MODES.includes(m))) fail(400, 'invalid', 'Nothing to apply');
      const real = new Set((await (tools ?? fail(503, 'unavailable', 'Connected apps are not available right now')).catalog(toolkit)).map(t => t.slug));
      const b = owned(who, id);
      if (!b.apps?.connected.includes(toolkit)) fail(404, 'not_found', 'That app is not connected');
      if (!entries.every(([slug]) => real.has(slug))) fail(400, 'invalid', 'That app has no such tool call');
      const allow = new Set(allowedIn(b, toolkit)), ask = new Set(askedIn(b, toolkit));
      for (const [slug, mode] of entries) {
        allow.delete(slug); ask.delete(slug);
        if (mode === 'allow') allow.add(slug); else if (mode === 'ask') ask.add(slug);
      }
      save({ ...b, apps: { ...b.apps, allowed: { ...b.apps.allowed, [toolkit]: [...allow] }, ask: { ...(b.apps.ask ?? {}), [toolkit]: [...ask] } } });
      const count = m => entries.filter(([, x]) => x === m).length;
      log(id, 'audit', `${toolkit}: applied ${count('allow')} allowed, ${count('ask')} ask first, ${count('block')} blocked`);
    },
    // What is waiting for the owner, newest first, with recent answers below.
    approvals(who, id) {
      owned(who, id);
      return approvalsFor(id).slice(0, 50).map(({ result, ...a }) => a);
    },
    async answerApproval(who, id, { approvalId, approve }) {
      const b = owned(who, id);
      const found = repo.get('approvals', clean(approvalId, 80));
      if (!found || found.business !== b.id) fail(404, 'not_found', 'No such approval');
      const a = freshApproval(found);
      if (a.state !== 'waiting') fail(409, 'conflict', a.state === 'expired' ? 'That call waited too long and was refused' : 'That call was already answered');
      if (approve !== true) {
        repo.put('approvals', a.id, { ...a, state: 'denied', answeredAt: clock() });
        log(id, 'blocked', `${a.slug}: the owner said no`, { code: 'denied' });
        return { state: 'denied' };
      }
      // The rules may have changed since the call was made. It still has to pass the gatekeeper now.
      const now = decide(b, { apps: true }, a.slug);
      const key = repo.get('keys', a.keyId);
      if (!key || key.revoked) fail(409, 'conflict', 'That agent was removed, so the call cannot run');
      if (now.why === 'paused') fail(409, 'conflict', 'The server is paused. Resume it first');
      if (now.mode === 'block' || now.toolkit !== a.toolkit) fail(409, 'conflict', 'That call is blocked now. Set it to ask or allow first');
      repo.put('approvals', a.id, { ...a, state: 'running', answeredAt: clock() });
      try {
        const result = await runApp(b, a.toolkit, a.slug, a.args);
        repo.put('approvals', a.id, { ...a, state: 'done', answeredAt: clock(), result });
        log(id, 'agent_call', `${a.slug}: approved by the owner`);
        return { state: 'done' };
      } catch (error) {
        if (!error.code) throw error;
        repo.put('approvals', a.id, { ...a, state: 'failed', answeredAt: clock(), error: error.message });
        log(id, 'failed_call', `${a.slug}: ${error.message}`, { code: error.code });
        return { state: 'failed', error: error.message };
      }
    },

    // The owner's conversation with Rose about one MCP server. Each server has its own, kept here and deleted with it.
    chat(who, id) { owned(who, id); return repo.get('chats', id) ?? { turns: [], gathered: null, suggested: null, listed: null }; },
    addToChat(who, id, turns, { gathered, suggested, listed }) {
      owned(who, id);
      const kept = repo.get('chats', id)?.turns ?? [];
      // Only the newest reply keeps its buttons.
      repo.put('chats', id, { turns: [...kept.map(({ role, text, at }) => ({ role, text, at })), ...turns.map(t => ({ ...t, at: clock() }))].slice(-80), gathered: gathered ?? null, suggested: suggested ?? null, listed: listed ?? null });
    },
    // The owner pressed a button: its offer is used up, and saved booking rules are no longer waiting in the chat.
    settleChat(who, id, { booking = false } = {}) {
      owned(who, id);
      const c = repo.get('chats', id);
      if (c) repo.put('chats', id, { turns: c.turns.map(({ role, text, at }) => ({ role, text, at })), gathered: booking ? null : c.gathered, suggested: booking ? null : c.suggested, listed: booking ? null : c.listed ?? null });
    },
    clearChat(who, id) { owned(who, id); repo.del('chats', id); },
    // Deleting an MCP server: the owner types its name to confirm. Its keys stop working at once and its listing goes.
    // Bookings stay on file so other servers on the same calendar still see those times as taken; the events stay in the calendar.
    async deleteBusiness(who, id, { confirm, wasFirst = false } = {}) {
      staff(who);
      const b = owned(who, id);
      if (String(confirm ?? '').trim() !== b.profile.name) fail(400, 'invalid', 'Type the MCP server\'s name exactly to delete it');
      // Its own tool sign-ins go with it. The account's shared ones are never touched.
      if (b.apps?.own && tools?.connections) {
        let live;
        try { live = await tools.connections(b.apps.userId); } catch { fail(502, 'unavailable', 'Its tools could not be checked, so nothing was deleted. Try again.'); }
        for (const toolkit of new Set(live.map(c => c.toolkit))) {
          try { await tools.disconnect({ userId: b.apps.userId, toolkit }); } catch { fail(502, 'unavailable', `${toolkit} could not be disconnected, so nothing was deleted. Try again.`); }
        }
      }
      for (const coll of ['keys', 'requests', 'approvals', 'log']) for (const [key, doc] of repo.all(coll)) if (doc.business === id || doc.businessId === id) repo.del(coll, key);
      repo.del('businesses', id);
      repo.del('chats', id);
      repo.put('deleted', id, { agency: b.agency, name: b.profile.name, slug: b.slug, wasFirst: Boolean(wasFirst), at: clock() });
      reading.delete(id);
      writeFeed();
      const kept = repo.all('bookings').filter(([, x]) => x.business === id && x.state === 'confirmed' && x.end > clock()).length;
      return { deleted: true, bookingsKept: kept };
    },
    deletedFor: who => repo.all('deleted').map(([, d]) => d).filter(d => d.agency === who.agency),
    listBusinesses: who => businessesFor(who).map(summary).map(({ billing, used, ...rest }) => (who.role === 'client' ? rest : { ...rest, billing, used })),
    createBusiness(who, input) {
      staff(who);
      const profile = normalizeProfile(input);
      const base = profile.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'business';
      const business = save({ id: uid('biz'), agency: who.agency, slug: `${base}-${token('s').slice(2, 8)}`, profile, knowledge: [],
        client: { name: clean(input.clientName, 100), email: clean(input.clientEmail, 200) }, policy: normalizePolicy(), revision: 1, published: null,
        domain: { token: token('rose-verify'), verified: null }, lane: 'hosted', connections: {}, calendarToken: token('cal'),
        billing: { included: 50, overage: 0, wholesale: 0, clientPrice: 0 } });
      log(business.id, 'audit', 'business added');
      return detail(who, business.id);
    },
    saveProfile(who, id, { baseRevision, profile }) {
      const b = owned(who, id);
      if (baseRevision !== b.revision) fail(409, 'stale_version', 'This business changed somewhere else. Reload before saving.');
      const next = normalizeProfile(profile);
      // A new website has to be proved again.
      if (next.website !== b.profile.website) b.domain.verified = null;
      save({ ...b, profile: next, revision: b.revision + 1 });
      writeFeed();
      log(id, 'audit', 'details saved');
      return detail(who, id);
    },
    saveKnowledge(who, id, { baseRevision, knowledge }) {
      const b = owned(who, id);
      if (baseRevision !== b.revision) fail(409, 'stale_version', 'This business changed somewhere else. Reload before saving.');
      save({ ...b, knowledge: normalizeKnowledge(knowledge, b.knowledge, clock()), revision: b.revision + 1 });
      log(id, 'audit', 'knowledge saved');
      return detail(who, id);
    },
    // Rules take effect at once, so turning something off or pausing does not wait for publish.
    savePolicy(who, id, input) {
      const b = owned(who, id);
      // Saving the other rules keeps the owner's own routes unless new ones are given.
      save({ ...b, policy: normalizePolicy({ custom: b.policy.custom ?? [], ...input }) });
      writeFeed();
      log(id, 'audit', input.paused ? 'rules saved, paused' : 'rules saved');
      return detail(who, id);
    },
    publish(who, id, { baseRevision, publish }) {
      const b = owned(who, id);
      if (baseRevision !== b.revision) fail(409, 'stale_version', 'This business changed somewhere else. Reload before publishing.');
      if (publish !== false && b.profile.website) {
        const host = url => new URL(url).hostname.replace(/^www\./, '');
        const taken = repo.all('businesses').some(([, o]) => o.agency !== b.agency && o.domain.verified && host(o.domain.verified) === host(b.profile.website));
        if (taken) fail(409, 'claimed', 'Another account has proved it owns that website');
      }
      save({ ...b, published: publish === false ? null : { ...b.profile, knowledge: b.knowledge, revision: b.revision, publishedAt: stamp() } });
      writeFeed();
      log(id, 'audit', publish === false ? 'taken down' : 'published');
      return detail(who, id);
    },
    async verifyDomain(who, id) {
      const b = owned(who, id);
      if (!b.profile.website) fail(400, 'invalid', 'Add the website first');
      const text = await io.readText(`${new URL(b.profile.website).origin}/.well-known/rose-workground.txt`);
      const current = owned(who, id);
      if (current.profile.website !== b.profile.website || text.trim() !== current.domain.token) fail(409, 'not_verified', 'The file was not found with that exact text');
      current.domain.verified = origin(current.profile.website);
      save(current);
      writeFeed();
      log(id, 'audit', 'domain verified');
      return detail(who, id);
    },
    saveConnections(who, id, input) {
      staff(who);
      const b = owned(who, id);
      const connection = (name, url, kind) => {
        const value = clean(url, 500);
        if (!value) return undefined;
        io.checkUrl(value);
        const old = b.connections[name];
        return old?.url === value ? { ...old, kind } : { url: value, kind, secret: token('whsec'), lastError: null, lastSuccessAt: null };
      };
      const lane = ['hosted', 'workflow', 'own'].includes(input.lane) ? input.lane : 'hosted';
      const connections = { webhook: connection('webhook', input.webhookUrl, input.webhookKind === 'slack' ? 'slack' : 'generic'),
        workflow: connection('workflow', input.workflowUrl, 'generic'), own: connection('own', input.ownUrl, 'mcp') };
      if (lane !== 'hosted' && !connections[lane]) fail(400, 'invalid', 'Add the address for that option');
      save({ ...b, lane, connections: JSON.parse(JSON.stringify(connections)) });
      writeFeed();
      log(id, 'audit', `connections saved, ${lane}`);
      return detail(who, id);
    },
    async ping(who, id, { name }) {
      staff(who);
      const b = owned(who, id);
      if (!['webhook', 'workflow'].includes(name) || !b.connections[name]) fail(400, 'invalid', 'Save that connection first');
      await deliver(id, name, notify(b, 'connection.test'));
      return detail(who, id);
    },
    // Lane 3: the business's own MCP server has to answer before it is listed.
    async checkOwn(who, id) {
      staff(who);
      const b = owned(who, id);
      const url = b.connections.own?.url || fail(400, 'invalid', 'Save your server address first');
      const rpc = async (method, params, session) => {
        const reply = await io.send(url, { headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...(session ? { 'mcp-session-id': session } : {}) },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
        if (reply.status !== 200) fail(409, 'check_failed', `Your server answered ${reply.status} to ${method}`);
        const data = reply.body.trim().startsWith('{') ? reply.body : /^data: (.*)$/m.exec(reply.body)?.[1];
        let parsed; try { parsed = JSON.parse(data); } catch { fail(409, 'check_failed', 'Your server did not answer in MCP form'); }
        return { result: parsed.result, session: reply.headers?.['mcp-session-id'] };
      };
      const hello = await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'rose-workground', version: '2' } });
      const list = await rpc('tools/list', {}, hello.session);
      const names = list.result?.tools?.map(t => clean(t.name, 80)).slice(0, 50);
      if (!names?.length) fail(409, 'check_failed', 'Your server lists no tools');
      const current = owned(who, id);
      if (current.connections.own?.url !== url) fail(409, 'stale_version', 'The address changed. Check again');
      Object.assign(current.connections.own, { checkedAt: stamp(), tools: names, lastError: null });
      save(current);
      writeFeed();
      return detail(who, id);
    },
    async createKey(who, id, { name, apps = false }) {
      owned(who, id);
      staff(who);
      const secret = token('wgk');
      const hash = await sha256(secret);
      const keyId = uid('key');
      repo.put('keys', keyId, { id: keyId, business: id, name: clean(name, 60) || 'Test agent', apps: apps === true, hash, createdAt: clock(), revoked: false });
      log(id, 'audit', 'agent key created');
      return { key: secret, business: detail(who, id) };
    },
    revokeKey(who, id, { keyId }) {
      staff(who);
      owned(who, id);
      const key = repo.get('keys', keyId);
      if (key?.business !== id) fail(404, 'not_found', 'Key not found');
      repo.put('keys', keyId, { ...key, revoked: true });
      log(id, 'audit', 'agent key revoked');
      return detail(who, id);
    },
    // Copy facts and rules to another client. Identity, keys and connections stay their own.
    clone(who, id, { targetId }) {
      staff(who);
      const from = owned(who, id);
      const to = owned(who, targetId);
      if (from.id === to.id) fail(400, 'invalid', 'Pick a different business');
      save({ ...to, knowledge: from.knowledge.map(f => ({ ...f, id: uid('fact') })), revision: to.revision + 1,
        policy: { ...structuredClone(from.policy), paused: true, escalation: to.policy.escalation } });
      writeFeed();
      log(to.id, 'audit', `setup copied from ${from.profile.name}; paused until you check the facts`);
      return detail(who, targetId);
    },
    saveBilling(who, id, input) {
      staff(who);
      const b = owned(who, id);
      const money = value => (Number.isFinite(Number(value)) && Number(value) >= 0 && Number(value) <= 1e6 ? Number(value) : fail(400, 'invalid', 'Use positive numbers'));
      save({ ...b, billing: { included: money(input.included), overage: money(input.overage), wholesale: money(input.wholesale), clientPrice: money(input.clientPrice) } });
      return detail(who, id);
    },
    runTests(who, id) { return runTemplateTests(owned(who, id), clock()); },
    // The owner tries the same tools a customer's agent gets. Requests made this way are marked as tests.
    rehearse(who, id, { tool, args }) {
      return callTool(owned(who, id), { keyId: `rehearsal_${who.agency}`, rehearsal: true }, tool, args);
    },
    listRequests(who) {
      return businessesFor(who).flatMap(b => settled(b).map(r => ({ ...r, businessName: b.profile.name })))
        .sort((a, b) => b.createdAt - a.createdAt);
    },
    act(who, id, { action, version, offerId, terms, message, asCustomer }) {
      const found = repo.get('requests', id);
      const b = found && businessesFor(who).find(x => x.id === found.businessId);
      if (!b) fail(404, 'not_found', 'Request not found');
      if (asCustomer && !found.test) fail(403, 'not_allowed', 'Only a test request can be answered as the customer');
      const next = move(b, settle(b, found), { action, actor: asCustomer ? 'customer' : 'business', version, offerId, terms, message });
      log(b.id, 'audit', `${asCustomer ? 'customer' : who.role} ${action}`);
      background(deliver(b.id, 'webhook', notify(b, 'request.updated', next)));
      return next;
    },
    calendar(secret) {
      const b = repo.all('businesses').map(([, x]) => x).find(x => x.calendarToken === secret);
      if (!b) return null;
      const esc = text => String(text).replace(/[\\;,]/g, '\\$&').replace(/[\r\n]+/g, ' ');
      const events = settled(b).filter(r => r.type === 'booking_request' && r.state === 'confirmed' && /^\d{4}-\d{2}-\d{2}$/.test(r.details.date ?? ''))
        .flatMap(r => ['BEGIN:VEVENT', `UID:${r.id}@rose`, `DTSTAMP:${new Date(r.createdAt).toISOString().replace(/[-:]|\.\d{3}/g, '')}`,
          `DTSTART;VALUE=DATE:${r.details.date.replaceAll('-', '')}`, `SUMMARY:${esc(`${r.details.service} - ${r.details.contact.name}`)}`,
          `DESCRIPTION:${esc(r.details.preferred_time)}`, 'END:VEVENT']);
      return ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Rose//Workground 2.0//EN', ...events, 'END:VCALENDAR', ''].join('\r\n');
    },
  };
}
