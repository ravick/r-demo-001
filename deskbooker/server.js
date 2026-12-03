'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { identifyResponse } = require('./blacktops-identity');
const { createStore, BookingError, ROLES, isRealDay, addDays } = require('./store');

const PORT = Number(process.env.PORT) || 3001;
const DATA_DIR = process.env.BLACKTOPS_APP_DATA_DIR || path.join(__dirname, '.data');
const TZ = process.env.APP_TIMEZONE || 'UTC';
const GENERATION = Number(process.env.APP_SETUP_GENERATION) || 0;
const store = createStore({ file: path.join(DATA_DIR, 'deskbooker.json'), timeZone: TZ });

// ---------- helpers ----------
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const ICONS = {
  desk: 'M3 9h18M5 9v10M19 9v10M7 9V5h10v4', plus: 'M12 5v14M5 12h14', check: 'M5 13l4 4L19 7',
  x: 'M6 6l12 12M18 6 6 18', user: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21a8 8 0 0 1 16 0',
  calendar: 'M4 6h16v14H4zM4 10h16M8 3v4M16 3v4', trash: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13', mail: 'M3 6h18v12H3zM3 7l9 7 9-7',
};
const icon = (n) => `<svg class="icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="${ICONS[n]}"/></svg>`;
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const dayLabel = (d) => DAYS[new Date(d + 'T00:00:00Z').getUTCDay()] + ' ' + d;

