package core

import (
	"context"
	"errors"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/matthiaslubbertsen/melon/internal/analytics"
	"github.com/matthiaslubbertsen/melon/internal/ntfy"
	"github.com/matthiaslubbertsen/melon/internal/secret"
	"github.com/matthiaslubbertsen/melon/internal/store"
	"github.com/matthiaslubbertsen/melon/internal/zermelo"
)

var ams, _ = time.LoadLocation("Europe/Amsterdam")

// at is a time on Tuesday 8 December 2026 in school time.
func at(hm string) time.Time {
	t, err := time.ParseInLocation("2006-01-02 15:04", "2026-12-08 "+hm, ams)
	if err != nil {
		panic(err)
	}
	return t
}

func lesson(id, from, to, subject, room string, period int) Lesson {
	return Lesson{
		ID: id, Instance: "i" + id, Date: "2026-12-08", Start: at(from), End: at(to),
		Period: &Period{From: period, To: period}, Status: "scheduled", Changes: []string{},
		Subjects: []Subject{{Code: strings.ToLower(subject[:3]), Name: subject}}, Locations: []string{room},
		Teachers: []Teacher{{Code: "jan", Name: "Jansen"}},
	}
}

// day is a school day: a break 10:00-10:15 and a free period 11:45-12:30.
func day() []Lesson {
	return []Lesson{
		lesson("1", "08:30", "09:15", "Wiskunde", "112", 1),
		lesson("2", "09:15", "10:00", "Engels", "214", 2),
		lesson("3", "10:15", "11:00", "Biologie", "B1", 3),
		lesson("4", "11:00", "11:45", "Duits", "105", 4),
		lesson("5", "12:30", "13:15", "Geschiedenis", "007", 6),
	}
}

func newPlan(now time.Time, sent map[string]string, kinds ...string) *plan {
	k := map[string]bool{}
	for _, x := range kinds {
		k[x] = true
	}
	return &plan{now: now, lang: "nl", kinds: k, sent: sent, silent: map[string]string{}, accountID: "acc", topic: "melon-test"}
}

func TestBreaks(t *testing.T) {
	ls := day()
	ls = append(ls, Lesson{ID: "x", Date: "2026-12-08", Start: at("13:15"), End: at("14:00"), Status: "cancelled"})
	got := Breaks(ls, "2026-12-08")
	if len(got) != 2 || !got[0].Start.Equal(at("10:00")) || !got[0].End.Equal(at("10:15")) || !got[1].Start.Equal(at("11:45")) || !got[1].End.Equal(at("12:30")) {
		t.Fatalf("breaks: %+v", got)
	}
	if len(Breaks(ls, "2026-12-09")) != 0 {
		t.Fatal("another day has no breaks")
	}
}

func TestChangesStartSilentThenReport(t *testing.T) {
	sent := map[string]string{}
	p := newPlan(at("07:30"), sent, NotifyCancelled, NotifyChanged)
	p.baseline = true
	if out := p.lessons(day()); len(out) != 0 {
		t.Fatalf("getting started sends nothing, got %v", out)
	}
	for k, v := range p.silent {
		sent[k] = v
	}
	if len(sent) != 5 {
		t.Fatalf("all five lessons remembered, got %d", len(sent))
	}

	// Nothing changed: nothing to say.
	p = newPlan(at("07:31"), sent, NotifyCancelled, NotifyChanged)
	if out := p.lessons(day()); len(out) != 0 {
		t.Fatalf("no news, got %v", out)
	}

	// Biologie is cancelled and Duits moves room.
	ls := day()
	ls[2].Status = "cancelled"
	ls[3].Status, ls[3].Changes, ls[3].Locations, ls[3].Previous = "changed", []string{"location"}, []string{"201"}, map[string]string{"location": "105"}
	out := p.lessons(ls)
	if len(out) != 2 {
		t.Fatalf("want a cancellation and a change, got %+v", out)
	}
	c, ch := out[0].msg, out[1].msg
	if c.Title != "Biologie vervalt vandaag" || c.Message != "3e uur, 10:15" || c.Priority != 4 || len(c.Tags) != 0 || !out[0].expire.Equal(at("11:00")) {
		t.Fatalf("cancellation: %+v", c)
	}
	if ch.Title != "Duits vandaag gewijzigd" || ch.Message != "4e uur, 11:00: lokaal 201 (was 105)" {
		t.Fatalf("change: %+v", ch)
	}
	for _, o := range out {
		for k, v := range o.keys {
			sent[k] = v
		}
	}

	// Sent once, not again.
	if out := newPlan(at("07:32"), sent, NotifyCancelled, NotifyChanged).lessons(ls); len(out) != 0 {
		t.Fatalf("sent twice: %v", out)
	}

	// Biologie is back on.
	ls[2].Status = "scheduled"
	out = newPlan(at("07:33"), sent, NotifyCancelled, NotifyChanged).lessons(ls)
	if len(out) != 1 || out[0].msg.Title != "Biologie gaat vandaag toch door" {
		t.Fatalf("back on: %+v", out)
	}
}

