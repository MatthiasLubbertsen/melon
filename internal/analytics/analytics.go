// Package analytics counts how Melon is used, without knowing who uses it:
// page views, visits, and a short list of named events. Counts are kept in
// memory and written to the database in batches, like the schedule usage
// counters, so a busy moment does not turn into a write per request.
package analytics

import (
	"context"
	"net/url"
	"regexp"
	"strings"
	"sync"
	"time"

	"github.com/matthiaslubbertsen/melon/internal/store"
)

// Events counted on the server, where the thing happens (so API and MCP
// users count too).
const (
	HomeworkAdded = "homework_added"
	HomeworkDone  = "homework_done"
	SubjectRename = "subject_renamed"
	FeedbackSent  = "feedback_sent"
)

// ClientEvents are the things only the browser knows about, with the details
// it may report. Anything else is refused, so nobody can fill the table.
var ClientEvents = map[string][]string{
	"theme":    {"dark", "light", "system"},
	"language": {"nl", "en"},
	"search":   {"schedule", "people"},
	// The "New in Melon" dialog came up. Only the browser knows it did: the
	// server cannot tell a dialog that was shown from a profile it quietly
	// marked as caught up.
	"release": {""},
}

// EventOrder is the order events are shown in.
var EventOrder = []string{HomeworkAdded, HomeworkDone, SubjectRename, "search", "release", FeedbackSent, "theme", "language"}

// Pages are the screens a view can be of. The admin dashboard is not counted.
var Pages = []string{"welcome", "schedule", "settings", "docs", "info", "consent"}

// ValidEvent reports whether the browser may report this event and detail.
func ValidEvent(name, detail string) bool {
	for _, d := range ClientEvents[name] {
		if d == detail {
			return true
		}
	}
	return false
}

// ValidPage reports whether a view of this page is counted.
func ValidPage(page string) bool {
	for _, p := range Pages {
		if p == page {
			return true
		}
	}
	return false
}

var sidPattern = regexp.MustCompile(`^[A-Za-z0-9_-]{8,40}$`)

// ValidVisitID reports whether this looks like an id a browser made up.
func ValidVisitID(id string) bool { return sidPattern.MatchString(id) }

// MaxVisitSeconds caps what one visit can claim to have been open for.
const MaxVisitSeconds = 4 * 3600

// maxPending bounds the memory a flood of made-up visits can take.
const maxPending = 50000

type viewKey struct {
	hour int64
	page string
}

type eventKey struct{ day, name, detail string }

// pending is what a visit gained since the last flush. init is set when the
// visit began in this batch.
type pending struct {
	init  *store.WebVisit
	pages int
	secs  int
	last  int64
}

type Tracker struct {
	mu     sync.Mutex
	views  map[viewKey]int64
	events map[eventKey]int64
	visits map[string]*pending
}

func New() *Tracker {
	return &Tracker{views: map[viewKey]int64{}, events: map[eventKey]int64{}, visits: map[string]*pending{}}
}

// Event counts one thing that happened on a local day (YYYY-MM-DD).
func (t *Tracker) Event(day, name, detail string) {
	if t == nil {
		return
	}
	t.mu.Lock()
	defer t.mu.Unlock()
	t.events[eventKey{day, name, detail}]++
}

// View counts a page view and adds it to its visit. start is set on the
// first view of a visit and says who it is from.
func (t *Tracker) View(now time.Time, id, page string, secs int, start *store.WebVisit) {
	if t == nil {
		return
	}
	t.mu.Lock()
	defer t.mu.Unlock()
	t.views[viewKey{now.Unix() / 3600 * 3600, page}]++
	p := t.visit(id)
	if p == nil {
		return
	}
	if start != nil && p.init == nil {
		v := *start
		p.init = &v
	}
	p.pages++
	p.note(now, secs)
}

// Ping adds the time a visit has been open for, as the browser counted it.
func (t *Tracker) Ping(now time.Time, id string, secs int) {
	if t == nil {
		return
	}
	t.mu.Lock()
	defer t.mu.Unlock()
	if p := t.visit(id); p != nil {
		p.note(now, secs)
	}
}

func (t *Tracker) visit(id string) *pending {
	p := t.visits[id]
	if p == nil {
		if len(t.visits) >= maxPending {
			return nil
		}
		p = &pending{}
		t.visits[id] = p
	}
	return p
}

func (p *pending) note(now time.Time, secs int) {
	secs = max(0, min(secs, MaxVisitSeconds))
	p.secs = max(p.secs, secs)
	p.last = max(p.last, now.Unix())
}

