import React, { useCallback, useEffect, useState } from 'react';

const PALETTE = ['#d7263d', '#b3182d', '#ee5a6f', '#e0384e', '#9c1226', '#f06a7d', '#c4223a'];
const fields = [['all', 'Everything'], ['title', 'Title'], ['author', 'Author'], ['subject', 'Subject'], ['isbn', 'ISBN'], ['callno', 'Call number']];
const api = (...args) => window.ReactPortal.api(...args);
const toast = (...args) => window.ReactPortal.toast(...args);

function icon(name) {
  const paths = {
    search: <><circle cx="10.5" cy="10.5" r="6.5" /><path d="m15.5 15.5 5 5" /></>,
    plus: <path d="M12 5v14M5 12h14" />,
  };
  return <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{paths[name]}</svg>;
}

function BookCover({ title, big = false }) {
  let seed = 0;
  for (const char of title || '') seed = (seed * 31 + char.charCodeAt(0)) >>> 0;
  const first = PALETTE[seed % PALETTE.length];
  const second = PALETTE[(seed >> 3) % PALETTE.length];
  return <div className={`cover${big ? ' big' : ''}`} style={{ background: `linear-gradient(150deg,${first},${second})` }}><span>{title}</span></div>;
}

function Availability({ book }) {
  if (book.available > 0) return <span className="pill ok">{book.available} of {book.copies} in</span>;
  if (book.copies) return <span className="pill warn">All out{book.nextDue ? ` · back ${new Date(book.nextDue).toLocaleDateString()}` : ''}</span>;
  return <span className="pill">No copies</span>;
}

function BookCard({ book, index, onOpen }) {
  return (
    <button className="book catalogue-record" data-id={book.id} style={{ '--i': index }} onClick={() => onOpen(book)}>
      <BookCover title={book.title} />
      <div className="book-info">
        <h3>{book.title || 'Untitled'}</h3>
        <span className="by">{book.author || 'Author not recorded'}</span>
        <div><Availability book={book} /></div>
      </div>
    </button>
  );
}

function normalize(value) {
  return String(value || '').normalize('NFKC').toLocaleLowerCase()
    .replace(/[\u064B-\u065F\u0670\u0640]/g, '').replace(/[أإآٱ]/g, 'ا').replace(/ى/g, 'ي');
}

function offlineResults(catalogue, query) {
  const terms = normalize(query.q).split(/\s+/).filter(Boolean);
  const bookFields = {
    title: (book) => [book.title, ...(book.searchAliases || [])],
    author: (book) => [book.author, ...(book.searchAliases || [])],
    subject: (book) => book.subjects || [],
    isbn: (book) => [book.isbn],
    callno: (book) => [book.callNumber],
    all: (book) => [book.title, book.author, book.classification, ...(book.searchAliases || []), ...(book.subjects || []), ...(book.items || []).flatMap((item) => [item.bookNumber, item.barcode]), book.isbn, book.callNumber, book.publisher, book.description],
  };
  const matched = catalogue.books.filter((book) => {
    if (query.available && !book.available) return false;
    if (query.language && book.language !== query.language) return false;
    if (query.subject && !(book.subjects || []).includes(query.subject)) return false;
    const text = normalize(bookFields[query.field](book).join(' '));
    return terms.every((term) => text.includes(term));
  });
  const subjects = {}, languages = {};
  matched.forEach((book) => {
    (book.subjects || []).forEach((subject) => { subjects[subject] = (subjects[subject] || 0) + 1; });
    languages[book.language] = (languages[book.language] || 0) + 1;
  });
  const top = (values, limit) => Object.entries(values).sort((a, b) => b[1] - a[1]).slice(0, limit).map(([name, count]) => ({ name, count }));
  const sorted = matched.sort((a, b) => String(a.title).localeCompare(String(b.title)));
  const per = 12;
  return {
    total: sorted.length,
    page: query.page,
    per,
    results: sorted.slice((query.page - 1) * per, query.page * per),
    facets: { subjects: top(subjects, 12), languages: top(languages, 6) },
  };
}

