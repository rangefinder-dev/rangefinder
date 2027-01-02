import { type Modules, roadmapOn } from '@rangefinder-dev/core/model';
import { useEffect, useRef, useState } from 'react';
import { Link, Navigate, Route, Routes, useLocation } from 'react-router';
import { AdminSessionsPage } from './AdminSessionsPage';
import { AuditLogPage } from './AuditLogPage';
import { AuditPage } from './AuditPage';
import { AdminContext } from './admin-context';
import { ApiError, api } from './api';
import { AuthoringContext } from './authoring';
import { BoardPage } from './BoardPage';
import { ChangesPage } from './ChangesPage';
import { CheckPage } from './CheckPage';
import { ColumnBoardPage } from './ColumnBoardPage';
import { ConnectionsPage } from './ConnectionsPage';
import { newView, refreshEverything, useCacheStatus } from './cache';
import { CloudHandoffEnabledContext } from './cloud-handoff-enabled';
import { DeploymentBoardPage } from './DeploymentBoardPage';
import { FeaturePage } from './FeaturePage';
import { HandoffEnabledContext } from './handoff-enabled';
import { IncidentPage } from './IncidentPage';
import { JobsPage } from './JobsPage';
import { usePageTitle } from './load';
import { ModulesContext } from './modules';
import { GithubSignInContext, MovesEnabledContext } from './moves';
import { NoteSigningEnabledContext } from './note-signing-enabled';
import { OnboardingPage } from './OnboardingPage';
import { ReleasePage } from './ReleasePage';
import { ReleaseRecordsPage } from './ReleaseRecordsPage';
import { ReleasesPage } from './ReleasesPage';
import { ReplenishmentPage } from './ReplenishmentPage';
import { ReportingPage } from './ReportingPage';
import { RequestPage } from './RequestPage';
import { ReviewPage } from './ReviewPage';
import { RoadmapPage } from './RoadmapPage';
import { ScimPage } from './ScimPage';
import { SessionsPage } from './SessionsPage';
import { SettingsArea } from './SettingsArea';
import { allowedDuringSetup, SetupGate } from './SetupGate';
import { SlicePage } from './SlicePage';
import { SlicesPage } from './SlicesPage';
import { SystemsPage } from './SystemsPage';
import { ToilPage } from './ToilPage';
import { TokensPage } from './TokensPage';
import { TeamPicker, TeamProvider } from './team';
import { TenantSettingsContext } from './tenant-settings-context';
import { ThemeControl } from './theme';
import { UpstreamPage } from './UpstreamPage';
import { Menu } from './ui/Menu';

/**
 * The views of the board, in the order they are read. All of them are part of the board module.
 * The morning summary is a panel on the Team board; its page at /walk still answers, without a tab.
 */
const BOARD_LINKS = [
  ['/upstream', 'Upstream'],
  ['/board', 'Team board'],
  ['/release', 'Release'],
] as const;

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

/** When this tab last sent the browser off to sign in: a second try so soon means signing in did not stick. */
const SIGN_IN_KEY = 'rangefinder-sign-in-at';
const SIGN_IN_RETRY_MS = 60_000;

/** Sends the browser to sign in, unless it was sent a moment ago and came back no better off. */
function startSignIn(): boolean {
  try {
    const last = Number(sessionStorage.getItem(SIGN_IN_KEY) ?? '0');
    if (Date.now() - last < SIGN_IN_RETRY_MS) return false;
    sessionStorage.setItem(SIGN_IN_KEY, String(Date.now()));
  } catch {
    // Storage may be unavailable: then no loop can be detected, and one try is all that is made.
  }
  const back = `${window.location.pathname}${window.location.search}`;
  window.location.assign(`/auth/login?returnTo=${encodeURIComponent(back)}`);
  return true;
}

/**
 * Signed in, but not let in: not a member of this organisation. Said in its own words and not as a
 * sign-in that failed, because signing in again would change nothing. It says only who they signed in
 * as (their own address) and never who is a member.
 */
function NotAMember({ email }: { email: string }) {
  usePageTitle('Not a member');
  const leave = () => {
    void api.signOut().then(() => {
      try {
        sessionStorage.removeItem(SIGN_IN_KEY);
      } catch {
        // No storage: nothing was remembered, so nothing to forget.
      }
      window.location.assign('/');
    });
  };
  return (
    <main className="content" tabIndex={-1}>
      <h1>You are not a member of this organisation</h1>
      <p>
        {email ? (
          <>
            You are signed in as <strong>{email}</strong>, and that address has not been added here.
          </>
        ) : (
          <>You are signed in, but your address has not been added here.</>
        )}{' '}
        Ask an admin of this organisation to add your email address, then reload this page.
      </p>
      <p>
        If you meant to sign in with another address, sign out and try again.{' '}
        <button type="button" className="button" onClick={leave}>
          Sign out
        </button>
      </p>
    </main>
  );
}

