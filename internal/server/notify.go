package server

import (
	"context"
	"net/http"
	"time"

	"github.com/matthiaslubbertsen/melon/internal/core"
)

// Push notifications through ntfy; browser session only, because the topic
// is a secret like the calendar feed's link.

func (s *Server) notifyRoutes(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/app/notifications", s.sessionOnly(s.handleNotifyGet))
	mux.HandleFunc("PUT /api/app/notifications", s.sessionOnly(s.handleNotifySet))
	mux.HandleFunc("POST /api/app/accounts/{account}/notifications", s.sessionOnly(s.handleNotifyOn))
	mux.HandleFunc("DELETE /api/app/accounts/{account}/notifications", s.sessionOnly(s.handleNotifyOff))
	mux.HandleFunc("POST /api/app/notifications/topic", s.sessionOnly(s.handleNotifyTopic))
	mux.HandleFunc("POST /api/app/notifications/test", s.sessionOnly(s.handleNotifyTest))
}

func (s *Server) handleNotifyGet(w http.ResponseWriter, r *http.Request, p core.Principal) {
	v, err := s.Notify.Settings(r.Context(), p.UserID)
	if err != nil {
		writeErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"data": v})
}

func (s *Server) handleNotifySet(w http.ResponseWriter, r *http.Request, p core.Principal) {
	if !s.notWhileViewingAs(w, r) {
		return
	}
	var body struct {
		Kinds []string `json:"kinds"`
		Lang  string   `json:"lang"`
	}
	if err := readJSON(r, &body); err != nil {
		writeErr(w, err)
		return
	}
	v, err := s.Notify.SetKinds(r.Context(), p.UserID, body.Kinds, body.Lang)
	if err != nil {
		writeErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"data": v})
}

func (s *Server) handleNotifyOn(w http.ResponseWriter, r *http.Request, p core.Principal) {
	if !s.notWhileViewingAs(w, r) {
		return
	}
	var body struct {
		Lang string `json:"lang"`
	}
	if err := readJSON(r, &body); err != nil {
		writeErr(w, err)
		return
	}
	v, err := s.Notify.Enable(r.Context(), p.UserID, r.PathValue("account"), body.Lang)
	if err != nil {
		writeErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"data": v})
}

func (s *Server) handleNotifyOff(w http.ResponseWriter, r *http.Request, p core.Principal) {
	if !s.notWhileViewingAs(w, r) {
		return
	}
	v, err := s.Notify.Disable(r.Context(), p.UserID, r.PathValue("account"))
	if err != nil {
		writeErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"data": v})
}

func (s *Server) handleNotifyTopic(w http.ResponseWriter, r *http.Request, p core.Principal) {
	if !s.notWhileViewingAs(w, r) {
		return
	}
	v, err := s.Notify.NewTopic(r.Context(), p.UserID)
	if err != nil {
		writeErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"data": v})
}

func (s *Server) handleNotifyTest(w http.ResponseWriter, r *http.Request, p core.Principal) {
	if !s.notWhileViewingAs(w, r) {
		return
	}
	if err := s.Notify.Test(r.Context(), p.UserID); err != nil {
		writeErr(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// notifyFeedbackReply tells the thread's author an admin answered, without
// keeping the admin waiting for the notification server.
func (s *Server) notifyFeedbackReply(threadID, text string) {
	if s.Notify == nil {
		return
	}
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer cancel()
		owner, _, err := s.Store.FeedbackOwner(ctx, threadID)
		if err != nil {
			return
		}
		s.Notify.FeedbackReply(ctx, owner, text)
	}()
}
