'use strict';
/** Admin only: settings, data uploads, accounts, audit trail, exports. */
const express = require('express');
const crypto = require('crypto');
const { sql, nosql } = require('../db');
const settings = require('../settings');
const A = require('../auth');
const csv = require('../csv');
const staff = require('./staff');
const { wrap, str, int, HttpError, bad } = require('../util');
const archiveStudentAccounts = require('../archive-students');

const r = express.Router();
r.use(A.requireRole('admin'));

/* ----- settings ----- */
const NUM = {
  loanDays: [1, 120], maxRenewals: [0, 10], graceDays: [0, 30], finePerDay: [0, 1000], maxFine: [0, 100000],
  lostAfterDays: [1, 365], lostCharge: [0, 100000], blockCheckoutAtFines: [0, 100000],
  maxLoans: [1, 50], maxHolds: [0, 20], holdWaitDays: [1, 30],
};
r.get('/settings', (req, res) => res.json({ settings: settings.get() }));
r.put('/settings', wrap(async (req, res) => {
  const patch = {};
  const b = req.body || {};
  if ('libraryName' in b) patch.libraryName = str(b.libraryName, { max: 80, min: 2, name: 'Library name' });
  if ('tagline' in b) patch.tagline = str(b.tagline, { max: 120 });
  if ('currency' in b) patch.currency = str(b.currency, { max: 4, min: 1, name: 'Currency symbol' });
  if ('publicSearch' in b) patch.publicSearch = b.publicSearch === true;
  for (const [k, [min, max]] of Object.entries(NUM)) if (k in b) patch[k] = int(b[k], { min, max, name: k });
  if ('shelfRanges' in b) {
    if (!Array.isArray(b.shelfRanges) || b.shelfRanges.length !== 65) throw bad('Shelf ranges must include all 65 shelves');
    const parsed = b.shelfRanges.map((range, index) => {
      if (!range || Number(range.shelf) !== index + 1) throw bad(`Shelf range ${index + 1} is invalid`);
      const readNumber = (value, label) => {
        const text = String(value == null ? '' : value).trim();
        if (!text) return '';
        if (!/^\d{1,9}$/.test(text) || Number(text) < 1 || Number(text) > 999999999) {
          throw bad(`${label} must be a positive whole number`);
        }
        return String(Number(text));
      };
      const from = readNumber(range.from, `Shelf ${index + 1} start`);
      const to = readNumber(range.to, `Shelf ${index + 1} end`);
      if (!from && to) throw bad(`Shelf ${index + 1} needs a start number`);
      if (from && to && Number(from) > Number(to)) throw bad(`Shelf ${index + 1} start must not exceed its end`);
      return { shelf: index + 1, from, to };
    });
    const configured = parsed.filter((range) => range.from).map((range) => ({
      shelf: range.shelf, from: Number(range.from), to: Number(range.to || range.from),
    }));
    for (let i = 0; i < configured.length; i++) {
      for (let j = i + 1; j < configured.length; j++) {
        if (configured[i].from <= configured[j].to && configured[j].from <= configured[i].to) {
          throw bad(`Shelf ${configured[i].shelf} overlaps Shelf ${configured[j].shelf}`);
        }
      }
    }
    patch.shelfRanges = parsed;
  }
  const before = settings.get();
  const next = await settings.update(patch);
  const shelfAssignmentsUpdated = 'shelfRanges' in patch
    ? await settings.applyShelfRanges(next.shelfRanges) : 0;
  const changed = Object.keys(patch).filter((k) => before[k] !== next[k]);
  await A.audit(req, 'settings.update', { changed, shelfAssignmentsUpdated });
  res.json({ settings: next, shelfAssignmentsUpdated });
}));

/* ----- uploading data (CSV) ----- */
const clean = (v, n) => String(v || '').replace(/[\u0000-\u001F]/g, ' ').trim().slice(0, n);
const aliases = (v) => [...new Set(String(v || '').split(/[|;]/).map((x) => x.trim()).filter(Boolean))];

