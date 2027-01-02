// Request rules from REQUEST.md. Pure functions: no storage, network or clock of their own.
const randomUUID = () => globalThis.crypto.randomUUID();

export const TTL_MS = 72 * 60 * 60 * 1000;
export const FINAL = new Set(['confirmed', 'rejected', 'expired', 'withdrawn']);
const OPEN = ['new', 'waiting_on_business', 'info_needed', 'countered', 'approved'];

// action: [from states, to state, actors]
const MOVES = {
  submit: [['new'], 'waiting_on_business', ['system']],
  ask_info: [['waiting_on_business'], 'info_needed', ['business', 'agent']],
  provide_info: [['info_needed'], 'waiting_on_business', ['customer']],
  approve: [['waiting_on_business'], 'approved', ['business', 'agent']],
  counter: [['waiting_on_business'], 'countered', ['business', 'agent']],
  accept_counter: [['countered'], 'confirmed', ['customer']],
  customer_counter: [['countered', 'approved'], 'waiting_on_business', ['customer']],
  confirm: [['approved'], 'confirmed', ['customer']],
  reject: [OPEN, 'rejected', ['business']],
  withdraw: [OPEN, 'withdrawn', ['customer']],
  expire: [OPEN, 'expired', ['system']],
};

export const REQUEST_TYPES = {
  quote_request: { level: 'create', label: 'Quote', facts: ['service', 'location'] },
  booking_request: { level: 'create', label: 'Booking', facts: ['service', 'preferred_time'] },
  callback_request: { level: 'create', label: 'Callback', facts: ['reason'] },
  // One of the owner's own routes (policy.custom). details.route names it; its own fields are needed too. Never auto-decided.
  custom_request: { level: 'create', label: 'Request', facts: ['route'] },
  reschedule_request: { level: 'change', label: 'Reschedule', facts: ['booking_reference', 'new_time'] },
  cancel_request: { level: 'change', label: 'Cancel', facts: ['booking_reference'] },
  refund_request: { level: 'change', label: 'Refund', facts: ['booking_reference', 'reason'] },
  delete_request: { level: 'change', label: 'Delete my details', facts: ['reason'] },
};

const filled = value => typeof value === 'string' && value.trim().length > 0;
// The owner's route a custom_request names, if it is on.
export const customRoute = (policy, id) => (policy?.custom ?? []).find(c => c.enabled && c.id === id);
export function missingFacts(type, details, policy) {
  const missing = REQUEST_TYPES[type].facts.filter(name => !filled(details[name]));
  if (type === 'custom_request') missing.push(...(customRoute(policy, details.route)?.fields ?? []).map(f => f.name).filter(name => !filled(details[name])));
  const contact = details.contact;
  if (!filled(contact?.name) || !(filled(contact?.email) || filled(contact?.phone))) missing.push('contact');
  if (details.contact_consent !== true) missing.push('contact_consent');
  return missing;
}

export class RequestError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}
const fail = (code, message) => { throw new RequestError(code, message); };
const own = (object, key) => (object && Object.hasOwn(object, key) ? object[key] : undefined);

function rule(policy, type) {
  const entry = own(policy?.actions, type);
  const kind = own(REQUEST_TYPES, type);
  if (!kind || !entry || entry.enabled !== true) fail('action_disabled', 'This business has not enabled that action');
  return { ...entry, level: kind.level };
}

function withinAgentLimits(entry, terms) {
  const { amount, discountPercent = 0 } = terms;
  return entry.level === 'create' && entry.agentMayDecide === true
    && Number.isFinite(entry.maxAmount) && Number.isFinite(amount) && amount >= 0 && amount <= entry.maxAmount
    && Number.isFinite(discountPercent) && discountPercent >= 0 && discountPercent <= (entry.maxDiscountPercent ?? 0);
}

const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value);

export function createRequest(policy, { businessId, type, details = {} }, now) {
  if (policy?.paused) fail('paused', 'This business is not taking requests');
  rule(policy, type);
  if (!businessId || !plain(details) || JSON.stringify(details).length > 4000) fail('invalid', 'Invalid request');
  if (type === 'custom_request' && filled(details.route) && !customRoute(policy, details.route)) fail('action_disabled', 'This business has no such request');
  const missing = missingFacts(type, details, policy);
  if (missing.length) fail('invalid', `Missing: ${missing.join(', ')}`);
  const draft = { id: `req_${randomUUID()}`, businessId, type, details: structuredClone(details), state: 'new',
    version: 0, offer: null, createdAt: now, expiresAt: now + TTL_MS, events: [] };
  return apply(policy, draft, { action: 'submit', actor: 'system', version: 0 }, now);
}

// Returns a new request; the one passed in is never changed.
export function apply(policy, request, { action, actor, version, offerId, terms, message }, now) {
  const move = own(MOVES, action) ?? fail('not_allowed', 'Unknown action');
  const [from, to, actors] = move;
  if (!actors.includes(actor) || !from.includes(request.state)) fail('not_allowed', `${actor} cannot ${action} a ${request.state} request`);
  if (version !== request.version) fail('stale_version', 'The request changed. Read it again');
  if (action === 'expire') { if (now < request.expiresAt) fail('not_allowed', 'Not expired yet'); }
  else if (now >= request.expiresAt) fail('expired', 'This request has expired');

  // Refusing or walking away is always possible; everything else follows pause and policy.
  const closing = action === 'reject' || action === 'withdraw' || action === 'expire';
  let entry;
  if (!closing) {
    if (policy?.paused && (actor !== 'business')) fail('paused', 'This business is paused');
    if (policy?.paused && to === 'approved') fail('paused', 'Unpause before approving');
    entry = rule(policy, request.type);
  }

  let offer = request.offer;
  if (action === 'approve' || action === 'counter') {
    if (!plain(terms) || JSON.stringify(terms).length > 4000) fail('invalid', 'Terms are required');
    if (actor === 'agent' && !withinAgentLimits(entry, terms)) fail('agent_limit', 'The owner must decide this one');
    offer = { offerId: `off_${randomUUID()}`, terms: structuredClone(terms), by: actor };
  }
  if (action === 'confirm' || action === 'accept_counter') {
    if (!offer || offerId !== offer.offerId) fail('stale_offer', 'Those terms are no longer on offer');
  }
  if (action === 'customer_counter') offer = null;
  if (message !== undefined && (typeof message !== 'string' || message.length > 2000)) fail('invalid', 'Message too long');

  const next = request.version + 1;
  const event = { at: now, actor, action, from: request.state, to, version: next,
    offerId: offer?.offerId ?? null, ...(terms ? { terms: structuredClone(terms) } : {}), ...(message ? { message } : {}) };
  return { ...request, state: to, version: next, offer, expiresAt: FINAL.has(to) ? request.expiresAt : now + TTL_MS,
    events: [...request.events, event] };
}
