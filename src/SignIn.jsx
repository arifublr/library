import React, { useState } from 'react';

const ROLE_COPY = {
  student: ['Welcome back, reader.', 'Use your username and password, or the passkey on your phone or laptop.', 'Student ID or username'],
  librarian: ['Open the desk.', 'Sign in to check books in and out and look after every student.', 'Staff username'],
  admin: ['Control room.', 'Settings, uploads, accounts and the activity log live here.', 'Admin username'],
};

function Logo({ name }) {
  return (
    <a className="brand" href="/">
      <svg viewBox="0 0 32 32" aria-hidden="true">
        <rect width="32" height="32" rx="9" fill="currentColor" />
        <path d="M7 9.5c3-1 6-.8 9 1v13c-3-1.8-6-2-9-1zM25 9.5c-3-1-6-.8-9 1v13c3-1.8 6-2 9-1z" fill="#fff" />
      </svg>
      {name}
    </a>
  );
}

function PasskeyIcon() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
      <path d="M7 11a5 5 0 0 1 10 0v3M12 11v5M9 14v2.5M15 14v4M5 14c0 3 1 5 2 6M19 14c0 3-.5 4.5-1.5 6" />
    </svg>
  );
}

export default function SignIn({ libraryName, initialRole, passkeysAvailable, onLogin, onPasskey }) {
  const [role, setRole] = useState(initialRole);
  const [username, setUsername] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [title, subtitle, placeholder] = ROLE_COPY[role];

  async function submit(event) {
    event.preventDefault();
    setError('');
    setBusy(true);
    try {
      const message = await onLogin({ username, password: event.currentTarget.password.value });
      if (message) {
        setError(message);
        setBusy(false);
      }
    } catch (err) {
      setError(err.message || 'Sign-in failed');
      setBusy(false);
    }
  }

  async function signInWithPasskey() {
    setError('');
    try {
      const message = await onPasskey();
      if (message) setError(message);
    } catch (err) {
      setError(err.message || 'Passkey sign-in failed');
    }
  }

  return (
    <div className="auth">
      <section className="auth-art" aria-hidden="true">
        <span className="blob b1" />
        <span className="blob b2" />
        <Logo name={libraryName} />
        <div>
          <h2>Every book has a reader waiting.</h2>
          <p>Search, borrow, renew and keep track of what is due. Your fingerprint or face can be your key.</p>
        </div>
        <small style={{ opacity: 0.8 }}>Protected sign-in with passkeys</small>
      </section>
      <section className="auth-form-wrap">
        <form className="auth-card" id="react-login" autoComplete="on" noValidate onSubmit={submit}>
          <a href="/" className="muted small" style={{ textDecoration: 'none' }}>← Back to the front page</a>
          <h1>{title}</h1>
          <p className="muted">{subtitle}</p>
          <div className="role-tabs" role="group" aria-label="Account type">
            {['student', 'librarian', 'admin'].map((item) => (
              <button key={item} type="button" aria-pressed={item === role} onClick={() => setRole(item)}>
                {item[0].toUpperCase() + item.slice(1)}
              </button>
            ))}
          </div>
          <div className={`error${error ? '' : ' hidden'}`} role="alert">{error}</div>
          <label className="field">{placeholder}
            <input id="u" type="text" name="username" value={username} onChange={(event) => setUsername(event.target.value)} autoComplete="username webauthn" autoCapitalize="none" spellCheck="false" required />
          </label>
          <label className="field">Password
            <input type="password" name="password" autoComplete="current-password" required />
          </label>
          <button className="btn" type="submit" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
          {passkeysAvailable ? (
            <>
              <div className="divider">or</div>
              <button className="btn ghost" type="button" onClick={signInWithPasskey}><PasskeyIcon /> Sign in with passkey</button>
              <p className="hint">Fingerprint, face unlock or device PIN. Add a passkey after your first sign in.</p>
            </>
          ) : <p className="hint">This browser cannot use passkeys. Your password works everywhere.</p>}
          <a className="muted small" href="#search" style={{ textAlign: 'center' }}>Search the catalogue without signing in</a>
        </form>
      </section>
    </div>
  );
}
