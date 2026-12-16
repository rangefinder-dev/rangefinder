import { ConnectionSection } from './ConnectionSection';
import { GithubConnectionSection } from './GithubConnectionSection';
import { usePageTitle } from './load';
import { PageHeader } from './ui/PageHeader';

/**
 * Where a person sees, tests and removes what Rangefinder acts as them with: for everyone who is
 * signed in, and about nobody but the person looking. Jira and, where it is set up, GitHub: each
 * is one section with the same few controls.
 */
export function ConnectionsPage() {
  usePageTitle('Connections');
  return (
    <>
      <PageHeader title="Connections" />
      <p className="muted">
        Rangefinder moves, claims and writes nothing by itself. Where it does something for you, it does it
        with your own account, shown here. Only you can see or change yours.
      </p>
      <ConnectionSection />
      <GithubConnectionSection />
    </>
  );
}