func TestChangesWaitAtNightAndSkipThePast(t *testing.T) {
	sent := map[string]string{}
	p := newPlan(at("07:30"), sent, NotifyCancelled)
	p.baseline = true
	p.lessons(day())
	for k, v := range p.silent {
		sent[k] = v
	}
	ls := day()
	ls[0].Status = "cancelled" // already over at 10:30
	ls[4].Status = "cancelled"

	night := newPlan(at("23:00"), sent, NotifyCancelled)
	night.quiet = true
	if out := night.lessons(ls); len(out) != 0 || len(night.silent) != 0 {
		t.Fatalf("night: %v %v", out, night.silent)
	}
	out := newPlan(at("10:30"), sent, NotifyCancelled).lessons(ls)
	if len(out) != 1 || !strings.HasPrefix(out[0].msg.Title, "Geschiedenis") {
		t.Fatalf("only the coming lesson: %+v", out)
	}
}

func TestSeveralCancellationsOneMessage(t *testing.T) {
	sent := map[string]string{}
	p := newPlan(at("07:00"), sent, NotifyCancelled)
	p.baseline = true
	p.lessons(day())
	for k, v := range p.silent {
		sent[k] = v
	}
	ls := day()
	for i := range ls {
		ls[i].Status = "cancelled"
	}
	out := newPlan(at("07:10"), sent, NotifyCancelled).lessons(ls)
	if len(out) != 1 || out[0].msg.Title != "5 lessen vervallen vandaag" || strings.Count(out[0].msg.Message, "\n") != 4 || len(out[0].keys) != 5 {
		t.Fatalf("%+v", out)
	}
}

func TestNextLessonReminder(t *testing.T) {
	sent := map[string]string{"base:acc": "1"}
	if out := newPlan(at("10:09"), sent, NotifyNext).lessons(day()); len(out) != 0 {
		t.Fatalf("too early: %v", out)
	}
	out := newPlan(at("10:10"), sent, NotifyNext).lessons(day())
	if len(out) != 1 || out[0].msg.Title != "Nu B1, Biologie" || out[0].msg.Message != "10:15-11:00" || len(out[0].msg.Tags) != 0 || !out[0].expire.Equal(at("10:15")) {
		t.Fatalf("%+v", out)
	}
	for k, v := range out[0].keys {
		sent[k] = v
	}
	if out := newPlan(at("10:13"), sent, NotifyNext).lessons(day()); len(out) != 0 {
		t.Fatalf("reminded twice: %v", out)
	}
	if out := newPlan(at("10:12"), map[string]string{"base:acc": "1"}, NotifyChanged).lessons(day()); len(out) != 0 {
		t.Fatalf("reminder is off: %v", out)
	}
}

func TestAfterTheBreak(t *testing.T) {
	sent := map[string]string{}
	if out := newPlan(at("10:02"), sent, NotifyBreak).lessons(day()); len(out) != 0 {
		t.Fatalf("too early: %v", out)
	}
	out := newPlan(at("10:03"), sent, NotifyBreak).lessons(day())
	if len(out) != 1 || out[0].msg.Title != "Na de pauze" || out[0].msg.Message != "10:15 B1, Biologie\n11:00 105, Duits" || !out[0].expire.Equal(at("10:15")) {
		t.Fatalf("%+v", out)
	}
	for k, v := range out[0].keys {
		sent[k] = v
	}
	if out := newPlan(at("10:06"), sent, NotifyBreak).lessons(day()); len(out) != 0 {
		t.Fatalf("sent twice: %v", out)
	}
	out = newPlan(at("11:55"), sent, NotifyBreak).lessons(day())
	if len(out) != 1 || out[0].msg.Title != "Na het tussenuur" || out[0].msg.Message != "12:30 007, Geschiedenis" {
		t.Fatalf("free period: %+v", out)
	}
}

