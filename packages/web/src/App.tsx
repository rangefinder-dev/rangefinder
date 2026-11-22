import { useEffect, useState } from 'react';
import { Link, Route, Routes } from 'react-router';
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
          {userName !== null && <span className="user-name">{userName}</span>}
        </div>
      </header>
      <main className="content">
        <Routes>
          <Route path="/" element={<SlicesPage />} />
          <Route path="/slices/:key" element={<SlicePage />} />
          <Route path="*" element={<NotFoundPage />} />
        </Routes>
      </main>
    </>
  );
}
