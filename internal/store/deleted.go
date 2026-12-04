package store

import "context"

// deletedSchema remembers every profile that was removed, so the admin
// growth graph can show people leaving and not only arriving. No names or
// accounts are kept, only when the profile was made and when it went.
const deletedSchema = `
CREATE TABLE IF NOT EXISTS deleted_profiles (
  user_id TEXT PRIMARY KEY, created_at INTEGER NOT NULL, deleted_at INTEGER NOT NULL
);
`

// deletedBackfill fills the table from the admin log for deletions made before
// it existed. The log has no sign-up date, so the first time the log mentions
// the profile stands in for it: it was there at least since then.
const deletedBackfill = `
INSERT OR IGNORE INTO deleted_profiles (user_id, created_at, deleted_at)
SELECT l.target, (SELECT MIN(m.at) FROM admin_log m WHERE m.target = l.target), l.at
FROM admin_log l
WHERE l.action = 'delete_profile' AND l.target NOT IN (SELECT id FROM users)
`

// RemoveUser deletes a profile for good, as a person or an admin asked, and
// notes it for the growth graph. DeleteUser is for housekeeping that must not
// count as someone leaving, such as dropping an empty profile after a sign-in.
func (s *Store) RemoveUser(ctx context.Context, id string) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if _, err := tx.ExecContext(ctx, `INSERT OR IGNORE INTO deleted_profiles (user_id, created_at, deleted_at) SELECT id, created_at, ? FROM users WHERE id = ?`, now(), id); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM users WHERE id = ?`, id); err != nil {
		return err
	}
	return tx.Commit()
}

// Deleted is when a removed profile was made and when it was removed (unix seconds).
type Deleted struct{ Created, Removed int64 }

// DeletedProfiles lists the removed profiles, oldest removal first.
func (s *Store) DeletedProfiles(ctx context.Context) ([]Deleted, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT created_at, deleted_at FROM deleted_profiles ORDER BY deleted_at`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Deleted{}
	for rows.Next() {
		var d Deleted
		if err := rows.Scan(&d.Created, &d.Removed); err != nil {
			return nil, err
		}
		out = append(out, d)
	}
	return out, rows.Err()
}
