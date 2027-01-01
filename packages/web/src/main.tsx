import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router';
import { App } from './App';
import { PlatformApp } from './PlatformApp';
import { onPlatformHost } from './platform-api';
import { SignupApp } from './SignupApp';
import { onSignupHost } from './signup-api';
import { installApiFetch } from './slice-shown';
import { watchTables } from './stack-tables';
import { applyTheme, rememberedTheme } from './theme';
// Only the latin subsets, and only the weights the stylesheet uses. They are bundled and served by
// the app itself: the server's Content-Security-Policy allows nothing from anywhere else.
import '@fontsource/ibm-plex-sans/latin-400.css';
import '@fontsource/ibm-plex-sans/latin-500.css';
import '@fontsource/ibm-plex-sans/latin-600.css';
import '@fontsource/ibm-plex-mono/latin-400.css';
import '@fontsource/ibm-plex-mono/latin-500.css';
import './styles.css';

// Before the first paint, so a remembered theme does not flash the other one.
applyTheme(rememberedTheme());

const root = document.getElementById('root');
if (!root) throw new Error('Missing #root element');

// A table is drawn as stacked rows on a phone, each value under its column's name.
watchTables(root);

// Every request the app makes: what a slice's page showed goes back with its writes, and notices are heard.
installApiFetch();

// The platform admin host serves this same page with a marker in it: there it is the Platform page
// and nothing of a tenant's app. The sign-up host's page carries its own marker. No tenant's page
// carries either.

createRoot(root).render(
  <StrictMode>
    <BrowserRouter>
      {onPlatformHost() ? <PlatformApp /> : onSignupHost() ? <SignupApp /> : <App />}
    </BrowserRouter>
  </StrictMode>,
);
