import { expect } from 'vitest';
import { installNoNetwork } from './packages/testing/src/no-network.js';

/** Setup file for every project: no test reaches the network. See packages/testing/src/no-network.ts. */
installNoNetwork(expect.getState().testPath ?? '');
