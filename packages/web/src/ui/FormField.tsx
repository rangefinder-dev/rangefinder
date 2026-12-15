import { cloneElement, isValidElement, type ReactElement, type ReactNode, useId } from 'react';
import './ui.css';

/**
 * A label above its control, and an error below it said in words. The control is the one child: it
 * is given the label's `id` and, when there is an error, points at it, so a screen reader reads both.
 */
export function FormField({
  label,
  error,
  children,
}: {
  label: string;
  error?: string;
  children: ReactNode;
}) {
  const controlId = useId();
  const errorId = useId();
  const control = isValidElement(children)
    ? cloneElement(children as ReactElement<Record<string, unknown>>, {
        id: controlId,
        ...(error ? { 'aria-describedby': errorId, 'aria-invalid': true } : {}),
      })
    : children;
  return (
    <div className="form-field">
      <label htmlFor={controlId} className="form-field-label">
        {label}
      </label>
      {control}
      {error && (
        <p id={errorId} className="form-field-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
