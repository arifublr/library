'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const clearDemoData = require('./clear-demo-data');

function makeStore(records) {
  return {
    rows: records,
    countAsync: async (query) => records.filter((row) => Object.entries(query).every(([key, value]) => row[key] === value)).length,
    findOneAsync: async (query) => records.find((row) => Object.entries(query).every(([key, value]) => row[key] === value)) || null,
    findAsync: async () => records.slice(),
    removeAsync: async (query, options) => {
      const before = records.length;
      const matching = (row) => Object.entries(query).every(([key, value]) => row[key] === value);
      if (options && options.multi) {
        for (let i = records.length - 1; i >= 0; i--) if (matching(records[i])) records.splice(i, 1);
      } else {
        const index = records.findIndex(matching);
        if (index >= 0) records.splice(index, 1);
      }
      return before - records.length;
    },
  };
}

test('dry run reports counts without changing records and preserves settings', async () => {
  const users = makeStore([
    { _id: 'admin-id', username: 'admin', role: 'admin' },
    { _id: 'student-id', username: 'student', role: 'student' },
  ]);
  const settings = makeStore([{ _id: 'settings', values: {} }]);
  const collection = makeStore([{ _id: 'record' }]);
  const nosql = { users, settings, sessions: collection, challenges: collection, holds: collection, fines: collection, audit: collection, shelves: collection };
  const sql = {
    isPg: false,
    prepare: () => ({ all: async () => [{ table_name: 'loans' }, { table_name: 'items' }, { table_name: 'biblio' }], get: async () => ({ count: 0 }) }),
  };

  const result = await clearDemoData({ sql, nosql, keepAdminUsername: 'admin', dryRun: true });

  assert.equal(result.dryRun, true);
  assert.equal(result.before.otherAccounts, 1);
  assert.equal(users.rows.length, 2);
  assert.equal(settings.rows.length, 1);
  assert.equal(collection.rows.length, 1);
});

test('confirmed cleanup removes non-admin data while preserving the named admin and settings', async () => {
  const users = makeStore([
    { _id: 'admin-id', username: 'admin', role: 'admin' },
    { _id: 'student-id', username: 'student', role: 'student' },
  ]);
  const settings = makeStore([{ _id: 'settings', values: {} }]);
  const collections = Object.fromEntries(
    ['sessions', 'challenges', 'holds', 'fines', 'audit', 'shelves'].map((name) => [name, makeStore([{ _id: name }])]),
  );
  const nosql = { users, settings, ...collections };
  const tables = ['loans', 'items', 'biblio'];
  const deletedTables = [];
  const sql = {
    isPg: false,
    prepare: (query) => ({
      all: async () => tables.map((table_name) => ({ table_name })),
      get: async () => ({ count: 1 }),
      run: () => { deletedTables.push(query.match(/DELETE FROM (\w+)/)[1]); },
    }),
    transaction: (fn) => () => fn(),
  };

  const result = await clearDemoData({ sql, nosql, keepAdminUsername: 'admin' });

  assert.equal(result.dryRun, false);
  assert.deepEqual(users.rows.map((user) => user.username), ['admin']);
  assert.equal(settings.rows.length, 1);
  for (const name of Object.keys(collections)) assert.equal(collections[name].rows.length, 0);
  assert.deepEqual(deletedTables, ['loans', 'items', 'biblio']);
});

test('refuses to clear data if the named admin account is missing', async () => {
  const nosql = { users: makeStore([]) };
  const sql = { isPg: false };

  await assert.rejects(
    clearDemoData({ sql, nosql, keepAdminUsername: 'admin' }),
    /No data was changed/,
  );
});
