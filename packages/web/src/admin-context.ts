import { createContext } from 'react';

/** True for an admin of this deployment: the Setup check is theirs to open. The server checks each request as well. */
export const AdminContext = createContext(false);