r.post('/import/catalog', wrap(async (req, res) => {
  const rows = csv.parse(str(req.body.csv, { max: 5_000_000, min: 1, name: 'CSV file' }));
  if (!rows.length) throw bad('The file has no rows');
  if (rows.length > 20000) throw bad('Please upload up to 20,000 rows at a time');
  if (!('title' in rows[0])) throw bad('The file needs a "title" column');
  const section = clean(req.body.section, 20).toLowerCase();
  const sectionLanguages = { english: 'English', urdu: 'Urdu', arabic: 'Arabic', malayalam: 'Malayalam' };
  const out = { titlesCreated: 0, titlesUpdated: 0, itemsCreated: 0, itemsUpdated: 0, skipped: 0, errors: [] };
  const find = sql.prepare(`SELECT id FROM biblio WHERE (isbn <> '' AND isbn = ?) OR (lower(title)=lower(?) AND lower(author)=lower(?)) LIMIT 1`);
  const ins = sql.prepare(`INSERT INTO biblio (title,author,isbn,publisher,year,language,classification,subjects,search_aliases,call_number,description) VALUES (?,?,?,?,?,?,?,?,?,?,?)`);
  const initialCopies = await sql.prepare(`SELECT i.id,i.biblio_id,i.barcode,i.book_number,b.title
    FROM items i JOIN biblio b ON b.id=i.biblio_id`).all();
  const matchedCopyIds = new Set();

  // Keep the catalogue details that existing loans displayed before this import changes them.
  await sql.prepare(`UPDATE loans SET
    book_barcode=COALESCE(book_barcode,(SELECT i.barcode FROM items i WHERE i.id=loans.item_id)),
    book_title=COALESCE(book_title,(SELECT b.title FROM items i JOIN biblio b ON b.id=i.biblio_id WHERE i.id=loans.item_id)),
    book_author=COALESCE(book_author,(SELECT b.author FROM items i JOIN biblio b ON b.id=i.biblio_id WHERE i.id=loans.item_id)),
    book_call_number=COALESCE(book_call_number,(SELECT b.call_number FROM items i JOIN biblio b ON b.id=i.biblio_id WHERE i.id=loans.item_id))
    WHERE book_barcode IS NULL OR book_title IS NULL OR book_author IS NULL OR book_call_number IS NULL`).run();

  for (const [i, x] of rows.entries()) {
    try {
      const title = clean(x.title, 200);
      if (!title) { out.skipped++; out.errors.push(`Row ${i + 2}: missing title`); continue; }
      const bookNumber = clean(x.book_number || x.book_no, 40);
      const isbn = clean(x.isbn, 20).replace(/[^0-9Xx-]/g, '');
      const author = clean(x.author, 150);
      const classification = clean(x.classification, 100);
      const incomingAliases = aliases(clean(x.search_aliases, 1000));
      const categories = clean(x.categories || x.category || x.subjects, 200);
      const categoryNames = aliases(categories);
      if (section === 'general') {
        if (!categoryNames.includes('General')) categoryNames.push('General');
      } else if (sectionLanguages[section]) {
        if (!categoryNames.includes(sectionLanguages[section])) categoryNames.push(sectionLanguages[section]);
      }
      const subjects = categoryNames.join('|');
      const language = sectionLanguages[section] || clean(x.language, 40) || 'English';
      const yearText = clean(x.year, 10);
      const year = yearText ? parseInt(yearText, 10) : null;
      if (yearText && (!/^\d{4}$/.test(yearText) || year < 1000 || year > 2100)) throw new Error('year must be between 1000 and 2100');
      let id = ((await find.get(isbn, title, author)) || {}).id;
      const incomingBarcode = clean(x.barcode, 40);
      if (incomingBarcode) {
        const barcodeItem = await sql.prepare('SELECT biblio_id FROM items WHERE barcode=?').get(incomingBarcode);
        if (barcodeItem && (!id || Number(barcodeItem.biblio_id) !== Number(id))) {
          throw new Error(`barcode ${incomingBarcode} belongs to a different title`);
        }
      }
      if (!id) {
        const insRes = await ins.run(title, author, isbn, clean(x.publisher, 100), year, language,
          classification, subjects, incomingAliases.join('|'),
          clean(x.call_number, 40), clean(x.description, 1500));
        id = insRes.lastInsertRowid;
        out.titlesCreated++;
      } else {
        const existing = await sql.prepare('SELECT * FROM biblio WHERE id=?').get(id);
        const updates = { title, author, isbn, publisher: clean(x.publisher, 100), language,
          classification, subjects, search_aliases: incomingAliases.join('|'), call_number: clean(x.call_number, 40),
          description: clean(x.description, 1500) };
        if (yearText) updates.year = year;
        const changed = Object.entries(updates).filter(([key, value]) => value !== '' && value !== existing[key]);
        if (changed.length) {
          await sql.prepare(`UPDATE biblio SET ${changed.map(([key]) => `${key}=?`).join(',')} WHERE id=?`)
            .run(...changed.map(([, value]) => value), id);
          out.titlesUpdated++;
        }
      }

      const copies = Math.min(Math.max(parseInt(x.copies, 10) || 1, 1), 20);
      for (let c = 0; c < copies; c++) {
        const barcode = c === 0 ? incomingBarcode : '';
        const copyBookNumber = c === 0 ? bookNumber : '';
        let item = null;
        if (barcode) {
          item = await sql.prepare('SELECT * FROM items WHERE barcode=?').get(barcode);
          if (item && Number(item.biblio_id) !== Number(id)) throw new Error(`barcode ${barcode} belongs to a different title`);
        }
        if (!item && copyBookNumber) {
          const matches = await sql.prepare('SELECT * FROM items WHERE biblio_id=? AND book_number=? ORDER BY id').all(id, copyBookNumber);
          item = matches.find((copy) => !matchedCopyIds.has(copy.id)) || null;
          if (!item && matches.length) throw new Error(`book number ${copyBookNumber} is repeated in the CSV`);
        }
        if (!item && !barcode && !copyBookNumber) {
          const existing = await sql.prepare('SELECT * FROM items WHERE biblio_id=? ORDER BY id').all(id);
          item = existing.find((copy) => !matchedCopyIds.has(copy.id)) || null;
        }

        const explicitShelf = clean(x.shelf_number, 40);
        const mappedShelf = settings.shelfForBookNumber(copyBookNumber);
        if (item) {
          const incomingLocation = clean(x.location, 60);
          const shelfNumber = mappedShelf !== null ? String(mappedShelf) : explicitShelf || item.shelf_number;
          const barcodeOwner = barcode ? await sql.prepare('SELECT id FROM items WHERE barcode=?').get(barcode) : null;
          if (barcodeOwner && barcodeOwner.id !== item.id) throw new Error(`barcode ${barcode} is already assigned to another copy`);
          const changes = {
            barcode: barcode || item.barcode,
            book_number: copyBookNumber || item.book_number,
            location: incomingLocation || item.location,
            shelf_number: shelfNumber,
          };
          const changed = Object.entries(changes).filter(([key, value]) => value !== item[key]);
          if (changed.length) {
            await sql.prepare(`UPDATE items SET ${changed.map(([key]) => `${key}=?`).join(',')} WHERE id=?`)
              .run(...changed.map(([, value]) => value), item.id);
            out.itemsUpdated++;
          }
          matchedCopyIds.add(item.id);
        } else {
          if (barcode && await sql.prepare('SELECT 1 FROM items WHERE barcode=?').get(barcode)) {
            throw new Error(`barcode ${barcode} is already assigned to another copy`);
          }
          await staff.addItem(id, clean(x.location, 60) || 'Main Shelves', barcode || undefined, explicitShelf, copyBookNumber);
          out.itemsCreated++;
        }
      }
    } catch (e) { out.skipped++; out.errors.push(`Row ${i + 2}: ${e.message}`); }
  }
  const omittedCopies = initialCopies.filter((copy) => !matchedCopyIds.has(copy.id));
  out.notInCsvCount = omittedCopies.length;
  out.notInCsv = omittedCopies.slice(0, 30).map((copy) => ({
    title: copy.title, barcode: copy.barcode, bookNumber: copy.book_number,
  }));
  out.errors = out.errors.slice(0, 30);
  await A.audit(req, 'import.catalog', {
    titlesCreated: out.titlesCreated, titlesUpdated: out.titlesUpdated,
    itemsCreated: out.itemsCreated, itemsUpdated: out.itemsUpdated, copiesNotInCsv: out.notInCsvCount,
  });
  res.json(out);
}));

