import { Link } from 'react-router';
import { usePageTitle } from './load';
import { PageHeader } from './ui/PageHeader';

/** Where a hosted tenant may go before its tracker and source control are live. */
const SETUP_PATHS = ['/first-run', '/settings', '/check', '/sessions'];

export const allowedDuringSetup = (pathname: string): boolean =>
  SETUP_PATHS.some((one) => pathname === one || pathname.startsWith(`${one}/`));

const NAMES = { tracker: 'the tracker (Jira)', sourceControl: 'source control (GitHub)' } as const;

/** Shown in place of every page that would read a tracker, until the tracker and source control answer. */
export function SetupGate({
  missing,
  admin,
}: {
  missing: Array<'tracker' | 'sourceControl'>;
  admin: boolean;
}) {
  usePageTitle('Finish setup');
  return (
    <section className="page">
      <PageHeader title="Finish setup" />
      <p>Nothing is shown here until these are connected and answering:</p>
      <ul>
        {missing.map((one) => (
          <li key={one}>{NAMES[one]}</li>
        ))}
      </ul>
      {admin ? (
        <p>
          <Link to="/first-run">Open the first-run checklist</Link> to connect them. Save the secrets first,
          then choose from the lists on the <Link to="/settings/connections">Connections</Link> tab.
        </p>
      ) : (
        <p className="muted">An admin of this organisation needs to finish connecting them. Ask them to.</p>
      )}
    </section>
  );
}
