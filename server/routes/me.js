'use strict';
/** Student self-service: loans, holds, fines, reading history, saved list. */
const express = require('express');
const { sql, nosql } = require('../db');
const circ = require('../circ');
const settings = require('../settings');
const A = require('../auth');
const { wrap, int, HttpError } = require('../util');
const { mergeShelf } = require('../shelf-sync');

const r = express.Router();
r.use(A.requireRole('student'));

r.get('/summary', wrap(async (req, res) => {
  const id = req.user._id;
  const s = settings.get();
  const openLoans = await circ.openLoansFor(id);
  const loans = await circ.annotateRenewable(openLoans);
  const fines = await nosql.fines.findAsync({ patronId: id }).sort({ createdAt: -1 });
  const holds = await nosql.holds.findAsync({ patronId: id, status: { $in: ['pending', 'waiting'] } }).sort({ createdAt: 1 });
  const accruing = loans.reduce((t, l) => t + l.accruedFine, 0);
  const unpaid = fines.filter((f) => f.status === 'unpaid').reduce((t, f) => t + f.amount, 0);
  const holdsWithTitle = await Promise.all(holds.map(withTitle));
  res.json({ loans, fines, holds: holdsWithTitle, unpaid, accruing,
    limits: { maxLoans: s.maxLoans, maxHolds: s.maxHolds, blockAt: s.blockCheckoutAtFines } });
}));

const withTitle = async (h) => {
  const b = (await sql.prepare('SELECT title, author FROM biblio WHERE id=?').get(h.biblioId)) || {};
  return { id: h._id, biblioId: h.biblioId, title: b.title, author: b.author, status: h.status, createdAt: h.createdAt, barcode: h.barcode, expiresAt: h.expiresAt };
};

r.get('/history', wrap(async (req, res) => res.json({ loans: await circ.historyFor(req.user._id, 50) })));

r.post('/holds', wrap(async (req, res) => {
  const biblioId = int(req.body.biblioId, { min: 1, name: 'Book' });
  const s = settings.get();
  if (!(await sql.prepare('SELECT 1 FROM biblio WHERE id=?').get(biblioId))) throw new HttpError(404, 'Book not found');
  const mine = await nosql.holds.findAsync({ patronId: req.user._id, status: { $in: ['pending', 'waiting'] } });
  if (mine.length >= s.maxHolds) throw new HttpError(409, `You can reserve up to ${s.maxHolds} books at a time`);
  if (mine.some((h) => h.biblioId === biblioId)) throw new HttpError(409, 'You have already reserved this book');
  const open = await circ.openLoansFor(req.user._id);
  if (open.some((l) => l.biblioId === biblioId)) throw new HttpError(409, 'You already have this book');
  const hold = await nosql.holds.insertAsync({
    patronId: req.user._id, patronName: req.user.name, biblioId, status: 'pending', createdAt: new Date().toISOString(),
  });
  await circ.promoteNextHold(biblioId); // a free copy goes straight to the hold shelf
  await A.audit(req, 'hold.place', { biblioId });
  res.json({ ok: true, id: hold._id });
}));

r.delete('/holds/:id', wrap(async (req, res) => {
  const h = await nosql.holds.findOneAsync({ _id: req.params.id, patronId: req.user._id, status: { $in: ['pending', 'waiting'] } });
  if (!h) throw new HttpError(404, 'Reservation not found');
  await nosql.holds.updateAsync({ _id: h._id }, { $set: { status: 'cancelled' } });
  if (h.itemId) {
    await sql.prepare(`UPDATE items SET status='available' WHERE id=? AND status='on_hold'`).run(h.itemId);
    await circ.promoteNextHold(h.biblioId);
  }
  res.json({ ok: true });
}));

r.post('/renew/:loanId', wrap(async (req, res) => {
  const out = await circ.renew(int(req.params.loanId, { min: 1, name: 'loan' }), { patronId: req.user._id });
  await A.audit(req, 'loan.renew', { loanId: req.params.loanId, by: 'student' });
  res.json(out);
}));

r.get('/shelf', wrap(async (req, res) => {
  const s = await nosql.shelves.findOneAsync({ _id: req.user._id });
  const ids = s && Array.isArray(s.biblioIds) ? s.biblioIds : [];
  if (!ids.length) return res.json({ ids, results: [] });
  const rows = await sql.prepare(`SELECT * FROM biblio WHERE id IN (${ids.map(() => '?').join(',')})`).all(...ids);
  const av = await circ.availabilityMap(ids);
  res.json({ ids, results: rows.map((b) => ({ id: b.id, title: b.title, author: b.author, year: b.year, available: (av[b.id] || {}).available || 0, copies: (av[b.id] || {}).copies || 0 })) });
}));

r.post('/shelf/sync', wrap(async (req, res) => {
  const parseIds = (value, name) => {
    if (!Array.isArray(value) || value.length > 100
      || value.some((id) => !Number.isSafeInteger(id) || id < 1)
      || new Set(value).size !== value.length) {
      throw new HttpError(400, `${name} must contain up to 100 unique book IDs`);
    }
    return value;
  };
  const baseIds = parseIds(req.body.baseIds, 'Base list');
  const desiredIds = parseIds(req.body.desiredIds, 'Updated list');
  if (desiredIds.length) {
    const books = await sql.prepare(`SELECT id FROM biblio WHERE id IN (${desiredIds.map(() => '?').join(',')})`).all(...desiredIds);
    if (books.length !== desiredIds.length) throw new HttpError(409, 'A saved book is no longer in the catalogue. Review your reading list.');
  }
  const currentShelf = await nosql.shelves.findOneAsync({ _id: req.user._id });
  const currentIds = currentShelf && Array.isArray(currentShelf.biblioIds) ? currentShelf.biblioIds : [];
  const { conflicts, changedLocally, mergedIds } = mergeShelf(baseIds, desiredIds, currentIds);

  if (conflicts.length) {
    res.status(409).json({
      error: 'The online reading list changed while this device had offline edits. Review the conflict before syncing.',
      ids: currentIds,
      conflicts,
    });
    return;
  }

  const now = new Date().toISOString();
  if (!currentShelf) {
    if (mergedIds.length) await nosql.shelves.insertAsync({ _id: req.user._id, biblioIds: mergedIds, updatedAt: now });
  } else if (mergedIds.join(',') !== currentIds.join(',')) {
    const updated = await nosql.shelves.updateAsync(
      { _id: req.user._id, biblioIds: currentIds },
      { $set: { biblioIds: mergedIds, updatedAt: now } },
    );
    if (!updated) {
      const latest = await nosql.shelves.findOneAsync({ _id: req.user._id });
      res.status(409).json({
        error: 'The online reading list changed during sync. Review the conflict before syncing.',
        ids: latest ? latest.biblioIds : [],
        conflicts: changedLocally,
      });
      return;
    }
  }

  await A.audit(req, 'shelf.sync', { changed: changedLocally.length });
  res.json({ ids: mergedIds });
}));

r.post('/shelf/:biblioId', wrap(async (req, res) => {
  const id = int(req.params.biblioId, { min: 1, name: 'Book' });
  const s = (await nosql.shelves.findOneAsync({ _id: req.user._id })) || { _id: req.user._id, biblioIds: [] };
  const has = s.biblioIds.includes(id);
  s.biblioIds = has ? s.biblioIds.filter((x) => x !== id) : [...s.biblioIds, id].slice(-100);
  s.updatedAt = new Date().toISOString();
  await nosql.shelves.updateAsync({ _id: s._id }, s, { upsert: true });
  res.json({ saved: !has });
}));

module.exports = r;