/** Signed in, but an admin has turned this person's access off. It says so, and that an admin is who to ask. */
function Deactivated() {
  usePageTitle('Access turned off');
  return (
    <main className="content" tabIndex={-1}>
      <h1>Your access has been turned off</h1>
      <p>
        An admin of this organisation has deactivated your access. Ask an admin if you think that is a
        mistake.
      </p>
    </main>
  );
}

/** Why the first question to the server failed, in words a person can act on. */
function whyMeFailed(error: unknown): string {
  if (!(error instanceof ApiError)) return 'something went wrong in the page';
  if (error.code === 'network') return 'the server could not be reached';
  if (error.code === 'bad_response') {
    return 'the answer could not be read, which usually means this page is older or newer than the server (rebuild, restart and reload)';
  }
  return `the server answered ${error.status} (${error.code})`;
}

/** When what is on the page was read, and a button to read it all again. */
function RefreshControl() {
  const { asOf, busy } = useCacheStatus();
  const time =
    asOf === null ? null : new Date(asOf).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return (
    <span className="refresh-control">
      {time !== null && <span className="refresh-as-of">As of {time}</span>}
      <button
        type="button"
        className="button"
        aria-disabled={busy}
        onClick={() => !busy && refreshEverything()}
      >
        Refresh
      </button>
      <span className="visually-hidden" role="status">
        {busy ? 'Loading' : ''}
      </span>
    </span>
  );
}

