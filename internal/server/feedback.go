package server

import (
	"context"
	"errors"
	"net/http"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/matthiaslubbertsen/melon/internal/analytics"
	"github.com/matthiaslubbertsen/melon/internal/core"
	"github.com/matthiaslubbertsen/melon/internal/secret"
	"github.com/matthiaslubbertsen/melon/internal/store"
)

// Feedback: suggestions and bug reports from the button in the app. Each one
// is a thread the user and the admins can write back and forth in.

const (
	maxFeedbackText = 4000
	maxOpenFeedback = 10
)

type feedbackView struct {
	ID        string    `json:"id"`
	Kind      string    `json:"kind"`
	Status    string    `json:"status"`
	Page      string    `json:"page"`
	CreatedAt time.Time `json:"createdAt"`
	UpdatedAt time.Time `json:"updatedAt"`
	Preview   string    `json:"preview"`
	Unread    bool      `json:"unread"`
	Messages  int       `json:"messages"`
	// Admin views only: whose it is. AccountName is the linked account that
	// was open when it was sent (a parent's child, say).
	ProfileID   string `json:"profileId,omitempty"`
	ProfileName string `json:"profileName,omitempty"`
	AccountName string `json:"accountName,omitempty"`
}

type feedbackMessageView struct {
	ID        int64      `json:"id"`
	FromAdmin bool       `json:"fromAdmin"`
	Body      string     `json:"body"`
	At        time.Time  `json:"at"`
	EditedAt  *time.Time `json:"editedAt,omitempty"`
	// Mine is set on messages the one asking wrote, which they may edit.
	Mine bool `json:"mine"`
}

func toFeedbackView(f store.Feedback) feedbackView {
	preview := f.Preview
	if utf8.RuneCountInString(preview) > 140 {
		preview = string([]rune(preview)[:140]) + "…"
	}
	return feedbackView{
		ID: f.ID, Kind: f.Kind, Status: f.Status, Page: f.Page, Preview: preview, Unread: f.Unread, Messages: f.Messages,
		CreatedAt: time.Unix(f.CreatedAt, 0).UTC(), UpdatedAt: time.Unix(f.UpdatedAt, 0).UTC(),
	}
}

// toMessageViews shows messages to viewer: the profile asking, an admin
// when asAdmin.
func toMessageViews(msgs []store.FeedbackMessage, viewer string, asAdmin bool) []feedbackMessageView {
	out := []feedbackMessageView{}
	for _, m := range msgs {
		// Which admin answered stays private; the user hears from "Melon".
		v := feedbackMessageView{ID: m.ID, FromAdmin: m.FromAdmin, Body: m.Body, At: time.Unix(m.At, 0).UTC()}
		if m.EditedAt != 0 {
			e := time.Unix(m.EditedAt, 0).UTC()
			v.EditedAt = &e
		}
		v.Mine = m.FromAdmin == asAdmin && (!asAdmin || m.Author == viewer)
		out = append(out, v)
	}
	return out
}

// feedbackText reads and checks the text of a new message.
func feedbackText(text string) (string, error) {
	text = strings.TrimSpace(text)
	if text == "" || utf8.RuneCountInString(text) > maxFeedbackText {
		return "", core.Errf(http.StatusBadRequest, "invalid_request", "A message needs some text, at most %d characters.", maxFeedbackText)
	}
	return text, nil
}

// notWhileViewingAs keeps an admin who is looking at Melon as someone else
// from writing feedback in that person's name.
func (s *Server) notWhileViewingAs(w http.ResponseWriter, r *http.Request) bool {
	if _, by := s.sessionInfo(r); by != "" {
		writeErr(w, core.Errf(http.StatusForbidden, "impersonating", "Stop viewing as someone else first."))
		return false
	}
	return true
}

func (s *Server) feedbackRoutes(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/app/feedback", s.sessionOnly(s.handleMyFeedback))
	mux.HandleFunc("POST /api/app/feedback", s.sessionOnly(s.handleCreateFeedback))
	mux.HandleFunc("GET /api/app/feedback/{id}", s.sessionOnly(s.handleMyFeedbackThread))
	mux.HandleFunc("POST /api/app/feedback/{id}/messages", s.sessionOnly(s.handleMyFeedbackReply))
	mux.HandleFunc("GET /api/app/admin/feedback", s.adminOnly(s.handleAdminFeedback))
	mux.HandleFunc("GET /api/app/admin/feedback/{id}", s.adminOnly(s.handleAdminFeedbackThread))
	mux.HandleFunc("POST /api/app/admin/feedback/{id}/messages", s.adminOnly(s.handleAdminFeedbackReply))
	mux.HandleFunc("PUT /api/app/admin/feedback/{id}", s.adminOnly(s.handleAdminFeedbackStatus))
	// Editing and deleting messages: users their own, admins their own
	// answers, and admins may delete any message.
	mux.HandleFunc("PATCH /api/app/feedback/{id}/messages/{msg}", s.sessionOnly(s.handleMyFeedbackEdit))
	mux.HandleFunc("DELETE /api/app/feedback/{id}/messages/{msg}", s.sessionOnly(s.handleMyFeedbackDelete))
	mux.HandleFunc("PATCH /api/app/admin/feedback/{id}/messages/{msg}", s.adminOnly(s.handleAdminFeedbackEdit))
	mux.HandleFunc("DELETE /api/app/admin/feedback/{id}/messages/{msg}", s.adminOnly(s.handleAdminFeedbackDelete))
}

