package server

import (
	"encoding/json"
	"fmt"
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

// Users edit and delete their own messages; admins delete any and edit their own.
func TestFeedbackEditDelete(t *testing.T) {
	admin := setupAdmins(t, zermelo.DemoSchool+":bkn")
	admin.do("POST", "/api/app/demo", "", map[string]any{})
	user := admin.fresh()
	user.do("POST", "/api/app/accounts", "", map[string]any{"school": "demo", "token": zermelo.DemoStudentToken})
	other := admin.fresh()
	other.do("POST", "/api/app/accounts", "", map[string]any{"school": "demo", "token": zermelo.DemoStudentToken})

	_, body := user.do("POST", "/api/app/feedback", "", map[string]any{"kind": "idea", "text": "Donkere modus"})
	id := data(t, body)["thread"].(map[string]any)["id"].(string)
	user.do("POST", "/api/app/feedback/"+id+"/messages", "", map[string]any{"text": "Typfout"})
	_, body = admin.do("POST", "/api/app/admin/feedback/"+id+"/messages", "", map[string]any{"text": "Komt eraan"})
	msgs := data(t, body)["messages"].([]any)
	msgID := func(i int) string { return fmt.Sprint(msgs[i].(map[string]any)["id"]) }
	first, second, answer := msgID(0), msgID(1), msgID(2)
	if msgs[2].(map[string]any)["mine"] != true || msgs[0].(map[string]any)["mine"] != false {
		t.Fatalf("mine for the admin: %v", msgs)
	}
	base := "/api/app/feedback/" + id + "/messages/"
	adminBase := "/api/app/admin/feedback/" + id + "/messages/"

	// The user edits their own message, and it shows as edited.
	code, body := user.do("PATCH", base+second, "", map[string]any{"text": "Geen typfout"})
	if code != 200 {
		t.Fatalf("edit: %d %v", code, body)
	}
	if m := data(t, body)["messages"].([]any)[1].(map[string]any); m["body"] != "Geen typfout" || m["editedAt"] == nil || m["mine"] != true {
		t.Fatalf("edited message: %v", m)
	}
	// Not the admin's answer, not someone else's message, not empty.
	for _, c := range []struct {
		who  client
		path string
		text string
		want int
	}{
		{user, base + answer, "Nee", 404},
		{other, base + second, "Hack", 404},
		{user, base + second, "  ", 400},
		{user, base + "abc", "x", 404},
		{admin, adminBase + second, "x", 404}, // admins edit only their own answers
		{admin, adminBase + answer, "Komt er snel aan", 200},
	} {
		if code, _ := c.who.do("PATCH", c.path, "", map[string]any{"text": c.text}); code != c.want {
			t.Fatalf("PATCH %s: %d, want %d", c.path, code, c.want)
		}
	}
	if code, _ := other.do("DELETE", base+second, "", nil); code != 404 {
		t.Fatalf("someone else deleted a message: %d", code)
	}
	if code, _ := user.do("DELETE", base+answer, "", nil); code != 404 {
		t.Fatalf("user deleted the admin's answer: %d", code)
	}
	// Deleting a later message keeps the thread; an admin may delete anyone's.
	code, body = admin.do("DELETE", adminBase+second, "", nil)
	if code != 200 || len(data(t, body)["messages"].([]any)) != 2 {
		t.Fatalf("admin delete: %d %v", code, body)
	}
	// Deleting the first message deletes the thread.
	code, body = user.do("DELETE", base+first, "", nil)
	if code != 200 || data(t, body)["deleted"] != true {
		t.Fatalf("delete first: %d %v", code, body)
	}
	if code, _ := user.do("GET", "/api/app/feedback/"+id, "", nil); code != 404 {
		t.Fatalf("thread still there: %d", code)
	}
}

// Each side sees how far the other has read: on opening the thread, not on listing.
func TestFeedbackReadReceipts(t *testing.T) {
	admin := setupAdmins(t, zermelo.DemoSchool+":bkn")
	admin.do("POST", "/api/app/demo", "", map[string]any{})
	user := admin.fresh()
	user.do("POST", "/api/app/accounts", "", map[string]any{"school": "demo", "token": zermelo.DemoStudentToken})
	_, body := user.do("POST", "/api/app/feedback", "", map[string]any{"kind": "bug", "text": "Hallo"})
	th := data(t, body)
	id := th["thread"].(map[string]any)["id"].(string)
	msg := th["messages"].([]any)[0].(map[string]any)["id"].(float64)
	receipt := func(th map[string]any, side string) map[string]any {
		return th["read"].(map[string]any)[side].(map[string]any)
	}
	if r := receipt(th, "admin"); r["lastMessage"] != 0.0 || r["at"] != nil {
		t.Fatalf("admin read before opening: %v", r)
	}
	if r := receipt(th, "user"); r["lastMessage"] != msg || r["at"] == nil {
		t.Fatalf("user has not read their own message: %v", r)
	}
	admin.do("GET", "/api/app/admin/feedback", "", nil) // listing is not reading
	_, body = user.do("GET", "/api/app/feedback/"+id, "", nil)
	if r := receipt(data(t, body), "admin"); r["lastMessage"] != 0.0 {
		t.Fatalf("listing counted as reading: %v", r)
	}
	_, body = admin.do("GET", "/api/app/admin/feedback/"+id, "", nil)
	if r := receipt(data(t, body), "admin"); r["lastMessage"] != msg || r["at"] == nil {
		t.Fatalf("admin's own receipt after opening: %v", r)
	}
	_, body = user.do("GET", "/api/app/feedback/"+id, "", nil)
	if r := receipt(data(t, body), "admin"); r["lastMessage"] != msg || r["at"] == nil {
		t.Fatalf("user does not see the admin read it: %v", r)
	}
}
