import { agentDispatchSpacesContract } from '@rangefinder-dev/testing';
import { CloudAgentsDispatch } from './cloud-agents-dispatch.js';
import { CloudAgentsConfigSchema } from './config.js';
import { fakeCloudAgentsApi } from './test-support/fake-cloud-agents-api.js';

// The same contract the in-memory dispatch passes, against the real adapter over a stand-in for
// cloud-agents' API written from its source. No test here reaches a network.
agentDispatchSpacesContract('CloudAgentsDispatch over the stand-in API', async () => {
  const api = fakeCloudAgentsApi();
  const dispatch = new CloudAgentsDispatch(
    CloudAgentsConfigSchema.parse({ baseUrl: 'https://agents.example', tokenEnv: 'RF_CLOUD_TOKEN' }),
    { token: 'rf_contract-test-token-0123456789' },
    { fetch: api.fetch },
  );
  return {
    dispatch,
    approvePlanAsCloudOwner: async (spaceId) => api.approvePlan(spaceId),
    closeSpaceAsCloudOwner: async (spaceId) => api.closeSpace(spaceId),
    plannerRecords: async (sessionId, text) => api.plannerNotes(sessionId, [text]),
  };
});