// ---- the user's side ----

func (s *Server) handleMyFeedback(w http.ResponseWriter, r *http.Request, p core.Principal) {
	list, err := s.Store.UserFeedback(r.Context(), p.UserID)
	if err != nil {
		writeErr(w, err)
		return
	}
	out := []feedbackView{}
	for _, f := range list {
		out = append(out, toFeedbackView(f))
	}
	writeData(w, out)
}

func (s *Server) handleCreateFeedback(w http.ResponseWriter, r *http.Request, p core.Principal) {
	if !s.notWhileViewingAs(w, r) {
		return
	}
	var body struct {
		Kind    string `json:"kind"`
		Text    string `json:"text"`
		Page    string `json:"page"`
		Account string `json:"account"`
	}
	if err := readJSON(r, &body); err != nil {
		writeErr(w, err)
		return
	}
	if body.Kind != "idea" && body.Kind != "bug" {
		writeErr(w, core.Errf(http.StatusBadRequest, "invalid_request", "kind is idea or bug."))
		return
	}
	text, err := feedbackText(body.Text)
	if err != nil {
		writeErr(w, err)
		return
	}
	id, err := s.createFeedback(r.Context(), p, body.Kind, text, body.Page, body.Account)
	if err != nil {
		writeErr(w, err)
		return
	}
	s.writeThread(w, r, id, p.UserID, false, http.StatusCreated)
}

// createFeedback opens a thread from a profile and returns its id. Admins
// have no limit on open threads: they file things for themselves too.
func (s *Server) createFeedback(ctx context.Context, p core.Principal, kind, text, page, accountID string) (string, error) {
	page = strings.TrimSpace(page)
	if len(page) > 200 {
		page = page[:200]
	}
	admin, err := s.isAdmin(ctx, p.UserID)
	if err != nil {
		return "", err
	}
	if !admin {
		if n, err := s.Store.OpenFeedbackCount(ctx, p.UserID); err != nil {
			return "", err
		} else if n >= maxOpenFeedback {
			return "", core.Errf(http.StatusTooManyRequests, "too_much_feedback", "You have %d open messages already. Add to one of those instead.", n)
		}
	}
	// Only a name from the profile's own accounts, never whatever was sent.
	accountName := ""
	if accountID != "" {
		if accounts, err := s.Store.Accounts(ctx, p.UserID); err == nil {
			for _, a := range accounts {
				if a.ID == accountID {
					accountName = a.DisplayName
				}
			}
		}
	}
	id := secret.ID("fb")
	if err := s.Store.CreateFeedback(ctx, id, p.UserID, kind, page, accountName, text); err != nil {
		return "", err
	}
	s.Core.Count(analytics.FeedbackSent, kind)
	return id, nil
}

func (s *Server) handleMyFeedbackThread(w http.ResponseWriter, r *http.Request, p core.Principal) {
	s.writeThread(w, r, r.PathValue("id"), p.UserID, false, http.StatusOK)
}

func (s *Server) handleMyFeedbackReply(w http.ResponseWriter, r *http.Request, p core.Principal) {
	if !s.notWhileViewingAs(w, r) {
		return
	}
	id := r.PathValue("id")
	if _, _, err := s.Store.FeedbackThread(r.Context(), id, p.UserID, false); err != nil {
		writeErr(w, notFound(err))
		return
	}
	if !s.reply(w, r, id, p.UserID, false) {
		return
	}
	s.writeThread(w, r, id, p.UserID, false, http.StatusOK)
}

// ---- the admins' side ----

func (s *Server) handleAdminFeedback(w http.ResponseWriter, r *http.Request, _ core.Principal) {
	status := r.URL.Query().Get("status")
	if status != "open" && status != "closed" {
		status = ""
	}
	out, err := s.adminFeedbackList(r.Context(), status, 200)
	if err != nil {
		writeErr(w, err)
		return
	}
	writeData(w, out)
}

