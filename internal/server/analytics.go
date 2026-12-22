package server

import (
	"context"
	"net/http"
	"slices"
	"sort"
	"strconv"
	"time"

	"github.com/matthiaslubbertsen/melon/internal/analytics"
	"github.com/matthiaslubbertsen/melon/internal/core"
	"github.com/matthiaslubbertsen/melon/internal/store"
)

// The Statistics tab of the admin dashboard: the last 30 days of page views,
// visits and events, and who the visitors are (device, browser,
// where they came from). See track.go for what is counted and what is not.

const analyticsDays = 30

func (s *Server) handleAdminAnalytics(w http.ResponseWriter, r *http.Request, _ core.Principal) {
	out, err := s.analytics(r.Context())
	if err != nil {
		writeErr(w, err)
		return
	}
	writeData(w, out)
}

type labelled struct {
	Key string `json:"key"`
	N   int64  `json:"n"`
}

// top keeps the biggest n counts and folds the rest into one "other" row
// (key "~"), so a long tail of rare browsers stays one line.
func top(in []store.Count, n int) []labelled {
	out := []labelled{}
	var rest int64
	for i, c := range in {
		if i < n {
			out = append(out, labelled{c.Key, c.N})
		} else {
			rest += c.N
		}
	}
	if rest > 0 {
		out = append(out, labelled{"~", rest})
	}
	return out
}

// lengthBuckets are the edges, in seconds, between the session length bars.
var lengthBuckets = []int64{10, 30, 60, 180, 600}

