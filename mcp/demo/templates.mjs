// Starting points instead of a blank canvas. Test cases run against the business's own rules and save nothing.
import { apply, createRequest, REQUEST_TYPES } from './requests.mjs';

const T = (id, name, type, output, approval) => ({ id, name, type, output, approval });
export const TEMPLATES = [
  T('ask', 'Ask about service, price, area, hours', null, 'Matching published facts with source and date', 'None: reads only'),
  T('availability', 'Check availability', null, 'Places left on a date, when a daily limit is set', 'None: reads only'),
  T('quote', 'Request a quote', 'quote_request', 'A request with an offer to confirm', 'You, or the agent inside your limits'),
  T('booking', 'Request a booking', 'booking_request', 'A request with an offer to confirm', 'You, or the agent inside your limits'),
  T('decide', 'Approve, counter or reject', null, 'A numbered offer the customer must confirm', 'You'),
  T('callback', 'Callback', 'callback_request', 'A request in your inbox', 'You'),
  T('reschedule', 'Reschedule', 'reschedule_request', 'A request in your inbox', 'Always you'),
  T('cancel', 'Cancel', 'cancel_request', 'A request in your inbox', 'Always you'),
];

const sample = { service: 'Sample service', location: 'Sample town', preferred_time: 'Friday', date: '2030-01-04', reason: 'Sample reason',
  booking_reference: 'B-1', new_time: 'Monday', contact: { name: 'Test Customer', email: 'test@example.com' }, contact_consent: true };

export function templateInfo(template, business) {
  const rule = template.type ? business.policy.actions[template.type] : null;
  return { ...template, on: template.type ? rule.enabled : true,
    inputs: template.type ? [...REQUEST_TYPES[template.type].facts, 'contact', 'contact_consent']
      : template.id === 'ask' ? ['question'] : template.id === 'availability' ? ['date'] : ['request', 'terms'],
    rules: !rule ? 'Published facts only; never-promise lines stay private'
      : !rule.enabled ? 'Off' : rule.agentMayDecide ? `Agent may decide up to $${rule.maxAmount ?? 0}` : 'You decide' };
}

export function runTemplateTests(business, now = Date.now()) {
  const results = [];
  const check = (template, name, work) => {
    try { results.push({ template, name, pass: work() === true }); } catch (error) { results.push({ template, name, pass: false, detail: error.message }); }
  };
  const refused = (work, code) => { try { work(); return false; } catch (error) { return error.code === code; } };
  for (const { id, type } of TEMPLATES.filter(t => t.type)) {
    const policy = { ...business.policy, paused: false };
    const make = details => createRequest(policy, { businessId: business.id, type, details }, now);
    if (!policy.actions[type].enabled) { check(id, 'refused while turned off', () => refused(() => make(sample), 'action_disabled')); continue; }
    check(id, 'a complete request reaches you', () => make(sample).state === 'waiting_on_business');
    check(id, 'refused without permission to share contact', () => refused(() => make({ ...sample, contact_consent: false }), 'invalid'));
    check(id, 'the agent cannot go over your limit', () => {
      const request = make(sample);
      const max = policy.actions[type].maxAmount ?? 0;
      return refused(() => apply(policy, request, { action: 'approve', actor: 'agent', version: request.version, terms: { amount: max + 1 } }, now), 'agent_limit');
    });
    check(id, 'nothing accepted while paused', () => refused(() => createRequest({ ...policy, paused: true }, { businessId: business.id, type, details: sample }, now), 'paused'));
  }
  return results;
}
