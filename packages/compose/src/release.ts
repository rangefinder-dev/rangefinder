import {
  DEPLOYMENT_MEANINGS,
  type DeploymentMeaning,
  EnvironmentSchema,
  type FlagLevel,
  FlagLevelSchema,
} from '@rangefinder-dev/core';
import { z } from 'zod';
import { asciiLower, type RangefinderConfig } from './config.js';

const DEFAULT_ENVIRONMENTS = ['test', 'pre-production', 'production'];

/**
 * The `release` section of the config file: proof and release. Every setting here is the file's
 * alone to say: none can be changed from the app, the owners least of all.
 */
export const ReleaseConfigSchema = z
  .strictObject({
    /** The label on a ticket that says "merged, and inactive". Rangefinder reads it; it never adds or removes it. */
    darkLabel: z
      .string()
      .regex(/^[^\s\u0000-\u001f\u007f-\u009f]{1,255}$/, 'must be one label: 1 to 255 characters, no spaces')
      .default('dark'),
    /** The kind of flag slices are released behind. It decides the rungs of the ladder and where a slice must be proved. */
    flagLevel: FlagLevelSchema.default('all-or-nothing'),
    /** The environments evidence is recorded in, in the order they are shown. */
    environments: z
      .array(EnvironmentSchema)
      .min(1)
      .max(10)
      .refine((names) => new Set(names).size === names.length, 'must name each environment once')
      .default(DEFAULT_ENVIRONMENTS),
    /**
     * Where a slice must be proved before its flag is on for everyone. Left out: pre-production
     * for an all-or-nothing flag, and the last environment listed (production) for the others,
     * which are proved by their testers there.
     */
    proveIn: EnvironmentSchema.optional(),
    /**
     * Who may record the decision to release, by the address they sign in with. Letter case is
     * ignored. Empty, nobody can; with local identity the one local person always can.
     */
    owners: z
      .array(z.email().max(254))
      .max(50)
      .transform((emails) => [...new Set(emails.map(asciiLower))])
      .default([]),
    /**
     * Where the state of a flag comes from. `recorded`: a person records each step on the slice.
     * A flag service will be another kind here.
     */
    flags: z
      .discriminatedUnion('kind', [z.strictObject({ kind: z.literal('recorded') })])
      .default({ kind: 'recorded' }),
    /**
     * What the tracker's fix version stands for. `deployment` (the default) is the book's reading:
     * a fix version is a bundle of code in production, and a release is an issue of its own
     * (tracker.releases) behind one release flag. `release` keeps the earlier reading, for a site
     * whose fix versions mean a release users see: the decision, the documents and the flag are
     * then on the fix version and the slice, exactly as they were. See docs/release.md.
     */
    deploymentMeaning: z.enum(DEPLOYMENT_MEANINGS).default('deployment'),
    /**
     * The word the deployment board puts on a task or defect that carries the marker: dark. Left
     * out, it is the dark label (`release.darkLabel`), as before the board had a setting of its own.
     */
    deploymentMarker: z
      .string()
      .regex(/^[^\s\u0000-\u001f\u007f-\u009f]{1,255}$/, 'must be one label: 1 to 255 characters, no spaces')
      .optional(),
  })
  .superRefine((release, ctx) => {
    if (release.proveIn !== undefined && !release.environments.includes(release.proveIn)) {
      ctx.addIssue({
        code: 'custom',
        path: ['proveIn'],
        message: 'must be one of release.environments',
      });
    }
  });
export type ReleaseConfig = z.infer<typeof ReleaseConfigSchema>;

export interface ReleaseSettings {
  darkLabel: string;
  flagLevel: FlagLevel;
  environments: string[];
  proveIn: string;
  owners: string[];
  flags: { kind: 'recorded' };
  deploymentMeaning: DeploymentMeaning;
  /** The marker label the deployment board reads: `release.deploymentMarker`, else the dark label. */
  deploymentMarker: string;
}

/** The release settings in use: the file's, with the defaults filled in. */
export function releaseSettings(config: Pick<RangefinderConfig, 'release'>): ReleaseSettings {
  const release = ReleaseConfigSchema.parse(config.release ?? {});
  const fallback =
    release.flagLevel === 'all-or-nothing' && release.environments.includes('pre-production')
      ? 'pre-production'
      : (release.environments.at(-1) as string);
  return {
    ...release,
    proveIn: release.proveIn ?? fallback,
    deploymentMarker: release.deploymentMarker ?? release.darkLabel,
  };
}

/**
 * Whether this person may record the decision to release. As for admins: with local identity the
 * one local person may; otherwise only an address listed in `release.owners`, compared exactly
 * but for ASCII letter case, and only when the identity provider vouches for the address (unless
 * the file says its provider never does).
 */
export function isReleaseOwner(
  config: Pick<RangefinderConfig, 'identity' | 'release'>,
  user: { email: string; emailVerified?: boolean | undefined },
): boolean {
  if (config.identity.kind === 'local') return true;
  if (typeof user.email !== 'string' || user.email === '') return false;
  if (config.identity.adminsNeedVerifiedEmail !== false && user.emailVerified !== true) return false;
  return releaseSettings(config).owners.includes(asciiLower(user.email));
}
