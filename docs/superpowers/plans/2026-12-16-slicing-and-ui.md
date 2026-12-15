# Slicing from the UI and a shared look: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:subagent-driven-development or superpowers:executing-plans. Steps use checkbox syntax.

**Goal:** Author features and slices as Jira issues from the UI, and give the web app one consistent look.
**Architecture:** A new `TrackerAuthoring` port (ports), a Jira implementation (adapter-jira) behind `tracker.authoring.enabled`, server routes, then web screens built on shared pieces in `packages/web/src/ui/`.
**Tech Stack:** pnpm monorepo, strict TypeScript, Node, vitest, zod 4, Biome, Hono, React 19, Vite.
**Spec:** docs/superpowers/specs/2026-12-16-slicing-and-ui-design.md

## Global Constraints

- Writes only as the signed-in person, their own credential, on their explicit act; never from an agent; never moves or approves by itself.
- No client values (hosts, project keys, repo names) in the repo; secrets by env var name only.
- New CSS uses tokens only; new spacing scale 4/8/12/16/24/32.
- Gates comment only. Work state lives in Jira, not the tool.
- CI must be green: `npx tsc -b`, `npx tsc --noEmit -p packages/web`, biome, vitest.

## Review Focus

- Create with a title that is empty, whitespace, or very long: refused before any request, with words.
- Jira refuses (permission, missing field): nothing is half-made, the person is told why.
- Double click on Create: one issue, not two.
- Delete with a wrong typed key: nothing deleted.
- A slice created for a feature with no Owning team: it is still shown and flagged.

### Task 1: Shared look (PR 1)

**Files:** Create `packages/web/src/ui/{PageHeader,Panel,Board,BoardColumn,DataTable,FormField,ConfirmByTyping}.tsx`, `packages/web/src/ui/ui.css`, tests beside each. Modify `styles.css` (token scale), `upstream.css`, `boards.css`, `release-board.css`, `UpstreamPage`, `ColumnBoardPage`, `DeploymentBoardPage` to use `Board`.
**Interfaces:** Produces `Board({ children })`, `BoardColumn({ title, count?, children })`, `ConfirmByTyping({ expected: string, action: string, onConfirm(): void, disabled?: boolean })` (enabled only when the typed text equals `expected`), `FormField({ label, error?, children })`, `PageHeader({ title, actions? })`, `Panel`, `DataTable`.

- [ ] Failing tests: BoardColumn renders a visible divider (class `board-column` with border-inline-start on all but first) and wraps long text without overflow (min-width 0); ConfirmByTyping button disabled until exact match.
- [ ] Implement pieces; define spacing tokens `--space-1..6` = 4/8/12/16/24/32 in `styles.css`.
- [ ] Move the three boards onto `Board`; delete CSS they no longer use.
- [ ] Test: a vitest that fails if any file in `src/ui` uses a raw px spacing value.
- [ ] Full checks green; commit.

### Task 2: Jira authoring adapter (PR 2)

**Files:** Create `packages/ports/src/tracker-authoring.ts` (+ export), `packages/adapter-jira/src/jira-authoring.ts` + test, fake in `packages/adapter-memory`. Modify config schema for `tracker.authoring.enabled` (default false) and docs/jira.md.
**Interfaces:** Produces

```ts
interface TrackerAuthoring {
  createFeature(i: { actor: Actor; title: string }): Promise<{ key: string }>;
  createSlice(i: {
    actor: Actor;
    featureKey: string;
    title: string;
    outcome: string;
  }): Promise<{ key: string }>;
  updateSlice(i: { actor: Actor; key: string; title?: string; outcome?: string }): Promise<void>;
  deleteSlice(i: { actor: Actor; key: string; confirmKey: string }): Promise<void>;
}
```
`Actor` is the type `tracker-writer.ts` already uses. createSlice sets the feature's Owning team (field from `owningTeamField`). deleteSlice refuses unless `confirmKey === key`, and refuses to delete anything that is not a slice-type issue.

- [ ] Failing tests against the stand-in Jira: title trimmed, empty/whitespace and over 255 chars refused with no request; createSlice sends parent, issue type from config, owning team copied from the feature; Jira 403 gives a typed refusal and no partial state; wrong `confirmKey` makes no request; disabled flag means the methods are absent.
- [ ] Implement; credential per person as moves do (reuse its authorisation seam).
- [ ] Full checks green; commit.

### Task 3: Server routes and RAN-8 to RAN-10 (PR 3)

`POST /api/features`, `POST /api/features/:key/slices`, list on the feature page. Idempotency: the button disables while the request is pending and the server rejects a repeat with the same client token within a minute. Web: create-feature form, add-slice form, slice list on FeaturePage, all on Task 1 pieces. Tests: route refuses when authoring disabled or the person is not signed in; list shows slices with no owning team.

### Task 4: RAN-11, RAN-12 (PR 4)

`PATCH /api/slices/:key`, `DELETE /api/slices/:key` (body `confirmKey`), rank move up/down using the existing rank support in `jira-moves.ts`, limited to one feature. Web: edit inline, `ConfirmByTyping` for delete, move up/move down buttons (drag optional).

### Task 5: RAN-16 (PR 5)

Show unowned slices in a marked group on the feature page and board, saying to set Owning team in Jira. Fix `placeFeatureCards` so a feature with only unowned slices still gets a card.

### Task 6: RAN-13 to RAN-15 (PR 6)

Ask for suggestions (existing specify agent), show beside slices, copy into add-slice form pre-filled, dismiss recorded as a structured note on the feature.

### Task 7+: Move remaining pages onto the shared pieces, one PR per group (slices/team board, release, reporting/roadmap, settings and the rest).

## Self-review

Spec coverage: RAN-8..16 map to Tasks 3-6; revamp to Tasks 1 and 7; switch and owning-team calls to Task 2. Types consistent (`Actor`, `TrackerAuthoring`). Tasks 3+ are outlined and get detailed briefs when reached.
