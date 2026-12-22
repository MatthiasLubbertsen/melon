package core

import (
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"net/url"
	"slices"
	"sort"
	"strings"
	"time"

	"github.com/matthiaslubbertsen/melon/internal/ntfy"
	"github.com/matthiaslubbertsen/melon/internal/store"
)

// Push notifications through ntfy. A profile has one topic, a long random
// secret: whoever knows it can read what is sent there. Each linked account is
// turned on or off by itself. Melon only ever publishes; people subscribe in
// the ntfy app.

// The kinds of notification a profile can turn on.
const (
	NotifyAnnouncements = "announcements" // a new announcement from the school
	NotifyFeedback      = "feedback"      // an admin answered the profile's feedback
	NotifyCancelled     = "cancelled"     // a lesson is cancelled (or back on)
	NotifyChanged       = "changed"       // a lesson moved: room, teacher, time, group
	NotifyNext          = "next"          // 5 minutes before a lesson: where it is
	NotifyBreak         = "break"         // 3 minutes into a break: what comes after it
)

// NotifyService is what the statistics count test notifications and the
// message about a replaced topic as. Nobody can turn it off.
const NotifyService = "service"

// NotifyKinds lists every kind, in the order the settings show them.
var NotifyKinds = []string{NotifyCancelled, NotifyChanged, NotifyNext, NotifyBreak, NotifyAnnouncements, NotifyFeedback}

// DefaultNotifyKinds is what a profile gets when it turns notifications on.
// The reminders during the day are opt-in: they are a lot of notifications.
var DefaultNotifyKinds = []string{NotifyCancelled, NotifyChanged, NotifyAnnouncements, NotifyFeedback}

// Notifications about the day go away by themselves once they are no longer
// true: a reminder when its lesson starts, the after-the-break list when the
// break ends, a change when its lesson is over. Announcements and feedback
// replies stay.
const (
	nextLead   = 5 * time.Minute  // a lesson reminder comes this long before it starts
	breakDelay = 3 * time.Minute  // the after-the-break list comes this long into a break
	minBreak   = 10 * time.Minute // a shorter gap between lessons is changing rooms
	// The schedule the poller works from may be this old.
	notifyMaxAge = 5 * time.Minute
	// Days read ahead, today included: enough to find the next school day
	// after a weekend. Changes are only reported for today and that day.
	notifyDays = 4
	// No news about changes or announcements between these hours; it waits
	// for the morning. Reminders follow the lessons, which are in the day.
	quietFrom, quietUntil = 22, 7
)

// Publisher sends notifications and takes them back. *ntfy.Client is one.
type Publisher interface {
	Publish(ctx context.Context, m ntfy.Message) error
	Delete(ctx context.Context, topic, sequenceID string) error
}

// Notifier sends a profile's notifications. A nil *Notifier means the
// server has no ntfy configured; every method then does nothing.
type Notifier struct {
	S   *Service
	Pub Publisher
	// Server is the ntfy address people subscribe to, without a trailing slash.
	Server string
	// Base is Melon's own origin, for the links in notifications. Empty
	// sends no links.
	Base string
	// Now is the clock; nil means time.Now.
	Now func() time.Time
}

func (n *Notifier) now() time.Time {
	if n.Now != nil {
		return n.Now().In(n.S.Loc)
	}
	return time.Now().In(n.S.Loc)
}

// NotifyView is what the settings page shows.
type NotifyView struct {
	// Available is false when the server has no ntfy configured.
	Available bool `json:"available"`
	// Enabled is whether any account has notifications on.
	Enabled bool `json:"enabled"`
	// Accounts are the ids of the accounts that have them on.
	Accounts []string `json:"accounts"`
	Server   string   `json:"server"`
	Topic    string   `json:"topic,omitempty"`
	Kinds    []string `json:"kinds"`
	AllKinds []string `json:"allKinds"`
}

var ErrNotifyOff = Errf(http.StatusNotFound, "notifications_unavailable", "This server does not send notifications.")

func notifyContext(userID string) string { return "ntfy:" + userID }

// newTopic makes a topic that cannot be guessed: about 124 random bits.
func newTopic() string {
	const alphabet = "abcdefghijklmnopqrstuvwxyz0123456789"
	buf := make([]byte, 24)
	if _, err := rand.Read(buf); err != nil {
		panic(err)
	}
	for i, b := range buf {
		buf[i] = alphabet[int(b)%len(alphabet)]
	}
	return "melon-" + string(buf)
}

