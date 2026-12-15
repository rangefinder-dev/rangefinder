import { useId, useState } from 'react';
import './ui.css';

/**
 * Something that cannot be undone, asked for twice: the person types what it is (a key, say) and
 * only then can press the button. The text must equal `expected` exactly, with no trimming and no
 * change of case.
 */
export function ConfirmByTyping({
  expected,
  action,
  onConfirm,
  disabled = false,
}: {
  expected: string;
  action: string;
  onConfirm: () => void;
  disabled?: boolean;
}) {
  const [typed, setTyped] = useState('');
  const id = useId();
  return (
    <div className="confirm-by-typing">
      <label htmlFor={id}>Type {expected} to confirm</label>
      <input id={id} value={typed} autoComplete="off" onChange={(event) => setTyped(event.target.value)} />
      <button
        type="button"
        className="button"
        disabled={disabled || typed !== expected}
        onClick={() => {
          if (!disabled && typed === expected) onConfirm();
        }}
      >
        {action}
      </button>
    </div>
  );
}
