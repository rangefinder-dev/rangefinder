import type { PlatformMe } from '@rangefinder-dev/core/model';
import { useEffect, useRef, useState } from 'react';
import { Link, Route, Routes, useLocation } from 'react-router';
import './platform.css';
import { PlatformAuditPage } from './PlatformAuditPage';
import { PlatformTelemetryPage } from './PlatformTelemetryPage';
import { PlatformTenantPage } from './PlatformTenantPage';
import { PlatformTenantsPage } from './PlatformTenants';
import { PlatformUsagePage } from './PlatformUsagePage';
import { PlatformError, platformApi, whyFailed } from './platform-api';

/**
 * The page the platform admin host serves, in place of the app. It manages tenants and shows none
 * of their work: no slices, boards, settings or secrets are asked for or drawn here.
 */

function SignInNeeded({ error }: { error: PlatformError }) {
  const back = encodeURIComponent(`${window.location.pathname}${window.location.search}`);
  return (
    <section className="page">
      <h1>{error.code === 'forbidden' ? 'Not a platform admin' : 'Sign in'}</h1>
      <p role="alert">{whyFailed(error)}</p>
      {error.code === 'unauthenticated' && error.signIn && (
        <p>
          <a className="button" href={`/auth/login?returnTo=${back}`}>
            Sign in
          </a>
        </p>
      )}
      {error.code === 'unauthenticated' && !error.signIn && (
        <p className="muted">Sign in through your organisation's sign-in, then reload this page.</p>
      )}
    </section>
  );
}

export function PlatformApp() {
  const [me, setMe] = useState<PlatformMe | null>(null);
  const [failed, setFailed] = useState<PlatformError | null>(null);
  const [attempt, setAttempt] = useState(0);
  const { pathname } = useLocation();
  const mainRef = useRef<HTMLElement>(null);
  const first = useRef(pathname);

  // After moving between pages, put keyboard and screen-reader focus at the start of the new one.
  useEffect(() => {
    if (pathname !== first.current) mainRef.current?.focus();
    first.current = '';
  }, [pathname]);

  useEffect(() => {
    void attempt;
    let current = true;
    platformApi.me().then(
      (answer) => {
        if (!current) return;
        setMe(answer);
        setFailed(null);
      },
      (error: unknown) => {
        if (current) setFailed(error instanceof PlatformError ? error : new PlatformError(0, 'unknown'));
      },
    );
    return () => {
      current = false;
    };
  }, [attempt]);

  const needsSignIn = failed?.code === 'unauthenticated' || failed?.code === 'forbidden';

  return (
    <>
      <header className="site-header">
        <div className="site-header-inner">
          <Link to="/" className="brand">
            Rangefinder platform
          </Link>
          <nav aria-label="Main" className="site-nav">
            <Link
              to="/"
              aria-current={pathname === '/' || pathname.startsWith('/tenants') ? 'page' : undefined}
            >
              Tenants
            </Link>
            <Link to="/usage" aria-current={pathname === '/usage' ? 'page' : undefined}>
              Usage
            </Link>
            <Link to="/telemetry" aria-current={pathname === '/telemetry' ? 'page' : undefined}>
              Telemetry
            </Link>
            <Link to="/audit" aria-current={pathname === '/audit' ? 'page' : undefined}>
              Audit log
            </Link>
          </nav>
          {me && (
            <span className="refresh-control">
              <span>
                <span className="visually-hidden">Signed in as </span>
                {me.user.name}
              </span>
              {me.signOut === true && (
                <button
                  type="button"
                  className="button"
                  onClick={() => {
                    void platformApi.signOut().then(() => window.location.assign('/'));
                  }}
                >
                  Sign out
                </button>
              )}
            </span>
          )}
        </div>
      </header>
      <main className="content" tabIndex={-1} ref={mainRef}>
        {needsSignIn && failed ? (
          <SignInNeeded error={failed} />
        ) : failed && me === null ? (
          <p role="alert" className="notice notice-warning">
            {whyFailed(failed)}{' '}
            <button type="button" className="button" onClick={() => setAttempt((n) => n + 1)}>
              Try again
            </button>
          </p>
        ) : me === null ? (
          <p className="muted" role="status">
            Loading
          </p>
        ) : (
          <Routes>
            <Route path="/" element={<PlatformTenantsPage />} />
            <Route path="/tenants/new" element={<PlatformTenantPage passable={me.passableEnv} />} />
            <Route path="/tenants/:id" element={<PlatformTenantPage passable={me.passableEnv} />} />
            <Route path="/usage" element={<PlatformUsagePage />} />
            <Route path="/telemetry" element={<PlatformTelemetryPage />} />
            <Route path="/audit" element={<PlatformAuditPage />} />
            <Route
              path="*"
              element={
                <section className="page">
                  <h1>Page not found</h1>
                  <p>
                    <Link to="/">Back to the tenants</Link>
                  </p>
                </section>
              }
            />
          </Routes>
        )}
      </main>
    </>
  );
}
