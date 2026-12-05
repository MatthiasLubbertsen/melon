package store

import (
	"context"
	"sort"
)

// Where each school is, for the map in the admin statistics. A school can be
// in more than one place (a school with two locations). Name and coordinates
// are copied from PDOK when an admin sets them, so drawing the map never
// needs the network.

const placesSchema = `
CREATE TABLE IF NOT EXISTS school_places (
  school TEXT NOT NULL, place_id TEXT NOT NULL, name TEXT NOT NULL,
  municipality TEXT NOT NULL DEFAULT '', province TEXT NOT NULL DEFAULT '',
  lat REAL NOT NULL, lon REAL NOT NULL,
  PRIMARY KEY (school, place_id)
);
`

type SchoolPlace struct {
	ID           string  `json:"id"`
	Name         string  `json:"name"`
	Municipality string  `json:"municipality"`
	Province     string  `json:"province"`
	Lat          float64 `json:"lat"`
	Lon          float64 `json:"lon"`
}

// SchoolPlaces returns the places of every school that has any.
func (s *Store) SchoolPlaces(ctx context.Context) (map[string][]SchoolPlace, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT school, place_id, name, municipality, province, lat, lon FROM school_places ORDER BY name, place_id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string][]SchoolPlace{}
	for rows.Next() {
		var school string
		var p SchoolPlace
		if err := rows.Scan(&school, &p.ID, &p.Name, &p.Municipality, &p.Province, &p.Lat, &p.Lon); err != nil {
			return nil, err
		}
		out[school] = append(out[school], p)
	}
	return out, rows.Err()
}

// SetSchoolPlaces replaces the places of a school; none removes it from the map.
func (s *Store) SetSchoolPlaces(ctx context.Context, school string, places []SchoolPlace) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if _, err := tx.ExecContext(ctx, `DELETE FROM school_places WHERE school = ?`, school); err != nil {
		return err
	}
	for _, p := range places {
		if _, err := tx.ExecContext(ctx, `INSERT OR REPLACE INTO school_places (school, place_id, name, municipality, province, lat, lon) VALUES (?,?,?,?,?,?,?)`,
			school, p.ID, p.Name, p.Municipality, p.Province, p.Lat, p.Lon); err != nil {
			return err
		}
	}
	return tx.Commit()
}

// SchoolReach is how many profiles a school has and how many of them opened
// Melon since a time. A profile with accounts at two schools counts at both.
type SchoolReach struct {
	School   string `json:"school"`
	Profiles int64  `json:"profiles"`
	Active   int64  `json:"active"`
}

func (s *Store) SchoolReach(ctx context.Context, since int64) ([]SchoolReach, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT a.school, COUNT(DISTINCT a.user_id),
		COUNT(DISTINCT CASE WHEN EXISTS (SELECT 1 FROM activity x WHERE x.user_id = a.user_id AND x.hour >= ?) THEN a.user_id END)
		FROM accounts a GROUP BY a.school`, since)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []SchoolReach{}
	for rows.Next() {
		var r SchoolReach
		if err := rows.Scan(&r.School, &r.Profiles, &r.Active); err != nil {
			return nil, err
		}
		out = append(out, r)
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].Profiles != out[j].Profiles {
			return out[i].Profiles > out[j].Profiles
		}
		return out[i].School < out[j].School
	})
	return out, rows.Err()
}

// EnsureSchoolPlaces gives a school its places when no school has any yet. A
// demo server uses it so its map is not empty on the first start; once anyone
// has set a place, it leaves everything alone.
func (s *Store) EnsureSchoolPlaces(ctx context.Context, school string, places []SchoolPlace) error {
	var n int
	if err := s.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM school_places`).Scan(&n); err != nil || n > 0 {
		return err
	}
	return s.SetSchoolPlaces(ctx, school, places)
}
