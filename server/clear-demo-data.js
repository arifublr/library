'use strict';

const SQL_TABLES = ['loans', 'items', 'biblio'];
const NO_SQL_COLLECTIONS = ['sessions', 'challenges', 'holds', 'fines', 'audit', 'shelves'];

async function sqlTables(sql) {
  const rows = sql.isPg
    ? await sql.prepare("SELECT table_name FROM information_schema.tables WHERE table_schema='public'").all()
    : await sql.prepare("SELECT name AS table_name FROM sqlite_master WHERE type='table'").all();
  return new Set(rows.map((row) => row.table_name));
}

async function sqlCounts(sql, tables) {
  const counts = {};
  for (const table of SQL_TABLES) {
    counts[table] = tables.has(table)
      ? Number((await sql.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get()).count)
      : 0;
  }
  return counts;
}

async function deleteSqlRows(sql, tables) {
  if (sql.isPg) {
    const client = await sql.pool.connect();
    try {
      await client.query('BEGIN');
      for (const table of SQL_TABLES) {
        if (tables.has(table)) await client.query(`DELETE FROM ${table}`);
      }
      await client.query('COMMIT');
    } catch (error) {
      try {
        await client.query('ROLLBACK');
      } catch (rollbackError) {
        throw new Error(`${error.message}; rollback also failed: ${rollbackError.message}`);
      }
      throw error;
    } finally {
      client.release();
    }
    return;
  }
  sql.transaction(() => {
    for (const table of SQL_TABLES) {
      if (tables.has(table)) sql.prepare(`DELETE FROM ${table}`).run();
    }
  })();
}

async function clearDemoData({ sql, nosql, keepAdminUsername, dryRun = false, requireCatalogTables = false }) {
  if (typeof keepAdminUsername !== 'string' || !keepAdminUsername.trim()) {
    throw new Error('An admin username to preserve is required.');
  }

  const adminCount = await nosql.users.countAsync({ username: keepAdminUsername, role: 'admin' });
  if (adminCount !== 1) {
    throw new Error(`Expected exactly one admin account named "${keepAdminUsername}", found ${adminCount}. No data was changed.`);
  }
  const admin = await nosql.users.findOneAsync({ username: keepAdminUsername, role: 'admin' });
  const users = await nosql.users.findAsync({});
  const usersToRemove = users.filter((user) => user._id !== admin._id);
  const tables = await sqlTables(sql);
  if (requireCatalogTables && SQL_TABLES.some((table) => !tables.has(table))) {
    throw new Error('The hosted SQL database is missing expected library tables. No data was changed.');
  }

  const before = {
    adminAccountsKept: 1,
    otherAccounts: usersToRemove.length,
    collections: {},
    settingsKept: await nosql.settings.countAsync({}),
    sql: await sqlCounts(sql, tables),
  };
  for (const name of NO_SQL_COLLECTIONS) before.collections[name] = await nosql[name].countAsync({});

  if (dryRun) return { dryRun: true, before };

  await deleteSqlRows(sql, tables);
  const removed = { ...before, collections: { ...before.collections } };
  for (const name of NO_SQL_COLLECTIONS) await nosql[name].removeAsync({}, { multi: true });
  for (const user of usersToRemove) await nosql.users.removeAsync({ _id: user._id }, {});

  return { dryRun: false, removed };
}

function parseArgs(args) {
  const value = (name) => {
    const arg = args.find((item) => item.startsWith(`${name}=`));
    return arg ? arg.slice(name.length + 1) : null;
  };
  return {
    target: value('--target'),
    keepAdminUsername: value('--keep-admin'),
    dryRun: args.includes('--dry-run'),
    confirmed: args.includes('--confirm-clear-demo-data'),
  };
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (!['local', 'hosted'].includes(options.target) || !options.keepAdminUsername
    || options.dryRun === options.confirmed) {
    throw new Error(
      'Usage: node server/clear-demo-data.js --target=local|hosted --keep-admin=USERNAME (--dry-run | --confirm-clear-demo-data)',
    );
  }

  if (options.target === 'local') {
    const path = require('node:path');
    const fs = require('node:fs');
    process.env.DATABASE_URL = '';
    process.env.POSTGRES_URL = '';
    process.env.MONGODB_URI = '';
    process.env.RENDER = '';
    process.env.RENDER_EXTERNAL_URL = '';
    process.env.VERCEL = '';
    process.env.AWS_LAMBDA_FUNCTION_NAME = '';
    process.env.DATA_DIR = path.resolve(__dirname, '..', 'data');
    process.env.SQL_DATABASE = 'catalogue.sqlite';

    const dataDir = process.env.DATA_DIR;
    const hasDbFile = fs.existsSync(path.join(dataDir, 'catalogue.sqlite'))
      || (fs.existsSync(dataDir) && fs.readdirSync(dataDir).some((name) => name.endsWith('.db')));
    if (!hasDbFile) {
      console.log('No local database files found; nothing changed.');
      return;
    }
  }

  const config = require('./config');
  if (options.target === 'hosted' && (!config.DATABASE_URL || !config.MONGODB_URI)) {
    throw new Error('Hosted cleanup requires both PostgreSQL and MongoDB environment variables. No data was changed.');
  }

  const { sql, nosql } = require('./db');
  try {
    const result = await clearDemoData({
      sql,
      nosql,
      keepAdminUsername: options.keepAdminUsername,
      dryRun: options.dryRun,
      requireCatalogTables: options.target === 'hosted',
    });
    console.log(JSON.stringify({
      target: options.target,
      sqlBackend: config.DATABASE_URL ? 'PostgreSQL' : 'local SQLite',
      noSqlBackend: config.MONGODB_URI ? 'MongoDB' : 'local NeDB',
      ...result,
    }, null, 2));
  } finally {
    if (nosql._client) await nosql._client.close();
    if (sql.isPg && sql.pool) await sql.pool.end();
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

module.exports = clearDemoData;
