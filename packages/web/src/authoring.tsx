import { createContext, useContext, useRef, useState } from 'react';
import { explainRefusal } from './note-api';

/** Whether the config file lets people make features and slices here. False until the server says so. */
export const AuthoringContext = createContext<boolean>(false);
export const useAuthoring = (): boolean => useContext(AuthoringContext);

/** A token for one attempt at one act. Where `crypto.randomUUID` is missing (a page not on a secure origin) random bytes are used. */
export function newToken(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/**
 * One act of making something: it can be started once at a time, keeps one token for the attempt
 * (kept again for a retry after a refusal, since the server forgets a refused act, and made anew
 * after one that worked), and says a refusal in words.
 */
export function useAuthoredAct() {
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const token = useRef<string | null>(null);
  const running = useRef(false);
  const run = async <T,>(act: (clientToken: string) => Promise<T>): Promise<T | null> => {
    if (running.current) return null;
    running.current = true;
    token.current ??= newToken();
    setBusy(true);
    setFailure(null);
    try {
      const done = await act(token.current);
      token.current = null;
      return done;
    } catch (error) {
      setFailure(explainRefusal(error));
      return null;
    } finally {
      running.current = false;
      setBusy(false);
    }
  };
  return { busy, failure, setFailure, run };
}
