'use strict';
const { sql, nosql } = require('./db');

const DEFAULTS = {
  libraryName: 'Crimson Page Library',
  tagline: 'Every shelf, one gentle search away.',
  currency: '₹',
  loanDays: 14,            // loan period
  maxRenewals: 2,
  graceDays: 1,            // days late before a fine starts
  finePerDay: 2,           // fine for each billable overdue day
  maxFine: 200,            // cap per item
  lostAfterDays: 30,       // overdue this long = presumed lost
  lostCharge: 300,         // charge when an item is marked lost
  blockCheckoutAtFines: 100, // unpaid fines at or above this block new loans
  maxLoans: 5,
  maxHolds: 3,
  holdWaitDays: 5,         // days a held book waits on the hold shelf
  publicSearch: true,      // anyone may search the catalogue without signing in
  shelfRanges: Array.from({ length: 65 }, (_, index) => ({
    shelf: index + 1,
    from: index === 0 ? '1' : '',
    to: index === 0 ? '89' : '',
  })),
};

let cache = null;

async function load() {
  const doc = await nosql.settings.findOneAsync({ _id: 'main' });
  const savedRanges = doc && doc.values ? doc.values.shelfRanges : null;
  const useDefaultRanges = !Array.isArray(savedRanges)
    || savedRanges.every((range) => !range || (!range.from && !range.to));
  cache = { ...DEFAULTS, ...(doc ? doc.values : {}) };
  if (useDefaultRanges) cache.shelfRanges = DEFAULTS.shelfRanges;
  if (useDefaultRanges) {
    await nosql.settings.updateAsync({ _id: 'main' }, { _id: 'main', values: cache }, { upsert: true });
  }
  await applyShelfRanges(cache.shelfRanges);
  return cache;
}
const get = () => cache || { ...DEFAULTS };

async function update(patch) {
  const next = { ...get(), ...patch };
  await nosql.settings.updateAsync({ _id: 'main' }, { _id: 'main', values: next }, { upsert: true });
  cache = next;
  return next;
}

async function applyShelfRanges(ranges = get().shelfRanges) {
  const numericBookNumber = sql.isPg
    ? `book_number ~ '^[0-9]+$' AND CAST(book_number AS NUMERIC)`
    : `book_number <> '' AND book_number NOT GLOB '*[^0-9]*' AND CAST(book_number AS INTEGER)`;
  const conditions = [];
  const cases = [];
  const caseArgs = [];
  const whereArgs = [];
  for (const range of ranges) {
    if (!range || !/^\d+$/.test(String(range.from || ''))) continue;
    const from = Number(range.from);
    const to = Number(range.to || range.from);
    if (!Number.isSafeInteger(from) || !Number.isSafeInteger(to) || from > to) continue;
    const condition = `${numericBookNumber} BETWEEN ? AND ?`;
    conditions.push(`(${condition})`);
    cases.push(`WHEN ${condition} THEN ?`);
    caseArgs.push(from, to, String(range.shelf));
    whereArgs.push(from, to);
  }
  if (!conditions.length) return 0;
  const mappedShelf = `CASE ${cases.join(' ')} ELSE shelf_number END`;
  const result = await sql.prepare(`UPDATE items SET shelf_number=${mappedShelf}
    WHERE (${conditions.join(' OR ')}) AND shelf_number<>${mappedShelf}`).run(...caseArgs, ...whereArgs, ...caseArgs);
  return Number(result.changes || 0);
}

function shelfForBookNumber(value, ranges = get().shelfRanges) {
  const text = String(value == null ? '' : value).trim();
  if (!/^\d+$/.test(text)) return null;
  const number = Number(text);
  if (!Number.isSafeInteger(number)) return null;
  const range = ranges.find((item) => {
    if (!item || !item.from) return false;
    const start = Number(item.from);
    const end = item.to ? Number(item.to) : start;
    return number >= start && number <= end;
  });
  return range ? range.shelf : null;
}

module.exports = { DEFAULTS, load, get, update, applyShelfRanges, shelfForBookNumber };
