package server

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/matthiaslubbertsen/melon/internal/zermelo"
)

const (
	barneveld = "wpl-134b7b7d7d6796792b8939608c130b46"
	ermelo    = "wpl-443d34b526315c4946e09b210cf908d4"
)

// pdok answers like PDOK's Locatieserver does, for two towns.
func pdok(t *testing.T) *httptest.Server {
	t.Helper()
	doc := func(id, name, mun, lon, lat string) string {
		return `{"id":"` + id + `","woonplaatsnaam":"` + name + `","gemeentenaam":"` + mun + `","provincienaam":"Gelderland","centroide_ll":"POINT(` + lon + ` ` + lat + `)"}`
	}
	towns := map[string]string{
		barneveld: doc(barneveld, "Barneveld", "Barneveld", "5.5855", "52.1402"),
		ermelo:    doc(ermelo, "Ermelo", "Ermelo", "5.6203", "52.2986"),
	}
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var docs []string
		switch {
		case strings.HasSuffix(r.URL.Path, "/lookup"):
			if d, ok := towns[r.URL.Query().Get("id")]; ok {
				docs = append(docs, d)
			}
		case strings.HasSuffix(r.URL.Path, "/suggest"):
			for _, d := range towns {
				if strings.Contains(strings.ToLower(d), strings.ToLower(r.URL.Query().Get("q"))) {
					docs = append(docs, d)
				}
			}
		}
		w.Write([]byte(`{"response":{"docs":[` + strings.Join(docs, ",") + `]}}`))
	}))
	t.Cleanup(ts.Close)
	return ts
}

func TestSchoolPlacesOnTheMap(t *testing.T) {
	fake := pdok(t)
	admin := setupAdmins(t, zermelo.DemoSchool+":bkn", func(s *Server) { s.Places.Base = fake.URL })
	admin.do("POST", "/api/app/demo", "", map[string]any{})

	_, body := admin.do("GET", "/api/app/admin/places?q=barn", "", nil)
	if found, _ := body["data"].([]any); len(found) != 1 || found[0].(map[string]any)["name"] != "Barneveld" {
		t.Fatalf("search: %v", body)
	}

	// The school is saved with PDOK's name and coordinates; ids PDOK does not know are refused.
	path := "/api/app/admin/schools/" + zermelo.DemoSchool + "/places"
	if code, _ := admin.do("PUT", path, "", map[string]any{"places": []string{"wpl-00000000000000000000000000000000"}}); code != 400 {
		t.Fatalf("an unknown place was accepted: %d", code)
	}
	if code, _ := admin.do("PUT", path, "", map[string]any{"places": []string{barneveld, ermelo, barneveld}}); code != 200 {
		t.Fatalf("set places: %d", code)
	}
	_, body = admin.do("GET", "/api/app/admin/analytics", "", nil)
	schools := list(t, data(t, body), "schools")
	school := find(t, schools, "school", zermelo.DemoSchool)
	ps := school["places"].([]any)
	if len(ps) != 2 || school["profiles"].(float64) < 1 {
		t.Fatalf("school on the map: %v", school)
	}
	if lat := ps[0].(map[string]any)["lat"].(float64); lat < 52 || lat > 52.4 {
		t.Fatalf("coordinates were not taken from PDOK: %v", ps)
	}
	// Removing the places takes the school off the map but leaves it counted.
	admin.do("PUT", path, "", map[string]any{"places": []string{}})
	_, body = admin.do("GET", "/api/app/admin/analytics", "", nil)
	if ps := find(t, list(t, data(t, body), "schools"), "school", zermelo.DemoSchool)["places"].([]any); len(ps) != 0 {
		t.Fatalf("places were not removed: %v", ps)
	}
}
