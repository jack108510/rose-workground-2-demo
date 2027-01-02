// Record rules with no storage in them: used by the server and by the browser demo.
import { REQUEST_TYPES } from './requests.mjs';

export class StoreError extends Error {
  constructor(status, code, message) { super(message); this.status = status; this.code = code; }
}
export const fail = (status, code, message) => { throw new StoreError(status, code, message); };
export const clean = (value, max) => String(value ?? '').trim().slice(0, max);
const lines = (value, max, size) => clean(Array.isArray(value) ? value.join('\n') : value, max * size)
  .split('\n').map(item => clean(item, size)).filter(Boolean).slice(0, max);

export const KINDS = { service: 'Services', price: 'Prices', hours: 'Hours', area: 'Service area', booking_rule: 'Booking rules',
  faq: 'Questions and answers', policy: 'Policies', never_promise: 'Never promise' };

export function normalizeProfile(input = {}) {
  const website = clean(input.website, 300);
  if (website && !/^https:\/\/[^\s/?#@]+\.[^\s]+$/.test(website)) fail(400, 'invalid', 'Website must start with https://');
  const name = clean(input.name, 160);
  if (!name) fail(400, 'invalid', 'Business name is required');
  return { name, website, category: clean(input.category, 80), location: clean(input.location, 120),
    serviceArea: clean(input.serviceArea, 200), description: clean(input.description, 1000) };
}

// One fact per line. "text | source" records where it came from. A fact keeps its date until it changes.
export function normalizeKnowledge(input = {}, previous = [], now = Date.now()) {
  return Object.keys(KINDS).flatMap(kind => lines(input[kind], 60, 700).map(line => {
    const [text, source = 'owner'] = line.split(/\s+\|\s+/);
    const same = previous.find(f => f.kind === kind && f.text === text && f.source === source);
    return same ?? { id: `fact_${globalThis.crypto.randomUUID()}`, kind, text: clean(text, 500), source: clean(source, 200), updatedAt: new Date(now).toISOString() };
  }));
}

export function normalizePolicy(input = {}) {
  const number = (value, max) => (value === '' || value === null || value === undefined ? undefined
    : Number.isFinite(Number(value)) && Number(value) >= 0 && Number(value) <= max ? Number(value)
      : fail(400, 'invalid', 'Limits must be positive numbers'));
  const actions = {};
  for (const [type, kind] of Object.entries(REQUEST_TYPES)) {
    const entry = input.actions?.[type] ?? {};
    actions[type] = { enabled: entry.enabled === true };
    if (kind.level === 'create') Object.assign(actions[type], { agentMayDecide: entry.agentMayDecide === true,
      maxAmount: number(entry.maxAmount, 1e7), maxDiscountPercent: number(entry.maxDiscountPercent, 100) });
    if (type === 'booking_request') actions[type].perDay = number(entry.perDay, 1000);
  }
  // The owner's own routes. Each waits for the owner: an agent never decides one.
  const key = text => clean(text, 60).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 40);
  const custom = (Array.isArray(input.custom) ? input.custom : []).slice(0, 10).map(c => ({
    id: /^cr_[a-z0-9_]{1,40}$/.test(c?.id ?? '') ? c.id : `cr_${key(c?.title) || 'request'}`,
    title: clean(c?.title, 80), about: clean(c?.about, 300), enabled: c?.enabled !== false,
    fields: (Array.isArray(c?.fields) ? c.fields : []).slice(0, 6).map(f => ({ name: key(f?.label ?? f?.name), label: clean(f?.label ?? f?.name, 60) }))
      .filter((f, i, all) => f.name && f.name !== 'route' && all.findIndex(g => g.name === f.name) === i) })).filter(c => c.title);
  if (new Set(custom.map(c => c.id)).size !== custom.length) fail(400, 'invalid', 'Two custom routes have the same name');
  actions.custom_request = { enabled: custom.some(c => c.enabled), agentMayDecide: false };
  const risky = Object.entries(actions).some(([type, a]) => a.enabled && REQUEST_TYPES[type].level === 'change');
  if (risky && input.riskAccepted !== true) fail(400, 'confirm_risk', 'Tick the warning box before turning on actions that change or remove things');
  const answers = Object.fromEntries(Object.keys(KINDS).filter(k => k !== 'never_promise').map(k => [k, input.answers?.[k] !== false]));
  const to = input.escalation ?? {};
  return { paused: input.paused === true, riskAccepted: risky, actions, custom, answers,
    escalation: { name: clean(to.name, 100), method: clean(to.method, 40), contact: clean(to.contact, 200) } };
}

// Calls that move money or reach other people. When one also changes something, it is never suggested as freely allowed.
export const REACHES_OUT = /(^|_)(SEND|REPLY|FORWARD|POST|PUBLISH|INVITE|SHARE|PAY|PAYMENTS?|PAYOUTS?|REFUNDS?|CHARGES?|TRANSFERS?|INVOICES?|GIFT|CHECKOUT|SUBSCRIPTIONS?|LOYALTY)(_|$)/i;
// Calls about who can get in or how an account is run. Rose never puts these in a question: they stay blocked unless the owner turns them on by hand.
export const ADMIN = /(^|_)(ACL|ACLS|PERMISSIONS?|ROLES?|ADMIN|SECURITY|DELEGATES?|DELEGATION|SETTINGS?|BILLING|AUTH|OAUTH|TOKENS?|API_KEYS?|WEBHOOKS?|CSE|SMIME|IMAP|POP|FORWARDING|AUTO_FORWARDING|USERS?_ADD|MEMBERS?|SHARING|OWNERSHIP)(_|$)/i;
// Rules that act on their own later, such as a Gmail filter that forwards or trashes mail. Making or changing one is left out of questions like admin calls.
export const AUTO_RULES = /(^GMAIL_.*FILTERS?(_|$))|((^|_)(MAIL|INBOX|MESSAGE)_RULES?(_|$))/i;
// Changes that touch many things at once.
export const BULK = /(^|_)(BATCH|BULK|MASS)(_|$)/i;
// Never put in a suggestion: who can get in, how the account is run, and rules that act on their own.
export const adminCall = t => ADMIN.test(t.slug) || (t.kind !== 'read' && AUTO_RULES.test(t.slug));
// Never suggested as freely allowed: deleting, moving money, reaching other people, and bulk changes.
export const riskyCall = t => t.kind === 'delete' || (t.kind !== 'read' && (REACHES_OUT.test(t.slug) || BULK.test(t.slug)));
