import type { JiraNames } from './names.js';

/*
 * What a Jira board's column settings say about work-in-progress, for a suggestion. The shapes
 * are written from memory of Jira Software's agile API (GET /rest/agile/1.0/board/{id}/configuration)
 * and have NOT been checked against a real Jira site.
 */

export interface BoardColumn {
  name: string;
  /** The column's maximum, or null where it has none. */
  max: number | null;
  /** The names of the statuses the column holds. */
  statuses: string[];
  /** The one stage all of its mapped statuses are, or null where none are, or they are of several. */
  stage: string | null;
}

export interface BoardColumns {
  columns: BoardColumn[];
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** The columns of a board's configuration reply, with each one's status names and, where they agree, its stage. */
export function readBoardColumns(
  body: unknown,
  names: JiraNames,
  statusMap: Readonly<Record<string, string>>,
): BoardColumns {
  const columns = isRecord(body) && isRecord(body.columnConfig) ? body.columnConfig.columns : null;
  if (!Array.isArray(columns)) return { columns: [] };
  const stageOf = new Map(Object.entries(statusMap).map(([status, stage]) => [status.toLowerCase(), stage]));
  const read: BoardColumn[] = [];
  for (const column of columns.slice(0, 30)) {
    if (!isRecord(column) || typeof column.name !== 'string' || column.name === '') continue;
    const max =
      typeof column.max === 'number' && Number.isInteger(column.max) && column.max >= 1 ? column.max : null;
    const statuses = (Array.isArray(column.statuses) ? column.statuses.slice(0, 50) : []).flatMap((one) => {
      const name = isRecord(one) && typeof one.id === 'string' ? names.statuses.get(one.id) : undefined;
      return name === undefined ? [] : [name];
    });
    const stages = new Set(
      statuses.flatMap((name) => {
        const stage = stageOf.get(name.toLowerCase());
        return stage === undefined ? [] : [stage];
      }),
    );
    const [only] = [...stages];
    read.push({
      name: column.name.slice(0, 100),
      max,
      statuses,
      stage: stages.size === 1 && only ? only : null,
    });
  }
  return { columns: read };
}
