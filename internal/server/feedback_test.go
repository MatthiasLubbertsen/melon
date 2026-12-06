package server

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/matthiaslubbertsen/melon/internal/zermelo"
)

func TestFeedback(t *testing.T) {
	admin := setupAdmins(t, zermelo.DemoSchool+":bkn")
	admin.do("POST", "/api/app/demo", "", map[string]any{})
	user := admin.fresh()
	code, body := user.do("POST", "/api/app/accounts", "", map[string]any{"school": "demo", "token": zermelo.DemoStudentToken})
	if code != 201 {
		t.Fatalf("link: %d %v", code, body)
	}
	account := data(t, body)["id"].(string)

	// Bad input is refused.
	for _, b := range []map[string]any{{"kind": "rant", "text": "hi"}, {"kind": "bug", "text": "   "}} {
		if code, _ := user.do("POST", "/api/app/feedback", "", b); code != 400 {
			t.Fatalf("%v: %d", b, code)
		}
	}

	// The user reports a bug.
	code, body = user.do("POST", "/api/app/feedback", "", map[string]any{"kind": "bug", "text": "De weekweergave springt.", "page": "/", "account": account})
	if code != 201 {
		t.Fatalf("create: %d %v", code, body)
	}
	id := data(t, body)["thread"].(map[string]any)["id"].(string)

	// Admins see it as unread; reading it clears that.
	_, body = admin.do("GET", "/api/app/admin/overview", "", nil)
	if data(t, body)["unreadFeedback"] != 1.0 {
		t.Fatalf("unread for admin: %v", data(t, body)["unreadFeedback"])
	}
	_, body = admin.do("GET", "/api/app/admin/feedback", "", nil)
	list := body["data"].([]any)
	if len(list) != 1 || list[0].(map[string]any)["unread"] != true || list[0].(map[string]any)["profileName"] == "" || list[0].(map[string]any)["accountName"] == "" {
		t.Fatalf("admin list: %v", list)
	}
	admin.do("GET", "/api/app/admin/feedback/"+id, "", nil)
	if _, body := admin.do("GET", "/api/app/admin/overview", "", nil); data(t, body)["unreadFeedback"] != 0.0 {
		t.Fatal("still unread after reading")
	}

	// The admin answers and closes it; the user sees the answer as new.
	if code, _ := admin.do("POST", "/api/app/admin/feedback/"+id+"/messages", "", map[string]any{"text": "Welke browser?"}); code != 200 {
		t.Fatalf("admin reply: %d", code)
	}
	if code, _ := admin.do("PUT", "/api/app/admin/feedback/"+id, "", map[string]any{"status": "closed"}); code != 200 {
		t.Fatalf("close: %d", code)
	}
	_, body = user.do("GET", "/api/app/feedback", "", nil)
	if mine := body["data"].([]any); len(mine) != 1 || mine[0].(map[string]any)["unread"] != true {
		t.Fatalf("user list: %v", mine)
	}

	// The user answers back, which reopens it.
	code, body = user.do("POST", "/api/app/feedback/"+id+"/messages", "", map[string]any{"text": "Firefox"})
	if code != 200 {
		t.Fatalf("user reply: %d %v", code, body)
	}
	thread := data(t, body)
	if thread["thread"].(map[string]any)["status"] != "open" || len(thread["messages"].([]any)) != 3 {
		t.Fatalf("thread: %v", thread)
	}
	if m := thread["messages"].([]any)[1].(map[string]any); m["fromAdmin"] != true || m["author"] != nil {
		t.Fatalf("admin message leaks who wrote it: %v", m)
	}

	// Someone else's thread does not exist for you, and non-admins cannot list them all.
	other := admin.fresh()
	other.do("POST", "/api/app/accounts", "", map[string]any{"school": "demo", "token": zermelo.DemoStudentToken})
	if code, _ := other.do("GET", "/api/app/feedback/"+id, "", nil); code != 404 {
		t.Fatalf("other user read the thread: %d", code)
	}
	if code, _ := other.do("POST", "/api/app/feedback/"+id+"/messages", "", map[string]any{"text": "hoi"}); code != 404 {
		t.Fatalf("other user replied: %d", code)
	}
	if code, _ := admin.do("POST", "/api/app/admin/feedback/fb_nope/messages", "", map[string]any{"text": "hoi"}); code != 404 {
		t.Fatalf("reply to a missing thread: %d", code)
	}
	if code, _ := user.do("GET", "/api/app/admin/feedback", "", nil); code != 403 {
		t.Fatalf("non-admin listed feedback: %d", code)
	}
}

// A parent's feedback is from the parent, about the child that was open.
func TestFeedbackFromParent(t *testing.T) {
	admin := setupAdmins(t, zermelo.DemoSchool+":bkn")
	admin.do("POST", "/api/app/demo", "", map[string]any{})
	parent := admin.fresh()
	code, body := parent.do("POST", "/api/app/accounts", "", map[string]any{"school": "demo", "token": zermelo.DemoParentToken})
	if code != 201 {
		t.Fatalf("link parent: %d %v", code, body)
	}
	_, body = parent.do("GET", "/api/app/session", "", nil)
	child := data(t, body)["accounts"].([]any)[1].(map[string]any)
	if code, body := parent.do("POST", "/api/app/feedback", "", map[string]any{"kind": "idea", "text": "Zelfde dag graag.", "page": "/", "account": child["id"]}); code != 201 {
		t.Fatalf("create: %d %v", code, body)
	}
	_, body = admin.do("GET", "/api/app/admin/feedback", "", nil)
	f := body["data"].([]any)[0].(map[string]any)
	if f["profileName"] != "Eva de Vries" || f["accountName"] != child["zermeloName"] {
		t.Fatalf("from %v about %v, want Eva de Vries about %v", f["profileName"], f["accountName"], child["zermeloName"])
	}
}

