// Record rules with no storage in them: used by the server and by the browser demo.
import { REQUEST_TYPES } from './requests.mjs';

export class StoreError extends Error {
  constructor(status, code, message) { super(message); this.status = status; this.code = code; }
}
export const fail = (status, code, message) => { throw new StoreError(status, code, message); };
export const clean = (value, max) => String(value ?? '').trim().slice(0, max);
const list = (value, max, size) => clean(Array.isArray(value) ? value.join('\n') : value, max * size)
  .split('\n').map(item => clean(item, size)).filter(Boolean).slice(0, max);

export function normalizeProfile(input = {}) {
  const website = clean(input.website, 300);
  if (website && !/^https:\/\/[^\s/]+\.[^\s]+$/.test(website)) fail(400, 'invalid', 'Website must start with https://');
  const name = clean(input.name, 160);
  if (!name) fail(400, 'invalid', 'Business name is required');
  return { name, website, category: clean(input.category, 80), location: clean(input.location, 120),
    serviceArea: clean(input.serviceArea, 200), description: clean(input.description, 1000),
    services: list(input.services, 40, 120), facts: list(input.facts, 60, 600), neverPromise: list(input.neverPromise, 30, 300) };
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
  }
  return { paused: input.paused === true, actions };
}