func cleanKinds(kinds []string) []string {
	out := []string{}
	for _, k := range NotifyKinds {
		if slices.Contains(kinds, k) {
			out = append(out, k)
		}
	}
	return out
}

func notifyLang(lang string) string {
	if lang == "en" {
		return "en"
	}
	return "nl"
}

// Settings returns the profile's notification settings.
func (n *Notifier) Settings(ctx context.Context, userID string) (NotifyView, error) {
	if n == nil {
		return NotifyView{Accounts: []string{}, Kinds: []string{}, AllKinds: NotifyKinds}, nil
	}
	v := NotifyView{Available: true, Accounts: []string{}, Server: n.Server, Kinds: []string{}, AllKinds: NotifyKinds}
	set, err := n.S.Store.NotifySettings(ctx, userID)
	if errors.Is(err, store.ErrNotFound) {
		return v, nil
	} else if err != nil {
		return v, err
	}
	topic, err := n.S.Box.Open(set.TopicEnc, notifyContext(userID))
	if err != nil {
		return v, err
	}
	on, err := n.accountsOn(ctx, userID)
	if err != nil {
		return v, err
	}
	for _, a := range on {
		v.Accounts = append(v.Accounts, a.ID)
	}
	v.Enabled, v.Topic, v.Kinds = len(on) > 0, topic, cleanKinds(set.Kinds)
	return v, nil
}

// Enable turns on one account's notifications. The first account makes the
// profile's topic, with the default kinds; the others share it.
func (n *Notifier) Enable(ctx context.Context, userID, accountID, lang string) (NotifyView, error) {
	if n == nil {
		return NotifyView{}, ErrNotifyOff
	}
	if err := n.owns(ctx, userID, accountID); err != nil {
		return NotifyView{}, err
	}
	var enc []byte
	kinds := DefaultNotifyKinds
	if set, err := n.S.Store.NotifySettings(ctx, userID); errors.Is(err, store.ErrNotFound) {
		enc = n.S.Box.Seal(newTopic(), notifyContext(userID))
	} else if err != nil {
		return NotifyView{}, err
	} else {
		kinds = set.Kinds
	}
	if err := n.S.Store.SetNotifySettings(ctx, userID, enc, kinds, notifyLang(lang)); err != nil {
		return NotifyView{}, err
	}
	if err := n.S.Store.SetAccountNotify(ctx, userID, accountID, true); err != nil {
		return NotifyView{}, err
	}
	return n.Settings(ctx, userID)
}

// SetKinds changes which kinds are sent, for all the profile's accounts that
// have notifications on.
func (n *Notifier) SetKinds(ctx context.Context, userID string, kinds []string, lang string) (NotifyView, error) {
	v, err := n.Settings(ctx, userID)
	if err != nil {
		return v, err
	}
	if !v.Available {
		return v, ErrNotifyOff
	}
	if !v.Enabled {
		return v, Errf(http.StatusConflict, "notifications_off", "Turn notifications on first.")
	}
	if err := n.S.Store.SetNotifySettings(ctx, userID, nil, cleanKinds(kinds), notifyLang(lang)); err != nil {
		return v, err
	}
	return n.Settings(ctx, userID)
}

// owns checks that the account is the profile's.
func (n *Notifier) owns(ctx context.Context, userID, accountID string) error {
	_, err := n.S.Store.Account(ctx, userID, accountID)
	if errors.Is(err, store.ErrNotFound) {
		return ErrNotFound
	}
	return err
}

// NewTopic replaces the profile's topic, for when it got out. The old topic
// gets one last message saying so, then nothing more.
func (n *Notifier) NewTopic(ctx context.Context, userID string) (NotifyView, error) {
	old, err := n.Settings(ctx, userID)
	if err != nil {
		return old, err
	}
	if !old.Available {
		return old, ErrNotifyOff
	}
	if !old.Enabled {
		return old, Errf(http.StatusConflict, "notifications_off", "Turn notifications on first.")
	}
	set, err := n.S.Store.NotifySettings(ctx, userID)
	if err != nil {
		return old, err
	}
	if err := n.S.Store.SetNotifySettings(ctx, userID, n.S.Box.Seal(newTopic(), notifyContext(userID)), set.Kinds, set.Lang); err != nil {
		return old, err
	}
	l := set.Lang
	n.publish(ctx, NotifyService, ntfy.Message{
		Topic:   old.Topic,
		Title:   tr(l, "Dit onderwerp is vervangen", "This topic was replaced"),
		Message: tr(l, "Melon stuurt hier niets meer heen. Abonneer je opnieuw vanuit de instellingen in Melon.", "Melon sends nothing here anymore. Subscribe again from the settings in Melon."),
		Click:   n.Base,
	})
	return n.Settings(ctx, userID)
}