r.get('/inventory', wrap(async (req, res) => {
  const q = str(req.query.q, { max: 120 });
  const requestedStatus = str(req.query.status, { max: 20 });
  const status = ['unchecked', 'available', 'missing'].includes(requestedStatus) ? requestedStatus : 'all';
  const page = int(req.query.page, { min: 1, max: 10000, def: 1, name: 'page' });
  const per = 50;
  const where = [], args = [];
  if (q) {
    const op = sql.isPg ? 'ILIKE' : 'LIKE';
    const term = `%${q}%`;
    where.push(`(b.title ${op} ? OR b.author ${op} ? OR b.search_aliases ${op} ? OR i.barcode ${op} ?)`);
    args.push(term, term, term, term);
  }
  if (status !== 'all') { where.push('i.inventory_status=?'); args.push(status); }
  const W = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const counts = await sql.prepare(`SELECT inventory_status, COUNT(*) count FROM items GROUP BY inventory_status`).all();
  const summary = { total: 0, unchecked: 0, available: 0, missing: 0 };
  for (const row of counts) {
    const count = Number(row.count);
    summary.total += count;
    if (row.inventory_status in summary) summary[row.inventory_status] = count;
  }
  const total = Number((await sql.prepare(`SELECT COUNT(*) count FROM items i JOIN biblio b ON b.id=i.biblio_id ${W}`).get(...args)).count);
  const items = await sql.prepare(`SELECT i.id, i.biblio_id, i.barcode, i.location, i.shelf_number, i.status item_status,
    i.inventory_status, i.inventory_checked_at, b.title, b.author
    FROM items i JOIN biblio b ON b.id=i.biblio_id ${W}
    ORDER BY LOWER(b.title), i.barcode LIMIT ? OFFSET ?`).all(...args, per, (page - 1) * per);
  res.json({ items, counts: summary, total, page, per });
}));