func (s *Server) analytics(ctx context.Context) (map[string]any, error) {
	// Show what was counted up to now, not up to the last flush.
	if err := s.Core.Analytics.Flush(ctx, s.Store); err != nil {
		return nil, err
	}
	loc := s.Core.Loc
	today := s.Core.Today()
	first := today.AddDate(0, 0, -(analyticsDays - 1))
	sinceDay := first.Format(time.DateOnly)
	since := first.Unix()
	heatFrom := time.Now().AddDate(0, 0, -28).Unix()

	// Views and visits per hour, cut into local days, weekdays and hours.
	views, err := s.Store.ViewsSince(ctx, since)
	if err != nil {
		return nil, err
	}
	visitHours, err := s.Store.VisitHoursSince(ctx, since)
	if err != nil {
		return nil, err
	}
	perDay := map[string]*[2]int64{} // views, visits
	day := func(d string) *[2]int64 {
		if perDay[d] == nil {
			perDay[d] = &[2]int64{}
		}
		return perDay[d]
	}
	var heatViews, heatVisits [7][24]int64
	pages := map[string]int64{}
	var totalViews int64
	for _, v := range views {
		t := time.Unix(v.Hour, 0).In(loc)
		day(t.Format(time.DateOnly))[0] += v.Views
		pages[v.Page] += v.Views
		totalViews += v.Views
		if v.Hour >= heatFrom {
			heatViews[(int(t.Weekday())+6)%7][t.Hour()] += v.Views
		}
	}
	for h, n := range visitHours {
		t := time.Unix(h, 0).In(loc)
		day(t.Format(time.DateOnly))[1] += n
		if h >= heatFrom {
			heatVisits[(int(t.Weekday())+6)%7][t.Hour()] += n
		}
	}
	series := []map[string]any{}
	for d := first; !d.After(today); d = d.AddDate(0, 0, 1) {
		k := d.Format(time.DateOnly)
		c := day(k)
		series = append(series, map[string]any{"day": k, "views": c[0], "visits": c[1]})
	}
	topPages := []labelled{}
	for p, n := range pages {
		topPages = append(topPages, labelled{p, n})
	}
	sort.Slice(topPages, func(i, j int) bool {
		if topPages[i].N != topPages[j].N {
			return topPages[i].N > topPages[j].N
		}
		return topPages[i].Key < topPages[j].Key
	})

	visits, visitPages, visitSecs, err := s.Store.VisitTotals(ctx, since)
	if err != nil {
		return nil, err
	}
	by := map[string][]store.Count{}
	for _, col := range []string{"referrer", "device", "browser", "os", "display"} {
		if by[col], err = s.Store.VisitsBy(ctx, col, since); err != nil {
			return nil, err
		}
	}

	// Session lengths: how many visits fell in each bar, and the median.
	lengths, err := s.Store.VisitLengths(ctx, since)
	if err != nil {
		return nil, err
	}
	bars := make([]int64, len(lengthBuckets)+1)
	var median, seen int64
	for _, c := range lengths {
		secs, _ := strconv.ParseInt(c.Key, 10, 64)
		i := 0
		for i < len(lengthBuckets) && secs >= lengthBuckets[i] {
			i++
		}
		bars[i] += c.N
		if seen < (visits+1)/2 && seen+c.N >= (visits+1)/2 {
			median = secs
		}
		seen += c.N
	}
	var avg int64
	if visits > 0 {
		avg = visitSecs / visits
	}

	events, err := s.eventSeries(ctx, first, today, sinceDay)
	if err != nil {
		return nil, err
	}
	profiles, err := s.activitySeries(ctx)
	if err != nil {
		return nil, err
	}
	reach, err := s.Store.SchoolReach(ctx, time.Now().AddDate(0, 0, -analyticsDays).Unix())
	if err != nil {
		return nil, err
	}
	placed, err := s.Store.SchoolPlaces(ctx)
	if err != nil {
		return nil, err
	}
	schools := []map[string]any{}
	for _, r := range reach {
		ps := placed[r.School]
		if ps == nil {
			ps = []store.SchoolPlace{}
		}
		schools = append(schools, map[string]any{"school": r.School, "profiles": r.Profiles, "active": r.Active, "places": ps})
	}
	notify, err := s.notifyStats(ctx, first, today)
	if err != nil {
		return nil, err
	}
	oldest, err := s.Store.OldestView(ctx)
	if err != nil {
		return nil, err
	}
	return map[string]any{
		"since": sinceDay,
		"today": today.Format(time.DateOnly),
		"totals": map[string]any{
			"views": totalViews, "visits": visits, "pages": visitPages,
			"avgSecs": avg, "medianSecs": median,
		},
		"series": series,
		// Profiles that opened Melon per day. Unlike visits this reaches back
		// as far as profiles have been recorded.
		"profileDays": profiles["days"],
		"pages":       topPages,
		"referrers":   top(by["referrer"], 8),
		"devices":     top(by["device"], 5),
		// "app" (installed web app), "browser", and "" for visits from before this was counted.
		"displays": top(by["display"], 4),
		"browsers": top(by["browser"], 6),
		"systems":  top(by["os"], 6),
		// Where Melon is used: per school, its profiles and how many opened
		// Melon in the window, and the places an admin put it in. Both come
		// from the profiles, so the map covers the whole history.
		"schools":     schools,
		"lengths":     bars,
		"lengthEdges": lengthBuckets,
		"events":      events,
		"notify":      notify,
		// Heatmaps by weekday (Monday first) and hour over the last 4 weeks:
		// profiles that opened Melon, visits, and page views.
		"heat": map[string]any{"profiles": profiles["heat"], "visits": heatVisits, "views": heatViews},
		// Counting began with the first page view, or never if there is none.
		"countingSince": oldest,
		"retentionDays": store.VisitRetention / 86400,
	}, nil
}

