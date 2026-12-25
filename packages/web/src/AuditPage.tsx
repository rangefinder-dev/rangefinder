import { AUDIT_KINDS, type AuditKind, AuditReportSchema } from '@rangefinder-dev/core/model';
import { useId, useState } from 'react';
import { z } from 'zod';
import { usePageTitle } from './load';
import { explainRefusal, noteRequest } from './note-api';
import { TrackerLink } from './TrackerLink';
import { useTeam } from './team';
import { PageHeader } from './ui/PageHeader';

/**
 * The audit: which tickets may not need to be open. It reads the tracker and, where it can, source
 * control, and changes nothing. It is run when a person asks and never on opening the page, because
 * it costs readings. Every finding is a fact and a "worth a look": people decide.
 */

const AuditResponseSchema = z.object({
  report: AuditReportSchema,
  csv: z.string(),
  markdown: z.string(),
});
type Audit = z.infer<typeof AuditResponseSchema>;

const MEANING: Record<AuditKind, string> = {
  merged_but_open:
    'Every pull request found for the ticket was merged a while ago, and the ticket is not yet proved',
  no_activity: 'Not updated for a long time',
  started_no_code: 'In build or in review, not updated for a while, and no pull request found',
  tasks_done_slice_open: 'Every task is proved or beyond, and the slice is behind them',
  no_feature: 'A slice with no feature',
  same_title: 'Slices that have the same title',
  feature_all_idle: 'A feature all of whose slices have had no activity',
};

const SAID: Record<string, string> = {
  cross_site: 'That request came from another site, so it was refused.',
  not_found: 'The audit is not available here.',
};

export function AuditPage() {
  usePageTitle('Audit');
  const { query } = useTeam();
  const [sourceControl, setSourceControl] = useState(true);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const [audit, setAudit] = useState<Audit | null>(null);
  const boxId = useId();

  const run = async () => {
    if (busy) return;
    setBusy(true);
    setProblem('');
    try {
      const params = new URLSearchParams(query.replace(/^\?/, ''));
      if (!sourceControl) params.set('sourceControl', '0');
      const text = params.toString();
      setAudit(await noteRequest(`/api/ticket-audit${text === '' ? '' : `?${text}`}`, AuditResponseSchema));
    } catch (error) {
      setProblem(`The audit could not be run. ${explainRefusal(error, SAID)}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="page">
      <PageHeader title="Audit" />
      <p className="muted">
        Tickets that may not need to be open. This reads the tracker and, if you leave the box ticked, pull
        requests in source control. It changes nothing: each finding is a fact and a "worth a look", and
        people decide.
      </p>
      <p>
        <input
          id={boxId}
          type="checkbox"
          checked={sourceControl}
          onChange={(event) => setSourceControl(event.target.checked)}
        />{' '}
        <label htmlFor={boxId}>Look in source control too</label>
      </p>
      <p>
        <button type="button" className="button" aria-disabled={busy} onClick={() => void run()}>
          {audit ? 'Run the audit again' : 'Run the audit'}
        </button>
      </p>
      <div role="status">
        {busy && <p className="muted">Reading. This can take a minute.</p>}
        {problem && <p className="field-error">{problem}</p>}
      </div>
      {audit && <Result audit={audit} />}
    </section>
  );
}

function keep(words: string, type: string, name: string) {
  // A Blob handed to the browser, as the report's download is.
  const url = URL.createObjectURL(new Blob([words], { type }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  URL.revokeObjectURL(url);
}

function Result({ audit }: { audit: Audit }) {
  const { report } = audit;
  const day = report.asOf.slice(0, 10);
  return (
    <>
      {report.warning !== null && <p className="notice notice-warning">{report.warning}</p>}
      <p className="muted">
        As of {day} UTC. {report.findings.length} {report.findings.length === 1 ? 'finding' : 'findings'}.
      </p>
      <p className="release-document-actions">
        <button
          type="button"
          className="button"
          onClick={() => keep(audit.csv, 'text/csv;charset=utf-8', `audit-${day}.csv`)}
        >
          Download as CSV
        </button>
        <button
          type="button"
          className="button"
          onClick={() => keep(audit.markdown, 'text/markdown;charset=utf-8', `audit-${day}.md`)}
        >
          Download as Markdown
        </button>
      </p>
      <p className="muted">The files name real tickets: keep them as the team's own data.</p>
      <h2>What was read</h2>
      <ul>
        <li>
          {report.searched.slices} slices, {report.searched.tasks} tasks and {report.searched.features}{' '}
          features, for {report.searched.team ?? 'every team'}.
        </li>
        <li>{sourceControlSays(report.searched)}</li>
        {report.searched.notes.map((note) => (
          <li key={note}>{note}</li>
        ))}
      </ul>
      {report.findings.length === 0 && <p>No findings.</p>}
      {AUDIT_KINDS.map((kind) => {
        const findings = report.findings.filter((finding) => finding.kind === kind);
        if (findings.length === 0) return null;
        return (
          <section key={kind} aria-label={kind}>
            <h2>
              {kind} ({findings.length})
            </h2>
            <p className="muted">{MEANING[kind]}.</p>
            <ul>
              {findings.map((finding) => (
                <li key={`${finding.kind}-${finding.key}`}>
                  <TrackerLink url={finding.url} name={finding.key}>
                    {finding.key}
                  </TrackerLink>{' '}
                  {finding.title}
                  <br />
                  <span className="muted">
                    {finding.evidence} {finding.suggestion}
                  </span>
                </li>
              ))}
            </ul>
          </section>
        );
      })}
    </>
  );
}

function sourceControlSays(searched: Audit['report']['searched']): string {
  switch (searched.sourceControl) {
    case 'searched':
      return `Source control: pull requests were looked for in ${searched.repos.length} ${searched.repos.length === 1 ? 'repo' : 'repos'}.`;
    case 'off':
      return 'Source control: switched off for this run, so no ticket was checked against pull requests.';
    case 'not-configured':
      return 'Source control: none is configured, so no ticket was checked against pull requests.';
    case 'unavailable':
      return 'Source control: could not be reached, so no ticket was checked against pull requests.';
  }
}
