import { sampleData } from '@rangefinder-dev/adapter-memory';
import { trackerContract, trackerWriterContract } from '@rangefinder-dev/testing';
import { AzureBoardsTracker } from './azure-boards-tracker.js';
import { AzureBoardsTrackerWriter } from './azure-boards-tracker-writer.js';
import { AzureBoardsConfigSchema } from './config.js';
import {
  azureBoardsSeed,
  fakeAzureBoards,
  PROJECT,
  STATE_MAP,
  TOKEN,
} from './test-support/fake-azure-boards.js';

export const config = (overrides: Record<string, unknown> = {}) =>
  AzureBoardsConfigSchema.parse({
    kind: 'azure-boards',
    baseUrl: 'https://devops.example/example-org',
    project: PROJECT,
    tokenEnv: 'AZURE_TOKEN',
    statusMap: STATE_MAP,
    writes: { enabled: true },
    ...overrides,
  });

const credentials = { token: TOKEN };

trackerContract(
  'AzureBoardsTracker (fake Azure Boards, page size 2)',
  async (given) =>
    new AzureBoardsTracker(config(), credentials, { fetch: fakeAzureBoards(given, { pageSize: 2 }).fetch }),
  azureBoardsSeed(sampleData()),
);

trackerWriterContract(
  'AzureBoardsTrackerWriter (fake Azure Boards)',
  async (given) => {
    const fake = fakeAzureBoards(given, { pageSize: 2 });
    const tracker = new AzureBoardsTracker(config(), credentials, { fetch: fake.fetch });
    return {
      writer: new AzureBoardsTrackerWriter(config(), credentials, { fetch: fake.fetch }),
      tracker,
      notes: async (sliceKey) => {
        const id = Number(sliceKey.replace(/^.*-/, ''));
        return fake.comments(id).flatMap((comment) => {
          const lines = [...comment.text.matchAll(/<div>(?:<br>|([^<]*))<\/div>/g)].map((m) =>
            (m[1] ?? '')
              .replace(/&lt;/g, '<')
              .replace(/&gt;/g, '>')
              .replace(/&quot;/g, '"')
              .replace(/&amp;/g, '&'),
          );
          const marker = /^rangefinder:(.+)$/.exec(lines.at(-1) ?? '')?.[1];
          if (!marker) return [];
          const by = /^Recorded by Rangefinder on behalf of (.+)\.$/.exec(lines.at(-2) ?? '')?.[1] ?? null;
          return [{ marker, text: lines.slice(0, -3).join('\n'), by }];
        });
      },
      taskDescription: async (taskKey) => {
        const html = String(
          fake.item(Number(taskKey.replace(/^.*-/, '')))?.fields['System.Description'] ?? '',
        );
        return [...html.matchAll(/<div>(?:<br>|([^<]*))<\/div>/g)].map((m) => m[1] ?? '').join('\n');
      },
      failNext: () => fake.failNext('network'),
    };
  },
  azureBoardsSeed(sampleData()),
);