// eventSeries is, per event Melon counts, the total over the window, how
// many of each choice (dark, light, ...) and the count per day.
func (s *Server) eventSeries(ctx context.Context, first, today time.Time, sinceDay string) ([]map[string]any, error) {
	rows, err := s.Store.EventsSince(ctx, sinceDay)
	if err != nil {
		return nil, err
	}
	index := map[string]int{}
	var days []string
	for d := first; !d.After(today); d = d.AddDate(0, 0, 1) {
		index[d.Format(time.DateOnly)] = len(days)
		days = append(days, d.Format(time.DateOnly))
	}
	type agg struct {
		total   int64
		details map[string]int64
		perDay  []int64
	}
	by := map[string]*agg{}
	for _, name := range analytics.EventOrder {
		by[name] = &agg{details: map[string]int64{}, perDay: make([]int64, len(days))}
	}
	for _, e := range rows {
		a := by[e.Name]
		i, ok := index[e.Day]
		if a == nil || !ok {
			continue
		}
		a.total += e.N
		a.perDay[i] += e.N
		if e.Detail != "" {
			a.details[e.Detail] += e.N
		}
	}
	out := []map[string]any{}
	for _, name := range analytics.EventOrder {
		a := by[name]
		details := []labelled{}
		for d, n := range a.details {
			details = append(details, labelled{d, n})
		}
		sort.Slice(details, func(i, j int) bool {
			if details[i].N != details[j].N {
				return details[i].N > details[j].N
			}
			return details[i].Key < details[j].Key
		})
		out = append(out, map[string]any{"name": name, "total": a.total, "details": details, "days": a.perDay})
	}
	return out, nil
}

// notifyStats is who has push notifications on, for what, and how many went
// out. "Sent" means the ntfy server took it: Melon cannot see whether it
// reached a phone.
func (s *Server) notifyStats(ctx context.Context, first, today time.Time) (map[string]any, error) {
	use, err := s.Store.NotifyUse(ctx, time.Now().AddDate(0, 0, -analyticsDays).Unix())
	if err != nil {
		return nil, err
	}
	kinds := []labelled{}
	for _, k := range core.NotifyKinds {
		kinds = append(kinds, labelled{k, int64(use.Kinds[k])})
	}
	rows, err := s.Store.NotifyDays(ctx)
	if err != nil {
		return nil, err
	}
	from := first.Format(time.DateOnly)
	events, err := s.Store.EventsSince(ctx, from)
	if err != nil {
		return nil, err
	}
	var opened int64
	openedDay, openedKind := map[string]int64{}, map[string]int64{}
	for _, e := range events {
		if e.Name == analytics.PushOpen {
			opened += e.N
			openedDay[e.Day] += e.N
			openedKind[e.Detail] += e.N
		}
	}
	since := ""
	if len(rows) > 0 {
		since = rows[0].Day
	}
	var sent, failed, total int64
	perDay := map[string][2]int64{}
	perKind := map[string]int64{}
	for _, r := range rows {
		total += r.Sent
		if r.Day < from {
			continue
		}
		sent += r.Sent
		failed += r.Failed
		perKind[r.Kind] += r.Sent
		d := perDay[r.Day]
		perDay[r.Day] = [2]int64{d[0] + r.Sent, d[1] + r.Failed}
	}
	sentKinds, openedKinds := []labelled{}, []labelled{}
	for _, k := range append(slices.Clone(core.NotifyKinds), core.NotifyService) {
		sentKinds = append(sentKinds, labelled{k, perKind[k]})
		openedKinds = append(openedKinds, labelled{k, openedKind[k]})
	}
	days := []map[string]any{}
	for d := first; !d.After(today); d = d.AddDate(0, 0, 1) {
		k := d.Format(time.DateOnly)
		days = append(days, map[string]any{"day": k, "sent": perDay[k][0], "failed": perDay[k][1], "opened": openedDay[k]})
	}
	return map[string]any{
		"available": s.Notify != nil,
		"use":       use,
		"kinds":     kinds,
		// The last 30 days; total is everything since counting began.
		"sent": sent, "failed": failed, "sentKinds": sentKinds, "days": days,
		// Times someone came to Melon through a notification's link.
		"opened": opened, "openedKinds": openedKinds,
		"total": total, "since": since,
	}, nil
}