// Flush writes what was counted since the last flush. What cannot be written
// is kept for the next try.
func (t *Tracker) Flush(ctx context.Context, st *store.Store) error {
	if t == nil {
		return nil
	}
	t.mu.Lock()
	views, events, visits := t.views, t.events, t.visits
	t.views, t.events, t.visits = map[viewKey]int64{}, map[eventKey]int64{}, map[string]*pending{}
	t.mu.Unlock()

	var firstErr error
	fail := func(err error) {
		if firstErr == nil {
			firstErr = err
		}
	}
	for k, n := range views {
		if err := st.AddViews(ctx, k.hour, k.page, n); err != nil {
			fail(err)
			t.mu.Lock()
			t.views[k] += n
			t.mu.Unlock()
		}
	}
	for k, n := range events {
		if err := st.AddEvents(ctx, k.day, k.name, k.detail, n); err != nil {
			fail(err)
			t.mu.Lock()
			t.events[k] += n
			t.mu.Unlock()
		}
	}
	for id, p := range visits {
		var err error
		if p.init != nil {
			err = st.StartVisit(ctx, *p.init, p.pages, p.secs, p.last)
		} else {
			err = st.ContinueVisit(ctx, id, p.pages, p.secs, p.last)
		}
		if err != nil {
			fail(err)
			t.mu.Lock()
			if back := t.visits[id]; back != nil {
				if back.init == nil {
					back.init = p.init
				}
				back.pages += p.pages
				back.secs = max(back.secs, p.secs)
				back.last = max(back.last, p.last)
			} else {
				t.visits[id] = p
			}
			t.mu.Unlock()
		}
	}
	return firstErr
}

// ---- what a request says about its sender ----

var botPattern = regexp.MustCompile(`(?i)bot\b|bot/|crawl|spider|slurp|headless|lighthouse|preview|facebookexternalhit|curl/|wget/|python-requests|go-http-client|httpclient|monitor|uptime|pingdom|scrapy`)

// IsBot reports whether a user agent is a crawler or script. They are not
// counted: they are not people.
func IsBot(ua string) bool { return ua == "" || botPattern.MatchString(ua) }

// Agent is what was read from a user agent.
type Agent struct{ Device, Browser, OS string }

// ParseAgent reads the device kind, browser and operating system from a user
// agent. touch is true when the browser says the screen is a touch screen,
// which is how an iPad that claims to be a Mac gives itself away.
func ParseAgent(ua string, touch bool) Agent {
	has := func(s ...string) bool {
		for _, x := range s {
			if strings.Contains(ua, x) {
				return true
			}
		}
		return false
	}
	var a Agent
	switch {
	case has("iPhone", "iPod"):
		a.OS = "iOS"
	case has("iPad"):
		a.OS = "iPadOS"
	case has("Android"):
		a.OS = "Android"
	case has("CrOS"):
		a.OS = "ChromeOS"
	case has("Windows"):
		a.OS = "Windows"
	case has("Macintosh", "Mac OS X"):
		a.OS = "macOS"
		if touch {
			a.OS = "iPadOS"
		}
	case has("Linux", "X11"):
		a.OS = "Linux"
	default:
		a.OS = "Other"
	}
	switch {
	case has("Edg/", "EdgA/", "EdgiOS/"):
		a.Browser = "Edge"
	case has("OPR/", "Opera"):
		a.Browser = "Opera"
	case has("SamsungBrowser"):
		a.Browser = "Samsung Internet"
	case has("Firefox/", "FxiOS/"):
		a.Browser = "Firefox"
	case has("Chrome/", "CriOS/"):
		a.Browser = "Chrome"
	case has("Safari/"):
		a.Browser = "Safari"
	default:
		a.Browser = "Other"
	}
	switch {
	case a.OS == "iPadOS":
		a.Device = "tablet"
	case a.OS == "iOS":
		a.Device = "mobile"
	case a.OS == "Android":
		// Chrome on a phone says "Mobile", on a tablet it does not.
		a.Device = "tablet"
		if has("Mobile") {
			a.Device = "mobile"
		}
	case has("Mobile", "Tablet"):
		a.Device = "mobile"
	default:
		a.Device = "desktop"
	}
	return a
}

var labelPattern = regexp.MustCompile(`[^a-z0-9._-]+`)

// Referrer turns what a visit says it came from into a host name (a link
// from another site) or a short label (a ?ref=poster in the address). Links
// from Melon itself, and anything unusable, count as direct: "".
func Referrer(raw, ownHost string) string {
	raw = strings.TrimSpace(raw)
	if raw == "" || len(raw) > 300 {
		return ""
	}
	if !strings.Contains(raw, "://") {
		if strings.Contains(raw, ":") {
			return "" // javascript:, data: and the like
		}
		label := strings.Trim(labelPattern.ReplaceAllString(strings.ToLower(raw), "-"), "-")
		if len(label) > 40 {
			label = label[:40]
		}
		return label
	}
	u, err := url.Parse(raw)
	if err != nil || u.Hostname() == "" {
		return ""
	}
	host := strings.TrimPrefix(strings.ToLower(u.Hostname()), "www.")
	if own := strings.TrimPrefix(strings.ToLower(hostOnly(ownHost)), "www."); host == own {
		return ""
	}
	if u.Scheme == "android-app" {
		return "app:" + host
	}
	return host
}

func hostOnly(h string) string {
	if u, err := url.Parse("//" + h); err == nil && u.Hostname() != "" {
		return u.Hostname()
	}
	return h
}

var countryPattern = regexp.MustCompile(`^[A-Za-z]{2}$`)

// Country reads an ISO 3166-1 alpha-2 code from a header value a proxy
// added. "" for anything that is not a country: Cloudflare's XX (unknown)
// and T1 (Tor) among them.
func Country(v string) string {
	v = strings.TrimSpace(v)
	if !countryPattern.MatchString(v) {
		return ""
	}
	v = strings.ToUpper(v)
	if v == "XX" || v == "ZZ" {
		return ""
	}
	return v
}
