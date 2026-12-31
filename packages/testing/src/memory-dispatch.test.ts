import { InMemoryAgentDispatch } from '@rangefinder-dev/adapter-memory';
import { agentDispatchSpacesContract } from './agent-dispatch-contract.js';

agentDispatchSpacesContract('InMemoryAgentDispatch', async () => {
  const dispatch = new InMemoryAgentDispatch();
  return {
    dispatch,
    approvePlanAsCloudOwner: async (spaceId) => dispatch.approvePlanAsCloudOwner(spaceId),
    closeSpaceAsCloudOwner: async (spaceId) => dispatch.closeSpaceAsCloudOwner(spaceId),
    plannerRecords: async (sessionId, text) => dispatch.scriptPlannerResult(sessionId, text),
  };
});