// Disable turns off one account's notifications. With the last one the topic
// is forgotten.
func (n *Notifier) Disable(ctx context.Context, userID, accountID string) (NotifyView, error) {
	if n == nil {
		return NotifyView{}, ErrNotifyOff
	}
	if err := n.owns(ctx, userID, accountID); err != nil {
		return NotifyView{}, err
	}
	if err := n.S.Store.SetAccountNotify(ctx, userID, accountID, false); err != nil {
		return NotifyView{}, err
	}
	// Turned on again later, the account starts afresh: what changed in the
	// meantime is not news.
	if err := n.S.Store.ForgetNotifySent(ctx, userID, []string{"base:" + accountID}); err != nil {
		return NotifyView{}, err
	}
	on, err := n.accountsOn(ctx, userID)
	if err != nil {
		return NotifyView{}, err
	}
	if len(on) == 0 {
		if err := n.S.Store.DeleteNotify(ctx, userID); err != nil {
			return NotifyView{}, err
		}
	}
	return n.Settings(ctx, userID)
}

// accountsOn lists the profile's accounts that have notifications on.
func (n *Notifier) accountsOn(ctx context.Context, userID string) ([]store.Account, error) {
	rows, err := n.S.Store.Accounts(ctx, userID)
	if err != nil {
		return nil, err
	}
	return slices.DeleteFunc(rows, func(a store.Account) bool { return !a.Notify }), nil
}

// Test sends a notification right now, to check the subscription works.
func (n *Notifier) Test(ctx context.Context, userID string) error {
	v, err := n.Settings(ctx, userID)
	if err != nil {
		return err
	}
	if !v.Available {
		return ErrNotifyOff
	}
	if !v.Enabled {
		return Errf(http.StatusConflict, "notifications_off", "Turn notifications on first.")
	}
	set, err := n.S.Store.NotifySettings(ctx, userID)
	if err != nil {
		return err
	}
	l := set.Lang
	err = n.send(ctx, NotifyService, ntfy.Message{
		Topic:   v.Topic,
		Title:   tr(l, "Melon is verbonden", "Melon is connected"),
		Message: tr(l, "Zo zien meldingen van Melon eruit.", "This is what notifications from Melon look like."),
		Click:   n.Base,
	})
	if err != nil {
		slog.Warn("cannot send test notification", "err", err)
		return Errf(http.StatusBadGateway, "notifications_failed", "The notification server did not take the message. Try again later.")
	}
	return nil
}

// FeedbackReply tells the profile an admin answered its feedback.
func (n *Notifier) FeedbackReply(ctx context.Context, userID, text string) {
	if n == nil {
		return
	}
	set, err := n.S.Store.NotifySettings(ctx, userID)
	if err != nil || !slices.Contains(set.Kinds, NotifyFeedback) {
		return
	}
	// The accounts that had notifications on may have been unlinked since.
	if on, err := n.accountsOn(ctx, userID); err != nil || len(on) == 0 {
		return
	}
	topic, err := n.S.Box.Open(set.TopicEnc, notifyContext(userID))
	if err != nil {
		return
	}
	l := set.Lang
	n.publish(ctx, NotifyFeedback, ntfy.Message{
		Topic:   topic,
		Title:   tr(l, "Antwoord op je feedback", "Reply to your feedback"),
		Message: clip(text, 500),
		Click:   n.Base,
	})
}

// send publishes a notification and counts it for the admin statistics.
func (n *Notifier) send(ctx context.Context, kind string, m ntfy.Message) error {
	m.Click = pushLink(m.Click, kind)
	err := n.Pub.Publish(ctx, m)
	// Count it even when time ran out while sending.
	if cerr := n.S.Store.CountNotify(context.WithoutCancel(ctx), n.now().Format(time.DateOnly), kind, err == nil); cerr != nil {
		slog.Warn("cannot count notification", "err", cerr)
	}
	return err
}

