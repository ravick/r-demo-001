'use strict';
const crypto = require('node:crypto');

const seg = (v) => (v === undefined || v === null || v === '' ? '0:' : Buffer.byteLength(String(v), 'utf8') + ':' + v);
const rolesCsv = (u) => [...new Set([u.role, ...(u.roles || [])]
  .filter((r) => typeof r === 'string').map((r) => r.trim().toLowerCase()).filter(Boolean))].sort().join(',');

function canonicalV2(user, exp, iat) {
  return 'btuh2' + seg(String(exp)) + seg(String(iat)) + seg(user.id) + seg(user.email) + seg(user.displayName)
    + seg(user.tenantId) + seg(user.team) + seg(rolesCsv(user)) + seg(user.scopePattern);
}
function userHashV2(secret, user, exp, iat) {
  const mac = crypto.createHmac('sha256', secret).update(canonicalV2(user, exp, iat), 'utf8').digest('hex');
  return 'v2:' + exp + ':' + iat + ':' + mac;
}
function identifyResponse(person, secret) {
  if (!person || !secret) return { status: 204 };
  const user = { id: String(person.id) };
  if (person.email) user.email = person.email;
  if (person.name) user.displayName = person.name;
  const iat = Math.floor(Date.now() / 1000);
  return { status: 200, body: { user, userHash: userHashV2(secret, user, iat + 3600, iat) } };
}
module.exports = { canonicalV2, userHashV2, identifyResponse };
