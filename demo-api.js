// Runs the real core in the browser: localStorage for storage, and nothing is ever sent anywhere.
import { createCore } from './core.mjs';
import { handle } from './api.mjs';

window.DEMO = true;
const KEY = 'rose-workground-2-demo-v2';
let data;
try { data = JSON.parse(localStorage.getItem(KEY)) || {}; } catch { data = {}; }
const keep = () => localStorage.setItem(KEY, JSON.stringify(data));
const table = coll => (data[coll] ??= {});
const repo = {
  get: (coll, id) => (Object.hasOwn(table(coll), id) ? structuredClone(table(coll)[id]) : null),
  put: (coll, id, doc) => { table(coll)[id] = structuredClone(doc); keep(); },
  del: (coll, id) => { delete table(coll)[id]; keep(); },
  all: coll => Object.entries(structuredClone(table(coll))),
};
const off = () => { throw Object.assign(new Error('The demo cannot reach outside addresses'), { status: 400, code: 'demo' }); };
const core = createCore({ repo, baseUrl: 'https://demo.invalid', io: {
  publishFeed() {}, checkUrl(url) { if (!/^https:\/\/\S+\.\S+/.test(url)) throw Object.assign(new Error('The address must start with https://'), { status: 400 }); },
  send: async () => off(), readText: async () => off() } });
const who = { email: 'demo', agency: 'demo', role: 'owner' };

// Something to look at on the first sign-in: one published sample client and two still being set up.
async function seed() {
  if (repo.all('businesses').length) return;
  const shop = core.createBusiness(who, { name: 'Sample Drain Co', website: 'https://example.com', category: 'Plumber', location: 'Edmonton, AB', serviceArea: 'Edmonton', clientName: 'Sample Owner' });
  core.saveKnowledge(who, shop.id, { baseRevision: 1, knowledge: { service: 'Drain clearing\nSewer line inspection', price: 'Drain clearing: $150', hours: 'Open weekdays 8am to 5pm' } });
  core.savePolicy(who, shop.id, { actions: { quote_request: { enabled: true, agentMayDecide: true, maxAmount: 200 }, booking_request: { enabled: true, perDay: 3 }, callback_request: { enabled: true } } });
  core.publish(who, shop.id, { baseRevision: 2 });
  core.rehearse(who, shop.id, { tool: 'send_request', args: { type: 'booking_request', details: { service: 'Drain clearing', preferred_time: 'Friday morning', date: '2030-01-04',
    contact: { name: 'Test Customer', email: 'test@example.com' }, contact_consent: true } } });
  core.createBusiness(who, { name: 'Sample Electric' });
  core.createBusiness(who, { name: 'Sample Roofing' });
}

window.fetch = async (url, options) => {
  try {
    const parts = String(url).replace(/^\/api\//, '').split('/');
    const answer = (body, status = 200) => new Response(JSON.stringify(body), { status });
    if (parts[0] === 'reset') { data = {}; localStorage.removeItem(KEY); sessionStorage.removeItem(KEY); return answer({}); }
    if (parts[0] === 'logout') { sessionStorage.removeItem(KEY); return answer({}); }
    if (parts[0] === 'login') { await seed(); sessionStorage.setItem(KEY, '1'); return answer({}); }
    if (!sessionStorage.getItem(KEY)) return answer({ error: 'Sign in again' }, 401);
    const result = await handle(core, who, options ? 'POST' : 'GET', parts, options && JSON.parse(options.body));
    return new Response(JSON.stringify(result), { status: 200 });
  } catch (error) {
    return new Response(JSON.stringify({ error: error.message }), { status: error.status || 400 });
  }
};
