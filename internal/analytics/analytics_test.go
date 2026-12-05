package analytics

import (
	"context"
	"testing"
	"time"

	"github.com/matthiaslubbertsen/melon/internal/store"
)

func TestParseAgent(t *testing.T) {
	for _, c := range []struct {
		name, ua                string
		touch                   bool
		device, browser, system string
	}{
		{"chrome windows", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36", false, "desktop", "Chrome", "Windows"},
		{"edge windows", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36 Edg/126.0.0.0", false, "desktop", "Edge", "Windows"},
		{"firefox linux", "Mozilla/5.0 (X11; Linux x86_64; rv:127.0) Gecko/20100101 Firefox/127.0", false, "desktop", "Firefox", "Linux"},
		{"safari mac", "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15", false, "desktop", "Safari", "macOS"},
		{"safari iphone", "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1", true, "mobile", "Safari", "iOS"},
		{"chrome ios", "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/126.0.6478.153 Mobile/15E148 Safari/604.1", true, "mobile", "Chrome", "iOS"},
		{"chrome android phone", "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36", true, "mobile", "Chrome", "Android"},
		{"chrome android tablet", "Mozilla/5.0 (Linux; Android 13; SM-X710) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36", true, "tablet", "Chrome", "Android"},
		{"samsung internet", "Mozilla/5.0 (Linux; Android 14; SM-S911B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/25.0 Chrome/121.0.0.0 Mobile Safari/537.36", true, "mobile", "Samsung Internet", "Android"},
		{"ipad as mac", "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15", true, "tablet", "Safari", "iPadOS"},
		{"ipad", "Mozilla/5.0 (iPad; CPU OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1", true, "tablet", "Safari", "iPadOS"},
		{"chromebook", "Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36", false, "desktop", "Chrome", "ChromeOS"},
	} {
		a := ParseAgent(c.ua, c.touch)
		if a.Device != c.device || a.Browser != c.browser || a.OS != c.system {
			t.Errorf("%s: got %+v, want %s/%s/%s", c.name, a, c.device, c.browser, c.system)
		}
	}
}

func TestIsBot(t *testing.T) {
	for _, ua := range []string{"", "Googlebot/2.1 (+http://www.google.com/bot.html)", "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/126.0.0.0 Safari/537.36", "curl/8.5.0", "python-requests/2.31", "Slackbot-LinkExpanding 1.0", "Mozilla/5.0 (compatible; bingbot/2.0)"} {
		if !IsBot(ua) {
			t.Errorf("%q is not a bot?", ua)
		}
	}
	for _, ua := range []string{
		"Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
		"Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1",
	} {
		if IsBot(ua) {
			t.Errorf("%q is a bot?", ua)
		}
	}
}

func TestReferrer(t *testing.T) {
	for in, want := range map[string]string{
		"":                                     "",
		"https://www.google.com/":              "google.com",
		"https://t.co/abc?x=1":                 "t.co",
		"https://melon.example.com/settings":   "", // Melon itself
		"android-app://com.google.android.gm/": "app:com.google.android.gm",
		"Poster":                               "poster",
		"school newsletter!":                   "school-newsletter",
		"javascript:alert(1)":                  "",
		"https://":                             "",
	} {
		if got := Referrer(in, "melon.example.com:8080"); got != want {
			t.Errorf("Referrer(%q) = %q, want %q", in, got, want)
		}
	}
	if got := Referrer("https://melon.example.com/", "melon.example.com"); got != "" {
		t.Errorf("own host without port: %q", got)
	}
	if got := Referrer(string(make([]byte, 400)), "x"); got != "" {
		t.Errorf("long referrer kept: %q", got)
	}
}

func TestCountry(t *testing.T) {
	for in, want := range map[string]string{"nl": "NL", " DE ": "DE", "XX": "", "": "", "NLD": "", "1": "", "ZZ": ""} {
		if got := Country(in); got != want {
			t.Errorf("Country(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestValidation(t *testing.T) {
	if !ValidEvent("theme", "dark") || ValidEvent("theme", "purple") || ValidEvent("homework_added", "") || ValidEvent("nope", "") {
		t.Fatal("event whitelist")
	}
	if !ValidPage("schedule") || ValidPage("admin") || ValidPage("../etc") {
		t.Fatal("page whitelist")
	}
	if !ValidVisitID("a1B2c3D4e5") || ValidVisitID("short") || ValidVisitID("has space in it!") {
		t.Fatal("visit id")
	}
}

// Counts from several requests are merged into one write, and a visit that
// began in an earlier flush keeps growing.
func TestTrackerFlush(t *testing.T) {
	db, err := store.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	ctx := context.Background()
	tr := New()
	now := time.Now()
	start := &store.WebVisit{ID: "visit-0001", Started: now.Unix(), Entry: "schedule", Referrer: "poster", Country: "NL", Device: "mobile", Browser: "Safari", OS: "iOS"}
	tr.View(now, "visit-0001", "schedule", 0, start)
	tr.View(now, "visit-0001", "settings", 20, nil)
	tr.Ping(now, "visit-0001", 45)
	tr.Event(now.Format(time.DateOnly), HomeworkAdded, "")
	tr.Event(now.Format(time.DateOnly), HomeworkAdded, "")
	if err := tr.Flush(ctx, db); err != nil {
		t.Fatal(err)
	}
	// Later: a ping and a view for the same visit, and a ping for one nobody knows.
	tr.Ping(now.Add(time.Minute), "visit-0001", 90)
	tr.View(now.Add(time.Minute), "visit-0001", "schedule", 90, nil)
	tr.Ping(now, "visit-gone1", 500)
	if err := tr.Flush(ctx, db); err != nil {
		t.Fatal(err)
	}

	since := now.Add(-time.Hour).Unix()
	if visits, pages, secs, _ := db.VisitTotals(ctx, since); visits != 1 || pages != 3 || secs != 90 {
		t.Fatalf("visit totals: %d visits, %d pages, %d secs", visits, pages, secs)
	}
	if by, _ := db.VisitsBy(ctx, "country", since); len(by) != 1 || by[0].Key != "NL" {
		t.Fatalf("by country: %v", by)
	}
	views, _ := db.ViewsSince(ctx, since)
	total := map[string]int64{}
	for _, v := range views {
		total[v.Page] += v.Views
	}
	if total["schedule"] != 2 || total["settings"] != 1 {
		t.Fatalf("views: %v", total)
	}
	ev, _ := db.EventsSince(ctx, now.AddDate(0, 0, -1).Format(time.DateOnly))
	if len(ev) != 1 || ev[0].Name != HomeworkAdded || ev[0].N != 2 {
		t.Fatalf("events: %v", ev)
	}
	// Nil trackers count nothing and do not panic.
	var none *Tracker
	none.Event("2026-01-01", "x", "")
	none.View(now, "x", "y", 0, nil)
	none.Ping(now, "x", 1)
	if err := none.Flush(ctx, db); err != nil {
		t.Fatal(err)
	}
}

func TestPendingIsBounded(t *testing.T) {
	tr := New()
	now := time.Now()
	for i := 0; i < maxPending+10; i++ {
		tr.Ping(now, string(rune('a'+i%26))+time.Duration(i).String(), 1)
	}
	if len(tr.visits) > maxPending {
		t.Fatalf("%d pending visits", len(tr.visits))
	}
}
