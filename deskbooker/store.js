'use strict';
// JSON-file store. Every mutation is one synchronous function, then an atomic write (temp file + rename).
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const MAX_DAYS_AHEAD = 14;
const ROLES = ['admin', 'member'];
const DAY = new RegExp('^\\d{4}-\\d{2}-\\d{2}$');
const EMAIL = new RegExp('^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$');
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');

class BookingError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  return 'scrypt$' + salt.toString('hex') + '$' + crypto.scryptSync(pw, salt, 64).toString('hex');
}
function checkPassword(pw, stored) {
  const [kind, saltHex, hashHex] = String(stored).split('$');
  if (kind !== 'scrypt') return false;
  const got = crypto.scryptSync(pw, Buffer.from(saltHex, 'hex'), 64);
  return crypto.timingSafeEqual(got, Buffer.from(hashHex, 'hex'));
}

function addDays(day, n) {
  const d = new Date(day + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
function isRealDay(day) {
  return DAY.test(day || '') && new Date(day + 'T00:00:00Z').toISOString().slice(0, 10) === day;
}

function createStore({ file, timeZone = 'UTC', now = () => new Date() }) {
  let state = { setupDone: false, setupGeneration: 0, notice: null, nextId: 1, users: [], invites: [], sessions: [], desks: [], bookings: [] };
  if (file && fs.existsSync(file)) state = Object.assign(state, JSON.parse(fs.readFileSync(file, 'utf8')));

  const today = () => new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now());
  const id = () => state.nextId++;

  function save() {
    if (!file) return;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = file + '.' + process.pid + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(state), { mode: 0o600 });
    fs.renameSync(tmp, file);
  }
  // Drop retired desks once no booking from today on remains, with their past bookings.
  function prune() {
    const t = today();
    const gone = state.desks.filter((d) => d.retired && !state.bookings.some((b) => b.deskId === d.id && b.date >= t)).map((d) => d.id);
    if (!gone.length) return;
    state.desks = state.desks.filter((d) => !gone.includes(d.id));
    state.bookings = state.bookings.filter((b) => !gone.includes(b.deskId));
    save();
  }
  const findUser = (email) => state.users.find((u) => u.email === String(email).trim().toLowerCase());
  const publicUser = (u) => u && { id: u.id, email: u.email, name: u.name, role: u.role };
  const isEmail = (e) => EMAIL.test(e) && e.length <= 200;

  function checkNewUser({ email, name, password }) {
    if (!isEmail(String(email || '').trim())) throw new BookingError('email', 'Enter a valid email address.');
    if (!String(name || '').trim()) throw new BookingError('name', 'Enter a name.');
    if (String(password || '').length < 8) throw new BookingError('password', 'Use a password of at least 8 characters.');
  }
  function newSession(userId) {
    const token = crypto.randomBytes(32).toString('base64url');
    state.sessions.push({ hash: sha(token), userId, created: now().toISOString() });
    return token;
  }

  return {
    today, maxDate: () => addDays(today(), MAX_DAYS_AHEAD),
    isSetupDone: () => state.setupDone,
    setupOpen: (generation) => !state.setupDone || generation > state.setupGeneration,
    notice: () => state.notice,

    // First setup, or a reopening (generation greater than the stored one). One atomic step.
    runSetup({ email, name, password }, generation) {
      email = String(email || '').trim().toLowerCase();
      if (!this.setupOpen(generation)) throw new BookingError('closed', 'Setup is closed.');
      checkNewUser({ email, name, password });
      const date = today();
      const existing = findUser(email);
      if (!state.setupDone || !existing) {
        if (existing) throw new BookingError('email', 'That email is already in use.');
        state.users.push({ id: id(), email, name: String(name).trim(), role: 'admin', pw: hashPassword(password) });
        if (state.setupDone) state.notice = { date, text: 'added an admin' };
      } else {
        if (existing.role !== 'admin') throw new BookingError('email', 'That email does not belong to an admin.');
        existing.pw = hashPassword(password);
        state.sessions = state.sessions.filter((s) => s.userId !== existing.id);
        state.invites = state.invites.filter((i) => i.createdBy !== existing.id);
        state.notice = { date, text: 'reset the password of ' + existing.email };
      }
      state.setupDone = true;
      state.setupGeneration = generation;
      const user = findUser(email);
      const token = newSession(user.id);
      save();
      return { user: publicUser(user), token };
    },

    login(email, password) {
      const u = findUser(email || '');
      const ok = u ? checkPassword(String(password || ''), u.pw) : (checkPassword('x', hashPassword('y')), false);
      if (!ok) return null;
      const token = newSession(u.id);
      save();
      return { user: publicUser(u), token };
    },
    userForSession(token) {
      if (!token) return null;
      const h = sha(token);
      const s = state.sessions.find((x) => x.hash === h);
      return s ? publicUser(state.users.find((u) => u.id === s.userId)) : null;
    },
    logout(token) { state.sessions = state.sessions.filter((s) => s.hash !== sha(token)); save(); },

    // Invites: only a hash of the token is stored.
    createInvite(adminId, { email, role }) {
      email = String(email || '').trim().toLowerCase();
      if (!isEmail(email)) throw new BookingError('email', 'Enter a valid email address.');
      if (!ROLES.includes(role)) throw new BookingError('role', 'Choose a role.');
      if (findUser(email)) throw new BookingError('email', 'That person already has an account.');
      const token = crypto.randomBytes(24).toString('base64url');
      state.invites = state.invites.filter((i) => i.email !== email);
      state.invites.push({ hash: sha(token), email, role, createdBy: adminId, expires: now().getTime() + 7 * 864e5 });
      save();
      return token;
    },
    findInvite(token) {
      const h = sha(String(token || ''));
      const i = state.invites.find((x) => x.hash === h);
      return i && i.expires > now().getTime() ? { email: i.email, role: i.role } : null;
    },
    acceptInvite(token, { name, password }) {
      const h = sha(String(token || ''));
      const inv = state.invites.find((x) => x.hash === h);
      if (!inv || inv.expires <= now().getTime()) throw new BookingError('invite', 'This invite is invalid or has expired.');
      checkNewUser({ email: inv.email, name, password });
      if (findUser(inv.email)) throw new BookingError('invite', 'That person already has an account.');
      state.invites = state.invites.filter((x) => x !== inv);
      const u = { id: id(), email: inv.email, name: String(name).trim(), role: inv.role, pw: hashPassword(password) };
      state.users.push(u);
      const t = newSession(u.id);
      save();
      return { user: publicUser(u), token: t };
    },
    pendingInvites: () => state.invites.filter((i) => i.expires > now().getTime()).map((i) => ({ email: i.email, role: i.role })),
    people: () => state.users.map(publicUser),

    // Desks
    addDesk(name) {
      name = String(name || '').trim();
      if (!name || name.length > 40) throw new BookingError('name', 'Enter a desk name of up to 40 characters.');
      if (state.desks.some((d) => !d.retired && d.name.toLowerCase() === name.toLowerCase())) throw new BookingError('name', 'A desk with that name exists.');
      const d = { id: id(), name, retired: false };
      state.desks.push(d);
      save();
      return d;
    },
    removeDesk(deskId) {
      const d = state.desks.find((x) => x.id === deskId);
      if (!d) throw new BookingError('desk', 'No such desk.');
      d.retired = true; // bookings stay until their day passes; no new bookings
      prune();
      save();
    },
    desks() { prune(); return state.desks.map((d) => ({ ...d })); },

    // Bookings: all rules checked and applied in this single synchronous call.
    book(userId, deskId, date) {
      prune();
      if (!isRealDay(date)) throw new BookingError('date', 'Choose a valid date.');
      if (date < today()) throw new BookingError('past', 'That date has passed.');
      if (date > addDays(today(), MAX_DAYS_AHEAD)) throw new BookingError('far', 'You can book up to ' + MAX_DAYS_AHEAD + ' days ahead.');
      const desk = state.desks.find((d) => d.id === deskId);
      if (!desk || desk.retired) throw new BookingError('desk', 'That desk is not available.');
      if (state.bookings.some((b) => b.deskId === deskId && b.date === date)) throw new BookingError('taken', 'That desk is already booked for this day.');
      if (state.bookings.some((b) => b.userId === userId && b.date === date)) throw new BookingError('person', 'You already have a desk on this day.');
      const b = { id: id(), userId, deskId, date };
      state.bookings.push(b);
      save();
      return b;
    },
    cancel(userId, bookingId) {
      const b = state.bookings.find((x) => x.id === bookingId);
      if (!b || b.userId !== userId) throw new BookingError('notyours', 'You can only cancel your own bookings.');
      state.bookings = state.bookings.filter((x) => x !== b);
      prune();
      save();
    },
    bookingsOn(date) { return state.bookings.filter((b) => b.date === date).map((b) => ({ ...b, name: (state.users.find((u) => u.id === b.userId) || {}).name || 'Someone' })); },
    upcomingFor(userId) {
      const t = today();
      return state.bookings.filter((b) => b.userId === userId && b.date >= t).sort((a, b) => a.date.localeCompare(b.date))
        .map((b) => ({ ...b, desk: (state.desks.find((d) => d.id === b.deskId) || {}).name }));
    },
  };
}

module.exports = { createStore, BookingError, ROLES, MAX_DAYS_AHEAD, addDays, isRealDay };