// Zermelo hands the same teachers back in another order now and then; that is no change.
func TestTeacherOrderIsNoChange(t *testing.T) {
	ls := day()
	ls[0].Teachers = []Teacher{{Code: "brk"}, {Code: "kgw"}}
	sent := map[string]string{}
	p := newPlan(at("07:00"), sent, NotifyChanged)
	p.baseline = true
	p.lessons(ls)
	for k, v := range p.silent {
		sent[k] = v
	}
	ls[0].Teachers = []Teacher{{Code: "kgw"}, {Code: "brk"}}
	if out := newPlan(at("07:05"), sent, NotifyChanged).lessons(ls); len(out) != 0 {
		t.Fatalf("order only: %+v", out)
	}
}

// Changes are news for today and the next school day only.
func TestChangesOnlyTodayAndNextSchoolDay(t *testing.T) {
	friday := func(hm string) time.Time { return at(hm).AddDate(0, 0, 3) } // Friday 11 December
	on := func(l Lesson, days int) Lesson {
		l.Start, l.End = l.Start.AddDate(0, 0, days), l.End.AddDate(0, 0, days)
		l.Date = l.Start.Format(time.DateOnly)
		l.ID += l.Date
		l.Status = "cancelled"
		return l
	}
	ls := []Lesson{on(day()[0], 3), on(day()[1], 6), on(day()[2], 7)} // Friday, Monday, Tuesday
	out := newPlan(friday("07:00"), map[string]string{}, NotifyCancelled).lessons(ls)
	if len(out) != 2 || out[0].msg.Title != "Wiskunde vervalt vandaag" || out[1].msg.Title != "Engels vervalt op maandag 14 dec" {
		t.Fatalf("%+v", out)
	}
}

func TestAnnouncementsOncePerSchool(t *testing.T) {
	sent := map[string]string{}
	anns := []Announcement{{ID: "1", Title: "Sneeuw", Text: "School dicht", End: at("23:00")}, {ID: "2", Title: "Oud", End: at("07:00")}}
	p := newPlan(at("08:00"), sent, NotifyAnnouncements)
	p.baseline = true
	if out := p.announcements("jfc", anns[1:]); len(out) != 0 {
		t.Fatal("getting started sends nothing")
	}
	for k, v := range p.silent {
		sent[k] = v
	}
	p = newPlan(at("08:00"), sent, NotifyAnnouncements)
	out := p.announcements("jfc", anns)
	if len(out) != 1 || out[0].msg.Title != "Sneeuw" || out[0].msg.Message != "School dicht" {
		t.Fatalf("%+v", out)
	}
	// A second child at the same school does not get it again.
	if again := p.announcements("jfc", anns); len(again) != 0 {
		t.Fatalf("twice: %v", again)
	}
}

func TestDayLabel(t *testing.T) {
	now := at("09:00")
	for date, want := range map[string]string{"2026-12-08": "vandaag", "2026-12-09": "morgen", "2026-12-11": "op vrijdag 11 dec"} {
		if got := dayLabel(date, now, "nl"); got != want {
			t.Errorf("%s: %q, want %q", date, got, want)
		}
	}
	if got := dayLabel("2026-12-11", now, "en"); got != "on Friday 11 Dec" {
		t.Errorf("en: %q", got)
	}
}

type fakePub struct {
	mu      sync.Mutex
	msgs    []ntfy.Message
	deleted []string
	fail    error
}

func (f *fakePub) Delete(_ context.Context, topic, seq string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.deleted = append(f.deleted, topic+"/"+seq)
	return nil
}

func (f *fakePub) Publish(_ context.Context, m ntfy.Message) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.fail != nil {
		return f.fail
	}
	f.msgs = append(f.msgs, m)
	return nil
}

func (f *fakePub) take() []ntfy.Message {
	f.mu.Lock()
	defer f.mu.Unlock()
	out := f.msgs
	f.msgs = nil
	return out
}