function parseCookies(req) {
  const out = {};
  for (const p of String(req.headers.cookie || '').split(';')) {
    const i = p.indexOf('=');
    if (i > 0) out[p.slice(0, i).trim()] = p.slice(i + 1).trim();
  }
  return out;
}
const secure = (req) => String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'https';
const cookie = (req, name, val, maxAge) =>
  `${name}=${val}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure(req) ? '; Secure' : ''}`;

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', (c) => { size += c.length; if (size > 20000) { reject(new Error('big')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      const ct = String(req.headers['content-type'] || '');
      if (ct.startsWith('application/json')) { try { resolve(JSON.parse(raw) || {}); } catch { resolve({}); } return; }
      resolve(Object.fromEntries(new URLSearchParams(raw)));
    });
    req.on('error', reject);
  });
}
const safeEq = (a, b) => {
  const x = crypto.createHash('sha256').update(String(a)).digest(), y = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(x, y);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function setupHashOk() { return String(process.env.APP_SETUP_CODE_HASH || '').startsWith('sha256:'); }
function codeMatches(code) {
  const h = 'sha256:' + crypto.createHash('sha256').update(String(code || '').trim(), 'utf8').digest('base64url');
  return safeEq(h, process.env.APP_SETUP_CODE_HASH);
}

// ---------- layout ----------
function layout(ctx, title, body, { flash } = {}) {
  const u = ctx.user;
  const nav = u ? `<nav aria-label="Main">
      <a href="/">${icon('calendar')} Desks</a>
      ${u.role === 'admin' ? `<a href="/admin">${icon('desk')} Manage desks</a><a href="/admin/invites">${icon('mail')} Invite people</a>` : ''}
    </nav>
    <form method="post" action="/logout" class="inline">${csrf(ctx)}<button class="btn quiet" type="submit">Sign out<span class="who"> (${esc(u.name)})</span></button></form>` : '';
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)} · Desk Booker</title><link rel="stylesheet" href="/tokens.css"><link rel="stylesheet" href="/app.css"></head>
<body${u ? ' data-signed-in' : ''}><header class="top"><a class="brand" href="/">${icon('desk')} Desk Booker</a>${nav}</header>
<main>${flash ? `<p class="flash ${flash.kind}" role="${flash.kind === 'error' ? 'alert' : 'status'}">${esc(flash.text)}</p>` : ''}${body}</main>
<footer>Book one desk per day, up to 2 weeks ahead.</footer>
<script src="/blacktops.js"></script>
<script src="https://api.blacktops.ai/widget/blacktop.js" data-project-id="h2a-walk-2-safe-to-delete-done-by-claude-code" data-environment="production" async></script></body></html>`;
}
const DESK_ILL = '<svg viewBox="0 0 120 80" aria-hidden="true" class="ill"><rect width="120" height="80" class="ill-bg"/><rect x="20" y="40" width="80" height="8" rx="3" class="ill-a"/><rect x="26" y="48" width="6" height="22" class="ill-a"/><rect x="88" y="48" width="6" height="22" class="ill-a"/><rect x="45" y="22" width="30" height="18" rx="3" class="ill-b"/></svg>';
const csrf = (ctx) => `<input type="hidden" name="csrf" value="${esc(ctx.csrf)}">`;
const field = (label, name, type = 'text', extra = '') =>
  `<label>${label}<input name="${name}" type="${type}" required ${extra}></label>`;

// ---------- request handling ----------
const STATIC = { '/tokens.css': 'text/css', '/app.css': 'text/css', '/blacktops.js': 'application/javascript' };

async function handle(req, res) {
  const url = new URL(req.url, 'http://x');
  const p = url.pathname;
  if (p === '/health') { res.writeHead(200, { 'Content-Type': 'text/plain' }); return res.end('ok'); }
  if (req.method === 'GET' && STATIC[p]) {
    res.writeHead(200, { 'Content-Type': STATIC[p] + '; charset=utf-8', 'Cache-Control': 'no-cache' });
    return res.end(fs.readFileSync(path.join(__dirname, 'public', p)));
  }

  if (p === '/api/blacktops/identify' && req.method === 'GET') {
    const who = store.userForSession(parseCookies(req).sid);
    const r = identifyResponse(who, process.env.BLACKTOPS_WIDGET_SECRET);
    if (r.status === 204) { res.writeHead(204, { 'Cache-Control': 'no-store' }); return res.end(); }
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    return res.end(JSON.stringify(r.body));
  }

  const cookies = parseCookies(req);
  const ctx = { user: store.userForSession(cookies.sid), csrf: cookies.csrf || crypto.randomBytes(18).toString('base64url'), headers: [] };
  if (!cookies.csrf) ctx.headers.push(cookie(req, 'csrf', ctx.csrf, 86400 * 30));

  const send = (status, html, extra = []) => {
    res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'self'; script-src 'self' https://api.blacktops.ai; connect-src 'self' https://api.blacktops.ai; style-src 'self' 'unsafe-inline'; img-src 'self' data: https:; frame-ancestors 'none'", 'Set-Cookie': [...ctx.headers, ...extra] });
    res.end(html);
  };
  const redirect = (to, extra = []) => {
    res.writeHead(303, { Location: to, 'Set-Cookie': [...ctx.headers, ...extra] }); res.end();
  };
  const login = (token) => cookie(req, 'sid', token, 86400 * 7);
  const flashUrl = (to, kind, text) => to + (to.includes('?') ? '&' : '?') + 'm=' + kind + '&t=' + encodeURIComponent(text);
  const flash = () => (url.searchParams.get('t') ? { kind: url.searchParams.get('m') === 'ok' ? 'ok' : 'error', text: url.searchParams.get('t').slice(0, 200) } : undefined);
  const page = (status, title, body, f) => send(status, layout(ctx, title, body, { flash: f || flash() }));
  const notFound = () => page(404, 'Not found', `<section class="card empty"><h1>Page not found</h1><p>That page does not exist. <a href="/">Back to the desks</a>.</p></section>`);

  let body = {};
  if (req.method === 'POST') {
    const json = String(req.headers['content-type'] || '').startsWith('application/json');
    const origin = req.headers.origin;
    if (origin && new URL(origin).host !== req.headers.host) return send(403, layout(ctx, 'Blocked', '<h1>Request blocked</h1>'));
    try { body = await readBody(req); } catch { return send(413, layout(ctx, 'Too large', '<h1>Request too large</h1>')); }
    if (!json && !safeEq(body.csrf || '', cookies.csrf || '-')) {
      return page(403, 'Session expired', `<section class="card empty"><h1>That form expired</h1><p>Go back, reload the page and try again.</p></section>`);
    }
  }
  const requireUser = () => { if (!ctx.user) { redirect('/login'); return false; } return true; };
  const requireAdmin = () => {
    if (!requireUser()) return false;
    if (ctx.user.role !== 'admin') { page(403, 'Not allowed', `<section class="card empty"><h1>Admins only</h1><p>Ask an admin if you need this.</p></section>`); return false; }
    return true;
  };

  // ---- setup ----
  if (p === '/setup') {
    if (!setupHashOk()) return page(503, 'Not set up', `<section class="card empty"><h1>This app is not set up yet</h1></section>`);
    if (!store.setupOpen(GENERATION)) return notFound();
    const form = (f, v = {}, status = 200) => page(status, 'Set up', `<section class="card narrow"><h1>Set up Desk Booker</h1>
      <p class="muted">Enter the setup code you made when you asked for this app, then create the first admin account.</p>
      <form method="post" action="/setup">${csrf(ctx)}${field('Setup code', 'setup_code', 'password', 'autocomplete="off"')}
      ${field('Email', 'email', 'email', `autocomplete="username" value="${esc(v.email || '')}"`)}${field('Your name', 'name', 'text', `value="${esc(v.name || '')}"`)}
      ${field('Password (8 characters or more)', 'password', 'password', 'autocomplete="new-password" minlength="8"')}
      <button class="btn primary" type="submit">${icon('check')} Create admin</button></form></section>`, f);
    if (req.method === 'GET') return form();
    if (req.method === 'POST') {
      if (!codeMatches(body.setup_code)) { await sleep(500); return form({ kind: 'error', text: 'That setup code is not right.' }, body, 403); }
      try {
        const r = store.runSetup(body, GENERATION);
        return redirect('/admin', [login(r.token)]);
      } catch (e) { if (!(e instanceof BookingError)) throw e; return form({ kind: 'error', text: e.message }, body); }
    }
  }
  if (p === '/login') {
    if (ctx.user) return redirect('/');
    const form = (f, email = '') => page(f && f.kind === 'error' ? 401 : 200, 'Sign in', `<section class="card narrow"><h1>Sign in</h1>
      ${!store.isSetupDone() ? `<p class="flash error">No admin exists yet. <a href="/setup">Set up Desk Booker</a> with your setup code.</p>` : ''}
      <form method="post" action="/login">${csrf(ctx)}${field('Email', 'email', 'email', `autocomplete="username" value="${esc(email)}"`)}
      ${field('Password', 'password', 'password', 'autocomplete="current-password"')}
      <button class="btn primary" type="submit">Sign in</button></form>
      <p class="muted">New here? Ask an admin for an invite link.</p></section>`, f);
    if (req.method === 'GET') return form();
    if (req.method === 'POST') {
      const r = store.login(body.email, body.password);
      if (!r) { await sleep(300); return form({ kind: 'error', text: 'Email or password is wrong.' }, body.email); }
      return redirect('/', [login(r.token)]);
    }
  }
  if (p === '/logout' && req.method === 'POST') {
    if (cookies.sid) store.logout(cookies.sid);
    return redirect('/login', [cookie(req, 'sid', '', 0)]);
  }
  const inv = p.match(/^\/invite\/([\w-]+)$/);
  if (inv) {
    const invite = store.findInvite(inv[1]);
    if (!invite) return page(404, 'Invite', `<section class="card empty"><h1>This invite does not work</h1><p>It may have been used or may have expired. Ask an admin for a new one.</p></section>`);
    const form = (f, name = '') => page(200, 'Join', `<section class="card narrow"><h1>Join Desk Booker</h1>
      <p class="muted">You are joining as ${esc(invite.email)}.</p>
      <form method="post" action="/invite/${inv[1]}">${csrf(ctx)}${field('Your name', 'name', 'text', `value="${esc(name)}"`)}
      ${field('Choose a password (8 characters or more)', 'password', 'password', 'autocomplete="new-password" minlength="8"')}
      <button class="btn primary" type="submit">${icon('check')} Create account</button></form></section>`, f);
    if (req.method === 'GET') return form();
    try { const r = store.acceptInvite(inv[1], body); return redirect('/', [login(r.token)]); }
    catch (e) { if (!(e instanceof BookingError)) throw e; return form({ kind: 'error', text: e.message }, body.name); }
  }

  // ---- home: date view ----
  if (p === '/' && req.method === 'GET') {
    if (!store.isSetupDone()) return redirect('/setup');
    if (!requireUser()) return;
    const today = store.today(), max = store.maxDate();
    let date = url.searchParams.get('date') || today;
    if (!isRealDay(date)) date = today;
    const inWindow = date >= today && date <= max;
    const desks = store.desks(), booked = store.bookingsOn(date);
    const mine = store.upcomingFor(ctx.user.id);
    const myToday = booked.find((b) => b.userId === ctx.user.id);
    const rows = desks.map((d) => {
      const b = booked.find((x) => x.deskId === d.id);
      let state, action = '';
      if (b) {
        const own = b.userId === ctx.user.id;
        state = `<span class="chip ${own ? 'mine' : 'taken'}">${own ? icon('check') + ' Yours' : icon('user') + ' ' + esc(b.name)}</span>`;
        if (own) action = `<form method="post" action="/cancel">${csrf(ctx)}<input type="hidden" name="id" value="${b.id}"><input type="hidden" name="date" value="${date}"><button class="btn secondary" type="submit">${icon('x')} Cancel<span class="sr"> ${esc(d.name)}</span></button></form>`;
        if (d.retired) state += ' <span class="chip retired">Removed</span>';
      } else if (!d.retired) {
        state = `<span class="chip free">Free</span>`;
        if (inWindow && !myToday) action = `<form method="post" action="/book">${csrf(ctx)}<input type="hidden" name="desk" value="${d.id}"><input type="hidden" name="date" value="${date}"><button class="btn primary" type="submit">${icon('plus')} Book<span class="sr"> ${esc(d.name)}</span></button></form>`;
      } else return '';
      return `<li class="desk"><span class="mark" aria-hidden="true">${icon('desk')}</span><span class="name">${esc(d.name)}</span>${state}<span class="act">${action}</span></li>`;
    }).filter(Boolean).join('');
    const prev = addDays(date, -1) >= today ? addDays(date, -1) : null, next = addDays(date, 1) <= max && addDays(date, 1) >= today ? addDays(date, 1) : null;
    const f = flash();
    return page(200, 'Desks', `<div class="layout"><section class="card">
      <div class="datebar"><h1>Desks on ${esc(dayLabel(date))}</h1>
      <p class="today muted">Today is <time datetime="${today}">${esc(dayLabel(today))}</time></p>
      <form method="get" action="/" class="dateform"><label>Date<input type="date" name="date" value="${date}" min="${today}" max="${max}"></label><button class="btn secondary" type="submit">Show</button></form>
      <p class="daynav">${prev ? `<a href="/?date=${prev}">← Previous day</a>` : ''}${next ? `<a href="/?date=${next}">Next day →</a>` : ''}</p></div>
      ${!inWindow ? `<p class="flash error" role="alert">You can only book from ${today} to ${max}.</p>` : ''}
      ${myToday ? `<p class="flash ok">You have a desk on this day. Cancel it first to pick another.</p>` : ''}
      ${rows ? `<ul class="desks">${rows}</ul>` : `<div class="empty">${DESK_ILL}<h2>No desks yet</h2><p>${ctx.user.role === 'admin' ? 'Add your first desk to start taking bookings. <a href="/admin">Manage desks</a>' : 'An admin has not added any desks yet.'}</p></div>`}
      </section>
      <aside class="card"><h2>${icon('calendar')} My bookings</h2>${mine.length ? `<ul class="plain">${mine.map((b) => `<li><a href="/?date=${b.date}">${esc(dayLabel(b.date))}</a> · ${esc(b.desk)}</li>`).join('')}</ul>` : '<p class="muted">You have no upcoming bookings.</p>'}</aside></div>`, f);
  }
  if (p === '/book' && req.method === 'POST') {
    if (!requireUser()) return;
    const date = String(body.date || '');
    try { store.book(ctx.user.id, Number(body.desk), date); return redirect(flashUrl('/?date=' + encodeURIComponent(date), 'ok', 'Desk booked.')); }
    catch (e) { if (!(e instanceof BookingError)) throw e; return redirect(flashUrl('/?date=' + encodeURIComponent(date), 'error', e.message)); }
  }
  if (p === '/cancel' && req.method === 'POST') {
    if (!requireUser()) return;
    const date = String(body.date || '');
    try { store.cancel(ctx.user.id, Number(body.id)); return redirect(flashUrl('/?date=' + encodeURIComponent(date), 'ok', 'Booking cancelled.')); }
    catch (e) { if (!(e instanceof BookingError)) throw e; return redirect(flashUrl('/?date=' + encodeURIComponent(date), 'error', e.message)); }
  }

  // ---- admin ----
  if (p === '/admin') {
    if (!requireAdmin()) return;
    if (req.method === 'POST') {
      try {
        if (body.action === 'remove') { store.removeDesk(Number(body.id)); return redirect(flashUrl('/admin', 'ok', 'Desk removed. Existing bookings stay until their day passes.')); }
        store.addDesk(body.name); return redirect(flashUrl('/admin', 'ok', 'Desk added.'));
      } catch (e) { if (!(e instanceof BookingError)) throw e; return redirect(flashUrl('/admin', 'error', e.message)); }
    }
    const desks = store.desks();
    const n = store.notice();
    const list = desks.map((d) => {
      return `<li class="desk"><span class="mark" aria-hidden="true">${icon('desk')}</span><span class="name">${esc(d.name)}</span>
      ${d.retired ? '<span class="chip retired">Removed · bookings kept until their day passes</span><span class="act"></span>'
        : `<span class="chip free">Active</span><span class="act"><form method="post" action="/admin">${csrf(ctx)}<input type="hidden" name="action" value="remove"><input type="hidden" name="id" value="${d.id}"><button class="btn danger" type="submit">${icon('trash')} Remove<span class="sr"> ${esc(d.name)}</span></button></form></span>`}</li>`;
    }).join('');
    return page(200, 'Manage desks', `${n ? `<p class="flash ok" role="status">Setup was reopened by your workspace on ${esc(n.date)}: ${esc(n.text)}.</p>` : ''}
      <div class="layout"><section class="card"><h1>Manage desks</h1>
      ${list ? `<ul class="desks">${list}</ul>` : `<div class="empty">${DESK_ILL}<h2>No desks yet</h2><p>Add a desk below. People can book it right away.</p></div>`}</section>
      <aside class="card"><h2>Add a desk</h2><form method="post" action="/admin">${csrf(ctx)}${field('Desk name', 'name', 'text', 'maxlength="40"')}
      <button class="btn primary" type="submit">${icon('plus')} Add desk</button></form>
      <p><a href="/admin/invites">${icon('mail')} Invite people</a></p></aside></div>`);
  }
  if (p === '/admin/invites') {
    if (!requireAdmin()) return;
    let link = '', f;
    if (req.method === 'POST') {
      try {
        const token = store.createInvite(ctx.user.id, body);
        link = `${secure(req) ? 'https' : 'http'}://${req.headers.host}/invite/${token}`;
        f = { kind: 'ok', text: 'Invite created. Copy the link now: it is shown only once.' };
      } catch (e) { if (!(e instanceof BookingError)) throw e; f = { kind: 'error', text: e.message }; }
    }
    const pending = store.pendingInvites();
    return page(200, 'Invite people', `<div class="layout"><section class="card"><h1>Invite people</h1>
      <form method="post" action="/admin/invites">${csrf(ctx)}${field('Email', 'email', 'email')}
      <label>Role<select name="role">${ROLES.map((r) => `<option value="${r}">${r}</option>`).join('')}</select></label>
      <button class="btn primary" type="submit">${icon('mail')} Create invite</button></form>
      ${link ? `<p class="invite">Invite link: <code data-invite-link>${esc(link)}</code></p>` : ''}</section>
      <aside class="card"><h2>Waiting to join</h2>${pending.length ? `<ul class="plain">${pending.map((i) => `<li>${esc(i.email)} · ${esc(i.role)}</li>`).join('')}</ul>` : '<p class="muted">No pending invites. Invites last 7 days.</p>'}</aside></div>`, f);
  }
  return notFound();
}

const server = http.createServer((req, res) => {
  handle(req, res).catch((e) => {
    console.error('request failed:', e && e.message);
    if (!res.headersSent) { res.writeHead(500, { 'Content-Type': 'text/html; charset=utf-8' }); }
    res.end('<!doctype html><html lang="en"><title>Error</title><p>Something went wrong. Please try again.</p></html>');
  });
});
server.listen(PORT, () => console.log('Desk Booker listening on ' + PORT));