// adminFeedbackList is every thread with whose it is, filtered on status
// (open or closed) unless that is empty.
func (s *Server) adminFeedbackList(ctx context.Context, status string, limit int) ([]feedbackView, error) {
	list, err := s.Store.AllFeedback(ctx, status, limit)
	if err != nil {
		return nil, err
	}
	names := map[string]string{}
	out := []feedbackView{}
	for _, f := range list {
		v := toFeedbackView(f)
		v.ProfileID = f.UserID
		if _, ok := names[f.UserID]; !ok {
			names[f.UserID] = s.profileName(ctx, f.UserID)
		}
		v.ProfileName = names[f.UserID]
		v.AccountName = f.AccountName
		out = append(out, v)
	}
	return out, nil
}

func (s *Server) handleAdminFeedbackThread(w http.ResponseWriter, r *http.Request, _ core.Principal) {
	s.writeThread(w, r, r.PathValue("id"), "", true, http.StatusOK)
}

func (s *Server) handleAdminFeedbackReply(w http.ResponseWriter, r *http.Request, p core.Principal) {
	id := r.PathValue("id")
	if !s.reply(w, r, id, p.UserID, true) {
		return
	}
	s.audit(r.Context(), p, "feedback_reply", id, "")
	s.writeThread(w, r, id, "", true, http.StatusOK)
}

func (s *Server) handleAdminFeedbackStatus(w http.ResponseWriter, r *http.Request, p core.Principal) {
	var body struct {
		Status string `json:"status"`
	}
	if err := readJSON(r, &body); err != nil {
		writeErr(w, err)
		return
	}
	if body.Status != "open" && body.Status != "closed" {
		writeErr(w, core.Errf(http.StatusBadRequest, "invalid_request", "status is open or closed."))
		return
	}
	id := r.PathValue("id")
	if err := s.Store.SetFeedbackStatus(r.Context(), id, body.Status); err != nil {
		writeErr(w, notFound(err))
		return
	}
	s.audit(r.Context(), p, "feedback_"+body.Status, id, "")
	s.writeThread(w, r, id, "", true, http.StatusOK)
}

// ---- editing and deleting messages ----

// feedbackMessage finds the message in the path. mayChange says whether the
// one asking may change it; when not, the message does not exist for them,
// like someone else's thread.
func (s *Server) feedbackMessage(w http.ResponseWriter, r *http.Request, mayChange func(m store.FeedbackMessage, threadUser string) bool) (id string, msg int64, first, ok bool) {
	id = r.PathValue("id")
	msg, err := strconv.ParseInt(r.PathValue("msg"), 10, 64)
	if err != nil {
		writeErr(w, core.ErrNotFound)
		return id, 0, false, false
	}
	m, threadUser, first, err := s.Store.FeedbackMessageInfo(r.Context(), id, msg)
	if err == nil && !mayChange(m, threadUser) {
		err = store.ErrNotFound
	}
	if err != nil {
		writeErr(w, notFound(err))
		return id, msg, false, false
	}
	return id, msg, first, true
}

func (s *Server) editFeedbackMessage(w http.ResponseWriter, r *http.Request, id string, msg int64) bool {
	var body struct {
		Text string `json:"text"`
	}
	if err := readJSON(r, &body); err != nil {
		writeErr(w, err)
		return false
	}
	text, err := feedbackText(body.Text)
	if err != nil {
		writeErr(w, err)
		return false
	}
	if err := s.Store.EditFeedbackMessage(r.Context(), id, msg, text); err != nil {
		writeErr(w, notFound(err))
		return false
	}
	return true
}

// deleteFeedbackMessage deletes the message, and answers with what is left
// of the thread, or with deleted: true when it was the first message and the
// thread went with it.
func (s *Server) deleteFeedbackMessage(w http.ResponseWriter, r *http.Request, id string, msg int64, userID string, asAdmin bool) (threadDeleted, ok bool) {
	threadDeleted, err := s.Store.DeleteFeedbackMessage(r.Context(), id, msg)
	if err != nil {
		writeErr(w, notFound(err))
		return false, false
	}
	if threadDeleted {
		writeData(w, map[string]any{"deleted": true})
	} else {
		s.writeThread(w, r, id, userID, asAdmin, http.StatusOK)
	}
	return threadDeleted, true
}

func (s *Server) handleMyFeedbackEdit(w http.ResponseWriter, r *http.Request, p core.Principal) {
	if !s.notWhileViewingAs(w, r) {
		return
	}
	id, msg, _, ok := s.feedbackMessage(w, r, func(m store.FeedbackMessage, threadUser string) bool { return threadUser == p.UserID && !m.FromAdmin })
	if ok && s.editFeedbackMessage(w, r, id, msg) {
		s.writeThread(w, r, id, p.UserID, false, http.StatusOK)
	}
}

