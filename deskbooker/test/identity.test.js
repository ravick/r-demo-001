'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { userHashV2 } = require('../blacktops-identity');
const vectors = [
  [{ id: 'u-42' }, '600f5359ae11ab296ad6f957c2f730ce50f83eb4e904add1dc8228b7a826652d'],
  [{ id: 'u-42', email: '', tenantId: '', scopePattern: '', roles: [] }, '600f5359ae11ab296ad6f957c2f730ce50f83eb4e904add1dc8228b7a826652d'],
  [{ id: 'u-9', email: 'yuki@example.jp', displayName: '田中太郎', tenantId: 'example-jp', role: 'tenant.user' }, '105995aff9ce9f0d59f675530002e802494f9194dcc77ebfac789b3f2c944182'],
  [{ id: 'u-42', email: 'dana@northwind.example', displayName: 'Dana Ruiz', tenantId: 'northwind', role: 'Tenant.Admin', roles: ['tenant.user'] }, 'a2f85e6cb187f75dbfb408d8742630cb30a98a4641da242bf7eeac3a04476ca6'],
];
test('userHash v2 matches the Blacktops vectors', () => {
  for (const [u, mac] of vectors) assert.strictEqual(userHashV2('s3cr3t-project-key', u, 1786780800, 1786777200), `v2:1786780800:1786777200:${mac}`);
});
