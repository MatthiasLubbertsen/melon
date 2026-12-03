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
	add(Account{ID: "acc_1", UserID: "usr_a", School: "jfc", ZermeloUser: "20002", DisplayName: "Bram de Boer", Role: "student"})
	add(Account{ID: "acc_2", UserID: "usr_b", School: "jfc", ZermeloUser: "dh", DisplayName: "van Dijk", Role: "employee"})
	add(Account{ID: "acc_3", UserID: "usr_b", School: "jfc", ZermeloUser: "99999", DisplayName: "Kind", Role: "student", OwnerCode: "ouder"})
	add(Account{ID: "acc_4", UserID: "usr_a", School: "other", ZermeloUser: "20002", DisplayName: "Someone Else", Role: "student"})
	// A name that changes in Zermelo follows.
	add(Account{ID: "acc_1", UserID: "usr_a", School: "jfc", ZermeloUser: "20002", DisplayName: "Bram de B.", Role: "student"})

	got, err := s.KnownPeople(ctx, "jfc")
	if err != nil {
		t.Fatal(err)
	}
	names := map[string]string{}
	for _, k := range got {
		names[k.Code] = k.Name
	}
	if len(names) != 2 || names["20002"] != "Bram de B." || names["dh"] != "van Dijk" {
		t.Fatalf("known people at jfc = %v", names)
	}
}

// A pasted list adds new people but never changes someone's own name.
func TestImportPeopleKeepsOwnNames(t *testing.T) {
	ctx := context.Background()
	s, err := Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	if err := s.CreateUser(ctx, "usr_a"); err != nil {
		t.Fatal(err)
	}
	if _, err := s.UpsertAccount(ctx, Account{ID: "acc_1", UserID: "usr_a", School: "jfc", ZermeloUser: "20002", DisplayName: "Bram de Boer", Role: "student"}, func(string) []byte { return []byte("x") }); err != nil {
		t.Fatal(err)
	}
	added, err := s.ImportPeople(ctx, "jfc", []KnownPerson{{Code: "20002", Name: "Wrong Name", Kind: "student"}, {Code: "20001", Name: "Anna Jansen", Kind: "student"}})
	if err != nil || added != 1 {
		t.Fatalf("added %d, err %v", added, err)
	}
	got, _ := s.KnownPeople(ctx, "jfc")
	names := map[string]string{}
	for _, k := range got {
		names[k.Code] = k.Name
	}
	if names["20002"] != "Bram de Boer" || names["20001"] != "Anna Jansen" {
		t.Fatalf("names = %v", names)
	}
}