function BookGrid({ books, onOpen, className = '' }) {
  return <div className={`books${className ? ` ${className}` : ''}`}>{books.map((book, index) => <BookCard key={book.id} book={book} index={index} onOpen={onOpen} />)}</div>;
}

function shelfIndex(value, bookNumber) {
  const match = String(value || '').trim().match(/^(?:shelf\s*)?0*(\d{1,2})$/i);
  const number = match ? Number(match[1]) : 0;
  if (number >= 1 && number <= 65) return number;
  const bookNo = String(bookNumber || '').trim();
  const numericBookNo = /^\d+$/.test(bookNo) ? Number(bookNo) : 0;
  return numericBookNo >= 1 && numericBookNo <= 89 ? 1 : null;
}

function CatalogueFilters({ data, query, update }) {
  return (
    <div className="filters catalogue-filters">
      <button className="chip" aria-pressed={query.available} onClick={() => update({ available: !query.available })}>In now</button>
      {data.facets.languages.length > 1 && data.facets.languages.map((language) => (
        <button key={language.name} className="chip" aria-pressed={query.language === language.name} onClick={() => update({ language: query.language === language.name ? '' : language.name })}>
          {language.name} <small>{language.count}</small>
        </button>
      ))}
      {data.facets.subjects.map((subject) => (
        <button key={subject.name} className="chip" aria-pressed={query.subject === subject.name} onClick={() => update({ subject: query.subject === subject.name ? '' : subject.name })}>
          {subject.name} <small>{subject.count}</small>
        </button>
      ))}
      {(query.q || query.subject || query.language || query.available) && <button className="chip" onClick={() => update({ q: '', field: 'all', subject: '', language: '', available: false })}>Clear all</button>}
    </div>
  );
}

