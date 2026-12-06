package store

import (
	"context"
	"database/sql"
	"path/filepath"
	"testing"
	"time"
)

func TestBackfillEventsCountsHistoryOnce(t *testing.T) {
	ctx := context.Background()
	s, err := Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	// The rows below point at accounts and profiles this test does not make.
	if _, err := s.db.ExecContext(ctx, `PRAGMA foreign_keys = OFF`); err != nil {
		t.Fatal(err)
	}
	loc, _ := time.LoadLocation("Europe/Amsterdam")
	at := func(d string) int64 {
		v, _ := time.ParseInLocation("2006-01-02 15:04", d+" 10:00", loc)
		return v.Unix()
	}
	hw := func(id string, created, updated int64, done int) {
		_, err := s.db.ExecContext(ctx, `INSERT INTO homework (id, account_id, instance, text, done, lesson_start, lesson_end, created_at, updated_at) VALUES (?, 'a', ?, 'x', ?, 0, 0, ?, ?)`, id, id, done, created, updated)
		if err != nil {
			t.Fatal(err)
		}
	}
	hw("h1", at("2026-11-02"), at("2026-11-02"), 0)
	hw("h2", at("2026-11-02"), at("2026-11-03"), 1)
	hw("h3", at("2026-12-09"), at("2026-12-09"), 0) // after the cut-off: live counters own it
	if _, err := s.db.ExecContext(ctx, `INSERT INTO feedback (id, user_id, kind, created_at, updated_at) VALUES ('f1', 'u', 'bug', ?, ?)`, at("2026-11-04"), at("2026-11-04")); err != nil {
		t.Fatal(err)
	}
	day := func(v int64) string { return time.Unix(v, 0).In(loc).Format(time.DateOnly) }
	n, err := s.BackfillEvents(ctx, at("2026-12-05"), day)
	if err != nil || n != 4 { // 2 added, 1 done, 1 feedback; h3 is after the cut-off
		t.Fatalf("backfilled %d, %v", n, err)
	}
	rows, err := s.EventsSince(ctx, "2026-11-01")
	if err != nil {
		t.Fatal(err)
	}
	got := map[string]int64{}
	for _, r := range rows {
		got[r.Day+" "+r.Name+" "+r.Detail] += r.N
	}
	want := map[string]int64{
		"2026-11-02 homework_added ":   2,
		"2026-11-03 homework_done ":    1,
		"2026-11-04 feedback_sent bug": 1,
	}
	for k, v := range want {
		if got[k] != v {
			t.Errorf("%s = %d, want %d (all: %v)", k, got[k], v, got)
		}
	}
	if again, err := s.BackfillEvents(ctx, at("2026-12-06"), day); err != nil || again != 0 {
		t.Fatalf("a second run counted %d, %v", again, err)
	}
}

func TestEnsureSchoolPlacesOnlyFillsAnEmptyMap(t *testing.T) {
	ctx := context.Background()
	s, err := Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	town := []SchoolPlace{{ID: "wpl-134b7b7d7d6796792b8939608c130b46", Name: "Barneveld", Lat: 52.14, Lon: 5.58}}
	if err := s.EnsureSchoolPlaces(ctx, "demo", town); err != nil {
		t.Fatal(err)
	}
	// Someone removes it: the next start must not put it back while other schools have places.
	if err := s.SetSchoolPlaces(ctx, "jfc", town); err != nil {
		t.Fatal(err)
	}
	if err := s.SetSchoolPlaces(ctx, "demo", nil); err != nil {
		t.Fatal(err)
	}
	if err := s.EnsureSchoolPlaces(ctx, "demo", town); err != nil {
		t.Fatal(err)
	}
	got, err := s.SchoolPlaces(ctx)
	if err != nil || len(got["demo"]) != 0 || len(got["jfc"]) != 1 {
		t.Fatalf("places: %v %v", got, err)
	}
}

// A server that already counted visits before it knew how they were opened
// gets the column, and the old visits stay as "unknown".
func TestVisitsGainTheDisplayColumn(t *testing.T) {
	dir := t.TempDir()
	old, err := sql.Open("sqlite", "file:"+filepath.Join(dir, "melon.db"))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := old.Exec(`CREATE TABLE web_visits (id TEXT PRIMARY KEY, started INTEGER NOT NULL, last INTEGER NOT NULL,
		secs INTEGER NOT NULL DEFAULT 0, pages INTEGER NOT NULL DEFAULT 0, entry TEXT NOT NULL DEFAULT '', referrer TEXT NOT NULL DEFAULT '',
		device TEXT NOT NULL DEFAULT '', browser TEXT NOT NULL DEFAULT '', os TEXT NOT NULL DEFAULT '');
		INSERT INTO web_visits (id, started, last) VALUES ('old-visit-0001', 100, 100)`); err != nil {
		t.Fatal(err)
	}
	old.Close()
	s, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	ctx := context.Background()
	if err := s.StartVisit(ctx, WebVisit{ID: "new-visit-0001", Started: 200, Entry: "schedule", Display: "app"}, 1, 5, 205); err != nil {
		t.Fatal(err)
	}
	got, err := s.VisitsBy(ctx, "display", 0)
	if err != nil {
		t.Fatal(err)
	}
	counts := map[string]int64{}
	for _, c := range got {
		counts[c.Key] = c.N
	}
	if counts["app"] != 1 || counts[""] != 1 {
		t.Fatalf("by display: %v", got)
	}
}
