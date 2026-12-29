import { createContext, useContext } from 'react';

/** Whether Rangefinder's notes are signed here. False until the server says so: nothing is asked of it before. */
export const NoteSigningEnabledContext = createContext(false);
export const useNoteSigningEnabled = (): boolean => useContext(NoteSigningEnabledContext);
