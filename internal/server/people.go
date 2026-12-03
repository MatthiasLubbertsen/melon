package server

import (
	"net/http"

	"github.com/matthiaslubbertsen/melon/internal/core"
)

type importBody struct {
	School string `json:"school"`
	Text   string `json:"text"`
}

// handleImportPeople lets a staff account add the people in a pasted list to
// its school's names, so it can search them by name.
func (s *Server) handleImportPeople(w http.ResponseWriter, r *http.Request, p core.Principal) {
	var body importBody
	if err := readJSON(r, &body); err != nil {
		writeErr(w, err)
		return
	}
	res, err := s.Core.ImportPeople(r.Context(), p, r.PathValue("account"), body.Text)
	if err != nil {
		writeErr(w, err)
		return
	}
	writeData(w, res)
}

// handleAdminImportPeople does the same for any school, for admins.
func (s *Server) handleAdminImportPeople(w http.ResponseWriter, r *http.Request, p core.Principal) {
	var body importBody
	if err := readJSON(r, &body); err != nil {
		writeErr(w, err)
		return
	}
	school, ok := s.school(w, body.School)
	if !ok {
		return
	}
	res, err := s.Core.ImportPeopleForSchool(r.Context(), school, body.Text)
	if err != nil {
		writeErr(w, err)
		return
	}
	s.audit(r.Context(), p, "import_people", school, "")
	writeData(w, res)
}