// The whole round, through the store and the demo school.
func TestNotifierRoundTrip(t *testing.T) {
	db, err := store.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	box, _ := secret.NewBox([]byte("test-secret-test-secret"))
	svc := &Service{Store: db, Up: zermelo.Demo{Loc: ams}, Cache: zermelo.NewCache(), Box: box, Loc: ams, Demo: true, Usage: NewUsage()}
	pub := &fakePub{}
	n := &Notifier{S: svc, Pub: pub, Server: "https://ntfy.example", Base: "https://melon.example", Now: func() time.Time { return at("09:00") }}
	ctx := context.Background()

	user := secret.ID("usr")
	if err := db.CreateUser(ctx, user); err != nil {
		t.Fatal(err)
	}
	acc := store.Account{ID: secret.ID("acc"), UserID: user, School: "demo", ZermeloUser: "100001", DisplayName: "Daan", Role: "student"}
	if _, err := db.UpsertAccount(ctx, acc, func(id string) []byte { return box.Seal(zermelo.DemoStudentToken, id) }); err != nil {
		t.Fatal(err)
	}

	v, err := n.Settings(ctx, user)
	if err != nil || !v.Available || v.Enabled {
		t.Fatalf("off at first: %+v %v", v, err)
	}
	v, err = n.Enable(ctx, user, acc.ID, "nl")
	if err != nil || !v.Enabled || len(v.Accounts) != 1 || !strings.HasPrefix(v.Topic, "melon-") || len(v.Topic) != 30 || strings.Join(v.Kinds, ",") != "cancelled,changed,announcements,feedback" {
		t.Fatalf("enable: %+v %v", v, err)
	}
	topic := v.Topic
	if v, _ = n.SetKinds(ctx, user, []string{NotifyNext, "nonsense"}, "en"); v.Topic != topic || strings.Join(v.Kinds, ",") != "next" {
		t.Fatalf("changing kinds keeps the topic: %+v", v)
	}
	if _, err := n.SetKinds(ctx, user, DefaultNotifyKinds, "nl"); err != nil {
		t.Fatal(err)
	}

	if err := n.Test(ctx, user); err != nil {
		t.Fatal(err)
	}
	if m := pub.take(); len(m) != 1 || m[0].Topic != topic || m[0].Title != "Melon is verbonden" {
		t.Fatalf("test: %+v", m)
	}

	// The first look only remembers what is there.
	n.Tick(ctx)
	if m := pub.take(); len(m) != 0 {
		t.Fatalf("first tick sent %+v", m)
	}
	sent, _ := db.NotifySent(ctx, user)
	if sent["base:"+acc.ID] == "" {
		t.Fatalf("not started: %v", sent)
	}
	n.Tick(ctx)
	if m := pub.take(); len(m) != 0 {
		t.Fatalf("nothing changed, sent %+v", m)
	}

	// Past notifications come off the phone, on the next tick.
	if err := db.MarkNotifySent(ctx, user, map[string]string{"del:mold": "1", "del:mlater": "99999999999"}); err != nil {
		t.Fatal(err)
	}
	n.Tick(ctx)
	if len(pub.deleted) != 1 || pub.deleted[0] != topic+"/mold" {
		t.Fatalf("deleted %v", pub.deleted)
	}
	if sent, _ := db.NotifySent(ctx, user); sent["del:mold"] != "" || sent["del:mlater"] == "" {
		t.Fatalf("kept %v", sent)
	}

	n.FeedbackReply(ctx, user, "Opgelost!")
	if m := pub.take(); len(m) != 1 || m[0].Message != "Opgelost!" || m[0].Click != "https://melon.example/?push=feedback" {
		t.Fatalf("feedback: %+v", m)
	}

	v, err = n.NewTopic(ctx, user)
	if err != nil || v.Topic == topic {
		t.Fatalf("new topic: %+v %v", v, err)
	}
	if m := pub.take(); len(m) != 1 || m[0].Topic != topic || !strings.Contains(m[0].Title, "vervangen") {
		t.Fatalf("old topic told: %+v", m)
	}

	// The statistics count what went out and what did not, per kind.
	pub.fail = errors.New("ntfy is down")
	n.FeedbackReply(ctx, user, "x")
	pub.fail = nil
	days, err := db.NotifyDays(ctx)
	want := []store.NotifyDay{{Day: "2026-12-08", Kind: NotifyFeedback, Sent: 1, Failed: 1}, {Day: "2026-12-08", Kind: NotifyService, Sent: 2}}
	if err != nil || !slices.Equal(days, want) {
		t.Fatalf("counted %+v %v, want %+v", days, err, want)
	}

	if v, err = n.Disable(ctx, user, acc.ID); err != nil || v.Enabled {
		t.Fatalf("disable: %+v %v", v, err)
	}
	if sent, _ := db.NotifySent(ctx, user); len(sent) != 0 {
		t.Fatalf("forgotten: %v", sent)
	}
	n.FeedbackReply(ctx, user, "x")
	if m := pub.take(); len(m) != 0 {
		t.Fatalf("off sends nothing: %v", m)
	}

	var none *Notifier
	if v, _ := none.Settings(ctx, user); v.Available {
		t.Fatal("no server, not available")
	}
}

