// What the two additions can do. The old account is the sign-in, and each one gets one business record here.
const kindOf = text => (/\$\s?\d/.test(text) ? 'price' : /\b(open|closed|hours|am|pm)\b/i.test(text) ? 'hours' : /\b(serve|area)\b/i.test(text) ? 'area' : 'faq');
const https = website => (/^https:\/\//.test(website) ? website : '');

export function agentOperations(core, oldCall) {
  async function mine(token) {
    const account = await oldCall('rose-account-dashboard', token, 'POST');
    const address = account.account?.email || account.email;
    if (!address) throw Object.assign(new Error('Sign in again'), { status: 401 });
    const who = { email: address, agency: `old:${address}`, role: 'owner' };
    const found = core.listBusinesses(who)[0];
    const name = account.business?.businessName || account.customer?.businessName || 'My business';
    const website = account.customer?.website || account.business?.website || '';
    const business = found ? core.detail(who, found.id) : core.createBusiness(who, { name, website: https(website) });
    return { who, business, name, website };
  }
  return async function operation(op, token, body) {
    const { who, business, name, website } = await mine(token);
    const id = business.id;
    if (op === 'state') {
      const b = core.detail(who, id);
      return { business: { policy: b.policy, published: Boolean(b.published), endpoint: b.endpoint, factCount: b.published?.knowledge.length ?? 0 }, requests: core.listRequests(who) };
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
    if (op === 'test') {
      // Before the first publish a test still needs the saved prices.
      if (!core.detail(who, id).published) await sync();
      const type = ['booking_request', 'callback_request'].includes(body.type) ? body.type : 'quote_request';
      const reply = core.rehearse(who, id, { tool: 'send_request', args: { type, details: { service: 'Drain clearing', location: 'Edmonton', date: '2030-01-04', preferred_time: 'Friday', reason: 'Test call',
        contact: { name: 'Test Customer', email: 'test@example.com' }, contact_consent: true } } });
      if (!reply.ok) throw Object.assign(new Error(reply.result.message), { status: 409 });
      return reply.result;
    }
    if (op === 'act') return core.act(who, body.id, body);
    if (op === 'key') return { key: (await core.createKey(who, id, { name: 'Test agent' })).key };
    throw Object.assign(new Error('Not found'), { status: 404 });
  };
}
