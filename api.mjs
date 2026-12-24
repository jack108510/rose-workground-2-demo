// The signed-in screens' API. Shared with the browser demo.
import { fail } from './records.mjs';

const ACTIONS = { profile: 'saveProfile', knowledge: 'saveKnowledge', policy: 'savePolicy', publish: 'publish', connections: 'saveConnections',
  ping: 'ping', 'check-own': 'checkOwn', verify: 'verifyDomain', keys: 'createKey', 'revoke-key': 'revokeKey', clone: 'clone',
  billing: 'saveBilling', 'run-tests': 'runTests', rehearse: 'rehearse' };

export async function handle(core, who, method, [area, id, verb], body) {
  if (method === 'GET') {
    if (area === 'me') return { email: who.email, role: who.role };
    if (area === 'businesses') return id ? core.detail(who, id) : core.listBusinesses(who);
    if (area === 'requests' && !id) return core.listRequests(who);
  }
  if (method === 'POST') {
    if (area === 'businesses' && !id) return core.createBusiness(who, body);
    if (area === 'businesses' && Object.hasOwn(ACTIONS, verb)) return core[ACTIONS[verb]](who, id, body);
    if (area === 'requests' && id) return core.act(who, id, body);
  }
  return fail(404, 'not_found', 'Not found');
}