// pushLink marks a link into Melon with the kind of notification it is on.
// The web app counts it as opened and takes the mark off the address.
func pushLink(link, kind string) string {
	u, err := url.Parse(link)
	if link == "" || err != nil {
		return link
	}
	if u.Path == "" {
		u.Path = "/"
	}
	q := u.Query()
	q.Set("push", kind)
	u.RawQuery = q.Encode()
	return u.String()
}

func (n *Notifier) publish(ctx context.Context, kind string, m ntfy.Message) bool {
	if err := n.send(ctx, kind, m); err != nil {
		slog.Warn("cannot send notification", "err", err)
		return false
	}
	return true
}

// ---- the poller ----

// Run checks every profile with notifications once a minute until ctx ends.
func (n *Notifier) Run(ctx context.Context) {
	if n == nil {
		return
	}
	tick := time.NewTicker(time.Minute)
	defer tick.Stop()
	lastSweep := time.Time{}
	for {
		run, cancel := context.WithTimeout(ctx, 55*time.Second)
		n.Tick(run)
		cancel()
		if time.Since(lastSweep) > 24*time.Hour {
			if err := n.S.Store.SweepNotifySent(ctx, 21*24*time.Hour); err != nil {
				slog.Warn("cannot sweep sent notifications", "err", err)
			}
			lastSweep = time.Now()
		}
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
		}
	}
}

// Tick checks every profile once.
func (n *Notifier) Tick(ctx context.Context) {
	all, err := n.S.Store.AllNotifySettings(ctx)
	if err != nil {
		slog.Warn("cannot list notification settings", "err", err)
		return
	}
	for _, set := range all {
		if ctx.Err() != nil {
			return
		}
		n.tickUser(ctx, set)
	}
}

// outgoing is a notification with the keys to remember once it is sent.
type outgoing struct {
	kind string // one of NotifyKinds
	msg  ntfy.Message
	keys map[string]string
	// expire is when to take it off the phone again; zero keeps it.
	expire time.Time
}

func (n *Notifier) tickUser(ctx context.Context, set store.NotifySettings) {
	kinds := map[string]bool{}
	for _, k := range set.Kinds {
		kinds[k] = true
	}
	topic, err := n.S.Box.Open(set.TopicEnc, notifyContext(set.UserID))
	if err != nil {
		return
	}
	sent, err := n.S.Store.NotifySent(ctx, set.UserID)
	if err != nil {
		return
	}
	now := n.now()
	n.expire(ctx, set.UserID, topic, sent, now)
	if !kinds[NotifyCancelled] && !kinds[NotifyChanged] && !kinds[NotifyNext] && !kinds[NotifyBreak] && !kinds[NotifyAnnouncements] {
		return
	}
	rows, err := n.accountsOn(ctx, set.UserID)
	if err != nil {
		return
	}
	var accounts []store.Account
	for _, a := range rows {
		// A parent's own account has no schedule; their children's do.
		if a.Role == "parent" && a.OwnerCode == "" {
			continue
		}
		accounts = append(accounts, a)
	}
	quiet := now.Hour() >= quietFrom || now.Hour() < quietUntil
	silent := map[string]string{}
	var out []outgoing
	for _, a := range accounts {
		p := Principal{UserID: set.UserID, Kind: "notify", AccountIDs: []string{a.ID}}
		pl := plan{
			now: now, lang: set.Lang, kinds: kinds, sent: sent, silent: silent,
			baseline: sent["base:"+a.ID] == "", quiet: quiet,
			accountID: a.ID, base: n.Base, topic: topic,
		}
		if len(accounts) > 1 {
			pl.prefix = a.DisplayName
			if a.Nickname != "" {
				pl.prefix = a.Nickname
			}
		}
		ok := true
		if kinds[NotifyCancelled] || kinds[NotifyChanged] || kinds[NotifyNext] || kinds[NotifyBreak] {
			today := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, n.S.Loc)
			sched, err := n.S.Schedule(ctx, p, a.ID, ScheduleQuery{From: today, To: today.AddDate(0, 0, notifyDays-1), Lang: set.Lang, MaxAge: notifyMaxAge})
			if err != nil {
				slog.Debug("notifications: no schedule", "account", a.ID, "err", err)
				ok = false
			} else {
				out = append(out, pl.lessons(sched.Lessons)...)
			}
		}
		if kinds[NotifyAnnouncements] {
			anns, _, err := n.S.Announcements(ctx, p, a.ID)
			if err != nil {
				ok = false
			} else {
				out = append(out, pl.announcements(a.School, anns)...)
			}
		}
		// Getting started: what is already there is not news.
		if ok && pl.baseline {
			silent["base:"+a.ID] = "1"
		}
	}
	for i, o := range out {
		if !o.expire.IsZero() {
			// Unique per notification, so a new one never replaces an older one.
			o.msg.SequenceID = fmt.Sprintf("m%x%x", now.UnixNano(), i)
		}
		if n.publish(ctx, o.kind, o.msg) {
			for k, v := range o.keys {
				silent[k] = v
			}
			if o.msg.SequenceID != "" {
				silent["del:"+o.msg.SequenceID] = fmt.Sprint(o.expire.Unix())
			}
		}
	}
	if err := n.S.Store.MarkNotifySent(ctx, set.UserID, silent); err != nil {
		slog.Warn("cannot remember sent notifications", "err", err)
	}
}

