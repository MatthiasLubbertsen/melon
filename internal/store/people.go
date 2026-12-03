package store

import "context"

// known_people is crowdsourced: every account someone links adds its own name
// next to its Zermelo code, per school. Staff whose token cannot list people
// can then search by name and still get to the code.
const peopleSchema = `
CREATE TABLE IF NOT EXISTS known_people (
  school TEXT NOT NULL, code TEXT NOT NULL, name TEXT NOT NULL, kind TEXT NOT NULL,
  PRIMARY KEY (school, code)
);
`

// peopleBackfill adds the accounts that were linked before the directory
// existed. It runs after the columns are in place, and does nothing twice.
const peopleBackfill = `
INSERT OR IGNORE INTO known_people (school, code, name, kind)
  SELECT school, zermelo_user, display_name, role FROM accounts
  WHERE owner_code = '' AND display_name != '' AND role IN ('student', 'employee')
`

// KnownPerson is a name someone gave for a Zermelo code.
type KnownPerson struct {
	Code string
	Name string
	Kind string // student | employee
}

// RememberPerson notes that this school's code belongs to this name. Only
// accounts that are the person's own count, never a child's through a parent.
func (s *Store) RememberPerson(ctx context.Context, a Account) error {
	if a.OwnerCode != "" || a.DisplayName == "" || (a.Role != "student" && a.Role != "employee") {
		return nil
	}
	_, err := s.db.ExecContext(ctx, `INSERT INTO known_people (school, code, name, kind) VALUES (?, ?, ?, ?)
		ON CONFLICT DO UPDATE SET name = excluded.name, kind = excluded.kind`, a.School, a.ZermeloUser, a.DisplayName, a.Role)
	return err
}

// KnownPeople lists everyone known at a school.
func (s *Store) KnownPeople(ctx context.Context, school string) ([]KnownPerson, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT code, name, kind FROM known_people WHERE school = ?`, school)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []KnownPerson{}
	for rows.Next() {
		var k KnownPerson
		if err := rows.Scan(&k.Code, &k.Name, &k.Kind); err != nil {
			return nil, err
		}
		out = append(out, k)
	}
	return out, rows.Err()
}

// ImportPeople adds people to a school's names without changing anyone who is
// already there, and says how many were new.
func (s *Store) ImportPeople(ctx context.Context, school string, people []KnownPerson) (int, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return 0, err
	}
	defer tx.Rollback()
	added := 0
	for _, k := range people {
		res, err := tx.ExecContext(ctx, `INSERT OR IGNORE INTO known_people (school, code, name, kind) VALUES (?, ?, ?, ?)`, school, k.Code, k.Name, k.Kind)
		if err != nil {
			return 0, err
		}
		n, _ := res.RowsAffected()
		added += int(n)
	}
	return added, tx.Commit()
}
