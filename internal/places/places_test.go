package places

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestSearchAndLookup(t *testing.T) {
	var asked []string
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		asked = append(asked, r.URL.Path+"?"+r.URL.Query().Get("q")+r.URL.Query().Get("id"))
		w.Write([]byte(`{"response":{"docs":[
			{"id":"wpl-134b7b7d7d6796792b8939608c130b46","woonplaatsnaam":"Barneveld","gemeentenaam":"Barneveld","provincienaam":"Gelderland","centroide_ll":"POINT(5.58285034 52.14116473)"},
			{"id":"not-a-place","woonplaatsnaam":"Vreemd","centroide_ll":"POINT(1 2)"},
			{"id":"wpl-472a231fc9ff00a374a1d590fd54c7c0","woonplaatsnaam":"Achterveld","centroide_ll":"kapot"}]}}`))
	}))
	defer ts.Close()
	c := Client{Base: ts.URL}
	got, err := c.Search(context.Background(), "Barne")
	if err != nil {
		t.Fatal(err)
	}
	// Longitude comes first in PDOK's POINT; entries that are not places or have no usable point are dropped.
	if len(got) != 1 || got[0].Name != "Barneveld" || got[0].Lon != 5.58285034 || got[0].Lat != 52.14116473 {
		t.Fatalf("search: %+v", got)
	}
	if len(asked) != 1 || asked[0] != "/suggest?Barne" {
		t.Fatalf("typeahead must use /suggest, which matches partial words: %v", asked)
	}
	if got, _ := c.Search(context.Background(), "B"); len(got) != 0 || len(asked) != 1 {
		t.Fatalf("one letter must not reach PDOK: %v %v", got, asked)
	}
	if _, ok, _ := c.Lookup(context.Background(), "'; drop table"); ok || len(asked) != 1 {
		t.Fatal("an id that is not a PDOK id must not reach PDOK")
	}
	if p, ok, err := c.Lookup(context.Background(), "wpl-134b7b7d7d6796792b8939608c130b46"); err != nil || !ok || p.Name != "Barneveld" {
		t.Fatalf("lookup: %+v %v %v", p, ok, err)
	}
}
