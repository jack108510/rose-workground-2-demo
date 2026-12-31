// Booking for customers' agents: find a time, hold it, confirm it, cancel it, inside the owner's rules.
// A customer's agent never names a calendar, an event or an app call. It only sees times and its own bookings.
// The owner turning booking on is what permits the four calendar calls in calendarFor(), and nothing else.
import { clean, fail } from './records.mjs';

const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
export const HOLD_MS = 10 * MIN;
const OWNER_MS = 24 * HOUR;
const MAX_HOLDS = 3;       // open holds per agent key
const STUCK_MS = 2 * MIN;  // a confirm that never finished may be picked up again after this
const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

// ---- time zones, without a library ----
const parts = new Map();
function local(ms, timezone) {
  if (!parts.has(timezone)) parts.set(timezone, new Intl.DateTimeFormat('en-CA', { timeZone: timezone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }));
  const p = Object.fromEntries(parts.get(timezone).formatToParts(ms).map(x => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}`, wall: Date.UTC(+p.year, p.month - 1, +p.day, +p.hour, +p.minute, +p.second) };
}
const offset = (ms, timezone) => local(ms, timezone).wall - Math.floor(ms / 1000) * 1000;
// Wall clock to an instant. Null for a time that does not exist, on the night the clocks go forward.
export function instant(date, time, timezone) {
  const wall = Date.parse(`${date}T${time}:00Z`);
  if (!Number.isFinite(wall)) return null;
  let ms = wall - offset(wall, timezone);
  ms = wall - offset(ms, timezone);
  const back = local(ms, timezone);
  return back.date === date && back.time === time ? ms : null;
}
export function iso(ms, timezone) {
  const off = offset(ms, timezone) / MIN, abs = Math.abs(off), two = n => String(n).padStart(2, '0'), at = local(ms, timezone);
  return `${at.date}T${at.time}:00${off < 0 ? '-' : '+'}${two(Math.floor(abs / 60))}:${two(abs % 60)}`;
}
const nextDate = (date, n = 1) => new Date(Date.parse(`${date}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
const realDate = date => /^\d{4}-\d{2}-\d{2}$/.test(date ?? '') && Number.isFinite(Date.parse(`${date}T00:00:00Z`)) && nextDate(date, 0) === date;

// ---- the owner's rules. Nothing is filled in for them: a missing rule is an error, not a default. ----
export function normalizeBooking(input = {}) {
  const need = (ok, message) => { if (!ok) fail(400, 'invalid', message); };
  const whole = (value, min, max, message) => { need(value !== '' && value !== null && value !== undefined && Number.isInteger(Number(value)) && Number(value) >= min && Number(value) <= max, message); return Number(value); };
  const calendarId = clean(input.calendarId, 300), timezone = clean(input.timezone, 60);
  need(calendarId, 'Pick which calendar bookings go in');
  try { new Intl.DateTimeFormat('en', { timeZone: timezone || 'none' }); } catch { fail(400, 'invalid', 'Pick your time zone'); }
  const names = new Set();
  const services = (Array.isArray(input.services) ? input.services : []).slice(0, 30).map(s => {
    const name = clean(s?.name, 80);
    need(name, 'Each service needs a name');
    need(!names.has(name.toLowerCase()), `"${name}" is listed twice`);
    names.add(name.toLowerCase());
    return { name, minutes: whole(s.minutes, 5, 720, `Say how many minutes "${name}" takes, from 5 to 720`) };
  });
  need(services.length, 'Add at least one service customers can book');
  const hours = {};
  for (const day of DAYS) {
    const h = input.hours?.[day];
    if (!h) continue;
    need(/^([01]\d|2[0-3]):[0-5]\d$/.test(h.from) && /^([01]\d|2[0-3]):[0-5]\d$/.test(h.to) && h.from < h.to, 'Each open day needs a start time before its end time');
    hours[day] = { from: h.from, to: h.to };
  }
  need(Object.keys(hours).length, 'Pick at least one open day');
  need(['auto', 'ask'].includes(input.approval), 'Say whether bookings go straight in or wait for your OK');
  return { on: input.on === true, calendarId, calendarName: clean(input.calendarName, 120), timezone, services, hours, approval: input.approval,
    noticeHours: whole(input.noticeHours, 0, 720, 'Say how many hours of notice you need, from 0 to 720'),
    daysAhead: whole(input.daysAhead, 1, 80, 'Say how many days ahead customers can book, from 1 to 80'),
    gapMinutes: whole(input.gapMinutes, 0, 240, 'Say how many minutes you need between bookings, from 0 to 240'),
    ...(input.perDay === '' || input.perDay === null || input.perDay === undefined ? {} : { perDay: whole(input.perDay, 1, 200, 'The most bookings in a day must be from 1 to 200') }) };
}

// ---- the calendar. The only place that touches it, and only through these four calls. ----
export function calendarFor(tools, userId, toolkit = 'googlecalendar') {
  const run = async (slug, args) => {
    if (!tools) fail(503, 'unavailable', 'The calendar is not available right now');
    let out;
    try { out = await tools.run({ userId, toolkit, slug, args }); } catch { fail(502, 'calendar_failed', 'The calendar did not answer'); }
    if (!out.ok) fail(502, 'calendar_failed', 'The calendar refused that');
    const data = out.data ?? {};
    return data.response_data ?? data;
  };
  return {
    // Anything but a clear answer for this exact calendar is a failure. An unclear calendar is never treated as free.
    async busy(calendarId, from, to) {
      const data = await run('GOOGLECALENDAR_FREE_BUSY_QUERY', { items: [calendarId], timeMin: new Date(from).toISOString(), timeMax: new Date(to).toISOString(), timeZone: 'UTC' });
      const all = data.calendars ?? {}, keys = Object.keys(all), found = all[calendarId] ?? (keys.length === 1 ? all[keys[0]] : null);
      if (!found || found.errors?.length || !Array.isArray(found.busy)) fail(502, 'calendar_failed', 'The calendar could not be checked');
      return found.busy.map(x => {
        const span = { start: Date.parse(x.start), end: Date.parse(x.end) };
        if (!Number.isFinite(span.start) || !Number.isFinite(span.end)) fail(502, 'calendar_failed', 'The calendar could not be checked');
        return span;
      });
    },
    // Nobody is invited or emailed: the contact details came from an agent and have not been checked.
    async add(rules, booking) {
      const wall = ms => iso(ms, rules.timezone).slice(0, 19);
      const data = await run('GOOGLECALENDAR_CREATE_EVENT', { calendar_id: rules.calendarId, summary: `${booking.service} - ${booking.contact.name}`,
        description: [`Booked through Rose by a customer's agent.`, `Name: ${booking.contact.name}`, booking.contact.email && `Email: ${booking.contact.email}`, booking.contact.phone && `Phone: ${booking.contact.phone}`, booking.notes && `Notes: ${booking.notes}`, `Booking: ${booking.id}`].filter(Boolean).join('\n').replace(/[<>]/g, ''),
        start_datetime: wall(booking.start), end_datetime: wall(booking.end), timezone: rules.timezone, transparency: 'opaque', visibility: 'private',
        send_updates: 'none', exclude_organizer: true, create_meeting_room: false, extended_properties: { private: { rose_booking: booking.id } } });
      const id = clean(data.id ?? data.event?.id, 300);
      if (!id) fail(502, 'calendar_failed', 'The calendar did not confirm that');
      return id;
    },
    // After an unclear answer: did our event make it in?
    async find(calendarId, booking) {
      const data = await run('GOOGLECALENDAR_EVENTS_LIST', { calendarId, privateExtendedProperty: `rose_booking=${booking.id}`, timeMin: new Date(booking.start - DAY).toISOString(), timeMax: new Date(booking.end + DAY).toISOString(), singleEvents: true, maxResults: 5 });
      const items = data.items ?? data.events;
      if (!Array.isArray(items)) fail(502, 'calendar_failed', 'The calendar could not be checked');
      // Checked again here, in case the filter is ever ignored.
      return items.find(e => e.status !== 'cancelled' && (e.extendedProperties?.private?.rose_booking === booking.id || String(e.description ?? '').includes(`Booking: ${booking.id}`)))?.id ?? null;
    },
    remove: (calendarId, eventId) => run('GOOGLECALENDAR_DELETE_EVENT', { calendar_id: calendarId, event_id: eventId, send_updates: 'none' }),
    async list() {
      const data = await run('GOOGLECALENDAR_LIST_CALENDARS', { min_access_role: 'writer' });
      const items = data.calendars ?? data.items;
      if (!Array.isArray(items)) fail(502, 'calendar_failed', 'The calendars could not be listed');
      return items.map(c => ({ id: clean(c.id, 300), name: clean(c.summaryOverride || c.summary || c.id, 120), timezone: clean(c.timeZone, 60), main: c.primary === true })).filter(c => c.id);
    },
  };
}

// ---- the desk: one per core ----
export function createDesk({ repo, tools, clock, uid, log }) {
  const calendar = b => {
    if (!b.apps?.connected.includes('googlecalendar')) fail(503, 'unavailable', 'This business has no calendar connected right now');
    return calendarFor(tools, b.apps.userId);
  };
  const rulesOf = b => (b.booking?.on ? b.booking : fail(403, 'action_disabled', 'This business does not take bookings here'));
  // A hold runs out by itself, and so does a booking the owner never answered.
  const fresh = x => ((x.state === 'held' && clock() >= x.until) || (x.state === 'waiting' && clock() >= x.until) ? { ...x, state: 'expired' } : x);
  const all = id => repo.all('bookings').map(([, x]) => fresh(x)).filter(x => x.business === id);
  const TAKING = ['held', 'confirming', 'waiting', 'confirmed', 'cancelling'];
  const put = x => { repo.put('bookings', x.id, x); return x; };
  const serviceOf = (rules, name) => rules.services.find(s => s.name.toLowerCase() === clean(name, 80).toLowerCase())
    ?? fail(400, 'invalid', `Pick one of these services: ${rules.services.map(s => s.name).join(', ')}`);

  // Is this start inside the owner's rules? The same check runs for listing, holding and confirming.
  function allowed(rules, start, minutes) {
    const at = local(start, rules.timezone), end = start + minutes * MIN, stop = local(end, rules.timezone);
    const open = rules.hours[DAYS[new Date(`${at.date}T00:00:00Z`).getUTCDay()]];
    return Boolean(open) && at.time >= open.from && stop.date === at.date && stop.time <= open.to
      && start >= clock() + rules.noticeHours * HOUR && start <= clock() + rules.daysAhead * DAY;
  }
  const clash = (rules, spans, start, end) => { const gap = rules.gapMinutes * MIN; return spans.some(x => start < x.end + gap && end + gap > x.start); };
  // Our own bookings count before the calendar shows them.
  // One owner can run several servers on one calendar, so theirs count together.
  const ours = (b, calendarId) => repo.all('bookings').map(([, x]) => fresh(x)).filter(x => x.agency === b.agency && x.calendarId === calendarId && TAKING.includes(x.state));
  const dayFull = (b, rules, taken, start) => rules.perDay !== undefined && taken.filter(x => x.business === b.id && local(x.start, rules.timezone).date === local(start, rules.timezone).date).length >= rules.perDay;
  const shown = (b, x) => ({ booking_id: x.id, status: { confirming: 'being_confirmed', cancelling: 'being_cancelled', waiting: 'waiting_for_business' }[x.state] ?? x.state, service: x.service,
    start: iso(x.start, x.timezone), end: iso(x.end, x.timezone), timezone: x.timezone, ...(x.state === 'held' || x.state === 'waiting' ? { held_until: iso(x.until, x.timezone) } : {}),
    next: { held: 'Ask your user to agree to this exact time, then call confirm_booking. The hold ends by itself.', waiting: 'The business must approve this one. Tell your user it is not booked yet, and check get_booking later.',
      confirmed: 'Booked. Give your user the time and booking_id.', expired: 'This ran out and is not booked. Use find_times again.', denied: 'The business said no. It is not booked.', cancelled: 'Cancelled.',
      confirming: 'Not certain yet. Call confirm_booking again in two minutes; it will not book twice.', cancelling: 'Not certain yet. Call cancel_booking again.' }[x.state] });
  function mine(b, caller, id) {
    const x = repo.get('bookings', clean(id, 80));
    // Someone else's booking looks the same as a missing one.
    if (!x || x.business !== b.id || x.keyId !== caller.keyId) fail(404, 'not_found', 'Booking not found');
    return fresh(x);
  }
  const contactOf = args => {
    const c = args.contact && typeof args.contact === 'object' ? args.contact : {}, one = (v, n) => clean(typeof v === 'string' ? v : '', n).replace(/\s+/g, ' ');
    const contact = { name: one(c.name, 100), email: one(c.email, 200), phone: one(c.phone, 40) };
    if (!contact.name || !(contact.email || contact.phone)) fail(400, 'invalid', 'Missing: contact {name, and email or phone}');
    if (args.contact_consent !== true) fail(400, 'invalid', 'Missing: contact_consent true, once your user agrees to share these details');
    return contact;
  };

  // Puts a booking in the calendar. Safe to repeat: it looks for its own event before making one.
  async function write(b, x, retry) {
    let cal;
    try { cal = calendar(b); } catch (error) { if (!retry) put({ ...x, state: x.before }); throw error; }
    const rules = { ...b.booking, calendarId: x.calendarId, timezone: x.timezone };
    const done = eventId => { log(b.id, 'audit', `booked ${x.service}`); return put({ ...repo.get('bookings', x.id), state: 'confirmed', eventId }); };
    if (retry) { const there = await cal.find(x.calendarId, x); if (there) return done(there); }
    const release = () => put({ ...repo.get('bookings', x.id), state: 'expired' });
    // The owner may have put something there since the hold.
    let spans;
    try { spans = await cal.busy(x.calendarId, x.start - 4 * HOUR, x.end + 4 * HOUR); }
    catch (error) { put({ ...x, state: x.before }); throw error; } // nothing was written, so it can simply be tried again
    if (clash(rules, spans, x.start, x.end)) { release(); fail(409, 'taken', 'That time was just taken. Use find_times again'); }
    try { return done(await cal.add(rules, x)); }
    catch (error) {
      // It may or may not have been written. Look; if that is unclear too, keep the time and let a later try settle it.
      const there = await cal.find(x.calendarId, x).catch(() => null);
      if (there) return done(there);
      throw error;
    }
  }

  const TOOLS = {
    find_times: { description: 'Open appointment times for one service. Get the services from get_business. Nothing is reserved until hold_time.', input: { service: 'string', from_date: 'string', days: 'number' }, required: ['service'],
      run: async ({ b, args }) => {
        const rules = rulesOf(b), service = serviceOf(rules, args.service), today = local(clock(), rules.timezone).date;
        if (args.from_date !== undefined && !realDate(args.from_date)) fail(400, 'invalid', 'from_date must be YYYY-MM-DD');
        const first = args.from_date > today ? args.from_date : today, days = Math.min(14, Math.max(1, Math.floor(Number(args.days)) || 7));
        const starts = [];
        for (let i = 0; i < days; i += 1) {
          const date = nextDate(first, i), open = rules.hours[DAYS[new Date(`${date}T00:00:00Z`).getUTCDay()]];
          if (!open) continue;
          const [h, m] = open.from.split(':').map(Number), [th, tm] = open.to.split(':').map(Number);
          for (let at = h * 60 + m; at + service.minutes <= th * 60 + tm; at += 30) {
            const start = instant(date, `${String(Math.floor(at / 60)).padStart(2, '0')}:${String(at % 60).padStart(2, '0')}`, rules.timezone);
            if (start !== null && allowed(rules, start, service.minutes)) starts.push(start);
          }
        }
        const reply = times => ({ service: service.name, minutes: service.minutes, timezone: rules.timezone, times, ...(times.length ? {} : { next: 'No open times in those days. Try a later from_date.' }) });
        if (!starts.length) return reply([]);
        const spans = await calendar(b).busy(rules.calendarId, starts[0] - 4 * HOUR, starts.at(-1) + service.minutes * MIN + 4 * HOUR);
        const taken = ours(b, rules.calendarId), free = starts.filter(s => !clash(rules, [...spans, ...taken], s, s + service.minutes * MIN) && !dayFull(b, rules, taken, s));
        return reply(free.slice(0, 40).map(s => iso(s, rules.timezone)));
      } },
    hold_time: { description: 'Hold one time from find_times for 10 minutes while your user decides. This is not a booking yet.', keyed: true, writes: true, input: { service: 'string', start: 'string' }, required: ['service', 'start'],
      run: async ({ b, caller, args }) => {
        const rules = rulesOf(b), service = serviceOf(rules, args.service);
        // Without an offset the time could mean two different hours.
        const start = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/.test(args.start ?? '') ? Date.parse(args.start) : NaN, end = start + service.minutes * MIN;
        if (!Number.isFinite(start) || start % MIN) fail(400, 'invalid', 'start must be a time exactly as find_times gave it');
        if (!allowed(rules, start, service.minutes)) fail(409, 'outside_rules', 'The business does not take bookings at that time. Use find_times');
        const again = () => ours(b, rules.calendarId).find(x => x.business === b.id && x.keyId === caller.keyId && x.state === 'held' && x.start === start && x.service === service.name);
        if (again()) return shown(b, again());
        const spans = await calendar(b).busy(rules.calendarId, start - 4 * HOUR, end + 4 * HOUR);
        // From here to the save nothing waits, so two agents cannot both get past this point for one time.
        if (again()) return shown(b, again());
        const now = repo.get('businesses', b.id);
        if (now.policy.paused || JSON.stringify(now.booking) !== JSON.stringify(b.booking)) fail(409, 'conflict', 'The business just changed its rules. Use find_times again');
        const taken = ours(b, rules.calendarId);
        if (taken.filter(x => x.keyId === caller.keyId && x.state === 'held').length >= MAX_HOLDS) fail(429, 'rate_limited', `You already hold ${MAX_HOLDS} times. Confirm or cancel one first`);
        if (clash(rules, [...spans, ...taken], start, end) || dayFull(b, rules, taken, start)) fail(409, 'taken', 'That time is not open any more. Use find_times again');
        return shown(b, put({ id: uid('bkg'), business: b.id, agency: b.agency, keyId: caller.keyId, state: 'held', service: service.name, start, end, timezone: rules.timezone, calendarId: rules.calendarId, calUser: b.apps.userId, createdAt: clock(), until: clock() + HOLD_MS }));
      } },
    confirm_booking: { description: 'Book a held time, only after your user agrees to the exact time and to sharing their contact details. Safe to repeat: it never books twice.', keyed: true, writes: true,
      input: { booking_id: 'string', contact: 'object', contact_consent: 'boolean', notes: 'string' }, required: ['booking_id', 'contact', 'contact_consent'],
      run: async ({ b, caller, args }) => {
        const x = mine(b, caller, args.booking_id), stuck = x.state === 'confirming' && clock() - x.tryAt >= STUCK_MS;
        if (['confirmed', 'waiting', 'denied'].includes(x.state) || (x.state === 'confirming' && !stuck)) return shown(b, x);
        if (x.state !== 'held' && !stuck) fail(409, x.state === 'expired' ? 'expired' : 'not_allowed', x.state === 'expired' ? 'That hold ran out. Use find_times again' : 'That booking was cancelled');
        const rules = rulesOf(b), contact = stuck ? x.contact : contactOf(args), notes = stuck ? x.notes : clean(typeof args.notes === 'string' ? args.notes : '', 500);
        if (!stuck && !allowed(rules, x.start, (x.end - x.start) / MIN)) { put({ ...x, state: 'expired' }); fail(409, 'outside_rules', 'The business no longer takes bookings at that time. Use find_times'); }
        if (!stuck && rules.approval === 'ask') {
          log(b.id, 'audit', `booking for ${x.service} waits for you`);
          return shown(b, put({ ...x, state: 'waiting', contact, notes, until: Math.min(clock() + OWNER_MS, x.start) }));
        }
        return shown(b, await write(b, put({ ...x, state: 'confirming', before: 'held', contact, notes, tryAt: clock() }), stuck));
      } },
    get_booking: { description: 'Check a hold or booking you made.', keyed: true, input: { booking_id: 'string' }, required: ['booking_id'], run: ({ b, caller, args }) => shown(b, mine(b, caller, args.booking_id)) },
    cancel_booking: { description: 'Cancel a hold or booking you made, after your user agrees. Safe to repeat.', keyed: true, writes: true, input: { booking_id: 'string' }, required: ['booking_id'], run: async ({ b, caller, args }) => {
      const x = mine(b, caller, args.booking_id);
      if (['cancelled', 'expired', 'denied'].includes(x.state)) return shown(b, x);
      if (x.state === 'held' || x.state === 'waiting') return shown(b, put({ ...x, state: 'cancelled' }));
      if (x.state === 'confirming') fail(409, 'conflict', 'It is still being confirmed. Call confirm_booking again first');
      if (clock() >= x.start) fail(409, 'not_allowed', 'That appointment has already started');
      return shown(b, await remove(b, x));
    } },
  };
  async function remove(b, x) {
    // A booking made before the server moved to its own sign-ins is still in the old calendar.
    const cal = x.calUser && x.calUser !== b.apps?.userId ? calendarFor(tools, x.calUser) : calendar(b);
    put({ ...x, state: 'cancelling' });
    // Only ever the event this booking made. If it is already gone, that is fine.
    try { await cal.remove(x.calendarId, x.eventId); } catch (error) { if (await cal.find(x.calendarId, x) !== null) { put({ ...x, state: 'confirmed' }); throw error; } }
    log(b.id, 'audit', `cancelled ${x.service}`);
    return put({ ...x, state: 'cancelled' });
  }

  return {
    TOOLS, list: id => all(id).sort((a, c) => c.createdAt - a.createdAt), calendars: b => calendar(b).list(),
    services: b => (b.booking?.on ? b.booking.services : null),
    // The owner's answer to one that waited.
    async answer(b, id, approve) {
      const x = all(b.id).find(y => y.id === id) ?? fail(404, 'not_found', 'Booking not found');
      const stuck = x.state === 'confirming' && x.before === 'waiting' && clock() - x.tryAt >= STUCK_MS;
      if (x.state !== 'waiting' && !stuck) fail(409, 'conflict', x.state === 'expired' ? 'That booking waited too long' : 'That booking was already answered');
      if (!approve) return put({ ...x, state: 'denied' });
      return write(b, put({ ...x, state: 'confirming', before: 'waiting', tryAt: clock() }), stuck);
    },
    async cancel(b, id) {
      const x = all(b.id).find(y => y.id === id) ?? fail(404, 'not_found', 'Booking not found');
      if (!['confirmed', 'cancelling'].includes(x.state)) fail(409, 'conflict', 'Only a confirmed booking can be cancelled');
      return remove(b, x);
    },
  };
}
