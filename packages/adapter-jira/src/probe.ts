import type { ProbeFinding } from '@rangefinder-dev/ports';
import { shapeCause } from '@rangefinder-dev/ports';
import { z } from 'zod';

/*
 * What the configured account may do in the project, from Jira's "my permissions" answer
 * (GET /rest/api/3/mypermissions?projectKey=...&permissions=...). Read-only.
 * The shape is written from memory and NOT checked against a real site: { permissions: { KEY: { havePermission } } }.
 */

export const PERMISSIONS_ASKED = [
  'BROWSE_PROJECTS',
  'ADD_COMMENTS',
  'EDIT_ISSUES',
  'TRANSITION_ISSUES',
  'CREATE_ISSUES',
] as const;

const Answer = z.object({
  permissions: z.record(z.string(), z.object({ havePermission: z.boolean() })),
});

interface Feature {
  permission: (typeof PERMISSIONS_ASKED)[number];
  feature: string;
  fix: (tokenEnv: string, projectKey: string) => string;
}

const FEATURES: Feature[] = [
  {
    permission: 'BROWSE_PROJECTS',
    feature: 'Read issues',
    fix: (token, key) =>
      `Give the account behind ${token} the "Browse projects" permission on project ${key} (or check tracker.projectKey).`,
  },
  {
    permission: 'ADD_COMMENTS',
    feature: 'Comment on issues (notes kept on a slice)',
    fix: (token, key) =>
      `Give the account behind ${token} the "Add comments" permission on project ${key}, or leave tracker.writes.enabled off.`,
  },
  {
    permission: 'EDIT_ISSUES',
    feature: 'Edit issues',
    fix: (token, key) => `Give the account behind ${token} the "Edit issues" permission on project ${key}.`,
  },
  {
    permission: 'TRANSITION_ISSUES',
    feature: 'Move issues between statuses',
    fix: (token, key) =>
      `Give the account behind ${token} the "Transition issues" permission on project ${key}.`,
  },
  {
    permission: 'CREATE_ISSUES',
    feature: 'Create issues',
    fix: (token, key) => `Give the account behind ${token} the "Create issues" permission on project ${key}.`,
  },
];

/** One finding per feature. Nothing but the keys of the answer is looked at, and none of it is quoted. */
export function permissionFindings(
  body: unknown,
  options: { tokenEnv: string; projectKey: string; writesEnabled: boolean },
): ProbeFinding[] {
  const parsed = Answer.safeParse(body);
  if (!parsed.success) {
    return [
      {
        feature: 'What this account may do',
        verdict: 'unknown',
        needed: true,
        words: `Jira did not say what this account may do (${shapeCause('Jira', parsed.error.issues)}); reading may still work.`,
      },
    ];
  }
  return FEATURES.map((one): ProbeFinding => {
    const said = parsed.data.permissions[one.permission];
    // Only reading, and commenting where writes are on, are used with the configured account: moves and
    // authoring use each person's own sign-in, so the service account's lack of them is only told.
    const needed =
      one.permission === 'BROWSE_PROJECTS' || (one.permission === 'ADD_COMMENTS' && options.writesEnabled);
    if (!said) {
      return {
        feature: one.feature,
        verdict: 'unknown',
        needed,
        words: 'Jira did not say whether this account may.',
      };
    }
    return said.havePermission
      ? { feature: one.feature, verdict: 'allowed', needed, words: 'the account may.' }
      : {
          feature: one.feature,
          verdict: 'denied',
          needed,
          words: 'the account may not.',
          fix: one.fix(options.tokenEnv, options.projectKey),
        };
  });
}
