import { type FormEvent, type ReactNode, useRef, useState } from 'react';
import { Link } from 'react-router';
import { useAuthoredAct, useAuthoring } from './authoring';
import { createFeature } from './authoring-api';
import { oneLine } from './note-api';
import { FormField } from './ui/FormField';
import { PageHeader } from './ui/PageHeader';
import { Panel } from './ui/Panel';

/**
 * "New feature": makes one issue in the tracker, as the signed-in person, and links to it. Drawn
 * only where the config file has authoring on; with it off nothing here exists.
 */
export function NewFeature({ heading, actions }: { heading?: string; actions?: ReactNode } = {}) {
  const authoring = useAuthoring();
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState('');
  const [missing, setMissing] = useState<string | undefined>();
  const [made, setMade] = useState<string[]>([]);
  const act = useAuthoredAct();
  const inputRef = useRef<HTMLInputElement>(null);
  if (!authoring && heading === undefined) return null;

  const send = async (event: FormEvent) => {
    event.preventDefault();
    if (act.busy) return;
    const said = oneLine(title);
    if (said === '') {
      setMissing('Give the feature a title first.');
      return;
    }
    setMissing(undefined);
    const done = await act.run((clientToken) => createFeature(said, clientToken));
    if (done) {
      setMade((keys) => [done.key, ...keys]);
      setTitle('');
      inputRef.current?.focus();
    }
  };

  const button = authoring && !open && (
    <button type="button" className="button" onClick={() => setOpen(true)}>
      New feature
    </button>
  );
  return (
    <>
      {heading !== undefined && (
        <PageHeader
          title={heading}
          actions={
            <>
              {actions}
              {button}
            </>
          }
        />
      )}
      <div className="authoring">
        {heading === undefined && button}
        {authoring && open && (
          <Panel title="New feature">
            <form onSubmit={send} noValidate>
              <p className="muted">
                Makes a feature in the tracker, in your name, with your own account. Rangefinder keeps nothing
                of its own.
              </p>
              <FormField label="Title" error={missing}>
                <input
                  ref={inputRef}
                  type="text"
                  maxLength={255}
                  value={title}
                  onChange={(event) => setTitle(event.target.value)}
                />
              </FormField>
              {act.failure && (
                <p role="alert" className="notice notice-error">
                  {act.failure}
                </p>
              )}
              {made.map((key) => (
                <p key={key} role="status">
                  Created <Link to={`/features/${encodeURIComponent(key)}`}>{key}</Link>
                </p>
              ))}
              <p className="authoring-actions">
                <button type="submit" className="button" disabled={act.busy}>
                  {act.busy ? 'Creating' : 'Create feature'}
                </button>{' '}
                <button type="button" className="button" onClick={() => setOpen(false)}>
                  Close
                </button>
              </p>
            </form>
          </Panel>
        )}
      </div>
    </>
  );
}