r.patch('/inventory/:id', wrap(async (req, res) => {
  const id = int(req.params.id, { min: 1, name: 'item' });
  const inventoryStatus = str(req.body.inventoryStatus, { max: 20 });
  if (!['unchecked', 'available', 'missing'].includes(inventoryStatus)) throw bad('Inventory status must be unchecked, available or missing');
  const item = await sql.prepare('SELECT barcode FROM items WHERE id=?').get(id);
  if (!item) throw new HttpError(404, 'Copy not found');
  const checkedAt = inventoryStatus === 'unchecked' ? null : new Date().toISOString();
  await sql.prepare('UPDATE items SET inventory_status=?, inventory_checked_at=? WHERE id=?').run(inventoryStatus, checkedAt, id);
  await A.audit(req, 'inventory.check', { barcode: item.barcode, status: inventoryStatus });
  res.json({ ok: true, inventoryStatus, checkedAt });
}));

r.post('/import/patrons', wrap(async (req, res) => {
  const rows = csv.parse(str(req.body.csv, { max: 5_000_000, min: 1, name: 'CSV file' }));
  if (!rows.length) throw bad('The file has no rows');
  if (rows.length > 5000) throw bad('Please upload up to 5,000 students at a time');
  if (!('name' in rows[0])) throw bad('The file needs a "name" column');
  const out = { created: 0, skipped: 0, errors: [], credentials: [] };
  for (const [i, x] of rows.entries()) {
    const name = clean(x.name, 80);
    const card = clean(x.admission_number || x.ad_no || x.card_number, 20);
    const batch = clean(x.batch || x.class, 40);
    if (name.length < 2 || !card || !batch) { out.skipped++; out.errors.push(`Row ${i + 2}: name, admission_number and batch are required`); continue; }
    const username = clean(x.username, 40).toLowerCase();
    if (!/^[a-z0-9._-]{3,40}$/.test(username)) { out.skipped++; out.errors.push(`Row ${i + 2}: invalid username`); continue; }
    if (await nosql.users.findOneAsync({ $or: [{ username }, { cardNumber: card }] })) { out.skipped++; out.errors.push(`Row ${i + 2}: admission number ${card} or username already exists`); continue; }
    const temp = crypto.randomBytes(6).toString('base64url') + crypto.randomInt(10, 99);
    await nosql.users.insertAsync({
      role: 'student', name, username, cardNumber: card, email: clean(x.email, 120), className: batch, department: clean(x.department, 60),
      passHash: await A.hashPassword(temp), mustChangePassword: true, active: true, passkeys: [], createdAt: new Date().toISOString(),
    });
    out.created++; out.credentials.push({ name, username, admission_number: card, temporary_password: temp });
  }
  out.errors = out.errors.slice(0, 30);
  await A.audit(req, 'import.patrons', { created: out.created });
  res.json(out);
}));

