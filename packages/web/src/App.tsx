import { useEffect, useRef, useState } from 'react';
import { Link, Route, Routes, useLocation } from 'react-router';
import { api } from './api';
import { SlicePage } from './SlicePage';
import { SlicesPage } from './SlicesPage';

function NotFoundPage() {
  return (
    <section>
      <h1>Page not found</h1>
      <p>
        <Link to="/">Back to the list of slices</Link>
      </p>
    </section>
  );
}

export function App() {
  const [userName, setUserName] = useState<string | null>(null);
  const mainRef = useRef<HTMLElement>(null);
  const { pathname } = useLocation();
  const firstPath = useRef(pathname);

  // After moving between pages, put keyboard and screen-reader focus at the start of the new one.
  useEffect(() => {
    if (pathname !== firstPath.current) mainRef.current?.focus();
    firstPath.current = '';
  }, [pathname]);

  useEffect(() => {
    let current = true;
    api.me().then(
      (me) => {
        if (current) setUserName(me.user.name);
      },
      () => {
        // The name is a courtesy; the page works without it.
      },
    );
    return () => {
      current = false;
    };
  }, []);

  return (
    <>
      <header className="site-header">
        <div className="site-header-inner">
          <Link to="/" className="brand">
            Rangefinder
          </Link>
          {userName !== null && (
            <span className="user-name">
              <span className="visually-hidden">Signed in as </span>
              {userName}
            </span>
          )}
        </div>
      </header>
      <main className="content" tabIndex={-1} ref={mainRef}>
        <Routes>
          <Route path="/" element={<SlicesPage />} />
          <Route path="/slices/:key" element={<SlicePage />} />
          <Route path="*" element={<NotFoundPage />} />
        </Routes>
      </main>
    </>
  );
}
