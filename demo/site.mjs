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
  let body = html;
  for (const tag of ['script', 'style', 'noscript', 'svg', 'template']) body = without(body, `<${tag}`, `</${tag}`);
  body = without(body, '<!--', '-->').replace(/<\/?(?:p|div|li|tr|h[1-6]|br|section|article|td|dt|dd|header|footer|ul|ol|table)\b[^<>]*>/gi, '\n').replace(/<[^<>]*>/g, ' ');
  const lines = decode(body).split('\n').map(l => l.replace(/\s+/g, ' ').trim()).filter(l => l.length > 1);
  return [decode(title).trim(), decode(said?.[1] ?? said?.[2] ?? '').trim(), [...new Set(lines)].join('\n').slice(0, PER_PAGE), ...data].filter(Boolean).join('\n').slice(0, PER_PAGE + 4000);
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
export async function readSite(address, readPage) {
  const home = await readPage(address), pages = [{ url: home.url, text: pageText(home.html) }];
  const more = await Promise.all(links(home.html, home.url).map(url => readPage(url).then(p => ({ url: p.url, text: pageText(p.html) }), () => null)));
  for (const p of more) if (p && !pages.some(x => x.url === p.url || x.text === p.text)) pages.push(p);
  if (pages.reduce((n, p) => n + p.text.length, 0) < 200) throw new Error('There was almost no text to read on that website');
  return { host: bare(new URL(home.url).hostname), pages };
}