// expire takes notifications off the phone once they are past. One that
// cannot be deleted for a day is given up on.
func (n *Notifier) expire(ctx context.Context, userID, topic string, sent map[string]string, now time.Time) {
	var done []string
	for k, v := range sent {
		seq, ok := strings.CutPrefix(k, "del:")
		if !ok {
			continue
		}
		var at int64
		fmt.Sscan(v, &at)
		if at > now.Unix() {
			continue
		}
		if err := n.Pub.Delete(ctx, topic, seq); err != nil && now.Unix()-at < 24*3600 {
			slog.Warn("cannot delete notification", "err", err)
			continue
		}
		done = append(done, k)
	}
	if err := n.S.Store.ForgetNotifySent(ctx, userID, done); err != nil {
		slog.Warn("cannot forget deleted notifications", "err", err)
	}
}

// plan decides, for one account at one moment, what to send. It only reads
// sent; keys it handled without sending go into silent.
type plan struct {
	now      time.Time
	lang     string
	kinds    map[string]bool
	sent     map[string]string
	silent   map[string]string
	baseline bool // first look at this account: remember everything, send nothing
	quiet    bool // night: changes and announcements wait
	// prefix names the account in titles when several have notifications on.
	prefix    string
	accountID string
	base      string
	topic     string
}

func (p *plan) title(s string) string {
	if p.prefix != "" {
		return p.prefix + ": " + s
	}
	return s
}

func (p *plan) link(l Lesson) string {
	if p.base == "" {
		return ""
	}
	return lessonLink(p.base, p.accountID, l)
}

func (p *plan) lessons(lessons []Lesson) []outgoing {
	var out []outgoing
	if !p.quiet || p.baseline {
		out = append(out, p.changes(lessons)...)
	}
	if !p.baseline {
		out = append(out, p.next(lessons)...)
		out = append(out, p.breaks(lessons)...)
	}
	return out
}

// lessonState is what a change is measured against.
// Zermelo does not keep the order of teachers or rooms, so they are sorted:
// the same lesson in another order is no change.
func lessonState(l Lesson) string {
	codes := make([]string, len(l.Teachers))
	for i, t := range l.Teachers {
		codes[i] = t.Code
	}
	rooms := slices.Clone(l.Locations)
	changes := slices.Clone(l.Changes)
	slices.Sort(codes)
	slices.Sort(rooms)
	slices.Sort(changes)
	return strings.Join([]string{l.Status, strings.Join(changes, ","), fmt.Sprint(l.Start.Unix(), "-", l.End.Unix()), strings.Join(rooms, ","), strings.Join(codes, ",")}, "|")
}

// newsDays are the days changes are reported for: today and the next day
// with lessons, so on a Friday that is Monday.
func newsDays(lessons []Lesson, now time.Time) map[string]bool {
	today := now.Format(time.DateOnly)
	days := map[string]bool{today: true}
	next := ""
	for _, l := range lessons {
		if l.Date > today && (next == "" || l.Date < next) {
			next = l.Date
		}
	}
	if next != "" {
		days[next] = true
	}
	return days
}

