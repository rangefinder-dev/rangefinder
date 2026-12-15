import { createContext, useContext } from 'react';

/** Whether hand-off to the cloud is switched on here. False until the server says so: nothing is asked of it before. */
export const CloudHandoffEnabledContext = createContext(false);
export const useCloudHandoffEnabled = (): boolean => useContext(CloudHandoffEnabledContext);
