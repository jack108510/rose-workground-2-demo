// Stands in for the server so the screens run as a static page. Uses the same request and record rules.
import { apply, createRequest, FINAL } from './requests.mjs';
import { fail, normalizePolicy, normalizeProfile } from './records.mjs';

window.DEMO = true;
const KEY = 'rose-workground-2-demo';
const empty = () => ({ businesses: [], requests: [] });
const load = () => { try { return JSON.parse(localStorage.getItem(KEY)) || empty(); } catch { return empty(); } };

function handle(path, body) {
  const data = load();
  const [area, id, verb] = path.split('/');
  const find = key => data.businesses.find(b => b.id === key) || fail(404, 'not_found', 'Business not found');
  const settle = request => {
    if (FINAL.has(request.state) || Date.now() < request.expiresAt) return request;
    return apply(find(request.businessId).policy, request, { action: 'expire', actor: 'system', version: request.version }, Date.now());
  };
  data.requests = data.requests.map(settle);
  const view = b => {
    const waiting = data.requests.filter(r => r.businessId === b.id && r.state === 'waiting_on_business').length;
    return { ...b, waiting, status: b.policy.paused ? 'paused' : waiting ? 'needs attention' : b.published ? 'live' : 'draft',
      unpublishedChanges: Boolean(b.published) && b.revision !== b.published.revision };
  };
  const current = () => { if (body.baseRevision !== find(id).revision) fail(409, 'stale_version', 'This business changed somewhere else. Reload.'); };
  let result = {};
  if (area === 'logout') { localStorage.removeItem(KEY); return result; }
  if (area === 'me') return result;
  if (area === 'businesses' && !body) return id ? view(find(id)) : data.businesses.map(view);
  if (area === 'businesses' && !id) {
    const business = { id: crypto.randomUUID(), profile: normalizeProfile(body), policy: normalizePolicy(), revision: 1, published: null };
    data.businesses.push(business);
    result = view(business);
  } else if (area === 'businesses') {
    const business = find(id);
    if (verb === 'profile') { current(); business.profile = normalizeProfile(body.profile); business.revision += 1; }
    if (verb === 'policy') business.policy = normalizePolicy(body);
    if (verb === 'publish') { current(); business.published = body.publish === false ? null : { ...business.profile, revision: business.revision, publishedAt: new Date().toISOString() }; }
    if (verb === 'test-request') {
      result = { ...createRequest(business.policy, { businessId: id, type: body.type, details: body.details }, Date.now()), test: true };
      data.requests.push(result);
    } else result = view(business);
  } else if (area === 'requests' && !body) {
    result = data.requests.map(r => ({ ...r, businessName: find(r.businessId).profile.name })).reverse();
  } else if (area === 'requests') {
    const index = data.requests.findIndex(r => r.id === id);
    if (index < 0) fail(404, 'not_found', 'Request not found');
    const request = data.requests[index];
    const { asCustomer, ...move } = body;
    result = data.requests[index] = apply(find(request.businessId).policy, request, { ...move, actor: asCustomer ? 'customer' : 'business' }, Date.now());
  }
  localStorage.setItem(KEY, JSON.stringify(data));
  return result;
}

window.fetch = async (url, options) => {
  try {
    const result = handle(String(url).replace(/^\/api\//, ''), options?.body && JSON.parse(options.body));
    return new Response(JSON.stringify(result), { status: 200 });
  } catch (error) {
    return new Response(JSON.stringify({ error: error.message }), { status: error.status || 400 });
  }
};
