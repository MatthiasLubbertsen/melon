package server

import (
	"bytes"
	"encoding/json"
	"net/http"
	"testing"
	"time"

	"github.com/matthiaslubbertsen/melon/internal/core"
	"github.com/matthiaslubbertsen/melon/internal/zermelo"
)

const (
	chromeWin   = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"
	safariPhone = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1"
)

// track sends one report the way the browser does and returns the status.
func (c client) track(body map[string]any, headers map[string]string) int {
	c.t.Helper()
	b, _ := json.Marshal(body)
	req, _ := http.NewRequest("POST", c.base+"/api/app/track", bytes.NewReader(b))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Sec-Fetch-Site", "same-origin")
	req.Header.Set("User-Agent", chromeWin)
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	res, err := c.http.Do(req)
	if err != nil {
		c.t.Fatal(err)
	}
	res.Body.Close()
	return res.StatusCode
}

func list(t *testing.T, m map[string]any, key string) []map[string]any {
	t.Helper()
	var out []map[string]any
	for _, v := range m[key].([]any) {
		out = append(out, v.(map[string]any))
	}
	return out
}

func find(t *testing.T, rows []map[string]any, field, value string) map[string]any {
	t.Helper()
	for _, r := range rows {
		if r[field] == value {
			return r
		}
	}
	t.Fatalf("no row with %s=%s in %v", field, value, rows)
	return nil
}