function CopyDetails({ book, staff, onRefresh }) {
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState('');
  const [savingBarcode, setSavingBarcode] = useState('');

  async function addCopy(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = Object.fromEntries(new FormData(form).entries());
    setError('');
    setSavingBarcode('new');
    try {
      await api('/staff/items', { method: 'POST', body: { ...data, biblioId: Number(book.id) } });
      toast('Copy added', 'ok');
      setAdding(false);
      await onRefresh();
    } catch (err) {
      setError(err.message);
    } finally {
      setSavingBarcode('');
    }
  }

  async function patchItem(barcode, patch) {
    setSavingBarcode(barcode);
    try {
      await api(`/staff/items/${encodeURIComponent(barcode)}`, { method: 'PATCH', body: patch });
      toast(patch.bookNumber !== undefined ? 'Book number saved' : patch.shelfNumber !== undefined ? 'Shelf number saved' : 'Copy updated', 'ok');
      await onRefresh();
    } catch (err) {
      toast(err.message, 'err');
      await onRefresh();
    } finally {
      setSavingBarcode('');
    }
  }

  return (
    <>
      <h3 style={{ marginTop: '1.2rem', fontSize: '1.05rem' }}>Copies and identifiers</h3>
      <div className="copies">
        {(book.items || []).map((item) => (
          <div className="copy" key={item.id || item.barcode}>
            <div className="grow">
              <dl className="kv">
                <dt>Book number</dt><dd>{item.bookNumber || 'Not recorded'}</dd>
                <dt>Shelf number</dt><dd>{item.shelfNumber || 'Not recorded'}</dd>
                <dt>Barcode</dt><dd>{item.barcode || 'Not recorded'}</dd>
              </dl>
              {staff && item.barcode && <>
                <label className="field small" style={{ maxWidth: 180, marginTop: '.4rem' }}>Edit book number
                  <input type="text" defaultValue={item.bookNumber || ''} maxLength="40" aria-label={`Book number for ${item.barcode}`} onBlur={(event) => {
                    if (event.target.value.trim() !== (item.bookNumber || '')) patchItem(item.barcode, { bookNumber: event.target.value.trim() });
                  }} disabled={savingBarcode === item.barcode} />
                </label>
                <label className="field small" style={{ maxWidth: 180, marginTop: '.4rem' }}>Edit shelf number
                  <input type="text" defaultValue={item.shelfNumber || ''} maxLength="40" aria-label={`Shelf number for ${item.barcode}`} onBlur={(event) => {
                    if (event.target.value.trim() !== (item.shelfNumber || '')) patchItem(item.barcode, { shelfNumber: event.target.value.trim() });
                  }} disabled={savingBarcode === item.barcode} />
                </label>
              </>}
            </div>
            <span className="row" style={{ gap: '.4rem' }}>
              {item.status === 'available' ? <span className="pill ok">On the shelf</span>
                : item.status === 'checked_out' ? <span className="pill warn">Out{item.dueAt ? ` · due ${new Date(item.dueAt).toLocaleDateString()}` : ''}</span>
                  : item.status === 'on_hold' ? <span className="pill">On hold shelf</span>
                    : <span className="pill bad">{String(item.status).replace('_', ' ')}</span>}
              {staff && item.barcode && item.status !== 'checked_out' && (
                <select value={item.status} disabled={savingBarcode === item.barcode} onChange={(event) => patchItem(item.barcode, { status: event.target.value })} style={{ width: 'auto', padding: '.3rem .6rem', borderRadius: 10 }} aria-label="Change status">
                  {['available', 'repair', 'lost', 'withdrawn'].map((status) => <option key={status} value={status}>{status}</option>)}
                </select>
              )}
            </span>
          </div>
        ))}
      </div>
      {adding ? (
        <form className="card stack" onSubmit={addCopy} style={{ marginTop: '1rem' }}>
          <h3>Add a copy</h3>
          <label className="field">Book number<input name="bookNumber" maxLength="40" /></label>
          <label className="field">Barcode<input name="barcode" maxLength="40" placeholder="Leave blank to generate" /></label>
          <label className="field">Location<input name="location" maxLength="60" defaultValue="Main Shelves" /></label>
          <label className="field">Shelf number<input name="shelfNumber" maxLength="40" /></label>
          {error && <div className="error" role="alert">{error}</div>}
          <div className="row"><button className="btn" type="submit" disabled={savingBarcode === 'new'}>{savingBarcode === 'new' ? 'Adding…' : 'Add copy'}</button><button className="btn ghost" type="button" onClick={() => setAdding(false)}>Cancel</button></div>
        </form>
      ) : staff && <button className="btn soft" style={{ marginTop: '1rem' }} onClick={() => setAdding(true)}>{icon('plus')} Add a copy</button>}
    </>
  );
}