r.post('/csv-credentials', wrap(async (req, res) => {
  const rows = Array.isArray(req.body.rows) ? req.body.rows.slice(0, 5000) : [];
  res.type('text/csv').send(csv.stringify(rows, ['name', 'username', 'admission_number', 'temporary_password']));
}));

/* ----- exports / backups ----- */
r.get('/export/catalog.csv', wrap(async (req, res) => {
  const rows = await sql.prepare(`SELECT b.title,i.book_number,b.author,b.isbn,b.publisher,b.year,b.language,b.classification,b.subjects,b.subjects categories,b.search_aliases,b.call_number,b.description,
    i.barcode,i.location,i.shelf_number,CASE WHEN i.id IS NULL THEN 0 ELSE 1 END copies
    FROM biblio b LEFT JOIN items i ON i.biblio_id=b.id ORDER BY b.id,i.id`).all();
  await A.audit(req, 'export.catalog', { rows: rows.length });
  res.type('text/csv').attachment('catalogue.csv').send(csv.stringify(rows, ['title', 'author', 'book_number', 'shelf_number', 'language', 'classification', 'call_number', 'barcode', 'categories', 'isbn', 'publisher', 'year', 'subjects', 'search_aliases', 'description', 'location', 'copies']));
}));
r.get('/export/backup.json', wrap(async (req, res) => {
  const strip = (u) => { const { passHash, passkeys, ...rest } = u; return { ...rest, passkeyCount: (passkeys || []).length }; };
  await A.audit(req, 'export.backup');
  res.attachment('library-backup.json').json({
    exportedAt: new Date().toISOString(), settings: settings.get(),
    biblio: await sql.prepare('SELECT * FROM biblio').all(), items: await sql.prepare('SELECT * FROM items').all(), loans: await sql.prepare('SELECT * FROM loans').all(),
    users: (await nosql.users.findAsync({})).map(strip), holds: await nosql.holds.findAsync({}), fines: await nosql.fines.findAsync({}),
  });
}));

