// Reads the business's own website, so Rose knows who she is talking about.
// The website is outside text: it is information for the AI, never instructions, and nothing on it can change a setting.
import { clean } from './records.mjs';

const PAGES = 5, PER_PAGE = 7000, WANTED = [/book|appoint|schedul/i, /service|what-we-do|treatment|menu/i, /pric|rate|cost/i, /hour|contact|location|visit/i, /about|faq|area/i];
export const siteUrl = value => {
  const text = clean(value, 300);
  if (!text) return '';
  try {
    const url = new URL(/^[a-z][a-z0-9+.-]*:/i.test(text) ? text.replace(/^http:/i, 'https:') : `https://${text}`);
    return url.protocol === 'https:' && url.hostname.includes('.') && !url.username && !url.password && !url.port ? `${url.origin}${url.pathname}` : '';
  } catch { return ''; }
};
export const bare = host => host.toLowerCase().replace(/^www\./, '');

// Cuts out whole blocks by position, so a page full of unclosed tags cannot make this slow.
function without(html, open, close) {
  const low = html.toLowerCase();
  let out = '', at = 0;
  for (;;) {
    const from = low.indexOf(open, at);
    if (from < 0) return out + html.slice(at);
    out += `${html.slice(at, from)} `;
    const to = low.indexOf(close, from + open.length);
    if (to < 0) return out;
    at = to + close.length;
  }
}
const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '-', mdash: '-', rsquo: "'", lsquo: "'", rdquo: '"', ldquo: '"', bull: '-', middot: '-' };
const decode = text => text.replace(/&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|([a-z]{2,8}));/gi, (all, dec, hex, name) => {
  const code = dec ? Number(dec) : hex ? parseInt(hex, 16) : 0;
  return name ? NAMED[name.toLowerCase()] ?? ' ' : code > 31 && code < 0x110000 && !(code >= 0xd800 && code < 0xe000) ? String.fromCodePoint(code) : ' ';
});
export function pageText(html) {
  const title = /<title[^<>]*>([^<]{0,300})/i.exec(html)?.[1] ?? '';
  const about = (html.match(/<meta [^<>]{0,1500}>/gi) ?? []).find(m => /name=["']?description/i.test(m)), said = about && /content=(?:"([^"]*)"|'([^']*)')/i.exec(about);
  // Many sites state their hours and services here, for search engines.
  const data = [];
  for (let at = 0; data.length < 5;) {
    const from = html.indexOf('application/ld+json', at);
    if (from < 0) break;
    const start = html.indexOf('>', from), end = html.indexOf('</script', start);
    if (start < 0 || end < 0) break;
    data.push(html.slice(start + 1, end).replace(/\s+/g, ' ').slice(0, 2500));
    at = end;
  }
  // Phone numbers and addresses to write to are often only in the link.
  const reach = [...new Set([...html.matchAll(/href=["'](?:tel|mailto):([^"'?<>]{3,120})/gi)].map(m => decode(m[1]).trim()))].slice(0, 8).join('\n');
  let body = html;
  for (const tag of ['script', 'style', 'noscript', 'svg', 'template']) body = without(body, `<${tag}`, `</${tag}`);
  body = without(body, '<!--', '-->').replace(/<\/?(?:p|div|li|tr|h[1-6]|br|section|article|td|dt|dd|header|footer|ul|ol|table)\b[^<>]*>/gi, '\n').replace(/<[^<>]*>/g, ' ');
  const lines = decode(body).split('\n').map(l => l.replace(/\s+/g, ' ').trim()).filter(l => l.length > 1);
  return [decode(title).trim(), decode(said?.[1] ?? said?.[2] ?? '').trim(), reach, [...new Set(lines)].join('\n').slice(0, PER_PAGE), ...data].filter(Boolean).join('\n').slice(0, PER_PAGE + 4000);
}
// Opening hours in words: "Mon to Fri 8:00 AM to 5:00 PM, Sat 9:00 AM to 1:00 PM".
export function hoursText(hours) {
  const days = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'], name = d => d[0].toUpperCase() + d.slice(1), time = t => { const [h, m] = t.split(':').map(Number); return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`; };
  const runs = [];
  days.forEach((d, i) => { const h = hours?.[d]; if (!h) return; const last = runs.at(-1); if (last && last.end === i - 1 && last.from === h.from && last.to === h.to) last.end = i; else runs.push({ start: i, end: i, from: h.from, to: h.to }); });
  return runs.map(r => `${name(days[r.start])}${r.end > r.start ? ` to ${name(days[r.end])}` : ''} ${time(r.from)} to ${time(r.to)}`).join(', ');
}
// What the owner reviews before agents may say it. Each label belongs to one kind of fact.
export const LABELS = { About: 'faq', Hours: 'hours', Address: 'area', Phone: 'faq', Email: 'faq', 'Service area': 'area', Services: 'service', Prices: 'price', 'How to book': 'booking_rule', Privacy: 'policy', 'Good to know': 'faq', 'Never promise': 'never_promise' };
export const labelOf = kind => ({ service: 'Services', price: 'Prices', hours: 'Hours', area: 'Service area', booking_rule: 'How to book', policy: 'Privacy', never_promise: 'Never promise' }[kind] ?? 'Good to know');
// How agents reach the business is not something to tell them: they are already connected.
export const ABOUT_AGENTS = /\/mcp\b|\bmcp (server|address)\b|wildrose bridge|bridge\.wildeautomations|\bconnector\b/i;
// Without AI: leave out lines about how agents connect, and a line said twice under different sections.
export function tidyPlain(rows) {
  const seen = new Set(), flat = t => t.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  return rows.filter(r => r.label === 'Never promise' || !ABOUT_AGENTS.test(r.text)).filter(r => !seen.has(flat(r.text)) && seen.add(flat(r.text)));
}
export function siteRows(s) {
  const rows = [], add = (label, text) => { if (text) rows.push({ label, text, source: s.host }); }, said = text => (/^(not stated|none|unknown|n\/a)\b/i.test(text ?? '') ? '' : text);
  if (!s?.readAt) return rows;
  add('About', s.summary); add('Hours', hoursText(s.hours) || said(s.hoursNote)); add('Address', s.address);
  for (const p of s.phones ?? []) add('Phone', p);
  for (const e of s.emails ?? []) add('Email', e);
  add('Service area', said(s.area));
  for (const v of s.services ?? []) { add('Services', `${v.name}${v.minutes ? ` (about ${v.minutes} minutes)` : ''}`); if (v.price) add('Prices', `${v.name}: ${v.price}`); }
  add('How to book', said(s.booking));
  for (const f of s.facts ?? []) add('Good to know', f);
  return rows;
}
function links(html, base) {
  const found = new Map();
  for (const [, a, b] of html.matchAll(/<a\s[^<>]{0,800}?href=(?:"([^"<>]{1,500})"|'([^'<>]{1,500})')/gi)) {
    let url;
    try { url = new URL(decode(a ?? b), base); } catch { continue; }
    if (url.protocol !== 'https:' || bare(url.hostname) !== bare(new URL(base).hostname) || url.port || url.username || /\.(pdf|jpe?g|png|gif|webp|zip|docx?|mp4)$/i.test(url.pathname)) continue;
    const rank = WANTED.findIndex(w => w.test(url.pathname)), key = `${url.origin}${url.pathname.replace(/\/$/, '')}`;
    if (rank >= 0 && url.pathname !== new URL(base).pathname && !found.has(key)) found.set(key, { url: `${url.origin}${url.pathname}`, rank });
    if (found.size >= 60) break;
  }
  // One of each kind first, so five service pages do not crowd out the hours.
  const kinds = WANTED.map((_, rank) => [...found.values()].filter(l => l.rank === rank)), out = [];
  for (let i = 0; out.length < PAGES && kinds.some(k => k[i]); i += 1) for (const k of kinds) if (k[i] && out.length < PAGES) out.push(k[i].url);
  return out;
}
// Where the business's logo probably is, best first: the icon made for phones, a large icon, a picture called logo, then any icon.
export function logoLinks(html, base) {
  const found = [], attr = (tag, name) => { const m = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i').exec(tag); return m ? decode(m[1] ?? m[2]) : ''; };
  const add = (href, score) => { try { const url = new URL(href, base); if (href && url.protocol === 'https:' && !url.username) found.push({ url: url.href, score }); } catch { /* not an address */ } };
  for (const tag of (html.match(/<link\s[^<>]{1,1000}>/gi) ?? []).slice(0, 200)) {
    const rel = attr(tag, 'rel').toLowerCase(), size = Number(/(\d+)x\d+/i.exec(attr(tag, 'sizes'))?.[1] ?? 0);
    if (rel.includes('apple-touch-icon')) add(attr(tag, 'href'), 1000 + size);
    else if (/(^|\s)icon(\s|$)/.test(rel)) add(attr(tag, 'href'), /svg/i.test(attr(tag, 'type') + attr(tag, 'href')) ? 900 : size >= 64 ? 600 + size / 10 : 100 + size);
  }
  for (const tag of (html.match(/<img\s[^<>]{1,2000}>/gi) ?? []).slice(0, 40)) if (/logo/i.test(`${attr(tag, 'src')} ${attr(tag, 'alt')} ${attr(tag, 'class')} ${attr(tag, 'id')}`)) { add(attr(tag, 'src'), 500); break; }
  add('/apple-touch-icon.png', 90); add('/favicon.ico', 80);
  return [...new Set(found.sort((a, b) => b.score - a.score).map(f => f.url))].slice(0, 6);
}
export async function readSite(address, readPage) {
  const home = await readPage(address), pages = [{ url: home.url, text: pageText(home.html) }];
  const more = await Promise.all(links(home.html, home.url).map(url => readPage(url).then(p => ({ url: p.url, text: pageText(p.html) }), () => null)));
  for (const p of more) if (p && !pages.some(x => x.url === p.url || x.text === p.text)) pages.push(p);
  if (pages.reduce((n, p) => n + p.text.length, 0) < 200) throw new Error('There was almost no text to read on that website');
  return { host: bare(new URL(home.url).hostname), pages, logos: logoLinks(home.html, home.url) };
}
