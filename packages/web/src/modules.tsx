import type { Modules } from '@rangefinder-dev/core/model';
import { createContext, useContext } from 'react';

/** Which parts of Rangefinder this deployment has switched on. Null until the server has said. */
export const ModulesContext = createContext<Modules | null>(null);
export const useModules = (): Modules | null => useContext(ModulesContext);