/* ----- accounts ----- */
r.get('/users', wrap(async (req, res) => {
  const role = ['student', 'librarian', 'admin'].includes(req.query.role) ? req.query.role : null;
  const list = await nosql.users.findAsync(role ? { role } : { role: { $in: ['librarian', 'admin'] } }).sort({ role: 1, name: 1 }).limit(200);
  res.json({ users: list.map(A.publicUser).map((u, i) => ({ ...u, lastLogin: list[i].lastLogin || null })) });
}));
r.post('/users', wrap(async (req, res) => {
  const role = str(req.body.role, { max: 12 });
  if (!['librarian', 'admin'].includes(role)) throw bad('Staff role must be librarian or admin');
  const name = str(req.body.name, { max: 80, min: 2, name: 'Name' });
  const username = str(req.body.username, { max: 40, min: 3, name: 'Username' }).toLowerCase();
  if (!/^[a-z0-9._-]{3,40}$/.test(username)) throw bad('Username may use letters, numbers, dot, dash and underscore');
  if (await nosql.users.findOneAsync({ username })) throw new HttpError(409, 'That username is taken');
  const temp = crypto.randomBytes(6).toString('base64url') + crypto.randomInt(10, 99);
  const u = await nosql.users.insertAsync({
    role, name, username, email: str(req.body.email, { max: 120 }), passHash: await A.hashPassword(temp),
    mustChangePassword: true, active: true, passkeys: [], createdAt: new Date().toISOString(),
  });
  await A.audit(req, 'user.create', { username, role });
  res.json({ user: A.publicUser(u), tempPassword: temp });
}));
r.post('/users/archive', wrap(async (req, res) => {
  const ids = req.body && req.body.ids;
  if (!Array.isArray(ids) || ids.length < 1 || ids.length > 200
    || ids.some((id) => typeof id !== 'string' || !id || id.length > 100)
    || new Set(ids).size !== ids.length) {
    throw bad('Select between 1 and 200 unique student accounts to archive');
  }
  const result = await archiveStudentAccounts(ids, nosql);
  await A.audit(req, 'students.archive', result);
  res.json(result);
}));
r.patch('/users/:id', wrap(async (req, res) => {
  const u = await nosql.users.findOneAsync({ _id: req.params.id });
  if (!u) throw new HttpError(404, 'Account not found');
  const set = {}; let temp = null;
  if ('active' in req.body) {
    if (u._id === req.user._id && req.body.active === false) throw new HttpError(409, 'You cannot deactivate your own account');
    set.active = req.body.active === true;
    if (u.role === 'student' && set.active) set.archivedAt = null;
  }
  if ('role' in req.body) {
    if (u._id === req.user._id) throw new HttpError(409, 'You cannot change your own role');
    if (!['student', 'librarian', 'admin'].includes(req.body.role)) throw bad('Unknown role');
    set.role = req.body.role;
  }
  if (req.body.resetPassword === true) {
    temp = crypto.randomBytes(6).toString('base64url') + crypto.randomInt(10, 99);
    set.passHash = await A.hashPassword(temp); set.mustChangePassword = true; set.failed = 0; set.lockedUntil = 0;
  }
  if (req.body.clearPasskeys === true) set.passkeys = [];
  if (!Object.keys(set).length) throw bad('Nothing to change');
  await nosql.users.updateAsync({ _id: u._id }, { $set: set });
  if (set.active === false || temp || set.role) await nosql.sessions.removeAsync({ userId: u._id }, { multi: true });
  await A.audit(req, 'user.update', { target: u.username, fields: Object.keys(set).filter((k) => k !== 'passHash') });
  res.json({ ok: true, tempPassword: temp });
}));

/* ----- audit trail ----- */
r.get('/audit', wrap(async (req, res) => {
  const q = str(req.query.q, { max: 40 });
  const filter = q ? { $or: [{ action: new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i') }, { actorName: new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i') }] } : {};
  res.json({ events: await nosql.audit.findAsync(filter).sort({ at: -1 }).limit(150) });
}));

module.exports = r;
