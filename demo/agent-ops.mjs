// What the two additions can do. The old account is the sign-in; each MCP server it owns is one business record here.
const kindOf = text => (/\$\s?\d/.test(text) ? 'price' : /\b(open|closed|hours|am|pm)\b/i.test(text) ? 'hours' : /\b(serve|area)\b/i.test(text) ? 'area' : 'faq');
import { JOBS, jobById, jobCalls } from './jobs.mjs';

const https = website => (/^https:\/\//.test(website) ? website : '');

// The chat without AI: when the AI is down, and in the public test copy. It knows the real lists, and little else.
export function plainAnswer(message, apps) {
  const flat = text => text.toLowerCase().replace(/[^a-z0-9]/g, ''), said = flat(message);
  const app = apps.find(a => a.tools && (said.includes(flat(a.name)) || said.includes(a.toolkit))) ?? apps.find(a => a.tools && a.name.toLowerCase().split(/\W+/).some(w => w.length > 3 && w !== 'google' && said.includes(w)));
  const base = { mine: true, access: [], change: null, step: null, connect: null, choices: [] };
  const looks = a => `Allow everything that only looks in ${a.name}`;
  if (/\b(suggest\w*|recommend\w*|ideas?|what should)\b/i.test(message)) {
    const start = [app, ...apps].find(a => a?.tools?.some(t => t.kind === 'read' && (t.mode ?? (t.allowed ? 'allow' : 'block')) === 'block'));
    if (start) return { ...base, reply: `A safe place to start is letting agents look things up in ${start.name}. They could answer questions from it, but not add, change or delete anything.`,
      access: [{ toolkit: start.toolkit, tools: start.tools.filter(t => t.kind === 'read' && (t.mode ?? (t.allowed ? 'allow' : 'block')) === 'block').map(t => t.slug), mode: 'allow' }] };
  }
  if (!app) return { ...base, reply: apps.length ? `You have ${apps.map(a => a.name).join(', ')} connected. Which one should agents use?` : 'No tools are connected yet. Connect one on the right, then choose what agents may do with it.', choices: apps.filter(a => a.tools).slice(0, 3).map(a => `What can agents do in ${a.name}?`) };
  const set = t => t.mode ?? (t.allowed ? 'allow' : 'block');
  const of = kind => app.tools.filter(t => t.kind === kind), off = of('read').filter(t => set(t) !== 'allow'), on = app.tools.filter(t => set(t) === 'allow'), asks = app.tools.filter(t => set(t) === 'ask');
  const block = /\b(block|stop|disallow|turn off|never|don.?t|not)\b/i.test(message), open = [...on, ...asks];
  if (block && /\b(all|everything|any)\b/i.test(message) && open.length) return { ...base, reply: `This would stop agents using ${app.name} completely.`, access: [{ toolkit: app.toolkit, tools: open.map(t => t.slug), mode: 'block' }] };
  if (!block && /only looks?|read.?only|just (look|read)/i.test(message) && off.length) return { ...base, reply: `These calls can look things up in ${app.name}, but cannot add, change or delete anything.`, access: [{ toolkit: app.toolkit, tools: off.map(t => t.slug), mode: 'allow' }] };
  const now = [on.length && `${on.length} ${on.length === 1 ? 'is' : 'are'} allowed`, asks.length && `${asks.length} ${asks.length === 1 ? 'asks' : 'ask'} you first`].filter(Boolean).join(' and ');
  return { ...base, reply: `${app.name} has ${app.tools.length} calls: ${of('read').length} only look, ${of('change').length} add or change things and ${of('delete').length} delete. ${now ? `Right now ${now}` : 'None are allowed yet'}. Press Edit on its card to choose one by one${off.length ? ', or start with the ones that only look' : ''}.`,
    choices: off.length ? [looks(app)] : [] };
}

// A picked job without the AI: the calls of the owner's apps that fit it, reading allowed and the rest ask first.
export function jobAnswer(job, apps, core) {
  const base = { mine: true, change: null, step: null, connect: null, choices: [] };
  const have = apps.filter(a => job.apps.includes(a.toolkit));
  if (!have.length) return { ...base, access: [], connect: job.apps[0], reply: `To ${job.title.toLowerCase()}, connect one of these first: ${job.apps.slice(0, 4).join(', ')}.` };
  const access = jobCalls(job, apps, core);
  if (!access.length) return { ...base, access, reply: `I could not find calls in ${have.map(a => a.name).join(', ')} that fit this job. Use Edit on the tool to pick them yourself.` };
  const acting = access.some(a => a.mode === 'ask');
  return { ...base, access, reply: `Here is what agents would need to ${job.title.toLowerCase()}${acting ? ': they look things up on their own and check with you before changing anything' : ', and they change nothing'}.` };
}

export function agentOperations(core, oldCall, ai = null, appsReady = false) {
  // One sign-in can own several MCP servers. Each call names one; with no name it gets the first, made on first use.
  async function mine(token, serverId) {
    const account = await oldCall('rose-account-dashboard', token, 'POST');
    const address = account.account?.email || account.email;
    if (!address) throw Object.assign(new Error('Sign in again'), { status: 401 });
    const who = { email: address, agency: `old:${address}`, role: 'owner' };
    const name = account.business?.businessName || account.customer?.businessName || 'My business';
    const website = account.customer?.website || account.business?.website || '';
    const all = core.listBusinesses(who);
    const first = all[0] ?? core.createBusiness(who, { name, website: https(website) });
    // detail() refuses an id this sign-in does not own.
    const business = core.detail(who, typeof serverId === 'string' && serverId ? serverId : first.id);
    return { who, business, name: business.id === first.id ? name : business.profile.name, website, first: first.id };
  }
  const listing = (who, b) => {
    const d = core.detail(who, b.id), connected = d.apps?.connected ?? [];
    const allowed = Object.entries(d.apps?.allowed ?? {}).filter(([toolkit]) => connected.includes(toolkit)).flatMap(([, calls]) => calls).length;
    const asked = Object.entries(d.apps?.ask ?? {}).filter(([toolkit]) => connected.includes(toolkit)).flatMap(([, calls]) => calls).length;
    const approvals = core.approvals(who, b.id).filter(x => x.state === 'waiting').length;
    return { id: b.id, name: b.name, status: b.status, waiting: b.waiting, asked, approvals, endpoint: d.endpoint, paused: d.policy.paused, apps: connected.length, allowed,
      keys: d.keys.length, lastCall: d.health.lastAgentCall };
  };
  return async function operation(op, token, body) {
    if (op === 'list' || op === 'create') {
      const { who } = await mine(token);
      if (op === 'create') {
        const named = String(body.name ?? '').trim().slice(0, 80);
        if (!named) throw Object.assign(new Error('Give the MCP server a name'), { status: 400 });
        if (core.listBusinesses(who).length >= 20) throw Object.assign(new Error('That is the most MCP servers one account can have'), { status: 409 });
        const made = core.createBusiness(who, { name: named });
        return { id: made.id };
      }
      return { servers: core.listBusinesses(who).map(b => listing(who, b)) };
    }
    const { who, business, name, website } = await mine(token, body.server);
    const id = business.id;
    const requestsHere = () => core.listRequests(who).filter(r => r.business === id || r.businessId === id);
    if (op === 'state') {
      const b = core.detail(who, id);
      return { ai: Boolean(ai?.command), business: { policy: b.policy, published: Boolean(b.published), endpoint: b.endpoint, factCount: b.published?.knowledge.length ?? 0 }, requests: requestsHere() };
    }
    if (op === 'rules') {
      const max = body.maxAmount;
      return core.savePolicy(who, id, { paused: body.paused, actions: { quote_request: { enabled: body.quote, agentMayDecide: max !== '', maxAmount: max },
        booking_request: { enabled: body.booking, perDay: body.perDay }, callback_request: { enabled: body.callback } } });
    }
    // The old account's saved notes become the facts agents are told.
    const sync = async () => {
      const { notes = [] } = await oldCall('rose-account-knowledge', token, 'GET');
      const knowledge = {};
      for (const item of notes) (knowledge[kindOf(item.text)] ??= []).push(item.text.replaceAll('\n', ' '));
      const saved = core.saveProfile(who, id, { baseRevision: business.revision, profile: { ...business.profile, name, website: https(website) } });
      return core.saveKnowledge(who, id, { baseRevision: saved.revision, knowledge: Object.fromEntries(Object.entries(knowledge).map(([k, v]) => [k, v.join('\n')])) });
    };
    if (op === 'publish') return core.publish(who, id, { baseRevision: (await sync()).revision });
    // The MCP server as the page draws it: its address, its apps, and every call with its permission.
    const server = async () => {
      const b = core.detail(who, id);
      return { appsReady, suggests: ai?.recommend ? (ai.saved ? 'saved' : 'live') : '', name: b.profile.name, endpoint: b.endpoint, paused: b.policy.paused, apps: await core.apps(who, id), keys: b.keys.map(k => ({ id: k.id, name: k.name, apps: k.apps === true, createdAt: k.createdAt })),
        approvals: core.approvals(who, id).slice(0, 20).map(a => ({ id: a.id, toolkit: a.toolkit, slug: a.slug, args: a.args, state: a.state, createdAt: a.createdAt, expiresAt: a.expiresAt, error: a.error })),
        activity: b.log.filter(e => ['agent_call', 'held', 'blocked', 'failed_call'].includes(e.kind)).slice(0, 6).map(e => ({ at: e.at, kind: e.kind, detail: e.detail })) };
    };
    if (op === 'server') {
      const { connections = [] } = await oldCall('rose-connections', token, 'GET');
      const live = connections.filter(c => /^(connected|active)$/i.test(c.status || '') && /^[a-z0-9_-]{1,60}$/.test(c.toolkit || '') && c.userId);
      // One account, one Composio user. Anything else is left out rather than guessed.
      const userId = live[0]?.userId ?? '';
      core.setApps(who, id, { userId, connected: [...new Set(live.filter(c => c.userId === userId && c.toolkit !== 'twilio').map(c => c.toolkit))] });
      return server();
    }
    if (op === 'allow') { await core.allowTools(who, id, { toolkit: body.toolkit, slugs: body.tools, allowed: body.allowed }); return server(); }
    // Light enough for the page to ask every few seconds: only what is waiting and recent answers.
    if (op === 'approvals') return { approvals: core.approvals(who, id).slice(0, 20).map(a => ({ id: a.id, toolkit: a.toolkit, slug: a.slug, args: a.args, state: a.state, createdAt: a.createdAt, expiresAt: a.expiresAt, error: a.error })) };
    // Rose picks the calls worth using in one app and asks the owner a few questions about them. Plain rules when there is no AI or it fails.
    if (op === 'review') {
      const app = (await core.apps(who, id)).find(a => a.toolkit === body.toolkit);
      if (!app?.tools) throw Object.assign(new Error('That tool\'s calls are not available right now'), { status: 409 });
      const name = body.name || app.toolkit;
      const group = t => (t.kind === 'read' ? 'read' : t.kind === 'delete' ? 'delete' : core.risky(t) ? 'reach' : 'change');
      const rules = () => [['read', `Do you want agents to look things up in ${name}?`, 'yes'], ['change', `Do you want agents to add or change things in ${name}?`, 'ask'],
        ['reach', `Do you want agents to send things or handle money in ${name}?`, 'ask'], ['delete', `Do you want agents to delete things in ${name}?`, 'no']]
        .map(([kind, question, suggest]) => ({ question, calls: app.tools.filter(t => group(t) === kind && !core.admin(t)).map(t => t.slug), suggest, yesAllowed: kind === 'read' || kind === 'change' })).filter(q => q.calls.length);
      const reply = (source, questions) => ({ toolkit: app.toolkit, source, questions, total: app.tools.length });
      if (!ai?.questions) return reply('rules', rules());
      try {
        const questions = await ai.questions(core.detail(who, id), { app: name, tools: app.tools });
        return questions.length ? reply('ai', questions) : reply('rules', rules());
      } catch (error) { console.error('review calls:', error.message); return reply('rules', rules()); }
    }
    if (op === 'apply') { await core.applyModes(who, id, { toolkit: body.toolkit, modes: body.modes }); return server(); }
    if (op === 'mode') {
      const job = jobById(body.job);
      await core.setModes(who, id, { toolkit: body.toolkit, slugs: body.tools, mode: body.mode, job: job && { id: job.id, title: job.title } });
      return server();
    }
    if (op === 'jobs') {
      const b = core.detail(who, id), connected = b.apps?.connected ?? [];
      return { jobs: JOBS.map(j => ({ id: j.id, title: j.title, line: j.line, apps: j.apps, ready: j.apps.filter(k => connected.includes(k)),
        calls: Object.values(b.jobs?.[j.id]?.calls ?? {}).flat().length, agents: b.keys.filter(k => k.job === j.id).length })) };
    }
    if (op === 'answer') { const out = await core.answerApproval(who, id, { approvalId: body.approval, approve: body.approve === true }); return { ...(await server()), answered: out }; }
    if (op === 'recommend') {
      const app = (await core.apps(who, id)).find(a => a.toolkit === body.toolkit);
      if (!ai?.recommend || !app?.tools) throw Object.assign(new Error('Suggestions are not available for this tool right now'), { status: 409 });
      try { return { picks: await ai.recommend(core.detail(who, id), { app: app.toolkit, goal: String(body.goal ?? '').trim().slice(0, 300), tools: app.tools }) }; }
      catch (error) {
        console.error('suggest calls:', error.message);
        throw Object.assign(new Error(/Daily AI limit/.test(error.message) ? 'That is all the suggestions for today' : 'Rose could not think of suggestions just now. Try again.'), { status: 502 });
      }
    }
    if (op === 'pause') { core.setPaused(who, id, body.paused === true); return server(); }
    if (op === 'revoke') { core.revokeKey(who, id, { keyId: body.key }); return server(); }
    if (op === 'command') {
      const b = core.detail(who, id), a = b.policy.actions, message = String(body.message ?? '').slice(0, 1500);
      const rules = { quote: a.quote_request.enabled, booking: a.booking_request.enabled, callback: a.callback_request.enabled, paused: b.policy.paused,
        maxAmount: a.quote_request.agentMayDecide ? a.quote_request.maxAmount ?? '' : '', perDay: a.booking_request.perDay ?? '' };
      const history = (Array.isArray(body.history) ? body.history : []).slice(-10).map(h => ({ role: h?.role === 'user' ? 'owner' : 'rose', text: String(h?.content ?? '').slice(0, 600) }));
      // No names or contact details go to the AI.
      const requests = requestsHere().slice(0, 20).map(r => ({ type: r.type, state: r.state, test: Boolean(r.test), service: String(r.details.service ?? r.details.reason ?? '').slice(0, 120), amount: r.offer?.terms.amount }));
      const named = body.names && typeof body.names === 'object' ? body.names : {};
      const apps = (await core.apps(who, id)).map(x => ({ ...x, name: String((Object.hasOwn(named, x.toolkit) && named[x.toolkit]) || x.toolkit).slice(0, 40) }));
      // A job the owner picked from the buttons. It is context, never the owner's own words.
      const job = jobById(body.job);
      const plainly = () => (job ? jobAnswer(job, apps, core) : plainAnswer(message, apps));
      if (!ai?.command) return plainly();
      try { return await ai.command(b, { message, history, rules, published: Boolean(b.published), requests, apps, job: job && { title: job.title, what: job.line, apps: job.apps } }); }
      catch (error) {
        console.error('chat:', error.message);
        const plain = plainly();
        return { ...plain, reply: `${/Daily AI limit/.test(error.message) ? 'That is all the AI help for today.' : 'My AI did not answer just now, so here is what I can tell you without it.'} ${plain.reply}` };
      }
    }
    if (op === 'test') {
      // Before the first publish a test still needs the saved prices.
      if (!core.detail(who, id).published) await sync();
      const type = ['booking_request', 'callback_request'].includes(body.type) ? body.type : 'quote_request';
      // Try a service the business really lists.
      const listed = core.detail(who, id).knowledge.filter(f => f.kind === 'price').map(f => /^(.+?)\s*[:=]\s*\$/.exec(f.text)?.[1]).find(Boolean);
      const reply = await core.rehearse(who, id, { tool: 'send_request', args: { type, details: { service: listed ?? 'Sample service', location: 'Test address', date: '2030-01-04', preferred_time: 'Friday', reason: 'Test call',
        contact: { name: 'Test Customer', email: 'test@example.com' }, contact_consent: true } } });
      if (!reply.ok) throw Object.assign(new Error(reply.result.message), { status: 409 });
      return reply.result;
    }
    if (op === 'act') {
      if (!requestsHere().some(r => r.id === body.id)) throw Object.assign(new Error('Request not found'), { status: 404 });
      return core.act(who, body.id, body);
    }
    if (op === 'key') {
      const job = body.job == null ? null : jobById(body.job);
      if (body.job != null && !job) throw Object.assign(new Error('Unknown job'), { status: 400 });
      return { key: (await core.createKey(who, id, { name: body.name || job?.title || 'Test agent', apps: body.apps === true, job: job?.id ?? null })).key };
    }
    throw Object.assign(new Error('Not found'), { status: 404 });
  };
}