// changes reports lessons that were cancelled, are back on, or moved, since
// the last look. Lessons that already started are not news anymore.
func (p *plan) changes(lessons []Lesson) []outgoing {
	type group struct {
		kind    string // cancelled | back | changed
		date    string
		lessons []Lesson
		keys    map[string]string
	}
	var groups []*group
	find := func(kind, date string) *group {
		for _, g := range groups {
			if g.kind == kind && g.date == date {
				return g
			}
		}
		g := &group{kind: kind, date: date, keys: map[string]string{}}
		groups = append(groups, g)
		return g
	}
	days := newsDays(lessons, p.now)
	for _, l := range lessons {
		if l.ID == "" || !l.Start.After(p.now) || !days[l.Date] {
			continue
		}
		key := fmt.Sprintf("les:%s:%s:%d", p.accountID, l.ID, l.Start.Unix())
		state := lessonState(l)
		prev := p.sent[key]
		if prev == state {
			continue
		}
		was, _, _ := strings.Cut(prev, "|")
		kind := ""
		switch {
		case p.baseline:
		case l.Status == "cancelled" && was != "cancelled":
			if p.kinds[NotifyCancelled] {
				kind = "cancelled"
			}
		case l.Status != "cancelled" && was == "cancelled":
			if p.kinds[NotifyCancelled] {
				kind = "back"
			}
		case l.Status == "changed":
			if p.kinds[NotifyChanged] {
				kind = "changed"
			}
		}
		if kind == "" {
			p.silent[key] = state
			continue
		}
		g := find(kind, l.Date)
		g.lessons = append(g.lessons, l)
		g.keys[key] = state
	}
	var out []outgoing
	for _, g := range groups {
		kind := NotifyCancelled // a lesson that is back on is the same switch
		if g.kind == "changed" {
			kind = NotifyChanged
		}
		end := g.lessons[0].End
		for _, l := range g.lessons {
			if l.End.After(end) {
				end = l.End
			}
		}
		out = append(out, outgoing{kind: kind, msg: p.changeMessage(g.kind, g.date, g.lessons), keys: g.keys, expire: end})
	}
	return out
}

func (p *plan) changeMessage(kind, date string, lessons []Lesson) ntfy.Message {
	l := p.lang
	day := dayLabel(date, p.now, l)
	first := lessons[0]
	m := ntfy.Message{Topic: p.topic, Click: p.link(first)}
	var lines []string
	switch kind {
	case "cancelled":
		if date == p.now.Format(time.DateOnly) {
			m.Priority = 4
		}
		if len(lessons) == 1 {
			m.Title = p.title(tr(l, fmt.Sprintf("%s vervalt %s", lessonName(first), day), fmt.Sprintf("%s is cancelled %s", lessonName(first), day)))
			lines = append(lines, when(first, l))
		} else {
			m.Title = p.title(tr(l, fmt.Sprintf("%d lessen vervallen %s", len(lessons), day), fmt.Sprintf("%d lessons cancelled %s", len(lessons), day)))
			for _, x := range lessons {
				lines = append(lines, when(x, l)+": "+lessonName(x))
			}
		}
	case "back":
		if len(lessons) == 1 {
			m.Title = p.title(tr(l, fmt.Sprintf("%s gaat %s toch door", lessonName(first), day), fmt.Sprintf("%s is back on %s", lessonName(first), day)))
			lines = append(lines, when(first, l)+where(first, l))
		} else {
			m.Title = p.title(tr(l, fmt.Sprintf("%d lessen gaan %s toch door", len(lessons), day), fmt.Sprintf("%d lessons are back on %s", len(lessons), day)))
			for _, x := range lessons {
				lines = append(lines, when(x, l)+": "+lessonName(x)+where(x, l))
			}
		}
	default:
		if len(lessons) == 1 {
			m.Title = p.title(tr(l, fmt.Sprintf("%s %s gewijzigd", lessonName(first), day), fmt.Sprintf("%s changed %s", lessonName(first), day)))
			lines = append(lines, when(first, l)+": "+changeText(first, l))
		} else {
			m.Title = p.title(tr(l, fmt.Sprintf("%d wijzigingen %s", len(lessons), day), fmt.Sprintf("%d changes %s", len(lessons), day)))
			for _, x := range lessons {
				lines = append(lines, when(x, l)+" "+lessonName(x)+": "+changeText(x, l))
			}
		}
	}
	m.Message = strings.Join(lines, "\n")
	return m
}

