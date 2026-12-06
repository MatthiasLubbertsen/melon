package store

import (
	"context"
	"fmt"
)

// First-party analytics: what the admin dashboard's Statistics tab shows.
// Nothing here identifies a person. A visit is one tab session, told apart by
// a random id the browser makes up and forgets when the tab closes; it is
// never tied to a profile, and the IP address and user agent are not stored,
// only what was read from them (device, browser).

const analyticsSchema = `
-- Page views per hour and page. Kept for good: a few rows a day.
CREATE TABLE IF NOT EXISTS web_views (
  hour INTEGER NOT NULL, page TEXT NOT NULL, views INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (hour, page)
);
-- Named things people did, per local day. detail splits one event into its
-- choices (theme: dark, light, system). Kept for good.
CREATE TABLE IF NOT EXISTS web_events (
  day TEXT NOT NULL, name TEXT NOT NULL, detail TEXT NOT NULL DEFAULT '', n INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, name, detail)
);
-- One row per visit, removed after VisitRetention.
CREATE TABLE IF NOT EXISTS web_visits (
  id TEXT PRIMARY KEY,
  started INTEGER NOT NULL, last INTEGER NOT NULL,
  secs INTEGER NOT NULL DEFAULT 0, pages INTEGER NOT NULL DEFAULT 0,
  entry TEXT NOT NULL DEFAULT '', referrer TEXT NOT NULL DEFAULT '',
  device TEXT NOT NULL DEFAULT '', browser TEXT NOT NULL DEFAULT '', os TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS web_visits_started ON web_visits (started);
`

// VisitRetention is how long single visits are kept, in seconds. The totals
// in web_views and web_events outlive them.
const VisitRetention = 90 * 86400

// WebVisit is one visit as it begins. Pages, seconds and the time of the last
// sign of life are added to as the visit goes on.
type WebVisit struct {
	ID      string
	Started int64
	Entry   string
	// Referrer is a host name or a label such as "poster"; empty is direct.
	Referrer string
	Device   string
	Browser  string
	OS       string
	// Display is "app" for an installed web app (a PWA) and "browser" for a tab.
	Display string
}

func (s *Store) AddViews(ctx context.Context, hour int64, page string, n int64) error {
	_, err := s.db.ExecContext(ctx, `INSERT INTO web_views (hour, page, views) VALUES (?, ?, ?)
		ON CONFLICT DO UPDATE SET views = views + excluded.views`, hour, page, n)
	return err
}

func (s *Store) AddEvents(ctx context.Context, day, name, detail string, n int64) error {
	_, err := s.db.ExecContext(ctx, `INSERT INTO web_events (day, name, detail, n) VALUES (?, ?, ?, ?)
		ON CONFLICT DO UPDATE SET n = n + excluded.n`, day, name, detail, n)
	return err
}

// StartVisit records a visit, or adds to it when a flush already made it.
func (s *Store) StartVisit(ctx context.Context, v WebVisit, pages, secs int, last int64) error {
	_, err := s.db.ExecContext(ctx, `INSERT INTO web_visits (id, started, last, secs, pages, entry, referrer, device, browser, os, display)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT (id) DO UPDATE SET pages = pages + excluded.pages, secs = MAX(secs, excluded.secs), last = MAX(last, excluded.last)`,
		v.ID, v.Started, last, secs, pages, v.Entry, v.Referrer, v.Device, v.Browser, v.OS, v.Display)
	return err
}

// ContinueVisit adds to a visit that already exists. One that does not (it
// was swept, or the server lost it) is left alone.
func (s *Store) ContinueVisit(ctx context.Context, id string, pages, secs int, last int64) error {
	_, err := s.db.ExecContext(ctx, `UPDATE web_visits SET pages = pages + ?, secs = MAX(secs, ?), last = MAX(last, ?) WHERE id = ?`, pages, secs, last, id)
	return err
}

// SweepVisits forgets visits that started before the given time.
func (s *Store) SweepVisits(ctx context.Context, before int64) error {
	_, err := s.db.ExecContext(ctx, `DELETE FROM web_visits WHERE started < ?`, before)
	return err
}

type ViewRow struct {
	Hour  int64
	Page  string
	Views int64
}

// ViewsSince lists page views per hour from the given time (unix seconds) on.
func (s *Store) ViewsSince(ctx context.Context, since int64) ([]ViewRow, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT hour, page, views FROM web_views WHERE hour >= ? ORDER BY hour`, since)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []ViewRow{}
	for rows.Next() {
		var v ViewRow
		if err := rows.Scan(&v.Hour, &v.Page, &v.Views); err != nil {
			return nil, err
		}
		out = append(out, v)
	}
	return out, rows.Err()
}

// VisitHoursSince counts visits per hour (the hour they started in).
func (s *Store) VisitHoursSince(ctx context.Context, since int64) (map[int64]int64, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT started / 3600 * 3600, COUNT(*) FROM web_visits WHERE started >= ? GROUP BY 1`, since)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[int64]int64{}
	for rows.Next() {
		var h, n int64
		if err := rows.Scan(&h, &n); err != nil {
			return nil, err
		}
		out[h] = n
	}
	return out, rows.Err()
}

