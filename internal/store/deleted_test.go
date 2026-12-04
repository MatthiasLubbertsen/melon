package store

import (
	"context"
	"testing"
)

// A profile that is removed is remembered for the growth graph; one dropped by
// housekeeping is not. Admin deletions from before the table existed are read
// back from the admin log.
func TestRemovedProfilesAreRemembered(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	s, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	for _, u := range []string{"usr_keep", "usr_gone", "usr_empty", "usr_old"} {
		if err := s.CreateUser(ctx, u); err != nil {
			t.Fatal(err)
		}
	}
	if err := s.RemoveUser(ctx, "usr_gone"); err != nil {
		t.Fatal(err)
	}
	if err := s.RemoveUser(ctx, "usr_gone"); err != nil { // already gone: still fine, counted once
		t.Fatal(err)
	}
	if err := s.DeleteUser(ctx, "usr_empty"); err != nil {
		t.Fatal(err)
	}
	// An admin deleted usr_old when this version did not record it yet.
	for _, at := range []int64{1000, 3000} {
		if _, err := s.db.Exec(`INSERT INTO admin_log (at, admin, action, target) VALUES (?, 'adm', ?, 'usr_old')`, at, map[int64]string{1000: "impersonate", 3000: "delete_profile"}[at]); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := s.db.Exec(`DELETE FROM users WHERE id = 'usr_old'`); err != nil {
		t.Fatal(err)
	}
	s.Close()

	s, err = Open(dir) // opening again runs the backfill
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	got, err := s.DeletedProfiles(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 2 {
		t.Fatalf("deleted profiles = %+v, want usr_old (from the log) and usr_gone", got)
	}
	if got[0].Created != 1000 || got[0].Removed != 3000 {
		t.Fatalf("backfilled = %+v, want made 1000 (first time the log saw it), removed 3000", got[0])
	}
	times, _ := s.SignupTimes(ctx)
	if len(times) != 1 {
		t.Fatalf("profiles left = %d, want 1", len(times))
	}
}
