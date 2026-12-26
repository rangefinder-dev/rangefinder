import { createContext } from 'react';

/**
 * True for an admin of a tenant on a shared server where tenant admins change their connections,
 * admins, sign-in and modules from the app (Settings, Connections). False everywhere else: one
 * config file keeps those in the file, and the page is not offered.
 */
export const TenantSettingsContext = createContext(false);