// next reminds of lessons starting within a few minutes, with their room.
func (p *plan) next(lessons []Lesson) []outgoing {
	if !p.kinds[NotifyNext] {
		return nil
	}
	starts := map[int64][]Lesson{}
	for _, l := range active(lessons, p.now.Format(time.DateOnly)) {
		until := l.Start.Sub(p.now)
		if until > 0 && until <= nextLead {
			starts[l.Start.Unix()] = append(starts[l.Start.Unix()], l)
		}
	}
	var out []outgoing
	for start, ls := range starts {
		key := fmt.Sprintf("next:%s:%d", p.accountID, start)
		if p.sent[key] != "" {
			continue
		}
		l := p.lang
		m := ntfy.Message{Topic: p.topic, Click: p.link(ls[0])}
		var parts []string
		for _, x := range ls {
			parts = append(parts, roomAndName(x))
		}
		m.Title = p.title(tr(l, "Nu ", "Now ") + strings.Join(parts, " / "))
		m.Message = ls[0].Start.Format("15:04") + "-" + ls[0].End.Format("15:04")
		out = append(out, outgoing{kind: NotifyNext, msg: m, keys: map[string]string{key: "1"}, expire: ls[0].Start})
	}
	return out
}

// Break is a gap between lessons long enough to be a break (or a free period).
type Break struct {
	Start, End time.Time
}

// active is the day's lessons that happen, by start. Day-long events would
// swallow every break, so they are left out.
func active(lessons []Lesson, date string) []Lesson {
	var out []Lesson
	for _, l := range lessons {
		if l.Date == date && l.Status != "cancelled" && l.End.Sub(l.Start) < 4*time.Hour {
			out = append(out, l)
		}
	}
	sort.SliceStable(out, func(i, j int) bool { return out[i].Start.Before(out[j].Start) })
	return out
}

// Breaks finds the breaks between a day's lessons.
func Breaks(lessons []Lesson, date string) []Break {
	ls := active(lessons, date)
	var out []Break
	if len(ls) == 0 {
		return out
	}
	end := ls[0].End
	for _, l := range ls[1:] {
		if l.Start.Sub(end) >= minBreak {
			out = append(out, Break{Start: end, End: l.Start})
		}
		if l.End.After(end) {
			end = l.End
		}
	}
	return out
}

// breaks lists, a few minutes into a break, the lessons between it and the
// next break (or the end of the day).
func (p *plan) breaks(lessons []Lesson) []outgoing {
	if !p.kinds[NotifyBreak] {
		return nil
	}
	date := p.now.Format(time.DateOnly)
	bs := Breaks(lessons, date)
	for i, b := range bs {
		if p.now.Before(b.Start.Add(breakDelay)) || !p.now.Before(b.End) {
			continue
		}
		key := fmt.Sprintf("break:%s:%d", p.accountID, b.Start.Unix())
		if p.sent[key] != "" {
			return nil
		}
		var until time.Time
		if i+1 < len(bs) {
			until = bs[i+1].Start
		}
		l := p.lang
		var lines []string
		var first *Lesson
		for _, x := range active(lessons, date) {
			if x.Start.Before(b.End) || (!until.IsZero() && !x.Start.Before(until)) {
				continue
			}
			if first == nil {
				first = &x
			}
			lines = append(lines, x.Start.Format("15:04")+" "+roomAndName(x))
		}
		if first == nil {
			return nil
		}
		title := tr(l, "Na de pauze", "After the break")
		if b.End.Sub(b.Start) >= 40*time.Minute {
			title = tr(l, "Na het tussenuur", "After the free period")
		}
		return []outgoing{{
			kind:   NotifyBreak,
			msg:    ntfy.Message{Topic: p.topic, Title: p.title(title), Message: strings.Join(lines, "\n"), Click: p.link(*first)},
			keys:   map[string]string{key: "1"},
			expire: b.End,
		}}
	}
	return nil
}

// announcements sends the school's announcements that are new since the last
// look. One school's announcement goes out once, however many of the
// profile's accounts are at that school.
func (p *plan) announcements(school string, anns []Announcement) []outgoing {
	if p.quiet && !p.baseline {
		return nil
	}
	var out []outgoing
	for _, a := range anns {
		key := "ann:" + school + ":" + a.ID
		if p.sent[key] != "" || p.silent[key] != "" {
			continue
		}
		if p.baseline || (!a.End.IsZero() && a.End.Before(p.now)) {
			p.silent[key] = "1"
			continue
		}
		title := a.Title
		if title == "" {
			title = tr(p.lang, "Mededeling", "Announcement")
		}
		p.silent[key] = "1" // so a second account at this school skips it
		out = append(out, outgoing{
			kind: NotifyAnnouncements,
			msg:  ntfy.Message{Topic: p.topic, Title: title, Message: clip(a.Text, 1000), Click: p.base},
			keys: map[string]string{key: "1"},
		})
	}
	return out
}

