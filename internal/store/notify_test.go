package store

import (
	"context"
	"testing"
)

// A database from before notifications were set per account keeps them on for
// everyone who had them, except for demo accounts next to a real one.
func TestNotifyBackfill(t *testing.T) {
	dir, ctx := t.TempDir(), context.Background()
	s, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	ids := map[string]string{}
	link := func(user, school, code string) {
		id, err := s.UpsertAccount(ctx, Account{ID: user + code, UserID: user, School: school, ZermeloUser: code, Role: "student"}, func(string) []byte { return []byte("x") })
		if err != nil {
			t.Fatal(err)
		}
		ids[id] = user
	}
	for _, u := range []string{"mixed", "demo", "off"} {
		if err := s.CreateUser(ctx, u); err != nil {
			t.Fatal(err)
		}
		if u != "off" {
			if err := s.SetNotifySettings(ctx, u, []byte("t"), []string{"changed"}, "nl"); err != nil {
				t.Fatal(err)
			}
		}
	}
	link("mixed", "jfc", "1")
	link("mixed", "demo", "2")
	link("demo", "demo", "1")
	link("off", "jfc", "1")
	if _, err := s.db.Exec(`ALTER TABLE accounts DROP COLUMN notify`); err != nil {
		t.Fatal(err)
	}
	s.db.Close()

	check := func(want map[string]bool) {
		t.Helper()
		for id, user := range ids {
			a, err := s.Account(ctx, user, id)
			if err != nil || a.Notify != want[id] {
				t.Errorf("%s: %v %v, want %v", id, a.Notify, err, want[id])
			}
		}
	}
	if s, err = Open(dir); err != nil {
		t.Fatal(err)
	}
	check(map[string]bool{"mixed1": true, "demo1": true})

	// It runs once: a switch turned off stays off.
	if err := s.SetAccountNotify(ctx, "mixed", "mixed1", false); err != nil {
		t.Fatal(err)
	}
	s.db.Close()
	if s, err = Open(dir); err != nil {
		t.Fatal(err)
	}
	defer s.db.Close()
	check(map[string]bool{"demo1": true})
}

func TestNotifyUse(t *testing.T) {
	s, err := Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer s.db.Close()
	ctx := context.Background()
	if u, err := s.NotifyUse(ctx, 0); err != nil || u.Profiles != 0 || u.AccountsOn != 0 {
		t.Fatalf("empty: %+v %v", u, err)
	}
	for user, accounts := range map[string][]struct {
		school string
		on     bool
	}{
		"both": {{"jfc", true}, {"abc", false}, {"demo", true}},
		"off":  {{"jfc", false}},
		"demo": {{"demo", true}}, // only looking around: not counted
	} {
		if err := s.CreateUser(ctx, user); err != nil {
			t.Fatal(err)
		}
		for _, a := range accounts {
			id, err := s.UpsertAccount(ctx, Account{ID: user + a.school, UserID: user, School: a.school, ZermeloUser: "1", Role: "student"}, func(string) []byte { return []byte("x") })
			if err != nil {
				t.Fatal(err)
			}
			if err := s.SetAccountNotify(ctx, user, id, a.on); err != nil {
				t.Fatal(err)
			}
		}
		if user != "off" {
			if err := s.SetNotifySettings(ctx, user, []byte("t"), []string{"changed", "next"}, "nl"); err != nil {
				t.Fatal(err)
			}
		}
	}
	if _, err := s.db.Exec(`INSERT INTO sessions (token_hash, user_id, created_at, last_seen, expires_at) VALUES ('a', 'both', 1, 100, 200), ('b', 'both', 1, 100, 200), ('c', 'off', 1, 10, 200)`); err != nil {
		t.Fatal(err)
	}
	u, err := s.NotifyUse(ctx, 50)
	if err != nil || u.Profiles != 2 || u.ProfilesOn != 1 || u.Active != 1 || u.ActiveOn != 1 || u.Accounts != 3 || u.AccountsOn != 1 || u.Kinds["changed"] != 1 || u.Kinds["next"] != 1 || len(u.Kinds) != 2 {
		t.Fatalf("%+v %v", u, err)
	}
}
