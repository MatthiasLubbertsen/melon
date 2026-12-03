package store

import (
	"context"
	"testing"
)

// A teacher with two staff accounts is one teacher (profile) and two accounts.
func TestStatsCountTeacherProfiles(t *testing.T) {
	ctx := context.Background()
	s, err := Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	seal := func(string) []byte { return []byte("x") }
	for _, u := range []string{"usr_t", "usr_s", "usr_p"} {
		if err := s.CreateUser(ctx, u); err != nil {
			t.Fatal(err)
		}
	}
	add := func(id, user, school, zermelo, role string) {
		if _, err := s.UpsertAccount(ctx, Account{ID: id, UserID: user, School: school, ZermeloUser: zermelo, Role: role}, seal); err != nil {
			t.Fatal(err)
		}
	}
	add("acc_1", "usr_t", "jfc", "dh", "employee")
	add("acc_2", "usr_t", "other", "dh2", "employee")
	add("acc_3", "usr_s", "jfc", "16528", "student")
	add("acc_4", "usr_p", "jfc", "ouder", "parent")
	st, err := s.Stats(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if st.Staff != 2 || st.StaffProfiles != 1 || st.Students != 1 || st.Parents != 1 || st.ParentProfiles != 1 {
		t.Fatalf("stats = %+v", st)
	}
}