func TestTrackAndAnalytics(t *testing.T) {
	admin := setupAdmins(t, zermelo.DemoSchool+":bkn")
	admin.do("POST", "/api/app/demo", "", map[string]any{})

	// A visit from a phone that came from a poster, who looks at two pages.
	visit := map[string]string{"User-Agent": safariPhone}
	if code := admin.track(map[string]any{"type": "view", "visit": "visit-phone-1", "page": "schedule", "new": true, "ref": "Poster", "touch": true, "app": true}, visit); code != 204 {
		t.Fatalf("view: %d", code)
	}
	admin.track(map[string]any{"type": "view", "visit": "visit-phone-1", "page": "settings", "secs": 20}, visit)
	admin.track(map[string]any{"type": "ping", "visit": "visit-phone-1", "secs": 75}, visit)
	// A desktop visit from another site, one page.
	admin.track(map[string]any{"type": "view", "visit": "visit-desk-01", "page": "welcome", "new": true, "ref": "https://www.google.com/search?q=melon"}, nil)
	// Things only the browser knows.
	admin.track(map[string]any{"type": "event", "event": "theme", "detail": "dark"}, nil)
	admin.track(map[string]any{"type": "event", "event": "theme", "detail": "dark"}, nil)
	admin.track(map[string]any{"type": "event", "event": "language", "detail": "en"}, nil)
	admin.track(map[string]any{"type": "event", "event": "search", "detail": "schedule"}, nil)
	admin.track(map[string]any{"type": "event", "event": "release"}, nil)

	// None of this is counted.
	for name, c := range map[string]struct {
		body    map[string]any
		headers map[string]string
	}{
		"bot":              {map[string]any{"type": "view", "visit": "visit-bot-001", "page": "schedule", "new": true}, map[string]string{"User-Agent": "Googlebot/2.1"}},
		"headless":         {map[string]any{"type": "view", "visit": "visit-bot-002", "page": "schedule", "new": true}, map[string]string{"User-Agent": "Mozilla/5.0 HeadlessChrome/126.0"}},
		"do not track":     {map[string]any{"type": "view", "visit": "visit-dnt-001", "page": "schedule", "new": true}, map[string]string{"DNT": "1"}},
		"global privacy":   {map[string]any{"type": "view", "visit": "visit-gpc-001", "page": "schedule", "new": true}, map[string]string{"Sec-GPC": "1"}},
		"the dashboard":    {map[string]any{"type": "view", "visit": "visit-admin-1", "page": "admin", "new": true}, nil},
		"do not track evt": {map[string]any{"type": "event", "event": "theme", "detail": "light"}, map[string]string{"DNT": "1"}},
	} {
		if code := admin.track(c.body, c.headers); code != 204 {
			t.Fatalf("%s: %d", name, code)
		}
	}
	// Refused outright.
	for name, body := range map[string]map[string]any{
		"unknown page":    {"type": "view", "visit": "visit-bad-001", "page": "secret"},
		"unknown event":   {"type": "event", "event": "homework_added"},
		"unknown detail":  {"type": "event", "event": "theme", "detail": "purple"},
		"bad visit id":    {"type": "view", "visit": "no spaces allowed", "page": "schedule"},
		"unknown type":    {"type": "delete"},
		"ping without id": {"type": "ping", "secs": 5},
	} {
		if code := admin.track(body, nil); code != 400 {
			t.Fatalf("%s: got %d, want 400", name, code)
		}
	}
	// Another site cannot report for a visitor.
	if code := admin.track(map[string]any{"type": "event", "event": "theme", "detail": "dark"}, map[string]string{"Sec-Fetch-Site": "cross-site"}); code != 403 {
		t.Fatalf("cross-site: %d", code)
	}

	// Server-side events: homework added and finished, a subject renamed.
	_, body := admin.do("GET", "/api/app/session", "", nil)
	var student string
	for _, a := range data(t, body)["accounts"].([]any) {
		if m := a.(map[string]any); m["role"] == "student" {
			student = m["id"].(string)
		}
	}
	day := time.Now().In(time.UTC).Format(time.DateOnly)
	_, sched := admin.do("GET", "/api/v1/accounts/"+student+"/schedule?from="+day+"&to="+time.Now().AddDate(0, 0, 6).Format(time.DateOnly), "", nil)
	lessons := data(t, sched)["lessons"].([]any)
	if len(lessons) == 0 {
		t.Skip("the demo has no lessons this week")
	}
	l := lessons[0].(map[string]any)
	code, hw := admin.do("POST", "/api/v1/accounts/"+student+"/homework", "", map[string]any{"lesson": l["id"], "date": l["date"], "text": "Opgaven 1 t/m 5"})
	if code != 201 {
		t.Fatalf("add homework: %d %v", code, hw)
	}
	id := data(t, hw)["id"].(string)
	for i := 0; i < 2; i++ { // finishing twice counts once
		if code, _ := admin.do("PATCH", "/api/v1/accounts/"+student+"/homework/"+id, "", map[string]any{"done": true}); code != 200 {
			t.Fatalf("finish homework: %d", code)
		}
	}
	admin.do("PATCH", "/api/v1/accounts/"+student+"/homework/"+id, "", map[string]any{"text": "Opgaven 1 t/m 6"}) // an edit is not an event
	admin.do("PUT", "/api/v1/accounts/"+student+"/subjects/wis", "", map[string]any{"name": "Rekenen"})
	// Marking the notes as caught up is not the dialog coming up.
	admin.do("PUT", "/api/app/releases/seen", "", map[string]any{"id": "something"})
	admin.do("POST", "/api/app/feedback", "", map[string]any{"kind": "bug", "text": "Het werkt niet"})

	code, body = admin.do("GET", "/api/app/admin/analytics", "", nil)
	if code != 200 {
		t.Fatalf("analytics: %d %v", code, body)
	}
	a := data(t, body)
	totals := a["totals"].(map[string]any)
	if totals["visits"] != 2.0 || totals["views"] != 3.0 || totals["pages"] != 3.0 {
		t.Fatalf("totals: %v", totals)
	}
	// 75 and 0 seconds: average 37, median is the lower of the two middle visits.
	if totals["avgSecs"] != 37.0 {
		t.Fatalf("average length: %v", totals["avgSecs"])
	}
	if got := a["lengths"].([]any); got[0] != 1.0 || got[3] != 1.0 { // under 10s, 1 to 3 min
		t.Fatalf("length bars: %v", got)
	}
	series := list(t, a, "series")
	if len(series) != 30 {
		t.Fatalf("%d days", len(series))
	}
	if last := series[len(series)-1]; last["views"] != 3.0 || last["visits"] != 2.0 {
		t.Fatalf("today: %v", last)
	}
	if p := list(t, a, "pages"); p[0]["n"] != 1.0 || len(p) != 3 {
		t.Fatalf("pages: %v", p)
	}
	find(t, list(t, a, "referrers"), "key", "poster")
	find(t, list(t, a, "referrers"), "key", "google.com")
	find(t, list(t, a, "devices"), "key", "mobile")
	// The phone was opened as an installed app, the desktop visit in a browser tab.
	find(t, list(t, a, "displays"), "key", "app")
	find(t, list(t, a, "displays"), "key", "browser")
	find(t, list(t, a, "devices"), "key", "desktop")
	find(t, list(t, a, "browsers"), "key", "Safari")
	find(t, list(t, a, "browsers"), "key", "Chrome")
	find(t, list(t, a, "systems"), "key", "iOS")
	find(t, list(t, a, "systems"), "key", "Windows")

	events := list(t, a, "events")
	count := func(name string) float64 { return find(t, events, "name", name)["total"].(float64) }
	for name, want := range map[string]float64{"theme": 2, "language": 1, "search": 1, "homework_added": 1, "homework_done": 1, "subject_renamed": 1, "release": 1, "feedback_sent": 1} {
		if got := count(name); got != want {
			t.Errorf("%s: %v, want %v", name, got, want)
		}
	}
	if d := find(t, events, "name", "theme")["details"].([]any); len(d) != 1 || d[0].(map[string]any)["key"] != "dark" {
		t.Fatalf("theme details: %v", d)
	}
	if d := find(t, events, "name", "feedback_sent")["details"].([]any); len(d) != 1 || d[0].(map[string]any)["key"] != "bug" {
		t.Fatalf("feedback details: %v", d)
	}
	// The heatmaps cover the week and add up to what was counted.
	heat := a["heat"].(map[string]any)
	sum := func(h any) (n float64) {
		for _, row := range h.([]any) {
			for _, v := range row.([]any) {
				n += v.(float64)
			}
		}
		return
	}
	if sum(heat["views"]) != 3 || sum(heat["visits"]) != 2 {
		t.Fatalf("heat: views %v visits %v", sum(heat["views"]), sum(heat["visits"]))
	}

	admin.track(map[string]any{"type": "event", "event": "push_open", "detail": "next"}, nil)
	if code := admin.track(map[string]any{"type": "event", "event": "push_open", "detail": "nonsense"}, nil); code != 400 {
		t.Fatalf("an unknown kind of notification: %d", code)
	}
	_, body = admin.do("GET", "/api/app/admin/analytics", "", nil)
	a = data(t, body)
	// Notifications: this server has no ntfy, but the numbers keep their shape.
	push := a["notify"].(map[string]any)
	if push["available"] != false || len(list(t, push, "days")) != analyticsDays || len(list(t, push, "kinds")) != len(core.NotifyKinds) {
		t.Fatalf("notify: %v", push)
	}
	if push["opened"] != 1.0 || find(t, list(t, push, "openedKinds"), "key", "next")["n"] != 1.0 {
		t.Fatalf("opened: %v", push)
	}

	// Only admins see any of it, and nothing about people is in it.
	user := admin.fresh()
	user.do("POST", "/api/app/accounts", "", map[string]any{"school": "demo", "token": zermelo.DemoStudentToken})
	if code, _ := user.do("GET", "/api/app/admin/analytics", "", nil); code != 403 {
		t.Fatalf("analytics as non-admin: %d", code)
	}
	raw, _ := json.Marshal(a)
	for _, secret := range []string{"visit-phone-1", "visit-desk-01", "iPhone", "Windows NT", "127.0.0.1"} {
		if bytes.Contains(raw, []byte(secret)) {
			t.Fatalf("the statistics contain %q", secret)
		}
	}
}