// ---- wording ----

func tr(lang, nl, en string) string {
	if lang == "en" {
		return en
	}
	return nl
}

func clip(s string, max int) string {
	s = strings.TrimSpace(s)
	r := []rune(s)
	if len(r) <= max {
		return s
	}
	return strings.TrimSpace(string(r[:max-1])) + "…"
}

func lessonName(l Lesson) string {
	var names []string
	for _, s := range l.Subjects {
		if s.Name != "" {
			names = append(names, s.Name)
		} else if s.Code != "" {
			names = append(names, s.Code)
		}
	}
	if len(names) > 0 {
		return strings.Join(names, ", ")
	}
	if l.Title != "" {
		return l.Title
	}
	return "Les"
}

// when is the period and time: "3e uur, 10:15".
func when(l Lesson, lang string) string {
	t := l.Start.Format("15:04")
	if l.Period == nil || l.Period.From == 0 {
		return t
	}
	if lang == "en" {
		if l.Period.To > l.Period.From {
			return fmt.Sprintf("periods %d-%d, %s", l.Period.From, l.Period.To, t)
		}
		return fmt.Sprintf("period %d, %s", l.Period.From, t)
	}
	if l.Period.To > l.Period.From {
		return fmt.Sprintf("%de-%de uur, %s", l.Period.From, l.Period.To, t)
	}
	return fmt.Sprintf("%de uur, %s", l.Period.From, t)
}

// where is " in 214", or nothing when there is no room.
func where(l Lesson, lang string) string {
	if len(l.Locations) == 0 {
		return ""
	}
	return " in " + strings.Join(l.Locations, ", ")
}

// roomAndName is "B1, Biologie", or only the name when there is no room.
func roomAndName(l Lesson) string {
	if len(l.Locations) == 0 {
		return lessonName(l)
	}
	return strings.Join(l.Locations, ", ") + ", " + lessonName(l)
}

// changeText says what changed: "lokaal 214 (was 112)".
func changeText(l Lesson, lang string) string {
	var parts []string
	for _, c := range l.Changes {
		var now, label string
		switch c {
		case "location":
			now, label = strings.Join(l.Locations, ", "), tr(lang, "lokaal", "room")
		case "teacher":
			var names []string
			for _, t := range l.Teachers {
				names = append(names, t.Name)
			}
			now, label = strings.Join(names, ", "), tr(lang, "docent", "teacher")
		case "time":
			now, label = l.Start.Format("15:04")+"-"+l.End.Format("15:04"), tr(lang, "tijd", "time")
		case "group":
			now, label = strings.Join(l.Groups, ", "), tr(lang, "groep", "group")
		default:
			continue
		}
		if now == "" {
			now = "-"
		}
		s := label + " " + now
		if was := l.Previous[c]; was != "" {
			s += " (was " + was + ")"
		}
		parts = append(parts, s)
	}
	if len(parts) == 0 {
		if l.ChangeNote != "" {
			return clip(l.ChangeNote, 200)
		}
		return tr(lang, "gewijzigd", "changed")
	}
	return strings.Join(parts, ", ")
}

var weekdaysNL = []string{"zondag", "maandag", "dinsdag", "woensdag", "donderdag", "vrijdag", "zaterdag"}
var monthsNL = []string{"jan", "feb", "mrt", "apr", "mei", "jun", "jul", "aug", "sep", "okt", "nov", "dec"}

// dayLabel is "vandaag", "morgen" or "op dinsdag 9 dec".
func dayLabel(date string, now time.Time, lang string) string {
	d, err := time.ParseInLocation(time.DateOnly, date, now.Location())
	if err != nil {
		return date
	}
	today := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, now.Location())
	switch {
	case d.Equal(today):
		return tr(lang, "vandaag", "today")
	case d.Equal(today.AddDate(0, 0, 1)):
		return tr(lang, "morgen", "tomorrow")
	}
	if lang == "en" {
		return "on " + d.Format("Monday 2 Jan")
	}
	return fmt.Sprintf("op %s %d %s", weekdaysNL[d.Weekday()], d.Day(), monthsNL[d.Month()-1])
}
