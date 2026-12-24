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

window.fetch = async (url, options) => {
  try {
    const parts = String(url).replace(/^\/api\//, '').split('/');
    if (parts[0] === 'logout') { data = {}; localStorage.removeItem(KEY); return new Response('{}'); }
    const result = await handle(core, who, options ? 'POST' : 'GET', parts, options && JSON.parse(options.body));
    return new Response(JSON.stringify(result), { status: 200 });
  } catch (error) {
    return new Response(JSON.stringify({ error: error.message }), { status: error.status || 400 });
  }
};
