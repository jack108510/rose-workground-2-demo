// Stands in for both servers in the public demo: recorded answers from the old one, and the real agent engine for the additions.
import { createCore } from './core.mjs';
import { agentOperations } from './agent-ops.mjs';

const KEY = 'rose-workground-demo-agent';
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
const core = createCore({ repo, baseUrl: 'https://demo.invalid', io: { publishFeed() {}, checkUrl: nowhere, send: async () => nowhere(), readText: async () => nowhere() } });
const recorded = fetch(new URL('answers.json', import.meta.url)).then(r => r.json());
const reply = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const operation = agentOperations(core, async route => (await recorded)[`/api/${route}`]);

export async function answer(path, options) {
  try {
    const add = /\/agent-api\/([a-z]+)$/.exec(path)?.[1];
    if (add === 'key') return reply({ error: 'The demo has no server for Claude to connect to. Run it on your computer for that.' }, 400);
    if (add) return reply(await operation(add, 'demo', JSON.parse(options.body || '{}')));
    const route = path.slice(path.indexOf('/api/'));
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
