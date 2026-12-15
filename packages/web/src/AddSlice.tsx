import { type FormEvent, useEffect, useRef, useState } from 'react';
import { useAuthoredAct, useAuthoring } from './authoring';
import { createSlice } from './authoring-api';
import { oneLine } from './note-api';
import { FormField } from './ui/FormField';
import { Panel } from './ui/Panel';

export interface AddedSlice {
  key: string;
  title: string;
  outcome: string;
}

/**
 * "Add a slice" on a feature's page: a name and a one-line outcome, made as a slice under the
 * feature in the tracker, as the signed-in person. Drawn only where authoring is on. It says which
 * Owning team the slice gets only where the page knows the feature's.
 */
export function AddSlice({
  featureKey,
  owningTeam,
  prefill,
  onAdded,
}: {
  featureKey: string;
  owningTeam?: string | undefined;
  /**
   * Words to start the form with, from a suggestion a person chose to use: the form opens with them
   * in it, for the person to edit. A new `id` is a new choice. Nothing is made until they save.
   */
  prefill?: { title: string; outcome: string; id: number } | null | undefined;
  onAdded: (slice: AddedSlice) => void;
}) {
  const authoring = useAuthoring();
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState('');
  const [outcome, setOutcome] = useState('');
  const [missing, setMissing] = useState<{ title?: string; outcome?: string }>({});
  const [last, setLast] = useState<string | null>(null);
  const act = useAuthoredAct();
  const nameField = useRef<HTMLInputElement>(null);
  const filled = useRef<number | null>(null);
  const wanted = prefill?.id ?? null;
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new choice (its id) fills the form once
  useEffect(() => {
    if (!prefill || wanted === filled.current) return;
    filled.current = wanted;
    setTitle(prefill.title.slice(0, 255));
    setOutcome(prefill.outcome.slice(0, 500));
    setMissing({});
    setLast(null);
    setOpen(true);
  }, [wanted]);
  // Once the form is drawn with a suggestion in it, the person is taken to it.
  useEffect(() => {
    if (open && wanted !== null && filled.current === wanted) {
      nameField.current?.focus();
      nameField.current?.scrollIntoView?.({ block: 'nearest' });
    }
  }, [open, wanted]);
  if (!authoring) return null;

  const send = async (event: FormEvent) => {
    event.preventDefault();
    if (act.busy) return;
    const name = oneLine(title);
    const line = oneLine(outcome);
    const problems = {
      ...(name === '' ? { title: 'Give the slice a name first.' } : {}),
      ...(line === '' ? { outcome: 'Say the outcome in one line first.' } : {}),
    };
    setMissing(problems);
    if (Object.keys(problems).length > 0) return;
    const done = await act.run((clientToken) => createSlice(featureKey, name, line, clientToken));
    if (done) {
      setLast(done.key);
      setTitle('');
      setOutcome('');
      onAdded({ key: done.key, title: name, outcome: line });
    }
  };

  if (!open) {
    return (
      <p className="authoring">
        <button type="button" className="button" onClick={() => setOpen(true)}>
          Add a slice
        </button>
      </p>
    );
  }
  return (
    <div className="authoring">
      <Panel title="Add a slice">
        <form onSubmit={send} noValidate>
          <p className="muted">
            Makes a slice under this feature in the tracker, in your name, with your own account.
          </p>
          {owningTeam !== undefined && <p>Owning team: {owningTeam}, the same as the feature.</p>}
          <FormField label="Name" error={missing.title}>
            <input
              ref={nameField}
              type="text"
              maxLength={255}
              value={title}
              onChange={(event) => setTitle(event.target.value)}
            />
          </FormField>
          <FormField label="Outcome, in one line" error={missing.outcome}>
            <input
              type="text"
              maxLength={500}
              value={outcome}
              onChange={(event) => setOutcome(event.target.value)}
            />
          </FormField>
          {act.failure && (
            <p role="alert" className="notice notice-error">
              {act.failure}
            </p>
          )}
          {last && <p role="status">Added {last} to the list above.</p>}
          <p className="authoring-actions">
            <button type="submit" className="button" disabled={act.busy}>
              {act.busy ? 'Saving' : 'Save slice'}
            </button>{' '}
            <button type="button" className="button" onClick={() => setOpen(false)}>
              Close
            </button>
          </p>
        </form>
      </Panel>
    </div>
  );
}
