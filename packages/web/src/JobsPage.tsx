import { useCallback, useEffect, useState } from 'react';
import { z } from 'zod';
import { usePageTitle } from './load';
import { isActive, JobRow, type JobView, JobViewSchema, sendJobs } from './SliceJobs';
import { PageHeader } from './ui/PageHeader';

/**
 * Jobs, for an admin: every run of a model or an agent that is waiting, running or lately finished,
 * on any slice or document. Cancel stops a run. Results are kept for a while and then dropped. Nothing
 * here changes a plan, a ticket or a document.
 */

const ListSchema = z.object({ available: z.boolean(), jobs: z.array(JobViewSchema) });

export function JobsPage() {
  usePageTitle('Jobs');
  const [state, setState] = useState<z.infer<typeof ListSchema> | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [document, setDocument] = useState('');

  const load = useCallback(async () => {
    const got = await sendJobs('/api/jobs', ListSchema);
    if (got.ok) {
      setState(got.data);
      setFailure(null);
    } else setFailure(got.reason);
  }, []);
  useEffect(() => {
    void load();
  }, [load]);
  const anyActive = state?.jobs.some(isActive) ?? false;
  useEffect(() => {
    if (!anyActive) return;
    const timer = setInterval(() => void load(), 3000);
    return () => clearInterval(timer);
  }, [anyActive, load]);

  const act = async (path: string, body: unknown) => {
    setBusy(true);
    setFailure(null);
    const got = await sendJobs<JobView>(path, JobViewSchema, body);
    if (!got.ok) setFailure(got.reason);
    await load();
    setBusy(false);
  };

  return (
    <>
      <PageHeader title="Jobs" />
      <p className="muted">
        Runs of a model or an agent that go on in the server: start one, leave, and come back. A job that was
        running when the server restarted is shown as failed and is not run again. What a job finds is advice
        or a suggestion for a person to read.
      </p>
      {failure && (
        <p role="alert" className="field-error">
          {failure}
        </p>
      )}
      {state && !state.available && (
        <p className="muted">Jobs are kept in the store, and this server has none.</p>
      )}
      {state?.available && (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (document.trim()) void act('/api/jobs', { kind: 'document-check', document: document.trim() });
          }}
        >
          <label>
            Check a document now:{' '}
            <input
              value={document}
              onChange={(event) => setDocument(event.target.value)}
              placeholder="Its name in the settings file"
            />
          </label>{' '}
          <button type="submit" className="button" disabled={busy || !document.trim()}>
            Check document
          </button>
        </form>
      )}
      {state && state.jobs.length === 0 && <p>No jobs yet.</p>}
      {state && state.jobs.length > 0 && (
        <ul>
          {state.jobs.map((job) => (
            <JobRow
              key={job.id}
              job={job}
              busy={busy}
              onCancel={(id) => void act(`/api/jobs/${encodeURIComponent(id)}/cancel`, {})}
            />
          ))}
        </ul>
      )}
    </>
  );
}
