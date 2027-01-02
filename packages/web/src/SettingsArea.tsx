import { useContext } from 'react';
import { Link, Navigate, NavLink, useLocation } from 'react-router';
import { usePageTitle } from './load';
import { MovesEnabledContext } from './moves';
import { SettingsPage } from './SettingsPage';
import { ConnectionsSummary, TenantSettingsPage } from './TenantSettingsPage';
import { TenantSettingsContext } from './tenant-settings-context';
import { PageHeader } from './ui/PageHeader';
import { setHostedWording } from './wording';

/**
 * One place for everything an admin sets: five tabs, so each page is short and a setting has one
 * home. What is set up and what is not is on the Overview; the rest is gathered by what it is for.
 */
const FALLBACK = {
  tab: 'overview' as const,
  to: '/settings',
  label: 'Overview',
  title: 'Settings',
  about: '',
};

export type SettingsTab = 'overview' | 'connections' | 'rules' | 'people' | 'checks';

const TABS: Array<{ tab: SettingsTab; to: string; label: string; title: string; about: string }> = [
  {
    tab: 'overview',
    to: '/settings',
    label: 'Overview',
    title: 'Settings',
    about: 'What is set up, and what needs attention.',
  },
  {
    tab: 'connections',
    to: '/settings/connections',
    label: 'Connections',
    title: 'Connections',
    about: 'Jira, source control, Confluence, flags, the agent and the secrets they use.',
  },
  {
    tab: 'rules',
    to: '/settings/rules',
    label: 'Rules and limits',
    title: 'Rules and limits',
    about: 'Work-in-progress limits, how Jira statuses map to stages, and how reviews and jobs behave.',
  },
  {
    tab: 'people',
    to: '/settings/people',
    label: 'People and access',
    title: 'People and access',
    about: 'Who can change settings, who is let in, and how they sign in.',
  },
  {
    tab: 'checks',
    to: '/settings/checks',
    label: 'Checks and history',
    title: 'Checks and history',
    about: 'Try what is connected, look for what is missing, and see what changed.',
  },
];

/** Which tab holds a section a link names, so that an old link still lands in the right place. */
export function tabOfHash(hash: string, tenant: boolean): SettingsTab | null {
  const id = decodeURIComponent(hash.replace(/^#/, ''));
  if (id === '') return null;
  if (id.startsWith('group-access') || id === 'section-admins' || id === 'section-identity') return 'people';
  if (id === 'section-secrets') return tenant ? 'connections' : 'people';
  if (id.startsWith('section-')) return 'checks';
  if (/^setting-(members|api|scim)\./.test(id) || /^setting-(members|api|scim)-/.test(id)) return 'people';
  if (id.startsWith('setting-') || id.startsWith('group-')) return 'rules';
  return null;
}

export function SettingsArea({ tab }: { tab: SettingsTab }) {
  const tenantSettings = useContext(TenantSettingsContext);
  const moves = useContext(MovesEnabledContext);
  setHostedWording(tenantSettings);
  const { hash } = useLocation();
  const here = TABS.find((one) => one.tab === tab) ?? TABS[0] ?? FALLBACK;
  usePageTitle(here.title);
  // An old link to one setting, on the page that used to hold them all, goes to the tab it is on now.
  const moved = tab === 'overview' ? tabOfHash(hash, tenantSettings) : null;
  if (moved) {
    const target = TABS.find((one) => one.tab === moved);
    if (target) return <Navigate to={`${target.to}${hash}`} replace />;
  }
  const visible = TABS.filter((one) => one.tab !== 'connections' || tenantSettings);
  return (
    <section className="page">
      <PageHeader title={here.title} />
      <nav aria-label="Settings tabs" className="settings-tabs">
        {visible.map((one) => (
          <NavLink key={one.tab} to={one.to} end>
            {one.label}
          </NavLink>
        ))}
      </nav>
      {tab === 'overview' && (
        <>
          {moves && (
            <p className="muted">
              Your own connection to Jira is on the <Link to="/connections">Connections</Link> page.
            </p>
          )}
          {tenantSettings && (
            <>
              <h2 className="overview-heading">Connections</h2>
              <ConnectionsSummary />
            </>
          )}
          <ul className="overview-tabs">
            {visible.slice(1).map((one) => (
              <li key={one.tab}>
                <Link to={one.to}>{one.label}</Link>
                <span className="muted">{one.about}</span>
              </li>
            ))}
          </ul>
        </>
      )}
      {tab === 'connections' && (
        <>
          {/* Asked even when it is not known to be a hosted tenant: a reader is told why they see nothing. */}
          <TenantSettingsPage part="connections" bare />
          <SettingsPage part="connections" bare />
        </>
      )}
      {tab === 'rules' && <SettingsPage part="rules" bare />}
      {tab === 'people' && (
        <>
          {tenantSettings && <TenantSettingsPage part="people" bare />}
          <SettingsPage part="people" bare />
        </>
      )}
      {tab === 'checks' && (
        <>
          <p className="muted">
            The <Link to="/check">Setup check</Link> tries each integration and says what to fix.
          </p>
          {tenantSettings && <TenantSettingsPage part="checks" bare />}
          <SettingsPage part="checks" bare />
        </>
      )}
    </section>
  );
}
