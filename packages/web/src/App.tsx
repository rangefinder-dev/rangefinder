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
        if (!current) return;
        setUserName(me.user.name);
        setModules(me.modules);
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