func (s *Server) handleMyFeedbackDelete(w http.ResponseWriter, r *http.Request, p core.Principal) {
	if !s.notWhileViewingAs(w, r) {
		return
	}
	id, msg, _, ok := s.feedbackMessage(w, r, func(m store.FeedbackMessage, threadUser string) bool { return threadUser == p.UserID && !m.FromAdmin })
	if ok {
		s.deleteFeedbackMessage(w, r, id, msg, p.UserID, false)
	}
}

func (s *Server) handleAdminFeedbackEdit(w http.ResponseWriter, r *http.Request, p core.Principal) {
	id, msg, _, ok := s.feedbackMessage(w, r, func(m store.FeedbackMessage, _ string) bool { return m.FromAdmin && m.Author == p.UserID })
	if ok && s.editFeedbackMessage(w, r, id, msg) {
		s.writeThread(w, r, id, "", true, http.StatusOK)
	}
}

func (s *Server) handleAdminFeedbackDelete(w http.ResponseWriter, r *http.Request, p core.Principal) {
	id, msg, _, ok := s.feedbackMessage(w, r, func(store.FeedbackMessage, string) bool { return true })
	if !ok {
		return
	}
	if threadDeleted, ok := s.deleteFeedbackMessage(w, r, id, msg, "", true); ok {
		action := "feedback_delete_message"
		if threadDeleted {
			action = "feedback_delete"
		}
		s.audit(r.Context(), p, action, id, "")
	}
}

// ---- shared ----

func (s *Server) reply(w http.ResponseWriter, r *http.Request, id, author string, fromAdmin bool) bool {
	var body struct {
		Text string `json:"text"`
	}
	if err := readJSON(r, &body); err != nil {
		writeErr(w, err)
		return false
	}
	text, err := feedbackText(body.Text)
	if err != nil {
		writeErr(w, err)
		return false
	}
	if err := s.Store.AddFeedbackMessage(r.Context(), id, author, fromAdmin, text); err != nil {
		writeErr(w, notFound(err))
		return false
	}
	if fromAdmin {
		s.notifyFeedbackReply(id, text)
	}
	return true
}

// writeThread answers with one thread and its messages, and marks it seen.
// userID limits it to that profile's own threads; admins pass "".
func (s *Server) writeThread(w http.ResponseWriter, r *http.Request, id, userID string, asAdmin bool, status int) {
	f, msgs, err := s.Store.FeedbackThread(r.Context(), id, userID, asAdmin)
	if err != nil {
		writeErr(w, notFound(err))
		return
	}
	viewer := userID
	if asAdmin {
		viewer, _ = s.sessionInfo(r)
	}
	writeJSON(w, status, map[string]any{"data": s.threadData(r.Context(), f, msgs, viewer, asAdmin)})
}

type threadData struct {
	Thread   feedbackView          `json:"thread"`
	Messages []feedbackMessageView `json:"messages"`
	// Read receipts: how far each side has read. A message is read by the
	// other side when its id is at most their lastMessage.
	Read struct {
		User  readReceipt `json:"user"`
		Admin readReceipt `json:"admin"`
	} `json:"read"`
}

type readReceipt struct {
	// LastMessage is the id of the last message this side has seen.
	LastMessage int64 `json:"lastMessage"`
	// At is when this side last opened the thread.
	At *time.Time `json:"at"`
}

func toReceipt(last, at int64) readReceipt {
	r := readReceipt{LastMessage: last}
	if at != 0 {
		t := time.Unix(at, 0).UTC()
		r.At = &t
	}
	return r
}

func (s *Server) threadData(ctx context.Context, f store.Feedback, msgs []store.FeedbackMessage, viewer string, asAdmin bool) threadData {
	v := toFeedbackView(f)
	v.Unread = false // just read
	if asAdmin {
		v.ProfileID = f.UserID
		v.ProfileName = s.profileName(ctx, f.UserID)
		v.AccountName = f.AccountName
	}
	out := threadData{Thread: v, Messages: toMessageViews(msgs, viewer, asAdmin)}
	out.Read.User = toReceipt(f.UserSeen, f.UserReadAt)
	out.Read.Admin = toReceipt(f.AdminSeen, f.AdminReadAt)
	return out
}

// profileName is who is behind a profile: the parent's own name when the
// accounts are a parent's children, not the first child's.
func (s *Server) profileName(ctx context.Context, userID string) string {
	accounts, err := s.Store.Accounts(ctx, userID)
	if err != nil || len(accounts) == 0 {
		return ""
	}
	for _, a := range accounts {
		if a.OwnerCode == "" {
			return a.DisplayName
		}
	}
	if accounts[0].OwnerName != "" {
		return accounts[0].OwnerName
	}
	return accounts[0].DisplayName
}

func notFound(err error) error {
	if errors.Is(err, store.ErrNotFound) {
		return core.ErrNotFound
	}
	return err
}
