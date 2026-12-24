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
    if (op === 'publish') {
      const { notes = [] } = await oldCall('rose-account-knowledge', token, 'GET');
      const knowledge = {};
      for (const item of notes) (knowledge[kindOf(item.text)] ??= []).push(item.text.replaceAll('\n', ' '));
      const saved = core.saveProfile(who, id, { baseRevision: business.revision, profile: { ...business.profile, name, website: https(website) } });
      const facts = core.saveKnowledge(who, id, { baseRevision: saved.revision, knowledge: Object.fromEntries(Object.entries(knowledge).map(([k, v]) => [k, v.join('\n')])) });
      return core.publish(who, id, { baseRevision: facts.revision });
    }
    if (op === 'test') {
      const reply = core.rehearse(who, id, { tool: 'send_request', args: { type: 'quote_request', details: { service: 'Drain clearing', location: 'Edmonton',
        contact: { name: 'Test Customer', email: 'test@example.com' }, contact_consent: true } } });
      if (!reply.ok) throw Object.assign(new Error(reply.result.message), { status: 409 });
      return reply.result;
    }
    if (op === 'act') return core.act(who, body.id, body);
    if (op === 'key') return { key: (await core.createKey(who, id, { name: 'Test agent' })).key };
    throw Object.assign(new Error('Not found'), { status: 404 });
  };
}
