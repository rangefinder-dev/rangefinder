/**
 * What a store looked like before version 8 gave the audit log its columns, for a test that makes
 * an old store: the columns, the bookkeeping table and the index go, and the delete rule goes back
 * to the count one that version 2 made (version 8 replaces it again when the store is opened).
 */
export const UNDO_AUDIT_LOG_SQL = `
  DROP TRIGGER audit_no_delete;
  DROP INDEX audit_at;
  DROP TABLE audit_meta;
  ALTER TABLE audit DROP COLUMN event;
  ALTER TABLE audit DROP COLUMN detail;
  ALTER TABLE audit DROP COLUMN prev_hash;
  ALTER TABLE audit DROP COLUMN hash;
  CREATE TRIGGER audit_no_delete BEFORE DELETE ON audit
    WHEN OLD.id > (SELECT MAX(id) FROM audit) - 5000
    BEGIN SELECT RAISE(ABORT, 'the history is append-only'); END;
`;
