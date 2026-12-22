package server

import (
	"context"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/matthiaslubbertsen/melon/internal/core"
)

// Admin tools for agents that debug Melon. They only exist for a credential
// an admin opted in (and only while that profile is still an admin). They
// mostly read; the one thing they write is feedback (answering, resolving
// and filing it), which is logged. Showing Zermelo tokens, PINs, viewing as
// a user and deleting stay in the browser, behind the admin's own session.

var (
	adminReadOnly  = map[string]any{"readOnlyHint": true, "openWorldHint": false}
	adminWrites    = map[string]any{"readOnlyHint": false, "destructiveHint": false, "openWorldHint": false}
	feedbackIDProp = str("Feedback thread id (fb_...) from admin_list_feedback.")
)

var adminTools = []mcpTool{
	{
		Name: "admin_overview", Title: "Admin: overview",
		Description: "Melon-wide numbers: profiles, active users (1/7/30 days), accounts per role, PINs (and locked ones), API keys, MCP apps, calendar feeds, lessons served in total and per day and channel for the last 30 days (channels: session = web app, api_key, oauth = MCP apps, calendar, admin), accounts, homework and detentions per school, and `planner`: homework (done, overdue, checklists, gone from Zermelo) and detention totals (upcoming, minutes, per weekday Monday first), the subjects with the most homework and detentions, and how many of each were added per day for the last 30 days.",
		InputSchema: schema(nil, map[string]any{}), Annotations: adminReadOnly,
		run: func(ctx context.Context, s *Server, _ core.Principal, _ mcpArgs) (any, error) {
			return s.overview(ctx, "nl")
		},
	},
	{
		Name: "admin_find_profiles", Title: "Admin: find profiles",
		Description: "Find Melon profiles by account name, Zermelo user code (student number or teacher code), school, sign-in number or profile id (usr_...). Empty query lists the most recently active. A profile holds one or more linked Zermelo accounts; `pin` says whether it has a PIN sign-in.",
		InputSchema: schema(nil, map[string]any{
			"query": str("Part of a name, a user code, a school portal name or a profile id."),
			"limit": map[string]any{"type": "integer", "minimum": 1, "maximum": 50, "description": "At most this many. Defaults to 20."},
			"pin":   map[string]any{"type": "string", "enum": []string{"yes", "no"}, "description": "Only profiles with (yes) or without (no) a PIN sign-in."},
		}), Annotations: adminReadOnly,
		run: func(ctx context.Context, s *Server, pr core.Principal, a mcpArgs) (any, error) {
			if a.Limit <= 0 || a.Limit > 50 {
				a.Limit = 20
			}
			if a.PIN != "yes" && a.PIN != "no" {
				a.PIN = ""
			}
			rows, err := s.Store.Profiles(ctx, a.Query, a.PIN, a.Limit)
			if err != nil {
				return nil, err
			}
			out := []adminProfile{}
			for _, p := range rows {
				out = append(out, s.profileView(p, pr.UserID))
			}
			return map[string]any{"profiles": out}, nil
		},
	},
	{
		Name: "admin_get_profile", Title: "Admin: get profile",
		Description: "Everything about one profile: linked accounts (school, role, user code, whether it can see others, calendar feed, Zermelo token expiry), sign-in number and PIN lock state, signed-in devices, API keys (by hint, never the key), connected MCP apps, and how many subject/teacher names the user set.",
		InputSchema: schema([]string{"profile"}, map[string]any{"profile": str("Profile id (usr_...) from admin_find_profiles.")}),
		Annotations: adminReadOnly,
		run: func(ctx context.Context, s *Server, pr core.Principal, a mcpArgs) (any, error) {
			return s.profileDetail(ctx, strings.TrimSpace(a.Profile), pr.UserID)
		},
	},
	{
		Name: "admin_check_account", Title: "Admin: check account with Zermelo",
		Description: "Ask Zermelo right now (no cache) whether an account's token still works, who it belongs to, and how many people it can list. Use it when a user's schedule fails to load or a teacher has no search bar. Logged.",
		InputSchema: schema([]string{"account"}, map[string]any{"account": str("Account id (acc_...) from admin_get_profile.")}),
		Annotations: map[string]any{"readOnlyHint": true, "openWorldHint": true},
		run: func(ctx context.Context, s *Server, p core.Principal, a mcpArgs) (any, error) {
			out, err := s.Core.CheckAccount(ctx, strings.TrimSpace(a.Account))
			if err != nil {
				return nil, err
			}
			s.audit(ctx, p, "check_account", out.ProfileID, fmt.Sprintf("%s (%s:%s) via MCP", out.Account.Name, out.Account.School, out.Account.UserCode))
			return out, nil
		},
	},
	{
		Name: "admin_get_schedule", Title: "Admin: get a user's schedule",
		Description: "Get the schedule exactly as a user's account sees it in Melon (their subject and teacher names included), for debugging what they report. Same arguments as get_schedule, but 'account' is any account id. Logged.",
		InputSchema: schema([]string{"account"}, map[string]any{
			"account":      str("Account id (acc_...) from admin_get_profile."),
			"from":         str("First day, YYYY-MM-DD, or 'today' / 'tomorrow'. Defaults to today."),
			"to":           str("Last day (inclusive), YYYY-MM-DD. Defaults to 'from'."),
			"week":         str("An ISO week such as 2026-W46, instead of from/to."),
			"person":       str("Code of another student or teacher, for accounts that can view others."),
			"changes_only": map[string]any{"type": "boolean", "description": "Only return changed and cancelled lessons."},
			"language":     languageProp,
		}),
		Annotations: map[string]any{"readOnlyHint": true, "openWorldHint": true},
		run: func(ctx context.Context, s *Server, p core.Principal, a mcpArgs) (any, error) {
			acc, _, err := s.Core.AnyAccount(ctx, strings.TrimSpace(a.Account))
			if err != nil {
				return nil, err
			}
			from, to := a.From, a.To
			if from == "" && to == "" && a.Week == "" {
				from = "today"
			}
			f, t, err := s.parseRange(from, to, a.Week)
			if err != nil {
				return nil, err
			}
			sched, err := s.Core.Schedule(ctx, core.AsOwner(acc), acc.ID, core.ScheduleQuery{From: f, To: t, Person: a.Person, Lang: a.Language})
			if err != nil {
				return nil, err
			}
			s.audit(ctx, p, "read_schedule", acc.UserID, fmt.Sprintf("%s (%s:%s) %s..%s via MCP", acc.DisplayName, acc.School, acc.ZermeloUser, f.Format(time.DateOnly), t.Format(time.DateOnly)))
			return map[string]any{
				"schedule":  summarize(sched, a.ChangesOnly),
				"today":     s.Core.Today().Format(time.DateOnly),
				"fetchedAt": sched.FetchedAt.In(s.Core.Loc).Format(time.RFC3339),
				"stale":     sched.Stale,
			}, nil
		},
	},
	{
		Name: "admin_analytics", Title: "Admin: statistics",
		Description: "How Melon is used over the last 30 days: page views and visits per day, top pages, where visitors came from, devices, whether it was opened as an installed app (PWA) or in a browser, browsers, operating systems, how long visits last, heatmaps by weekday and hour, and how often named events happened (homework added or finished, subjects renamed, searches, release notes seen, feedback sent, theme and language changes). Also, per school, its profiles and active profiles and the town it stands in; and `notify`: how many profiles and accounts have push notifications on (demo accounts left out), which kinds they want, and how many notifications were sent, failed and opened (their link to Melon followed) per day and per kind. Nothing identifies a person.",
		InputSchema: schema(nil, map[string]any{}), Annotations: adminReadOnly,
		run: func(ctx context.Context, s *Server, _ core.Principal, _ mcpArgs) (any, error) {
			return s.analytics(ctx)
		},
	},
	{
		Name: "admin_suggestions", Title: "Admin: name suggestions",
		Description: "Subject and teacher names users set on their own accounts that differ from what everyone gets now (the global subject names and the per-school teacher names), with how many profiles agree and the current name.",
		InputSchema: schema(nil, map[string]any{}), Annotations: adminReadOnly,
		run: func(ctx context.Context, s *Server, _ core.Principal, _ mcpArgs) (any, error) {
			return s.suggestions(ctx)
		},
	},
	{
		Name: "admin_get_log", Title: "Admin: log",
		Description: "What admins did, newest first: impersonations, PIN changes, unlocks, sign-outs, deletions, shown Zermelo tokens, revoked keys, name changes, and schedules read or accounts checked through these tools.",
		InputSchema: schema(nil, map[string]any{"limit": map[string]any{"type": "integer", "minimum": 1, "maximum": 200, "description": "At most this many. Defaults to 50."}}),
		Annotations: adminReadOnly,
		run: func(ctx context.Context, s *Server, _ core.Principal, a mcpArgs) (any, error) {
			if a.Limit <= 0 || a.Limit > 200 {
				a.Limit = 50
			}
			entries, err := s.adminLog(ctx, a.Limit)
			return map[string]any{"entries": entries}, err
		},
	},
	{
		Name: "admin_list_feedback", Title: "Admin: list feedback",
		Description: "Ideas and bug reports users sent with the feedback button, newest activity first: id, kind (idea or bug), status (open, or closed when resolved), the first message as a preview, how many messages, whether it has news the admins have not read, who sent it (profile id and name, and the account that was open) and the page it was sent from. Use admin_get_feedback for the whole thread.",
		InputSchema: schema(nil, map[string]any{
			"status": map[string]any{"type": "string", "enum": []string{"open", "resolved", "all"}, "description": "Which threads. Defaults to open."},
			"limit":  map[string]any{"type": "integer", "minimum": 1, "maximum": 200, "description": "At most this many. Defaults to 50."},
		}), Annotations: adminReadOnly,
		run: func(ctx context.Context, s *Server, _ core.Principal, a mcpArgs) (any, error) {
			if a.Limit <= 0 || a.Limit > 200 {
				a.Limit = 50
			}
			status, err := feedbackStatusFilter(a.Status)
			if err != nil {
				return nil, err
			}
			list, err := s.adminFeedbackList(ctx, status, a.Limit)
			return map[string]any{"feedback": list}, err
		},
	},
	{
		Name: "admin_get_feedback", Title: "Admin: get feedback thread",
		Description: "One feedback thread with all its messages in order. fromAdmin marks the admins' answers, which the user sees as from \"Melon\". Reading it here does not mark it read for the admins.",
		InputSchema: schema([]string{"id"}, map[string]any{"id": feedbackIDProp}),
		Annotations: adminReadOnly,
		run: func(ctx context.Context, s *Server, p core.Principal, a mcpArgs) (any, error) {
			f, msgs, err := s.Store.PeekFeedbackThread(ctx, strings.TrimSpace(a.ID))
			if err != nil {
				return nil, notFound(err)
			}
			return s.threadData(ctx, f, msgs, p.UserID, true), nil
		},
	},
	{
		Name: "admin_create_feedback", Title: "Admin: file feedback",
		Description: "File a new idea or bug report as the admin this connection belongs to, for example to note a bug found while debugging. It shows up in the admin dashboard like any other feedback. Logged.",
		InputSchema: schema([]string{"kind", "text"}, map[string]any{
			"kind": map[string]any{"type": "string", "enum": []string{"idea", "bug"}, "description": "idea or bug."},
			"text": str("What it is about, at most 4000 characters."),
		}), Annotations: adminWrites,
		run: func(ctx context.Context, s *Server, p core.Principal, a mcpArgs) (any, error) {
			if a.Kind != "idea" && a.Kind != "bug" {
				return nil, core.Errf(http.StatusBadRequest, "invalid_request", "kind is idea or bug.")
			}
			text, err := feedbackText(deref(a.Text))
			if err != nil {
				return nil, err
			}
			id, err := s.createFeedback(ctx, p, a.Kind, text, "mcp", "")
			if err != nil {
				return nil, err
			}
			s.audit(ctx, p, "feedback_create", id, "via MCP")
			return s.peekThread(ctx, p, id)
		},
	},
	{
		Name: "admin_reply_feedback", Title: "Admin: answer feedback",
		Description: "Answer in a feedback thread. The user sees it as a message from \"Melon\" the next time they open Melon (the feedback button gets a dot), and gets a push notification if they turned those on. Answering does not resolve the thread; use admin_resolve_feedback for that. Logged.",
		InputSchema: schema([]string{"id", "text"}, map[string]any{
			"id":   feedbackIDProp,
			"text": str("The answer, at most 4000 characters. Write it in Dutch unless the user wrote in another language."),
		}), Annotations: adminWrites,
		run: func(ctx context.Context, s *Server, p core.Principal, a mcpArgs) (any, error) {
			id := strings.TrimSpace(a.ID)
			text, err := feedbackText(deref(a.Text))
			if err != nil {
				return nil, err
			}
			if err := s.Store.AddFeedbackMessage(ctx, id, p.UserID, true, text); err != nil {
				return nil, notFound(err)
			}
			s.notifyFeedbackReply(id, text)
			s.audit(ctx, p, "feedback_reply", id, "via MCP")
			return s.peekThread(ctx, p, id)
		},
	},
	{
		Name: "admin_resolve_feedback", Title: "Admin: resolve feedback",
		Description: "Mark a feedback thread as resolved (closed), or open it again with reopen. A user who answers in a resolved thread reopens it. Logged.",
		InputSchema: schema([]string{"id"}, map[string]any{
			"id":     feedbackIDProp,
			"reopen": map[string]any{"type": "boolean", "description": "Open a resolved thread again instead."},
		}), Annotations: adminWrites,
		run: func(ctx context.Context, s *Server, p core.Principal, a mcpArgs) (any, error) {
			id := strings.TrimSpace(a.ID)
			status := "closed"
			if a.Reopen {
				status = "open"
			}
			if err := s.Store.SetFeedbackStatus(ctx, id, status); err != nil {
				return nil, notFound(err)
			}
			s.audit(ctx, p, "feedback_"+status, id, "via MCP")
			return s.peekThread(ctx, p, id)
		},
	},
}

// feedbackStatusFilter turns the tools' open/resolved/all into the stored
// status, "" meaning all.
func feedbackStatusFilter(status string) (string, error) {
	switch status {
	case "", "open":
		return "open", nil
	case "resolved", "closed":
		return "closed", nil
	case "all":
		return "", nil
	}
	return "", core.Errf(http.StatusBadRequest, "invalid_request", "status is open, resolved or all.")
}

func (s *Server) peekThread(ctx context.Context, p core.Principal, id string) (any, error) {
	f, msgs, err := s.Store.PeekFeedbackThread(ctx, id)
	if err != nil {
		return nil, notFound(err)
	}
	return s.threadData(ctx, f, msgs, p.UserID, true), nil
}