export function App() {
  const [userName, setUserName] = useState<string | null>(null);
  const [modules, setModules] = useState<Modules | null>(null);
  /** Whether the config file lets people move work from the boards. False until the server says so. */
  const [movesEnabled, setMovesEnabled] = useState(false);
  /** Whether people may connect their own GitHub account here. */
  const [githubSignIn, setGithubSignIn] = useState(false);
  /** Whether Rangefinder keeps the session itself, so that the menu can end it. */
  const [canSignOut, setCanSignOut] = useState(false);
  /** True for a viewer: they may read everything, and the server refuses any change. */
  const [readOnly, setReadOnly] = useState(false);
  /** Whether the config file holds an environment map: its tab is there only then. */
  const [hasMap, setHasMap] = useState(false);
  /** Whether hand-off to an agent is switched on: a slice's page asks about it only then. */
  const [handoffOn, setHandoffOn] = useState(false);
  const [cloudHandoffOn, setCloudHandoffOn] = useState(false);
  const [noteSigningOn, setNoteSigningOn] = useState(false);
  /** Whether people may make features and slices here: the forms are drawn only then. */
  const [authoringOn, setAuthoringOn] = useState(false);
  /** True for an admin: only they are shown the Setup check. The server checks each request as well. */
  const [admin, setAdmin] = useState(false);
  /** True for an admin while the first-run checklist is offered: in the menu, and on the home page. */
  const [onboarding, setOnboarding] = useState(false);
  /** True for an admin on a shared server where tenant admins change their own connections here. */
  const [tenantSettings, setTenantSettings] = useState(false);
  /** What a hosted tenant still has to connect before anything but the setup is shown. */
  const [setupMissing, setSetupMissing] = useState<Array<'tracker' | 'sourceControl'>>([]);
  const [meFailed, setMeFailed] = useState<string | null>(null);
  /** The address of a person who is signed in but is not a member of this organisation. */
  const [notMember, setNotMember] = useState<string | null>(null);
  /** True when an admin has deactivated this person: nothing else is shown. */
  const [deactivated, setDeactivated] = useState(false);
  const [meTry, setMeTry] = useState(0);
  const mainRef = useRef<HTMLElement>(null);
  const { pathname } = useLocation();
  const firstPath = useRef(pathname);
  // Before the new page asks for anything: how old the last page's answers were says nothing about it.
  const viewed = useRef(pathname);
  if (viewed.current !== pathname) {
    viewed.current = pathname;
    newView();
  }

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
        setMovesEnabled(me.moves?.enabled === true);
        setGithubSignIn(me.githubSignIn === true);
        setCanSignOut(me.signOut === true);
        setReadOnly(me.role === 'viewer');
        setHasMap(me.environmentMap === true);
        setHandoffOn(me.handoff === true);
        setCloudHandoffOn(me.cloudHandoff === true);
        setNoteSigningOn(me.noteSigning === true);
        setAuthoringOn(me.authoring === true);
        setAdmin(me.admin === true);
        setOnboarding(me.onboarding === true);
        setTenantSettings(me.tenantSettings === true);
        setSetupMissing(me.setup?.missing ?? []);
        setMeFailed(null);
      },
      (error: unknown) => {
        if (!current) return;
        if (error instanceof ApiError && error.code === 'not_a_member') {
          setNotMember(error.email ?? '');
          return;
        }
        if (error instanceof ApiError && error.code === 'deactivated') {
          setDeactivated(true);
          return;
        }
        if (error instanceof ApiError && error.signIn && startSignIn()) return;
        setMeFailed(
          error instanceof ApiError && error.signIn
            ? 'you are not signed in, and signing in did not stay in effect (does this browser accept cookies for this address?)'
            : // The name is a courtesy, but which tabs exist is not: missing ones must not go unexplained.
              whyMeFailed(error),
        );
      },
    );
    return () => {
      current = false;
    };
  }, [meTry]);

  if (notMember !== null) return <NotAMember email={notMember} />;
  if (deactivated) return <Deactivated />;

  return (
    <ModulesContext.Provider value={modules}>
      <AdminContext.Provider value={admin}>
        <TenantSettingsContext.Provider value={tenantSettings}>
          <AuthoringContext.Provider value={authoringOn}>
            <MovesEnabledContext.Provider value={movesEnabled}>
              <GithubSignInContext.Provider value={githubSignIn}>
                <NoteSigningEnabledContext.Provider value={noteSigningOn}>
                  <HandoffEnabledContext.Provider value={handoffOn}>
                    <CloudHandoffEnabledContext.Provider value={cloudHandoffOn}>
                      <TeamProvider>
                        <header className="site-header">
                          <div className="site-header-inner">
                            <Link to="/" className="brand">
                              Rangefinder
                            </Link>
                            <nav aria-label="Main" className="site-nav">
                              {/* The page being shown is marked aria-current="page"; the stylesheet fills it in. */}
                              <Link
                                to="/"
                                aria-current={
                                  pathname === '/' || pathname.startsWith('/slices/') ? 'page' : undefined
                                }
                              >
                                Slices
                              </Link>
                              {modules?.boardSummary &&
                                BOARD_LINKS.map(([to, label]) => (
                                  <Link key={to} to={to} aria-current={pathname === to ? 'page' : undefined}>
                                    {label}
                                  </Link>
                                ))}
                              {/* On with the boards unless modules.roadmap says otherwise: the same list, redrawn. */}
                              {modules !== null && roadmapOn(modules) && (
                                <Link
                                  to="/roadmap"
                                  aria-current={pathname === '/roadmap' ? 'page' : undefined}
                                >
                                  Roadmap
                                </Link>
                              )}
                              {/* Only where the module is on: with it off there is no tab and nothing is asked. */}
                              {modules?.reporting === true && (
                                <Link
                                  to="/reporting"
                                  aria-current={pathname === '/reporting' ? 'page' : undefined}
                                >
                                  Reporting
                                </Link>
                              )}
                              {/* Only where Operate is on: with it off there is no tab and nothing is asked. */}
                              {modules?.operate === true && (
                                <Link
                                  to="/changes"
                                  aria-current={pathname === '/changes' ? 'page' : undefined}
                                >
                                  What changed
                                </Link>
                              )}
                              {modules?.operate === true && (
                                <Link to="/toil" aria-current={pathname === '/toil' ? 'page' : undefined}>
                                  Toil
                                </Link>
                              )}
                              {/* For everyone signed in: tickets that may not need to be open, read-only. */}
                              <Link to="/audit" aria-current={pathname === '/audit' ? 'page' : undefined}>
                                Audit
                              </Link>
                              {/* Only where the config file holds an environment map. */}
                              {hasMap && (
                                <Link
                                  to="/systems"
                                  aria-current={pathname === '/systems' ? 'page' : undefined}
                                >
                                  Environments
                                </Link>
                              )}
                              {/* Only where moves are on: with them off there is nothing to connect. */}
                              {(movesEnabled || githubSignIn) && (
                                <Link
                                  to="/connections"
                                  aria-current={pathname === '/connections' ? 'page' : undefined}
                                >
                                  Connections
                                </Link>
                              )}
                            </nav>
                            {/* The team, the refresh, the theme and Settings: one menu, under the person's name. */}
                            <Menu
                              className="user-menu"
                              label={
                                userName === null ? (
                                  'Menu'
                                ) : (
                                  <>
                                    <span className="visually-hidden">Signed in as </span>
                                    {userName}
                                  </>
                                )
                              }
                            >
                              <TeamPicker />
                              <RefreshControl />
                              <ThemeControl />
                              {/* For everyone: anyone may see what is set. Only an admin is shown anything to change. */}
                              <Link
                                to="/settings"
                                aria-current={pathname === '/settings' ? 'page' : undefined}
                              >
                                Settings
                              </Link>
                              {/* For an admin only: it tries each integration, which others have no use for. */}
                              {/* Until an admin puts the list away: the steps to set up a new deployment. */}
                              {onboarding && (
                                <Link
                                  to="/first-run"
                                  aria-current={pathname === '/first-run' ? 'page' : undefined}
                                >
                                  First-run checklist
                                </Link>
                              )}
                              {tenantSettings && (
                                <Link
                                  to="/settings/connections"
                                  aria-current={pathname === '/settings/connections' ? 'page' : undefined}
                                >
                                  Connections and sign-in
                                </Link>
                              )}
                              {admin && (
                                <Link to="/check" aria-current={pathname === '/check' ? 'page' : undefined}>
                                  Setup check
                                </Link>
                              )}
                              {admin && (
                                <Link to="/jobs" aria-current={pathname === '/jobs' ? 'page' : undefined}>
                                  Jobs
                                </Link>
                              )}
                              {/* Where Rangefinder keeps the session itself: a person's own sign-ins, and an admin's view of all. */}
                              {canSignOut && (
                                <Link
                                  to="/sessions"
                                  aria-current={pathname === '/sessions' ? 'page' : undefined}
                                >
                                  My sessions
                                </Link>
                              )}
                              {admin && (
                                <Link
                                  to="/admin/sessions"
                                  aria-current={pathname === '/admin/sessions' ? 'page' : undefined}
                                >
                                  Sessions and access
                                </Link>
                              )}
                              {admin && (
                                <Link
                                  to="/audit-log"
                                  aria-current={pathname === '/audit-log' ? 'page' : undefined}
                                >
                                  Audit log
                                </Link>
                              )}
                              {admin && (
                                <Link to="/tokens" aria-current={pathname === '/tokens' ? 'page' : undefined}>
                                  Access tokens
                                </Link>
                              )}
                              {admin && (
                                <Link to="/scim" aria-current={pathname === '/scim' ? 'page' : undefined}>
                                  SCIM
                                </Link>
                              )}
                              {canSignOut && (
                                <button
                                  type="button"
                                  className="button"
                                  onClick={() => {
                                    void api.signOut().then(() => {
                                      // Signing out on purpose is not a sign-in that failed to stay: the
                                      // next visit may go straight to sign in again, however soon it is.
                                      try {
                                        sessionStorage.removeItem(SIGN_IN_KEY);
                                      } catch {
                                        // No storage: nothing was remembered, so nothing to forget.
                                      }
                                      window.location.assign('/');
                                    });
                                  }}
                                >
                                  Sign out
                                </button>
                              )}
                            </Menu>
                          </div>
                        </header>
                        {readOnly && (
                          <p role="status" className="notice content">
                            You can look at everything here, but not change anything: your role is viewer. Ask
                            an admin if you need to make changes.
                          </p>
                        )}
                        {onboarding && pathname === '/' && (
                          <p role="status" className="notice content">
                            This Rangefinder is new. The <Link to="/first-run">first-run checklist</Link>{' '}
                            walks you through connecting Jira, GitHub and Confluence and checking the setup.
                          </p>
                        )}
                        {meFailed && (
                          <p role="alert" className="notice notice-warning content">
                            Rangefinder could not find out what is switched on here, so some tabs and sections
                            may be missing: {meFailed}.{' '}
                            <button type="button" className="button" onClick={() => setMeTry((n) => n + 1)}>
                              Try again
                            </button>
                          </p>
                        )}
                        <main className="content" tabIndex={-1} ref={mainRef}>
                          {setupMissing.length > 0 && !allowedDuringSetup(pathname) ? (
                            <SetupGate missing={setupMissing} admin={admin} />
                          ) : (
                            <Routes>
                              <Route path="/" element={<SlicesPage />} />
                              <Route path="/slices/:key" element={<SlicePage />} />
                              <Route path="/board" element={<ColumnBoardPage />} />
                              <Route path="/upstream" element={<UpstreamPage />} />
                              <Route path="/replenishment" element={<ReplenishmentPage />} />
                              {/* The Features page became the upstream board: old links and bookmarks still arrive. */}
                              <Route path="/features" element={<Navigate to="/upstream" replace />} />
                              {/* One feature: its slices in order, its rough count and how it was funded. */}
                              <Route path="/features/:key" element={<FeaturePage />} />
                              {/* What goes out in one deployment, as tasks and defects. The Release board's successor; /release stays as it was. */}
                              <Route path="/deployment" element={<DeploymentBoardPage />} />
                              <Route path="/release" element={<ReleasePage />} />
                              {/* One release as the tracker names it. Reached from the Release board; the release module's. */}
                              {/* A release as an issue of its own, with its slices, forecast and flag. */}
                              <Route path="/release-records" element={<ReleaseRecordsPage />} />
                              <Route path="/release-records/:key" element={<ReleaseRecordsPage />} />
                              <Route path="/releases" element={<ReleasesPage />} />
                              <Route path="/releases/:id" element={<ReleasesPage />} />
                              <Route path="/walk" element={<BoardPage />} />
                              <Route path="/roadmap" element={<RoadmapPage />} />
                              <Route path="/audit" element={<AuditPage />} />
                              <Route path="/audit-log" element={<AuditLogPage />} />
                              {/* A new request, pasted: summarised and held against what exists. Part of Specify. */}
                              <Route path="/request" element={<RequestPage />} />
                              <Route path="/reporting" element={<ReportingPage />} />
                              <Route path="/changes" element={<ChangesPage />} />
                              {/* One production incident, and what it left behind. Reached from the Team board's top row. */}
                              <Route path="/incidents/:key" element={<IncidentPage />} />
                              {/* The toil list: how often each toil item has happened lately. Operate's. */}
                              <Route path="/toil" element={<ToilPage />} />
                              {/* The environment map, as the config file gives it. Read-only. */}
                              <Route path="/systems" element={<SystemsPage />} />
                              <Route path="/reviews/:owner/:repo/:number" element={<ReviewPage />} />
                              {/* A GitLab project in a subgroup: group/subgroup/project, then the number. */}
                              <Route path="/reviews/*" element={<ReviewPage />} />
                              <Route path="/connections" element={<ConnectionsPage />} />
                              <Route path="/settings" element={<SettingsArea tab="overview" />} />
                              <Route path="/settings/rules" element={<SettingsArea tab="rules" />} />
                              <Route path="/settings/people" element={<SettingsArea tab="people" />} />
                              <Route path="/settings/checks" element={<SettingsArea tab="checks" />} />
                              {/* On a shared server: a tenant's admins change their connections, admins, sign-in and modules. */}
                              <Route
                                path="/settings/connections"
                                element={<SettingsArea tab="connections" />}
                              />
                              {/* What "rangefinder check" says, for an admin without a terminal. Read-only. */}
                              <Route path="/check" element={<CheckPage />} />
                              {/* Runs of a model or an agent that go on in the server, for an admin. */}
                              <Route path="/jobs" element={<JobsPage />} />
                              {/* A person's own sign-ins, and for an admin everyone's, with deactivation. */}
                              <Route path="/sessions" element={<SessionsPage />} />
                              <Route path="/admin/sessions" element={<AdminSessionsPage />} />
                              {/* Access tokens for the read API, for an admin: shown once, kept as a hash. */}
                              <Route path="/tokens" element={<TokensPage />} />
                              {/* SCIM for an identity provider, for an admin: its tokens, counts and group-to-role mapping. */}
                              <Route path="/scim" element={<ScimPage />} />
                              {/* The steps to set up a new deployment, for an admin. Worked out from the settings; writes only its own put-away flag. */}
                              <Route
                                path="/first-run"
                                element={
                                  <OnboardingPage onDismissedChange={(away) => setOnboarding(!away)} />
                                }
                              />
                              <Route path="*" element={<NotFoundPage />} />
                            </Routes>
                          )}
                        </main>
                      </TeamProvider>
                    </CloudHandoffEnabledContext.Provider>
                  </HandoffEnabledContext.Provider>
                </NoteSigningEnabledContext.Provider>
              </GithubSignInContext.Provider>
            </MovesEnabledContext.Provider>
          </AuthoringContext.Provider>
        </TenantSettingsContext.Provider>
      </AdminContext.Provider>
    </ModulesContext.Provider>
  );
}
