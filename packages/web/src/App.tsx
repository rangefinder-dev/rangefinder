import type { Modules } from '@rangefinder-dev/core/model';
import { useEffect, useRef, useState } from 'react';
import { Link, Route, Routes, useLocation } from 'react-router';
import { api } from './api';
import { BoardPage } from './BoardPage';
import { ModulesContext } from './modules';
import { ReviewPage } from './ReviewPage';
import { SlicePage } from './SlicePage';
import { SlicesPage } from './SlicesPage';
import { TeamPicker, TeamProvider } from './team';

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
  const [modules, setModules] = useState<Modules | null>(null);
  const [meFailed, setMeFailed] = useState(false);
  const [meTry, setMeTry] = useState(0);
  const mainRef = useRef<HTMLElement>(null);
  const { pathname } = useLocation();
  const firstPath = useRef(pathname);

  // After moving between pages, put keyboard and screen-reader focus at the start of the new one.
  useEffect(() => {
    if (pathname !== firstPath.current) mainRef.current?.focus();
    firstPath.current = '';
  }, [pathname]);

  useEffect(() => {
    // Asked again each time the person presses "Try again".
    void meTry;
    let current = true;
    api.me().then(
      (me) => {
        if (!current) return;
        setUserName(me.user.name);
        setModules(me.modules);
        setMeFailed(false);
      },
      () => {
        // The name is a courtesy, but which tabs exist is not: missing ones must not go unexplained.
        if (current) setMeFailed(true);
      },
    );
    return () => {
      current = false;
    };
  }, [meTry]);

  return (
    <ModulesContext.Provider value={modules}>
      <TeamProvider>
        <header className="site-header">
          <div className="site-header-inner">
            <Link to="/" className="brand">
              Rangefinder
            </Link>
            <nav aria-label="Main" className="site-nav">
              <Link to="/">Slices</Link>
              {modules?.boardSummary && <Link to="/board">Walk the board</Link>}
            </nav>
            <TeamPicker />
            {userName !== null && (
              <span className="user-name">
                <span className="visually-hidden">Signed in as </span>
                {userName}
              </span>
            )}
          </div>
        </header>
        {meFailed && (
          <p role="alert" className="notice notice-warning content">
            Rangefinder could not find out what is switched on here, so some tabs and sections may be missing.{' '}
            <button type="button" className="button" onClick={() => setMeTry((n) => n + 1)}>
              Try again
            </button>
          </p>
        )}
        <main className="content" tabIndex={-1} ref={mainRef}>
          <Routes>
            <Route path="/" element={<SlicesPage />} />
            <Route path="/slices/:key" element={<SlicePage />} />
            <Route path="/board" element={<BoardPage />} />
            <Route path="/reviews/:owner/:repo/:number" element={<ReviewPage />} />
            <Route path="*" element={<NotFoundPage />} />
          </Routes>
        </main>
      </TeamProvider>
    </ModulesContext.Provider>
  );
}
