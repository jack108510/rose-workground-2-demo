// Stands in for both servers in the public demo: recorded answers from the old one, and the real agent engine for the additions.
import { createCore } from './core.mjs';
import { agentOperations } from './agent-ops.mjs';

const KEY = 'rose-workground-2-test-copy';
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
const nowhere = () => { throw Object.assign(new Error('The demo sends nothing outside'), { status: 400 }); };
const lists = fetch(new URL('tools.json', import.meta.url)).then(r => r.json());
// Each tool's real list of calls, from Composio's public docs. No account is connected and nothing is ever run.
const tools = { directory: async () => Object.keys(await lists).map(slug => ({ slug, name: globalThis.toolMeta?.(slug).name || slug, easy: true, about: /calendar|calendly/.test(slug) ? 'calendar' : '' })),
  // Each MCP server has its own pretend connections. What is typed for a key is checked for being there, then dropped.
  ways: async toolkit => (!(await lists)[toolkit] ? [] : [{ mode: 'OAUTH2', oauth: true, label: 'Sign in', fields: [] },
    ...(toolkit === 'hubspot' ? [{ mode: 'API_KEY', oauth: false, label: 'Private app token', fields: [{ name: 'generic_api_key', label: 'Private app token', secret: true, required: true, about: 'Test copy: type anything, it is not kept.' }] }] : [])]),
  connections: async userId => (data.own?.[userId] ?? []).map(toolkit => ({ toolkit, status: 'ACTIVE' })),
  connect: async ({ userId, toolkit }) => { data.own ??= {}; data.own[userId] = [...new Set([...(data.own[userId] ?? []), toolkit])]; keep(); return { status: 'ACTIVE' }; },
  disconnect: async ({ userId, toolkit }) => { data.connected = (data.connected ?? []).filter(k => k !== toolkit); if (data.own?.[userId]) data.own[userId] = data.own[userId].filter(k => k !== toolkit); keep(); return 1; }, catalog: async toolkit => (await lists)[toolkit] ?? [], run: async ({ slug }) => {
  // One pretend calendar, always free, so the owner can try the rules. Every other call is refused.
  if (slug === 'GOOGLECALENDAR_LIST_CALENDARS') return { ok: true, data: { calendars: [{ id: 'pretend', summary: 'Pretend calendar', timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone, primary: true }] } };
  if (slug === 'GOOGLECALENDAR_FREE_BUSY_QUERY') return { ok: true, data: { calendars: { pretend: { busy: [] } } } };
  return { ok: false, error: 'The test copy runs nothing' };
} };
// Suggestions Rose's AI really gave for these lists, saved. The page says so, and no AI is called here.
const picks = fetch(new URL('suggestions.json', import.meta.url)).then(r => r.json());
const ai = { saved: true, recommend: async (business, { app, tools: calls }) => ((await picks)[app] ?? []).filter(p => calls.some(c => c.slug === p.slug && !c.allowed && c.kind === 'read')) };
const core = createCore({ repo, tools, baseUrl: 'https://demo.invalid', io: { publishFeed() {}, checkUrl: nowhere, send: async () => nowhere(), readText: async () => nowhere() } });
const recorded = fetch(new URL('answers.json', import.meta.url)).then(r => r.json());
const reply = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const operation = agentOperations(core, async route => (route === 'rose-connections' ? connections() : (await recorded)[`/api/${route}`]), ai, true);
function connections() { return { ok: true, connections: (data.connected ?? []).map(toolkit => ({ toolkit, status: 'connected', userId: 'test' })) }; }
export async function connect(toolkit) {
  if (!(await lists)[toolkit]) return false;
  data.connected = [...new Set([...(data.connected ?? []), toolkit])];
  keep();
  return true;
}

export async function answer(path, options) {
  try {
    const add = /\/agent-api\/([a-z]+)$/.exec(path)?.[1];
    if (add === 'key') return reply({ error: 'This is a test copy, so there is no server for an agent to connect to.' }, 400);
    if (add) return reply(await operation(add, 'demo', JSON.parse(options.body || '{}')));
    const route = path.slice(path.indexOf('/api/'));
    if (route === '/api/rose/command') return reply({ error: 'Rose’s AI needs your server. This public copy has none, so nothing was built.' }, 503);
    if (route === '/api/rose-connections') return reply(connections());
    const answers = await recorded;
    const posted = String(options.method || 'GET').toUpperCase() === 'POST' ? String(options.body || '') : '';
    // Reading is replayed. Anything that would change the old account is refused rather than pretending it saved.
    const writes = /"action":"(add|create|save|delete|remove|revoke|update|publish)"/.test(posted);
    if (answers[route] && !writes) return reply(answers[route]);
    return reply({ ok: false, error: 'This demo cannot do that. Nothing was saved.' }, 503);
  } catch (error) {
    return reply({ error: error.message }, error.status || 400);
  }
}
