package server

import (
	"net/http"
	"strings"
	"time"

	"github.com/matthiaslubbertsen/melon/internal/analytics"
	"github.com/matthiaslubbertsen/melon/internal/core"
	"github.com/matthiaslubbertsen/melon/internal/store"
)

// The web app reports what it shows and a few things only it can see, to
// POST /api/app/track. The server keeps counts and, per visit, the device,
// browser and operating system read from the request. It never keeps the IP address,
// the user agent or anything that names a profile: a visit is told apart by
// a random id the browser forgets when the tab closes.
//
// Nothing is counted for crawlers, for browsers that send Do Not Track or
// Global Privacy Control, for an admin looking at Melon as someone else, or
// for the admin dashboard itself.

func (s *Server) handleTrack(w http.ResponseWriter, r *http.Request) {
	if !sameOrigin(r) {
		writeErr(w, core.Errf(http.StatusForbidden, "forbidden", "Cross-site requests are not allowed."))
		return
	}
	var body struct {
		Type   string `json:"type"` // view, ping or event
		Visit  string `json:"visit"`
		Page   string `json:"page"`
		Secs   int    `json:"secs"`
		New    bool   `json:"new"`
		Ref    string `json:"ref"`
		Touch  bool   `json:"touch"`
		App    bool   `json:"app"` // opened as an installed web app
		Event  string `json:"event"`
		Detail string `json:"detail"`
	}
	if err := readJSON(r, &body); err != nil {
		writeErr(w, err)
		return
	}
	// Validate before skipping anyone, so a mistake shows up in tests and
	// development and not only for people who happen to be counted.
	bad := func(msg string) {
		writeErr(w, core.Errf(http.StatusBadRequest, "invalid_request", "%s", msg))
	}
	switch body.Type {
	case "view":
		if !analytics.ValidVisitID(body.Visit) || (body.Page != "admin" && !analytics.ValidPage(body.Page)) {
			bad("A view needs a visit id and a page.")
			return
		}
	case "ping":
		if !analytics.ValidVisitID(body.Visit) {
			bad("A ping needs a visit id.")
			return
		}
	case "event":
		if !analytics.ValidEvent(body.Event, body.Detail) {
			bad("That is not an event Melon counts.")
			return
		}
	default:
		bad("type is view, ping or event.")
		return
	}
	defer w.WriteHeader(http.StatusNoContent)

	ua := r.UserAgent()
	if analytics.IsBot(ua) || r.Header.Get("DNT") == "1" || r.Header.Get("Sec-GPC") == "1" || body.Page == "admin" {
		return
	}
	if _, by := s.sessionInfo(r); by != "" {
		return
	}
	now := time.Now()
	switch body.Type {
	case "view":
		var start *store.WebVisit
		if body.New {
			a := analytics.ParseAgent(ua, body.Touch)
			display := "browser"
			if body.App {
				display = "app"
			}
			start = &store.WebVisit{
				ID: body.Visit, Started: now.Unix(), Entry: body.Page,
				Referrer: analytics.Referrer(body.Ref, r.Host),
				Device:   a.Device, Browser: a.Browser, OS: a.OS, Display: display,
			}
		}
		s.Core.Analytics.View(now, body.Visit, body.Page, body.Secs, start)
	case "ping":
		s.Core.Analytics.Ping(now, body.Visit, body.Secs)
	case "event":
		s.Core.Count(body.Event, strings.TrimSpace(body.Detail))
	}
}
