import { createContext, useContext } from 'react';

/** Whether hand-off to an agent is switched on here. False until the server says so: nothing is asked of it before. */
export const HandoffEnabledContext = createContext(false);
export const useHandoffEnabled = (): boolean => useContext(HandoffEnabledContext);
