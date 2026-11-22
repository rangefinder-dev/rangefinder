import type { Risk } from '../risk.js';
import { adversarialGuidance } from './adversarial.js';
import { aiHarnessGuidance } from './ai-harness.js';
import { architectureGuidance } from './architecture.js';
import { contractGuidance } from './contract.js';
import { correctnessGuidance } from './correctness.js';
import { dataGuidance } from './data.js';
import { docsGuidance } from './docs.js';
import { infraGuidance } from './infra.js';
import { intentGuidance } from './intent.js';
import { operabilityGuidance } from './operability.js';
import { performanceGuidance } from './performance.js';
import { deepeningReference } from './reference-deepening.js';
import { patternsReference } from './reference-patterns.js';
import { securityGuidance } from './security.js';
import { standardsGuidance } from './standards.js';
import { structureGuidance } from './structure.js';
import { testsGuidance } from './tests.js';

/**
 * The review lenses: fourteen ported from code-review-lens (.agents/skills/crv-code-review/lenses and
 * references/judge.md), plus `intent`, which is Rangefinder's own and runs only when a slice or a plan
 * is supplied. A lens is a narrow way of reading a change; only the lenses a change triggers are run.
 *
 * The order of this list is the order lenses run in and are shown in.
 */
export const LENS_NAMES = [
  'correctness',
  'adversarial',
  'intent',
  'structure',
  'standards',
  'architecture',
  'security',
  'ai-harness',
  'data',
  'contract',
  'infra',
  'tests',
  'operability',
  'performance',
  'docs',
] as const;
export type LensName = (typeof LENS_NAMES)[number];

/**
 * - always: runs on every review.
 * - default: runs unless its rule (in select.ts) says the change gives it nothing to look at.
 * - context: runs when the caller supplies what it needs (a slice or a plan).
 * - triggered: runs when a changed path, an added line or the description matches its trigger.
 */
export type LensTier = 'always' | 'default' | 'context' | 'triggered';

export interface LensTrigger {
  /** Matched against each changed path, anywhere in the path. */
  path: RegExp;
  /** Matched against the lines the diff adds. */
  content: RegExp | null;
  /** Matched against the pull request's title and description. It can add a lens, never remove one. */
  pullRequest?: RegExp;
}

export interface Lens {
  name: LensName;
  tier: LensTier;
  /** One line on what the lens is for. */
  summary: string;
  /** A lens never reports above this (the table in references/findings.md). */
  maxRisk: Risk;
  trigger?: LensTrigger;
  /** What the model is told when the lens runs. */
  guidance: string;
  /** Material the guidance tells the reader to read first. */
  reference?: string;
}

/** The original's references end with their licence notice; a model does not need to read it. */
const withoutLicence = (text: string): string => text.split('\n## Licence notice')[0]?.trimEnd() ?? text;