// Admins answer, resolve and file feedback through the admin MCP tools.
func TestFeedbackAdminMCP(t *testing.T) {
	admin := setupAdmins(t, zermelo.DemoSchool+":bkn")
	_, body := admin.do("POST", "/api/app/demo", "", map[string]any{})
	own, _ := ids(t, body)
	_, body = admin.do("POST", "/api/app/keys", "", map[string]any{"name": "debug", "accountIds": []string{own}, "admin": true})
	debug := data(t, body)["key"].(string)
	_, body = admin.do("POST", "/api/app/keys", "", map[string]any{"name": "plain", "accountIds": []string{own}})
	plain := data(t, body)["key"].(string)
	user := admin.fresh()
	user.do("POST", "/api/app/accounts", "", map[string]any{"school": "demo", "token": zermelo.DemoStudentToken})
	_, body = user.do("POST", "/api/app/feedback", "", map[string]any{"kind": "bug", "text": "Rooster laadt niet."})
	id := data(t, body)["thread"].(map[string]any)["id"].(string)

	if _, ok := mcpCall(t, admin, plain, "admin_list_feedback", nil); ok {
		t.Fatal("a key without the admin opt-in listed feedback")
	}
	out, ok := mcpCall(t, admin, debug, "admin_list_feedback", nil)
	if list := out["feedback"].([]any); !ok || len(list) != 1 || list[0].(map[string]any)["id"] != id {
		t.Fatalf("list: %v", out)
	}
	if _, ok := mcpCall(t, admin, debug, "admin_list_feedback", map[string]any{"status": "nope"}); ok {
		t.Fatal("bad status accepted")
	}
	// Reading through the tool leaves it unread for the admins in the dashboard.
	if out, ok := mcpCall(t, admin, debug, "admin_get_feedback", map[string]any{"id": id}); !ok || len(out["messages"].([]any)) != 1 {
		t.Fatalf("get: %v", out)
	}
	if _, body := admin.do("GET", "/api/app/admin/overview", "", nil); data(t, body)["unreadFeedback"] != 1.0 {
		t.Fatal("reading through MCP marked the thread read")
	}
	if _, ok := mcpCall(t, admin, debug, "admin_get_feedback", map[string]any{"id": "fb_nope"}); ok {
		t.Fatal("got a missing thread")
	}
	if out, ok := mcpCall(t, admin, debug, "admin_reply_feedback", map[string]any{"id": id, "text": "Welke browser?"}); !ok || len(out["messages"].([]any)) != 2 {
		t.Fatalf("reply: %v", out)
	}
	if out, ok := mcpCall(t, admin, debug, "admin_resolve_feedback", map[string]any{"id": id}); !ok || out["thread"].(map[string]any)["status"] != "closed" {
		t.Fatalf("resolve: %v", out)
	}
	if out, _ := mcpCall(t, admin, debug, "admin_list_feedback", map[string]any{"status": "resolved"}); len(out["feedback"].([]any)) != 1 {
		t.Fatalf("resolved list: %v", out)
	}
	_, body = user.do("GET", "/api/app/feedback/"+id, "", nil)
	if msgs := data(t, body)["messages"].([]any); msgs[1].(map[string]any)["body"] != "Welke browser?" || msgs[1].(map[string]any)["fromAdmin"] != true {
		t.Fatalf("user does not see the answer: %v", msgs)
	}

	// Admins have no limit on open threads; users do.
	for i := 0; i < maxOpenFeedback+1; i++ {
		if out, ok := mcpCall(t, admin, debug, "admin_create_feedback", map[string]any{"kind": "idea", "text": "Idee"}); !ok {
			t.Fatalf("admin create %d: %v", i, out)
		}
	}
	if code, _ := admin.do("POST", "/api/app/feedback", "", map[string]any{"kind": "idea", "text": "Nog een"}); code != 201 {
		t.Fatalf("admin hit the open limit: %d", code)
	}
	for i := 0; i < maxOpenFeedback-1; i++ {
		user.do("POST", "/api/app/feedback", "", map[string]any{"kind": "idea", "text": "Idee"})
	}
	user.do("POST", "/api/app/feedback/"+id+"/messages", "", map[string]any{"text": "Firefox"}) // reopens: 10 open
	if code, _ := user.do("POST", "/api/app/feedback", "", map[string]any{"kind": "idea", "text": "Te veel"}); code != 429 {
		t.Fatalf("user over the open limit: %d", code)
	}
	out, _ = mcpCall(t, admin, debug, "admin_get_log", nil)
	raw, _ := json.Marshal(out)
	if !strings.Contains(string(raw), `"action":"feedback_create"`) || !strings.Contains(string(raw), `"action":"feedback_closed"`) {
		t.Fatalf("log: %s", raw)
	}
}
