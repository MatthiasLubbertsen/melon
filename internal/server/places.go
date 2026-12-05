package server

import (
	"net/http"
	"strings"

	"github.com/matthiaslubbertsen/melon/internal/core"
	"github.com/matthiaslubbertsen/melon/internal/places"
	"github.com/matthiaslubbertsen/melon/internal/store"
)

// Where schools are, for the map in the Statistics tab. An admin searches a
// town (PDOK's Locatieserver) and attaches it to a school; the map then
// counts that school's profiles there. Nothing about a visitor is involved.

func (s *Server) handleAdminPlaces(w http.ResponseWriter, r *http.Request, _ core.Principal) {
	found, err := s.Places.Search(r.Context(), r.URL.Query().Get("q"))
	if err != nil {
		writeErr(w, core.Errf(http.StatusBadGateway, "upstream", "The place search (PDOK) did not answer."))
		return
	}
	writeData(w, found)
}

func (s *Server) handleAdminSetSchoolPlaces(w http.ResponseWriter, r *http.Request, p core.Principal) {
	var body struct {
		Places []string `json:"places"`
	}
	if err := readJSON(r, &body); err != nil {
		writeErr(w, err)
		return
	}
	school, ok := s.school(w, r.PathValue("school"))
	if !ok {
		return
	}
	if len(body.Places) > 6 {
		writeErr(w, core.Errf(http.StatusBadRequest, "invalid_request", "A school can be in at most 6 places."))
		return
	}
	// Name and coordinates come from PDOK, not from the browser.
	chosen := []store.SchoolPlace{}
	seen := map[string]bool{}
	names := []string{}
	for _, id := range body.Places {
		if seen[id] {
			continue
		}
		seen[id] = true
		found, ok, err := s.Places.Lookup(r.Context(), id)
		if err != nil {
			writeErr(w, core.Errf(http.StatusBadGateway, "upstream", "The place search (PDOK) did not answer."))
			return
		}
		if !ok || !places.ValidID(id) {
			writeErr(w, core.Errf(http.StatusBadRequest, "invalid_request", "That is not a place PDOK knows."))
			return
		}
		chosen = append(chosen, store.SchoolPlace{ID: found.ID, Name: found.Name, Municipality: found.Municipality, Province: found.Province, Lat: found.Lat, Lon: found.Lon})
		names = append(names, found.Name)
	}
	if err := s.Store.SetSchoolPlaces(r.Context(), school, chosen); err != nil {
		writeErr(w, err)
		return
	}
	s.audit(r.Context(), p, "set_school_places", school, strings.Join(names, ", "))
	writeData(w, chosen)
}
