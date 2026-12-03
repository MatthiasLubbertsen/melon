package core

import "testing"

func TestRankPeople(t *testing.T) {
	people := []Person{
		{Code: "16528", Name: "Matthias Lubbertsen", Type: "student"},
		{Code: "dh", Name: "Dijk, van", Type: "employee"},
		{Code: "16529", Name: "Emma de Matthijs", Type: "student"},
	}
	for query, want := range map[string][]string{
		"matthias lub": {"16528"},
		"mat":          {"16528", "16529"},
		"16528":        {"16528"},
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