function BookDetails({ book, staff, student, offline, onClose, onRefresh }) {
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(!!book.saved);
  useEffect(() => setSaved(!!book.saved), [book.id, book.saved]);
  async function hold() {
    setBusy(true);
    try {
      await api('/me/holds', { method: 'POST', body: { biblioId: Number(book.id) } });
      toast('Reserved. We will tell you at the desk when it is ready.', 'ok');
      await onRefresh();
    } catch (error) {
      toast(error.message, 'err');
    } finally {
      setBusy(false);
    }
  }
  async function cancelHold() {
    setBusy(true);
    try {
      await api(`/me/holds/${book.myHold._id}`, { method: 'DELETE' });
      toast('Reservation cancelled', 'ok');
      await onRefresh();
    } catch (error) {
      toast(error.message, 'err');
    } finally {
      setBusy(false);
    }
  }
  async function toggleSaved() {
    setBusy(true);
    try {
      if (offline) {
        const shelf = await window.ReactPortal.getOfflineShelf();
        const next = !shelf.ids.includes(Number(book.id));
        await window.ReactPortal.setOfflineShelfBook(Number(book.id), next);
        setSaved(next);
        toast(next ? 'Saved on this device' : 'Removed from this device', 'ok');
        return;
      }
      const result = await api(`/me/shelf/${book.id}`, { method: 'POST', body: {} });
      setSaved(result.saved);
      const shelf = await window.ReactPortal.syncOfflineShelf();
      toast(result.saved ? 'Saved to your list' : 'Removed from your list', 'ok');
      if (shelf && shelf.conflict) toast('Review the reading-list conflict in My library.', 'err');
      await onRefresh();
    } catch (error) {
      toast(error.message, 'err');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="scrim" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <div className="modal" role="dialog" aria-modal="true" tabIndex="-1">
        <button className="modal-x" onClick={onClose} aria-label="Close">×</button>
        <h2>Book details</h2>
        {offline && <p className="hint">Saved catalogue record. Availability may have changed; reservations need an internet connection.</p>}
        <div className="detail-top"><BookCover title={book.title} big />
          <div className="grow stack" style={{ gap: '.8rem' }}>
            <div className="row"><Availability book={book} />{book.holds ? <span className="pill">{book.holds} waiting</span> : null}</div>
            <dl className="kv">
              <dt>Title</dt><dd>{book.title || '—'}</dd>
              <dt>Author</dt><dd>{book.author || '—'}</dd>
              <dt>Language</dt><dd>{book.language || '—'}</dd>
              <dt>Classification</dt><dd>{book.classification || '—'}</dd>
              <dt>Call number</dt><dd>{book.callNumber || '—'}</dd>
            </dl>
          </div>
        </div>
        <CopyDetails book={book} staff={staff && !offline} onRefresh={onRefresh} />
        <div className="row" style={{ marginTop: '1.4rem' }}>
          {student && !offline && (book.myHold
            ? <><button className="btn soft" disabled={busy} onClick={cancelHold}>{book.myHold.status === 'waiting' ? 'Cancel pickup' : 'Cancel reservation'}</button>
              {book.myHold.status === 'waiting' ? <span className="pill ok">Ready at the desk until {new Date(book.myHold.expiresAt).toLocaleDateString()}</span> : <span className="pill">In the queue</span>}</>
            : <button className="btn" disabled={busy} onClick={hold}>{book.available > 0 ? 'Reserve for pickup' : 'Join the queue'}</button>)}
          {student && <button className="btn ghost" disabled={busy} onClick={toggleSaved}>{saved ? '★ In my list' : '☆ Save to my list'}</button>}
          {!staff && !student && !offline && <a className="btn" href="/app">Sign in to reserve</a>}
        </div>
      </div>
    </div>
  );
}

export default function Catalogue({ staff = false, student = false, offlineAuth = false, userId, libraryName = 'Library' }) {
  const [query, setQuery] = useState({ q: '', field: 'all', subject: '', language: '', available: false, page: 1 });
  const [input, setInput] = useState('');
  const [fieldInput, setFieldInput] = useState('all');
  const [data, setData] = useState(null);
  const [fresh, setFresh] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [offline, setOffline] = useState(false);
  const [catalogueStatus, setCatalogueStatus] = useState('');
  const [selectedBook, setSelectedBook] = useState(null);
  const [requestNumber, setRequestNumber] = useState(0);
  const [browseTab, setBrowseTab] = useState('books');
  const [allBooks, setAllBooks] = useState([]);
  const [browseLoading, setBrowseLoading] = useState(false);
  const [browseError, setBrowseError] = useState('');
  const [selectedShelf, setSelectedShelf] = useState(null);
  const [selectedClass, setSelectedClass] = useState('All books');

  const refresh = useCallback(() => setRequestNumber((number) => number + 1), []);

  useEffect(() => {
    window.ReactPortal.refreshCatalogue = refresh;
    return () => { if (window.ReactPortal.refreshCatalogue === refresh) window.ReactPortal.refreshCatalogue = null; };
  }, [refresh]);

  useEffect(() => {
    const onKey = (event) => {
      if (event.key === 'Escape') {
        setSelectedBook(null);
        setSelectedShelf(null);
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  useEffect(() => {
    let active = true;
    async function load() {
      setLoading(true);
      setError('');
      setFresh(null);
      const params = new URLSearchParams({
        q: query.q, field: query.field, subject: query.subject, language: query.language,
        available: query.available ? '1' : '0', page: String(query.page),
      });
      const showNew = !query.q && !query.subject && !query.language && !query.available;
      try {
        if (offlineAuth) throw new TypeError('Offline student access');
        const [result, arrivals] = await Promise.all([
          api('/opac/search?' + params),
          showNew && query.page === 1 ? api('/opac/new') : null,
        ]);
        if (!active) return;
        setData(result);
        setFresh(arrivals);
        setOffline(false);
        if (offlineAuth) return;
        window.ReactPortal.syncOfflineCatalogue().then((meta) => {
          if (active) setCatalogueStatus(`Offline search is ready · Last synced ${meta.syncedAt ? new Date(meta.syncedAt).toLocaleString() : 'just now'}`);
          return window.ReactPortal.getOfflineCatalogue();
        }).then((cached) => {
          if (active) setAllBooks(cached.books);
        }).catch((syncError) => {
          if (active) setCatalogueStatus(`Online search works, but the offline catalogue could not update: ${syncError.message}`);
        });
      } catch (searchError) {
        if (navigator.onLine !== false && !(searchError instanceof TypeError)) {
          if (active) setError(searchError.message);
          return;
        }
        try {
          const cached = await window.ReactPortal.getOfflineCatalogue();
          if (!cached.books.length) throw new Error('No offline catalogue is saved on this device yet. Connect once and open the catalogue to sync it.');
          if (!active) return;
          const result = offlineResults(cached, query);
          const arrivals = !query.q && !query.subject && !query.language && !query.available && query.page === 1
            ? { results: [...cached.books].sort((a, b) => b.id - a.id).slice(0, 8) } : null;
          setData(result);
          setFresh(arrivals);
          setAllBooks(cached.books);
          setOffline(true);
          setCatalogueStatus(`Offline catalogue · Last synced ${cached.syncedAt ? new Date(cached.syncedAt).toLocaleString() : 'unknown'}. Availability may have changed.`);
        } catch (offlineError) {
          if (active) setError(offlineError.message);
        }
      } finally {
        if (active) setLoading(false);
      }
    }
    load();
    return () => { active = false; };
  }, [query, requestNumber, offlineAuth]);

  async function changeBrowseTab(tab) {
    setBrowseTab(tab);
    setBrowseError('');
    if (tab === 'books') return;
    setBrowseLoading(true);
    try {
      if (navigator.onLine && !offlineAuth) await window.ReactPortal.syncOfflineCatalogue(true);
      const cached = await window.ReactPortal.getOfflineCatalogue();
      if (!cached.books.length) throw new Error('No catalogue records are available yet. Connect to the library once to load the catalogue.');
      setAllBooks(cached.books);
    } catch (browseLoadError) {
      setBrowseError(browseLoadError.message);
    } finally {
      setBrowseLoading(false);
    }
  }

  async function openBook(bookRef) {
    try {
      let book;
      let isOffline = offline || offlineAuth;
      if (isOffline) {
        book = { ...bookRef, items: bookRef.items || [], searchAliases: bookRef.searchAliases || [], holds: 0 };
        if (student) {
          const shelf = await window.ReactPortal.getOfflineShelf(userId);
          book.saved = shelf.ids.includes(Number(book.id));
        }
        setSelectedBook({ ...book, offline: true });
        return;
      }
      try {
        book = await api('/opac/biblio/' + bookRef.id);
      } catch (detailError) {
        if (navigator.onLine !== false && !(detailError instanceof TypeError) && detailError.status !== 404) throw detailError;
        const cached = await window.ReactPortal.getOfflineCatalogue();
        book = cached.books.find((item) => String(item.id) === String(bookRef.id)
          && item.title === bookRef.title && item.author === bookRef.author);
        if (!book) throw new Error('This book is not in the saved offline catalogue.');
        isOffline = true;
        book = { ...book, items: book.items || [], searchAliases: book.searchAliases || [], holds: 0 };
      }
      if (student) {
        const shelf = await window.ReactPortal.getOfflineShelf(userId);
        book.saved = shelf.ids.includes(Number(book.id));
      }
      setSelectedBook({ ...book, offline: isOffline });
    } catch (detailError) {
      toast(detailError.message, 'err');
    }
  }

  async function refreshBook() {
    if (!selectedBook) return;
    try {
      const book = await api('/opac/biblio/' + selectedBook.id);
      if (student) {
        const shelf = await window.ReactPortal.getOfflineShelf(userId);
        book.saved = shelf.ids.includes(Number(book.id));
      }
      setSelectedBook({ ...book, offline: false });
    } catch (detailError) {
      toast(detailError.message, 'err');
    }
  }

  function updateQuery(patch) {
    setQuery((current) => ({ ...current, ...patch, page: 1 }));
    if (Object.prototype.hasOwnProperty.call(patch, 'q')) setInput(patch.q);
    if (Object.prototype.hasOwnProperty.call(patch, 'field')) setFieldInput(patch.field);
  }

  async function syncNow() {
    setCatalogueStatus('Updating the catalogue saved on this device…');
    try {
      const meta = await window.ReactPortal.syncOfflineCatalogue(true);
      setCatalogueStatus(`Offline search is ready · Last synced ${meta.syncedAt ? new Date(meta.syncedAt).toLocaleString() : 'just now'}`);
      toast('Offline catalogue updated', 'ok');
    } catch (syncError) {
      setCatalogueStatus(`Online search works, but the offline catalogue could not update: ${syncError.message}`);
      toast(syncError.message, 'err');
    }
  }

  const pages = data ? Math.ceil(data.total / data.per) : 0;
  const cachedById = new Map(allBooks.map((book) => [String(book.id), book]));
  const withCopies = (book) => ({ ...book, items: (cachedById.get(String(book.id)) || book).items || [] });
  const classes = [...new Set(allBooks.flatMap((book) => book.subjects || []).filter(Boolean))].sort((a, b) => a.localeCompare(b));
  const shelfCounts = Array.from({ length: 65 }, (_, index) => allBooks.reduce((count, book) =>
    count + (book.items || []).filter((item) => shelfIndex(item.shelfNumber, item.bookNumber) === index + 1).length, 0));
  const shelfBooks = selectedShelf === null ? [] : allBooks.map((book) => ({
    ...book, items: (book.items || []).filter((item) => shelfIndex(item.shelfNumber, item.bookNumber) === selectedShelf),
  })).filter((book) => book.items.length);
  const classBooks = selectedClass === 'All books' ? allBooks : allBooks.filter((book) => (book.subjects || []).includes(selectedClass));

  return (
    <>
      <div className="page-head">
        <div><h1>Catalogue</h1><p>Search {libraryName} by title, author, subject, ISBN or call number.</p></div>
        {staff && !offlineAuth && <button className="btn" data-act="new-title">+ Add a book</button>}
      </div>
      <form className="searchbar catalogue-searchbar" role="search" onSubmit={(event) => { event.preventDefault(); updateQuery({ q: input.trim(), field: fieldInput }); }}>
        <input type="search" placeholder="Search in any script or transliteration" value={input} onChange={(event) => setInput(event.target.value)} aria-label="Search the catalogue" autoComplete="off" />
        <select name="field" aria-label="Search in" value={fieldInput} onChange={(event) => setFieldInput(event.target.value)}>
          {fields.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
        <button className="btn" type="submit">{icon('search')} Search</button>
      </form>
      <div className="tabs catalogue-tabs" role="tablist" aria-label="Catalogue views">
        {[
          ['books', 'Books'],
          ['shelves', 'Shelf Plan'],
          ['classes', 'Classes'],
        ].map(([tab, label]) => (
          <button key={tab} type="button" role="tab" aria-selected={browseTab === tab} onClick={() => changeBrowseTab(tab)}>{label}</button>
        ))}
      </div>
      <div className="hint" role="status" style={{ marginTop: '.7rem' }}>
        {catalogueStatus}
        {!offline && catalogueStatus && <button className="btn ghost small" onClick={syncNow}>Update now</button>}
      </div>
      {browseTab === 'books' && data && <CatalogueFilters data={data} query={query} update={updateQuery} />}
      {browseTab === 'books' && <div>
        {loading && <div className="empty">Loading…</div>}
        {error && <div className="error" style={{ marginTop: '1rem' }} role="alert">{error}</div>}
        {!loading && !error && data && (
          <>
            {fresh && <><h2 style={{ margin: '1.6rem 0 0', fontSize: '1.3rem' }}>New arrivals</h2><BookGrid books={fresh.results.map(withCopies)} onOpen={openBook} /><h2 style={{ margin: '2rem 0 0', fontSize: '1.3rem' }}>All books</h2></>}
            {!fresh && <p className="muted" style={{ marginTop: '1.2rem' }}><b>{data.total}</b> {data.total === 1 ? 'result' : 'results'}{offline ? ' · saved catalogue' : ''}</p>}
            {data.results.length ? <BookGrid books={data.results.map(withCopies)} onOpen={openBook} /> : <div className="empty"><p>Nothing matched. Try fewer words or clear the filters.</p></div>}
            {pages > 1 && <div className="pager">
              <button className="btn ghost small" disabled={query.page <= 1} onClick={() => setQuery((current) => ({ ...current, page: current.page - 1 }))}>Previous</button>
              <span className="muted">Page {data.page} of {pages}</span>
              <button className="btn ghost small" disabled={query.page >= pages} onClick={() => setQuery((current) => ({ ...current, page: current.page + 1 }))}>Next</button>
            </div>}
          </>
        )}
      </div>}
      {browseTab !== 'books' && browseLoading && <div className="empty">Loading catalogue…</div>}
      {browseTab !== 'books' && browseError && <div className="error" role="alert">{browseError}</div>}
      {browseTab === 'shelves' && !browseLoading && !browseError && <>
        <p className="muted" style={{ marginTop: '1rem' }}>Select one of the 65 shelves to see the books assigned to it.</p>
        <div className="shelf-plan">{shelfCounts.map((count, index) => (
          <button className="shelf-tile" type="button" key={index + 1} aria-pressed={selectedShelf === index + 1} onClick={() => setSelectedShelf(index + 1)}>
            <b>Shelf {index + 1}</b><span>{count} {count === 1 ? 'copy' : 'copies'}</span>
          </button>
        ))}</div>
      </>}
      {browseTab === 'classes' && !browseLoading && !browseError && <>
        <p className="muted" style={{ marginTop: '1rem' }}>Browse all books or select a subject/category.</p>
        <div className="filters classes-list">
          {['All books', ...classes].map((category) => (
            <button type="button" className="chip" key={category} aria-pressed={selectedClass === category} onClick={() => setSelectedClass(category)}>
              {category} <small>{category === 'All books' ? allBooks.length : allBooks.filter((book) => (book.subjects || []).includes(category)).length}</small>
            </button>
          ))}
        </div>
        {classBooks.length ? <BookGrid books={classBooks} onOpen={openBook} /> : <p className="empty">No books are assigned to this category yet.</p>}
      </>}
      {selectedShelf !== null && (
        <div className="scrim" onMouseDown={(event) => { if (event.target === event.currentTarget) setSelectedShelf(null); }}>
          <div className="modal shelf-modal" role="dialog" aria-modal="true" aria-labelledby="shelf-title" tabIndex="-1">
            <button className="modal-x" onClick={() => setSelectedShelf(null)} aria-label="Close">×</button>
            <h2 id="shelf-title">Shelf {selectedShelf}</h2>
            {shelfBooks.length
              ? <BookGrid className="shelf-books" books={shelfBooks} onOpen={(book) => { setSelectedShelf(null); openBook(book); }} />
              : <p className="empty">No books are assigned to Shelf {selectedShelf} yet.</p>}
          </div>
        </div>
      )}
      {selectedBook && <BookDetails book={selectedBook} staff={staff} student={student} offline={selectedBook.offline} onClose={() => setSelectedBook(null)} onRefresh={refreshBook} />}
    </>
  );
}
