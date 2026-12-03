package core

import "testing"

func TestRankPeople(t *testing.T) {
	people := []Person{
		{Code: "20002", Name: "Bram de Boer", Type: "student"},
		{Code: "dh", Name: "Dijk, van", Type: "employee"},
		{Code: "20003", Name: "Emma Bramwell", Type: "student"},
	}
	for query, want := range map[string][]string{
		"bram de": {"20002"},
		"bra":          {"20002", "20003"},
		"20002":        {"20002"},
		"dh":           {"dh"},
		"zzz":          {},
	} {
		var got []string
		for _, p := range rankPeople(people, query, 10) {
			got = append(got, p.Code)
		}
		if len(got) != len(want) {
			t.Errorf("%q: got %v, want %v", query, got, want)
			continue
		}
		for i := range want {
			if got[i] != want[i] {
				t.Errorf("%q: got %v, want %v", query, got, want)
			}
		}
	}
}

func TestParsePeopleList(t *testing.T) {
	list := `Anna Jansen <20001@school.nl>, Bram de Boer <20002@school.nl>, Cas van Dam <20004@school.nl>, Dana Smit <20005@school.nl>`
	got, skipped := ParsePeopleList(list)
	if skipped != 0 || len(got) != 4 {
		t.Fatalf("got %v, skipped %d", got, skipped)
	}
	if got[0].Code != "20001" || got[0].Name != "Anna Jansen" || got[0].Kind != "student" || got[3].Code != "20005" || got[2].Name != "Cas van Dam" {
		t.Errorf("parsed %v", got)
	}
	// Lines, semicolons, quotes, repeats, and what cannot be read.
	got, skipped = ParsePeopleList("\"Van Dijk\" <DH@school.nl>;\nEmma <20003>\nEmma again <20003@school.nl>\n<77@school.nl>\nBad <a b@school.nl>")
	if len(got) != 2 || got[0].Code != "dh" || got[0].Kind != "employee" || got[0].Name != "Van Dijk" || got[1].Code != "20003" || skipped != 1 {
		t.Errorf("got %v, skipped %d", got, skipped)
	}
}