// An admin looking at Melon as someone else is not a visitor.
func TestImpersonationIsNotCounted(t *testing.T) {
	admin := setupAdmins(t, zermelo.DemoSchool+":bkn")
	admin.do("POST", "/api/app/demo", "", map[string]any{})
	other := admin.fresh()
	other.do("POST", "/api/app/accounts", "", map[string]any{"school": "testschool", "token": zermelo.DemoStudentToken})
	_, profiles := admin.do("GET", "/api/app/admin/profiles", "", nil)
	var target string
	for _, p := range profiles["data"].([]any) {
		if m := p.(map[string]any); m["self"] != true {
			target = m["id"].(string)
		}
	}
	if target == "" {
		t.Fatal("no other profile")
	}
	if code, _ := admin.do("POST", "/api/app/admin/profiles/"+target+"/impersonate", "", nil); code != 200 {
		t.Fatalf("impersonate: %d", code)
	}
	admin.track(map[string]any{"type": "view", "visit": "visit-imper-1", "page": "schedule", "new": true}, nil)
	admin.track(map[string]any{"type": "event", "event": "theme", "detail": "dark"}, nil)
	admin.do("POST", "/api/app/admin/stop", "", nil)
	_, body := admin.do("GET", "/api/app/admin/analytics", "", nil)
	totals := data(t, body)["totals"].(map[string]any)
	if totals["visits"] != 0.0 || totals["views"] != 0.0 {
		t.Fatalf("viewing as someone else was counted: %v", totals)
	}
	if e := find(t, list(t, data(t, body), "events"), "name", "theme"); e["total"] != 0.0 {
		t.Fatalf("an event while viewing as someone else was counted: %v", e)
	}
}
