// What the two additions can do. The old account is the sign-in; each MCP server it owns is one business record here.
const kindOf = text => (/\$\s?\d/.test(text) ? 'price' : /\b(open|closed|hours|am|pm)\b/i.test(text) ? 'hours' : /\b(serve|area)\b/i.test(text) ? 'area' : 'faq');
import { siteUrl } from './site.mjs';
const smallLogo = site => (site?.logo && site.logo.length <= 90_000 ? site.logo : '');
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

// The chat about customers' agents without AI: when it is down, and in the public test copy.
export function plainTalk(message, now) {
  const base = { change: null, booking: null, open: null, step: null, connect: null, choices: [] }, say = (reply, more = {}) => ({ ...base, reply, ...more });
  if (/\b(delet\w*|settings?|address|remove (this|the) (mcp )?server)\b/i.test(message)) return say('That is in Server settings: the address, how to share it, and deleting this MCP server at the bottom.', { open: 'settings' });
  if (/\b(book\w*|appointments?|calendar|schedul\w*|times?)\b/i.test(message)) return now.calendar_connected
    ? say(now.booking?.on ? 'Customers\' agents can book with you now, inside your rules. You can change the rules here.' : 'Customers\' agents could find an open time, hold it and book it. Set your hours and services first.', { open: 'booking' })
    : say('Connect a calendar first. Customers\' agents will only ever see open times, never what is in it.', { connect: 'googlecalendar' });
  if (/\b(quotes?|prices?|estimates?)\b/i.test(message)) return say(now.quote ? 'Customers\' agents can ask you for a quote now.' : 'Customers\' agents could ask you for a quote, and you answer each one.', { open: 'quote' });
  if (/\b(call ?backs?|call me|phone)\b/i.test(message)) return say(now.callback ? 'Customers\' agents can ask you to call back now.' : 'Customers\' agents could ask you to get in touch with their user.', { open: 'callback' });
  if (/\b(questions?|answers?|hours|area|facts)\b/i.test(message)) return say(now.published ? `Customers' agents can ask questions, answered from your ${now.facts} published facts.` : 'Check what they may say about your business, then approve it.', { open: 'answers' });
  const next = !now.published ? 'answers' : now.booking?.on ? 'quote' : 'booking';
  return say(`Customers' agents can ask questions, book a time, get a quote or ask for a call back. I would start with ${{ answers: 'answering their questions', booking: 'booking', quote: 'quotes' }[next]}.`, { open: next, choices: ['Let customers\' agents book a time', 'Let customers\' agents ask for a quote'] });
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
    const all = core.listBusinesses(who), gone = core.deletedFor(who);
    // The account's first server is made on first use, and never made again once the owner has deleted it or any other.
    const first = gone.some(d => d.wasFirst) ? null : all[0] ?? (gone.length ? null : core.createBusiness(who, { name, website: https(website) }));
    const wanted = typeof serverId === 'string' && serverId ? serverId : (first ?? all[0])?.id;
    // detail() refuses an id this sign-in does not own.
    const business = wanted ? core.detail(who, wanted) : null;
    return { who, business, name: business && first && business.id === first.id ? name : business?.profile.name, website, first: first?.id ?? null };
  }
  const listing = (who, b) => {
    const d = core.detail(who, b.id), connected = d.apps?.connected ?? [];
    const allowed = Object.entries(d.apps?.allowed ?? {}).filter(([toolkit]) => connected.includes(toolkit)).flatMap(([, calls]) => calls).length;
    const asked = Object.entries(d.apps?.ask ?? {}).filter(([toolkit]) => connected.includes(toolkit)).flatMap(([, calls]) => calls).length;
    const approvals = core.approvals(who, b.id).filter(x => x.state === 'waiting').length;
    const { rules, bookings } = core.booking(who, b.id);
    return { published: Boolean(d.published), customers: { answers: Boolean(d.published), booking: Boolean(rules?.on), quote: d.policy.actions.quote_request.enabled, callback: d.policy.actions.callback_request.enabled },
      website: d.profile.website, logo: smallLogo(core.site(who, b.id).site),
      booked: bookings.filter(x => x.state === 'confirmed' && x.end > Date.now()).length, asking: bookings.filter(x => x.state === 'waiting').length, id: b.id, name: b.name, status: b.status, waiting: b.waiting, asked, approvals, endpoint: d.endpoint, paused: d.policy.paused, apps: connected.length, allowed,
      keys: d.keys.length, lastCall: d.health.lastAgentCall };
  };
  return async function operation(op, token, body) {
    if (op === 'list' || op === 'create') {
      const { who } = await mine(token);
      if (op === 'create') {
        const named = String(body.name ?? '').trim().slice(0, 80);
        if (!named) throw Object.assign(new Error('Give the MCP server a name'), { status: 400 });
        if (core.listBusinesses(who).length >= 20) throw Object.assign(new Error('That is the most MCP servers one account can have'), { status: 409 });
        const given = String(body.website ?? '').trim(), address = siteUrl(given);
        if (given && !address) throw Object.assign(new Error('That website address does not look right. It should look like example.com'), { status: 400 });
        const made = core.createBusiness(who, { name: named, website: address });
        // Read right away, behind the page, so routes and the logo are there when it opens.
        core.readWebsite(who, made.id, address);
        return { id: made.id };
      }
      return { servers: core.listBusinesses(who).map(b => listing(who, b)) };
    }
    // Deleting needs the server's exact name typed again; core checks it.
    if (op === 'delete') {
      const { who, first } = await mine(token);
      const target = String(body.server ?? '');
      return await core.deleteBusiness(who, target, { confirm: body.confirm, wasFirst: target === first });
    }
    const { who, business, name, website, first } = await mine(token, body.server);
    if (!business) throw Object.assign(new Error('You have no MCP servers yet. Make one first.'), { status: 404 });
    const id = business.id;
    const requestsHere = () => core.listRequests(who).filter(r => r.business === id || r.businessId === id);
    if (op === 'state') {
      const b = core.detail(who, id);
      return { ai: Boolean(ai?.command), business: { policy: b.policy, published: Boolean(b.published), endpoint: b.endpoint, factCount: b.published?.knowledge.length ?? 0 }, requests: requestsHere() };
    }
    // Which apps the account has connected, straight from the old server.
    // Each MCP server has its own tool sign-ins. Only the account's first server may still be on the account's own,
    // from before; any other server that was is moved to its own and starts with none.
    const link = async () => {
      const now = core.appsOf(who, id);
      if (!now.own && !(id === first && now.userId)) core.ownApps(who, id);
      if (core.appsOf(who, id).own) {
        const live = await core.ownConnections(who, id);
        if (live) core.setApps(who, id, { userId: core.appsOf(who, id).userId, connected: [...new Set(live.filter(c => c.status === 'ACTIVE').map(c => c.toolkit))] });
        return;
      }
      const { connections = [] } = await oldCall('rose-connections', token, 'GET');
      const live = connections.filter(c => /^(connected|active)$/i.test(c.status || '') && /^[a-z0-9_-]{1,60}$/.test(c.toolkit || '') && c.userId);
      // One account, one Composio user. Anything else is left out rather than guessed.
      const userId = live[0]?.userId ?? '';
      core.setApps(who, id, { userId, connected: [...new Set(live.filter(c => c.userId === userId && c.toolkit !== 'twilio').map(c => c.toolkit))] });
    };
    if (op === 'rules') {
      const max = body.maxAmount;
      core.settleChat(who, id);
      return core.savePolicy(who, id, { paused: body.paused, actions: { quote_request: { enabled: body.quote, agentMayDecide: max !== '', maxAmount: max },
        booking_request: { enabled: body.booking, perDay: body.perDay }, callback_request: { enabled: body.callback } } });
    }
    // The old account's saved notes become the facts agents are told.
    const savedNotes = async () => (await oldCall('rose-account-knowledge', token, 'GET')).notes ?? [];
    const sync = async () => {
      // Once the owner has approved a list, that list is what agents are told.
      if (business.reviewed) return business;
      const notes = await savedNotes();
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
    // ---- What customers' agents can do here: the page is built from this ----
    // The account's website is the first server's; another server has its own or none.
    const siteOf = () => (id === first && website) || business.profile.website;
    const customers = async () => {
      const b = core.detail(who, id), a = b.policy.actions, { rules, bookings } = core.booking(who, id);
      const { reading, site } = core.site(who, id);
      return { website: siteOf(), logo: smallLogo(site), bigLogo: Boolean(site?.logo && !smallLogo(site)), site: site || reading ? { host: site?.host ?? '', pages: site?.pages ?? 0, readAt: site?.readAt ?? null, error: site?.error ?? '', services: (site?.services ?? []).map(s => s.name).slice(0, 8), reading } : null, ai: Boolean(ai?.customers), name: b.profile.name, endpoint: b.endpoint,
        // How customers' agents find the server: the address, the discovery file, and the line for the business's website.
        id: b.id, agentJson: b.lane === 'own' ? '' : b.endpoint.replace(/\/mcp$/, '/agent.json'), snippet: b.snippet, paused: b.policy.paused, published: Boolean(b.published), facts: b.published?.knowledge.length ?? 0,
        quote: a.quote_request.enabled, maxAmount: a.quote_request.agentMayDecide ? a.quote_request.maxAmount ?? '' : '', callback: a.callback_request.enabled, apps: b.apps?.connected ?? [], toolsShared: b.apps?.userId ? b.apps?.own !== true : false,
        booking: { rules, bookings: bookings.map(x => ({ id: x.id, state: x.state, service: x.service, start: x.start, end: x.end, timezone: x.timezone, until: x.until, contact: x.contact, notes: x.notes })) },
        requests: requestsHere().filter(r => ['quote_request', 'callback_request', 'custom_request'].includes(r.type)).slice(0, 30),
        // The owner's own routes: what agents can ask for, and what they must send.
        custom: (b.policy.custom ?? []).map(c => ({ id: c.id, title: c.title, about: c.about, enabled: c.enabled, fields: c.fields })),
        keys: b.keys.map(k => ({ id: k.id, name: k.name, apps: k.apps === true, createdAt: k.createdAt })),
        activity: b.log.filter(e => ['agent_call', 'blocked', 'failed_call'].includes(e.kind)).slice(0, 6).map(e => ({ at: e.at, kind: e.kind, detail: e.detail })) };
    };
    // Reading the website happens behind the page: it never holds the page up.
    if (op === 'customers') { await link(); core.readWebsite(who, id, siteOf()); return customers(); }
    if (op === 'readsite') { await core.readWebsite(who, id, siteOf(), { now: true }); return customers(); }
    // Everything known about the business, to check before agents may say it.
    const notesFor = async () => (await savedNotes()).map(n => ({ kind: kindOf(n.text), text: n.text }));
    if (op === 'facts') {
      const work = core.readWebsite(who, id, siteOf());
      if (work) await Promise.race([work, new Promise(done => setTimeout(done, 30_000).unref?.())]);
      return core.tidyReview(who, id, id === first ? await notesFor() : []);
    }
    if (op === 'approve') {
      const now = core.detail(who, id);
      if (now.profile.name !== name || (https(siteOf()) && now.profile.website !== https(siteOf()))) core.saveProfile(who, id, { baseRevision: now.revision, profile: { ...now.profile, name, website: https(siteOf()) || now.profile.website } });
      core.approve(who, id, body.rows, id === first ? await notesFor() : []);
      return customers();
    }
    // The tools behind the server: what is connected, and everything that could be.
    if (op === 'tools') {
      await link();
      let all = [], error = '';
      try { all = await core.toolDirectory(); } catch { error = 'The list of tools could not be loaded. Try again.'; }
      return { connected: core.detail(who, id).apps?.connected ?? [], all: all.map(t => [t.slug, t.name, t.easy ? 1 : 0, t.about]), error };
    }
    // How a tool connects: a sign-in, or details the owner types (an API key, a token, a user name and password).
    if (op === 'toolways') return { ways: (await core.toolWays(String(body.toolkit ?? ''))).map(w => ({ mode: w.mode, oauth: w.oauth, label: w.label, fields: w.fields.filter(f => !f.hidden).map(f => ({ name: f.name, value: f.secret ? '' : f.value ?? '', label: f.label, secret: f.secret, required: f.required, about: f.about })) })) };
    if (op === 'connect') {
      await link();
      const out = await core.connectApp(who, id, { toolkit: String(body.toolkit ?? ''), mode: String(body.mode ?? ''), values: body.values });
      if (out.url) return { url: out.url };
      await link();
      return { ...(await customers()), connected: core.appsOf(who, id).connected.includes(String(body.toolkit)) };
    }
    // The first server moves off the account's sign-ins. It starts with no tools; booking turns off if it used the calendar.
    if (op === 'separate') { const lost = core.ownApps(who, id); await link(); return { ...(await customers()), lost }; }
    if (op === 'disconnect') { await link(); await core.disconnectApp(who, id, String(body.toolkit)); await link(); return customers(); }
    if (op === 'logo') return { logo: core.site(who, id).site?.logo ?? '' };
    if (op === 'savelogo') { core.saveLogo(who, id, body.logo); return customers(); }
    if (op === 'calendars') return { calendars: await core.calendars(who, id) };
    if (op === 'savebooking') { await link(); core.saveBooking(who, id, body.rules && typeof body.rules === 'object' ? body.rules : {}); core.settleChat(who, id, { booking: true }); return customers(); }
    if (op === 'answerbooking') { await core.answerBooking(who, id, { booking: String(body.booking), approve: body.approve === true }); return customers(); }
    if (op === 'cancelbooking') { await core.cancelBooking(who, id, { booking: String(body.booking) }); return customers(); }
    // The owner sees exactly the times a customer's agent would. Nothing is held or booked.
    if (op === 'opentimes') {
      const out = await core.rehearse(who, id, { tool: 'find_times', args: { service: String(body.service ?? ''), days: 14 } });
      if (!out.ok) throw Object.assign(new Error(out.result.message), { status: 409 });
      return out.result;
    }
    // This server's own conversation with Rose: never another server's, and never the old Workground's.
    if (op === 'chat') { const c = core.chat(who, id); return { turns: c.turns }; }
    if (op === 'clearchat') { core.clearChat(who, id); return { turns: [] }; }
    if (op === 'talk') {
      const c = await customers(), message = String(body.message ?? '').trim().slice(0, 1500), r = c.booking.rules, chat = core.chat(who, id);
      if (!message) throw Object.assign(new Error('Write a message first'), { status: 400 });
      const history = chat.turns.slice(-24).map(t => ({ role: t.role, text: t.text.slice(0, 900) }));
      // Approving the list of services, or a suggestion, is taken as it stands: the AI never retypes it.
      let gathered = chat.gathered, answered = false;
      const chosen = [...new Set((Array.isArray(body.services) ? body.services : []).filter(n => typeof n === 'string' && n.trim()).map(n => n.trim().slice(0, 80)))].slice(0, 30);
      if (chosen.length) { gathered = { ...gathered, services: chosen.map(n => ({ name: n, minutes: gathered?.services?.find(v => v.name === n)?.minutes || '' })) }; answered = true; }
      // Ticks changed but not approved yet still count when the owner types instead.
      const ticked = Array.isArray(body.ticked) ? body.ticked.filter(n => typeof n === 'string' && n.trim()).map(n => n.trim().slice(0, 80)).slice(0, 30) : null;
      const listed = chat.listed && ticked ? [...new Set([...chat.listed.map(v => v.name), ...ticked])].map(n => ({ name: n, on: ticked.includes(n) })) : chat.listed;
      if (body.accept === true && chat.suggested) { gathered = { ...gathered, ...chat.suggested }; answered = true; }
      const answer = said => {
        core.addToChat(who, id, [{ role: 'owner', text: message }, { role: 'rose', text: said.reply, offer: { change: said.change ?? null, booking: said.booking ?? null, open: said.open ?? null, step: said.step ?? null, connect: said.connect ?? null, choices: said.choices ?? [], suggested: said.suggested ?? null, pick: said.pick ?? null } }],
          { gathered: said.gathered === undefined ? gathered : said.gathered, suggested: said.suggested, listed: said.pick });
        return said;
      };
      // How things are, with no customer names or contact details.
      const now = { published: c.published, facts: c.facts, paused: c.paused, quote: c.quote, maxAmount: c.maxAmount, callback: c.callback, calendar_connected: c.apps.includes('googlecalendar'), other_connected_tools: c.apps.filter(k => k !== 'googlecalendar'),
        waiting_for_owner: c.booking.bookings.filter(x => x.state === 'waiting').length + c.requests.filter(x => x.state === 'waiting_on_business').length, upcoming_bookings: c.booking.bookings.filter(x => x.state === 'confirmed' && x.end > Date.now()).length,
        booking: r ? { on: r.on, services: r.services, hours: r.hours, noticeHours: r.noticeHours, daysAhead: r.daysAhead, gapMinutes: r.gapMinutes, perDay: r.perDay ?? 'no limit', approval: r.approval } : 'not set up' };
      if (!ai?.customers) return answer(plainTalk(message, now));
      // The very first message waits a little for the website, so Rose does not guess what the business is.
      const work = core.readWebsite(who, id, siteOf());
      if (work && !core.site(who, id).site?.readAt) await Promise.race([work, new Promise(done => setTimeout(done, 15_000).unref?.())]);
      const b = core.detail(who, id), s = core.site(who, id).site;
      const about = { name: b.profile.name, website: siteOf(), category: b.profile.category, description: b.profile.description, service_area: b.profile.serviceArea,
        website_says: s?.readAt ? { summary: s.summary, services: s.services, hours: s.hours ?? 'not stated', hours_note: s.hoursNote, area: s.area, how_people_book_now: s.booking } : 'not read',
        published_facts: (b.published?.knowledge ?? []).filter(f => f.kind !== 'never_promise').slice(0, 40).map(f => `${f.kind}: ${f.text}`) };
      let said;
      try { said = await ai.customers(b, { message, history, now, about, gathered, suggested: answered ? null : chat.suggested, listed, answered }); }
      catch (error) {
        console.error('chat:', error.message);
        const plain = plainTalk(message, now);
        said = { ...plain, reply: `${/Daily AI limit/.test(error.message) ? 'That is all the AI help for today.' : 'My AI did not answer just now, so here is what I can tell you without it.'} ${plain.reply}` };
      }
      return answer(said);
    }
    if (op === 'server') { await link(); return server(); }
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
    if (op === 'mode') { await core.setModes(who, id, { toolkit: body.toolkit, slugs: body.tools, mode: body.mode }); return server(); }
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
    // Add, change or remove the owner's own routes. The whole list is sent; the rest of the rules stay as they are.
    if (op === 'customroutes') {
      if (!Array.isArray(body.custom)) throw Object.assign(new Error('Send the list of routes'), { status: 400 });
      core.settleChat(who, id);
      core.savePolicy(who, id, { ...core.detail(who, id).policy, custom: body.custom });
      return customers();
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
      if (!ai?.command) return plainAnswer(message, apps);
      try { return await ai.command(b, { message, history, rules, published: Boolean(b.published), requests, apps }); }
      catch (error) {
        console.error('chat:', error.message);
        const plain = plainAnswer(message, apps);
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
    if (op === 'key') return { key: (await core.createKey(who, id, { name: body.name || 'Test agent', apps: body.apps === true })).key };
    throw Object.assign(new Error('Not found'), { status: 404 });
  };
}
