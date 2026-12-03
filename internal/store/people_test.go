package store

import (
	"context"
	"testing"
)

// Linking an account adds its name next to its code, but never a child's.
func TestLinkedAccountsFeedTheDirectory(t *testing.T) {
	ctx := context.Background()
	s, err := Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	seal := func(string) []byte { return []byte("x") }
	for _, u := range []string{"usr_a", "usr_b"} {
		if err := s.CreateUser(ctx, u); err != nil {
			t.Fatal(err)
		}
	}
	add := func(a Account) {
		if _, err := s.UpsertAccount(ctx, a, seal); err != nil {
			t.Fatal(err)
		}
	}
	add(Account{ID: "acc_1", UserID: "usr_a", School: "jfc", ZermeloUser: "16528", DisplayName: "Matthias Lubbertsen", Role: "student"})
	add(Account{ID: "acc_2", UserID: "usr_b", School: "jfc", ZermeloUser: "dh", DisplayName: "van Dijk", Role: "employee"})
	add(Account{ID: "acc_3", UserID: "usr_b", School: "jfc", ZermeloUser: "99999", DisplayName: "Kind", Role: "student", OwnerCode: "ouder"})
	add(Account{ID: "acc_4", UserID: "usr_a", School: "other", ZermeloUser: "16528", DisplayName: "Someone Else", Role: "student"})
	// A name that changes in Zermelo follows.
	add(Account{ID: "acc_1", UserID: "usr_a", School: "jfc", ZermeloUser: "16528", DisplayName: "Matthias L.", Role: "student"})

	got, err := s.KnownPeople(ctx, "jfc")
	if err != nil {
		t.Fatal(err)
	}
	names := map[string]string{}
	for _, k := range got {
		names[k.Code] = k.Name
	}
	if len(names) != 2 || names["16528"] != "Matthias L." || names["dh"] != "van Dijk" {
		t.Fatalf("known people at jfc = %v", names)
	}
}