export const LENSES: readonly Lens[] = [
  {
    name: 'correctness',
    tier: 'always',
    summary: 'Does the changed code do what the change says it does?',
    maxRisk: 'high',
    guidance: correctnessGuidance,
  },
  {
    name: 'adversarial',
    tier: 'always',
    summary: 'Hostile timing, repeated delivery and failure partway through.',
    maxRisk: 'high',
    guidance: adversarialGuidance,
  },
  {
    name: 'intent',
    tier: 'context',
    summary: 'Does the change build what the slice asks for and the plan agreed, and nothing else?',
    maxRisk: 'medium',
    guidance: intentGuidance,
  },
  {
    name: 'structure',
    tier: 'default',
    summary: 'Reuse, pattern fit, smells and unbounded shortcuts.',
    maxRisk: 'low',
    guidance: structureGuidance,
    reference: patternsReference,
  },
  {
    name: 'standards',
    tier: 'default',
    summary: "The repository's own written rules.",
    maxRisk: 'medium',
    guidance: standardsGuidance,
  },
  {
    name: 'architecture',
    tier: 'default',
    summary: 'Deepening opportunities: design candidates, never blockers.',
    maxRisk: 'design',
    guidance: architectureGuidance,
    reference: withoutLicence(deepeningReference),
  },
  {
    name: 'security',
    tier: 'triggered',
    summary: 'Ways an attacker or a careless caller reaches data or actions they should not.',
    maxRisk: 'high',
    trigger: {
      path: /(?:auth|token|jwt|crypto|secret|iam|policy|middleware|interceptor|cors|csrf|cookie|session|Dockerfile|pnpm-workspace\.yaml|\.npmrc|\.env)/i,
      content:
        /\b(?:process\.env|verify\(|exec\(|execSync\(|spawn\(|spawnSync\(|eval\(|dangerouslySetInnerHTML|pull_request_target|rejectUnauthorized)\b/,
    },
    guidance: securityGuidance,
  },
  {
    name: 'ai-harness',
    tier: 'triggered',
    summary: 'Prompts, agent instruction files, tool schemas and model calls, read as executable code.',
    maxRisk: 'high',
    trigger: {
      path: /(?:SKILL\.md|AGENTS\.md|CLAUDE\.md|\.cursorrules|\.agents\/|\.claude\/|prompts\/|mcp|agent-runner)/i,
      content:
        /\b(?:generateText|streamText|chat\.completions|response_format|systemPrompt|system_prompt|invoke_subagent|define_subagent|call_mcp_tool|BypassSandbox)\b/,
    },
    guidance: aiHarnessGuidance,
  },
  {
    name: 'data',
    tier: 'triggered',
    summary: 'Stored data and the code that writes it.',
    maxRisk: 'high',
    trigger: {
      path: /(?:migrations\/|dao\/|alembic|flyway|knex|repository|persistence|pubsub|subscriber)/i,
      content:
        /\b(?:transaction|upsert|ALTER\s+TABLE|DROP\s+COLUMN|idempotency|Firestore|DynamoDB|BigQuery)\b/i,
    },
    guidance: dataGuidance,
  },
  {
    name: 'contract',
    tier: 'triggered',
    summary: 'Anything other code depends on: exports, APIs, events, schemas, configuration keys.',
    maxRisk: 'high',
    trigger: {
      // Changed: the original's last alternative was its own repository's entry file,
      // packages/<name>/index.js. This is the same idea for a TypeScript or JavaScript workspace.
      path: /(?:openapi|\.proto$|\.graphql$|schema|contract|packages\/[^/]+\/(?:src\/)?index\.[cm]?[jt]s$)/i,
      content: /\b(?:module\.exports|export\s+(?:interface|type|function|const)|deprecated|BREAKING)\b/,
    },
    guidance: contractGuidance,
  },
  {
    name: 'infra',
    tier: 'triggered',
    summary: 'Infrastructure as code, CI workflows and deploy configuration.',
    maxRisk: 'high',
    trigger: {
      path: /(?:\.tf$|\.tfvars$|\.hcl$|Pulumi|cdk\.json|infra\/|Dockerfile|\.github\/workflows\/|\.github\/actions\/|renovate\.json|dependabot\.yml)/i,
      content:
        /\b(?:ignore_changes|prevent_destroy|deletion_protection|RemovalPolicy|id-token|pull_request_target)\b/,
    },
    guidance: infraGuidance,
  },
  {
    name: 'tests',
    tier: 'triggered',
    summary: 'Would the tests fail if the changed code were wrong?',
    // The original allows high for one thing only, a committed `.only`; findings.ts applies that.
    maxRisk: 'medium',
    trigger: { path: /(?:\.test\.|\.spec\.|__tests__\/|^test\/)/i, content: null },
    guidance: testsGuidance,
  },
  {
    name: 'operability',
    tier: 'triggered',
    summary: 'Can the change be seen, controlled and undone in production?',
    maxRisk: 'medium',
    trigger: {
      path: /(?:logger|metrics|alert|monitor|feature-flag|runbook)/i,
      content: /\b(?:logger\.|Counter\(|Histogram\(|Gauge\(|tracer\.)\b/,
    },
    guidance: operabilityGuidance,
  },
  {
    name: 'performance',
    tier: 'triggered',
    summary: 'Loops, queries, network calls and hot paths the diff changes.',
    maxRisk: 'high',
    trigger: {
      path: /(?:handler|worker|queue|batch|stream|cache)/i,
      content: /\b(?:Promise\.all\(|SELECT\s+\*|\.map\(\s*async)\b/i,
      pullRequest: /\b(?:faster|optimi[sz]e|latency|throughput|speedup|perf)\b/i,
    },
    guidance: performanceGuidance,
  },
  {
    name: 'docs',
    tier: 'triggered',
    summary: 'Documentation that describes the changed code and no longer matches it.',
    maxRisk: 'medium',
    trigger: { path: /(?:^README\.md$|^docs\/|openapi)/i, content: null },
    guidance: docsGuidance,
  },
];

const BY_NAME = new Map<string, Lens>(LENSES.map((lens) => [lens.name, lens]));

export function lensByName(name: string): Lens | undefined {
  return BY_NAME.get(name);
}

export function isLensName(value: unknown): value is LensName {
  return typeof value === 'string' && BY_NAME.has(value);
}
