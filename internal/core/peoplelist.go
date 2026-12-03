package core

import (
	"context"
	"net/http"
	"regexp"
	"strings"

	"github.com/matthiaslubbertsen/melon/internal/store"
)

// maxImport is how many people one pasted list may hold.
const maxImport = 5000

// A mail-style entry: Name <20002@school.nl>. The part before the @ is the code.
var listEntry = regexp.MustCompile(`([^<>,;\n]*)<\s*([^<>@\s]+)(?:@[^<>\s]*)?\s*>`)

// ParsePeopleList reads a pasted list such as
//
//	Anna Jansen <20001@school.nl>, Bram de Boer <20002@school.nl>
//
// (commas, semicolons or lines between entries). The code is what stands
// before the @. It returns the people it understood and how many entries it
// had to skip (no name, or not a code Zermelo could have).
func ParsePeopleList(text string) (people []store.KnownPerson, skipped int) {
	seen := map[string]bool{}
	for _, m := range listEntry.FindAllStringSubmatch(text, -1) {
		name := strings.Join(strings.Fields(strings.Trim(strings.TrimSpace(m[1]), `"'`)), " ")
		code := strings.ToLower(strings.TrimSpace(m[2]))
		if name == "" || len([]rune(name)) > 80 || !validCode(code) {
			skipped++
			continue
		}
		if seen[code] {
			continue
		}
		seen[code] = true
		kind := "employee"
		if strings.Trim(code, "0123456789") == "" {
			kind = "student"
		}
		people = append(people, store.KnownPerson{Code: code, Name: name, Kind: kind})
	}
	return people, skipped
}

// ImportResult says what a pasted list did.
type ImportResult struct {
	Added   int `json:"added"`   // new to the list
	Known   int `json:"known"`   // already there, left as they were
	Skipped int `json:"skipped"` // entries that could not be read
}

// ImportPeopleForSchool adds the people in a pasted list to a school's names.
// Names people gave for their own account win over a list.
func (s *Service) ImportPeopleForSchool(ctx context.Context, school, text string) (ImportResult, error) {
	people, skipped := ParsePeopleList(text)
	if len(people) > maxImport {
		return ImportResult{}, Errf(http.StatusBadRequest, "invalid_request", "A list can hold at most %d people.", maxImport)
	}
	if len(people) == 0 {
		return ImportResult{Skipped: skipped}, Errf(http.StatusBadRequest, "invalid_request", "No people found. Use entries like: Name <12345@school.nl>.")
	}
	added, err := s.Store.ImportPeople(ctx, school, people)
	if err != nil {
		return ImportResult{}, err
	}
	return ImportResult{Added: added, Known: len(people) - added, Skipped: skipped}, nil
}

// ImportPeople lets a staff account add people to its school's names.
func (s *Service) ImportPeople(ctx context.Context, p Principal, accountID, text string) (ImportResult, error) {
	a, _, err := s.account(ctx, p, accountID)
	if err != nil {
		return ImportResult{}, err
	}
	if a.Role != "employee" {
		return ImportResult{}, Errf(http.StatusForbidden, "forbidden", "Only staff accounts can add people.")
	}
	return s.ImportPeopleForSchool(ctx, a.School, text)
}