// VisitTotals is the number of visits since the given time, the pages they
// looked at and the seconds they were open for.
func (s *Store) VisitTotals(ctx context.Context, since int64) (visits, pages, secs int64, err error) {
	err = s.db.QueryRowContext(ctx, `SELECT COUNT(*), COALESCE(SUM(pages), 0), COALESCE(SUM(secs), 0) FROM web_visits WHERE started >= ?`, since).Scan(&visits, &pages, &secs)
	return
}

type Count struct {
	Key string
	N   int64
}

// VisitsBy counts visits since the given time per value of one of their
// columns, biggest first: referrer, device, browser, os or display.
func (s *Store) VisitsBy(ctx context.Context, column string, since int64) ([]Count, error) {
	switch column {
	case "referrer", "device", "browser", "os", "display", "entry":
	default:
		return nil, fmt.Errorf("cannot group visits by %q", column)
	}
	rows, err := s.db.QueryContext(ctx, `SELECT `+column+`, COUNT(*) FROM web_visits WHERE started >= ? GROUP BY 1 ORDER BY 2 DESC, 1`, since)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Count{}
	for rows.Next() {
		var c Count
		if err := rows.Scan(&c.Key, &c.N); err != nil {
			return nil, err
		}
		out = append(out, c)
	}
	return out, rows.Err()
}

// VisitLengths is how many visits lasted each number of seconds, shortest first.
func (s *Store) VisitLengths(ctx context.Context, since int64) ([]Count, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT secs, COUNT(*) FROM web_visits WHERE started >= ? GROUP BY 1 ORDER BY 1`, since)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Count{}
	for rows.Next() {
		var secs, n int64
		if err := rows.Scan(&secs, &n); err != nil {
			return nil, err
		}
		out = append(out, Count{Key: fmt.Sprint(secs), N: n})
	}
	return out, rows.Err()
}

type EventRow struct {
	Day, Name, Detail string
	N                 int64
}

// EventsSince lists the counted events from the given day (YYYY-MM-DD) on.
func (s *Store) EventsSince(ctx context.Context, since string) ([]EventRow, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT day, name, detail, n FROM web_events WHERE day >= ? ORDER BY day, name, detail`, since)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []EventRow{}
	for rows.Next() {
		var e EventRow
		if err := rows.Scan(&e.Day, &e.Name, &e.Detail, &e.N); err != nil {
			return nil, err
		}
		out = append(out, e)
	}
	return out, rows.Err()
}

// OldestView is the hour of the first page view ever counted, or 0.
func (s *Store) OldestView(ctx context.Context) (int64, error) {
	var h *int64
	err := s.db.QueryRowContext(ctx, `SELECT MIN(hour) FROM web_views`).Scan(&h)
	if h == nil {
		return 0, err
	}
	return *h, err
}

// BackfillEvents counts what happened before Melon started counting: the
// homework and feedback that are still stored, by the day they were made. It
// runs once per database (a marker row remembers when) and only looks at
// things made before that moment, so nothing is counted twice when the live
// counters take over. It is a lower bound: homework that was deleted left no
// trace, and subject renames are not dated. Homework counts as finished on the
// day it was last changed, which is when it was ticked off unless it was
// edited afterwards. day turns a time into a local calendar day.
func (s *Store) BackfillEvents(ctx context.Context, now int64, day func(int64) string) (int, error) {
	if _, err := s.db.ExecContext(ctx, `CREATE TABLE IF NOT EXISTS web_backfill (at INTEGER NOT NULL)`); err != nil {
		return 0, err
	}
	var marked int
	if err := s.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM web_backfill`).Scan(&marked); err != nil || marked > 0 {
		return 0, err
	}
	type key struct{ day, name, detail string }
	counts := map[key]int64{}
	collect := func(query string, name string, detail func(string) string) error {
		rows, err := s.db.QueryContext(ctx, query, now)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var at int64
			var kind string
			if err := rows.Scan(&at, &kind); err != nil {
				return err
			}
			counts[key{day(at), name, detail(kind)}]++
		}
		return rows.Err()
	}
	none := func(string) string { return "" }
	if err := collect(`SELECT created_at, '' FROM homework WHERE created_at < ?`, "homework_added", none); err != nil {
		return 0, err
	}
	if err := collect(`SELECT updated_at, '' FROM homework WHERE done = 1 AND updated_at < ?`, "homework_done", none); err != nil {
		return 0, err
	}
	if err := collect(`SELECT created_at, kind FROM feedback WHERE created_at < ?`, "feedback_sent", func(k string) string { return k }); err != nil {
		return 0, err
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return 0, err
	}
	defer tx.Rollback()
	total := 0
	for k, n := range counts {
		if _, err := tx.ExecContext(ctx, `INSERT INTO web_events (day, name, detail, n) VALUES (?, ?, ?, ?) ON CONFLICT DO UPDATE SET n = n + excluded.n`, k.day, k.name, k.detail, n); err != nil {
			return 0, err
		}
		total += int(n)
	}
	if _, err := tx.ExecContext(ctx, `INSERT INTO web_backfill (at) VALUES (?)`, now); err != nil {
		return 0, err
	}
	return total, tx.Commit()
}