func TestPushLink(t *testing.T) {
	lesson := lessonLink("https://melon.example", "acc", day()[0])
	if got, want := pushLink(lesson, NotifyNext), "https://melon.example/?account=acc&day=2026-12-08&lesson=i1&push=next"; got != want {
		t.Errorf("%s, want %s", got, want)
	}
	if got := pushLink("", NotifyNext); got != "" {
		t.Errorf("no link stays no link: %s", got)
	}
	// The browser may report every kind as opened.
	for _, k := range append(slices.Clone(NotifyKinds), NotifyService) {
		if !analytics.ValidEvent(analytics.PushOpen, k) {
			t.Errorf("opening %s is not counted", k)
		}
	}
}

// Only the accounts that are turned on are looked at; they share one topic.
func TestNotifyPerAccount(t *testing.T) {
	db, err := store.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	box, _ := secret.NewBox([]byte("test-secret-test-secret"))
	svc := &Service{Store: db, Up: zermelo.Demo{Loc: ams}, Cache: zermelo.NewCache(), Box: box, Loc: ams, Demo: true, Usage: NewUsage()}
	pub := &fakePub{}
	n := &Notifier{S: svc, Pub: pub, Server: "https://ntfy.example", Now: func() time.Time { return at("09:00") }}
	ctx := context.Background()
	user, other := secret.ID("usr"), secret.ID("usr")
	link := func(user, code string) string {
		id, err := db.UpsertAccount(ctx, store.Account{ID: secret.ID("acc"), UserID: user, School: "demo", ZermeloUser: code, DisplayName: code, Role: "student"},
			func(id string) []byte { return box.Seal(zermelo.DemoStudentToken, id) })
		if err != nil {
			t.Fatal(err)
		}
		return id
	}
	for _, u := range []string{user, other} {
		if err := db.CreateUser(ctx, u); err != nil {
			t.Fatal(err)
		}
	}
	a, b, foreign := link(user, "1"), link(user, "2"), link(other, "3")

	if _, err := n.Enable(ctx, user, foreign, "nl"); err != ErrNotFound {
		t.Fatalf("someone else's account: %v", err)
	}
	if _, err := n.SetKinds(ctx, user, []string{NotifyNext}, "nl"); err == nil {
		t.Fatal("no kinds before an account is on")
	}
	v, err := n.Enable(ctx, user, a, "nl")
	if err != nil || strings.Join(v.Accounts, ",") != a {
		t.Fatalf("only the first: %+v %v", v, err)
	}
	topic := v.Topic
	if _, err := n.SetKinds(ctx, user, []string{NotifyAnnouncements}, "nl"); err != nil {
		t.Fatal(err)
	}
	n.Tick(ctx)
	sent, _ := db.NotifySent(ctx, user)
	if sent["base:"+a] == "" || sent["base:"+b] != "" {
		t.Fatalf("looked at the wrong accounts: %v", sent)
	}

	if v, err = n.Enable(ctx, user, b, "nl"); err != nil || len(v.Accounts) != 2 || v.Topic != topic || strings.Join(v.Kinds, ",") != "announcements" {
		t.Fatalf("the second shares topic and kinds: %+v %v", v, err)
	}
	// Linking an account again keeps its switch.
	if link(user, "2") != b {
		t.Fatal("same account expected")
	}
	n.Tick(ctx)
	if v, err = n.Disable(ctx, user, a); err != nil || strings.Join(v.Accounts, ",") != b || v.Topic != topic {
		t.Fatalf("only the second left: %+v %v", v, err)
	}
	if sent, _ = db.NotifySent(ctx, user); sent["base:"+a] != "" || sent["base:"+b] == "" {
		t.Fatalf("the first starts afresh next time: %v", sent)
	}

	// Unlinking the last account that was on leaves nothing to send for.
	if _, err := n.SetKinds(ctx, user, []string{NotifyFeedback}, "nl"); err != nil {
		t.Fatal(err)
	}
	if err := db.DeleteAccount(ctx, user, b); err != nil {
		t.Fatal(err)
	}
	n.FeedbackReply(ctx, user, "x")
	if m := pub.take(); len(m) != 0 {
		t.Fatalf("off sends nothing: %+v", m)
	}
	if v, err = n.Settings(ctx, user); err != nil || v.Enabled || len(v.Accounts) != 0 {
		t.Fatalf("all off: %+v %v", v, err)
	}
}
