package core

import (
	"slices"
	"sort"
	"strings"
	"time"
)

var weekdayAbbr = map[string]time.Weekday{
	"ma": time.Monday, "di": time.Tuesday, "wo": time.Wednesday, "do": time.Thursday, "vr": time.Friday, "za": time.Saturday, "zo": time.Sunday,
	"mon": time.Monday, "tue": time.Tuesday, "wed": time.Wednesday, "thu": time.Thursday, "fri": time.Friday, "sat": time.Saturday, "sun": time.Sunday,
}

// parseWhen reads the "ma 8:15" Zermelo puts in a time change: the weekday
// and the minutes since midnight.
func parseWhen(v string) (time.Weekday, int, bool) {
	day, clock, ok := strings.Cut(strings.TrimSpace(v), " ")
	wd, known := weekdayAbbr[strings.ToLower(day)]
	if !ok || !known {
		return 0, 0, false
	}
	h, m, ok := strings.Cut(clock, ":")
	if !ok || len(h) == 0 || len(h) > 2 || len(m) != 2 {
		return 0, 0, false
	}
	hh, mm := 0, 0
	for _, c := range h {
		if c < '0' || c > '9' {
			return 0, 0, false
		}
		hh = hh*10 + int(c-'0')
	}
	for _, c := range m {
		if c < '0' || c > '9' {
			return 0, 0, false
		}
		mm = mm*10 + int(c-'0')
	}
	return wd, hh*60 + mm, true
}

// normalizeShortDays handles days with shorter lessons, such as when the
// school holds class meetings ("klassenbesprekingen"). Zermelo does not say
// so: it shortens every lesson of the day by a few minutes and flags each one
// as moved, with "komt van" pointing at the usual time of that very period.
// A lesson whose only "move" is that is no change at all, so it is made a
// normal lesson again. It returns the days on which that happened to two or
// more lessons, so the app can say the day is shorter.
func normalizeShortDays(lessons []Lesson) []string {
	// The usual start of each period: the most common one among lessons that were not moved.
	votes := map[int]map[int]int{}
	for _, l := range lessons {
		if l.Period == nil || slices.Contains(l.Changes, "time") {
			continue
		}
		if votes[l.Period.From] == nil {
			votes[l.Period.From] = map[int]int{}
		}
		votes[l.Period.From][l.Start.Hour()*60+l.Start.Minute()]++
	}
	usual := map[int]int{}
	for p, v := range votes {
		best, n := 0, 0
		for minute, count := range v {
			if count > n || (count == n && minute < best) {
				best, n = minute, count
			}
		}
		usual[p] = best
	}

	perDay := map[string]int{}
	for i := range lessons {
		l := &lessons[i]
		if l.Status != "changed" || l.Period == nil || !slices.Contains(l.Changes, "time") {
			continue
		}
		wd, minute, ok := parseWhen(l.Previous["time"])
		want, known := usual[l.Period.From]
		if !ok || !known || wd != l.Start.Weekday() || minute != want {
			continue
		}
		l.Changes = slices.DeleteFunc(l.Changes, func(c string) bool { return c == "time" })
		delete(l.Previous, "time")
		if len(l.Changes) == 0 {
			l.Status, l.ChangeNote, l.ChangeRest = "scheduled", "", ""
		}
		perDay[l.Date]++
	}
	days := []string{}
	for d, n := range perDay {
		if n >= 2 {
			days = append(days, d)
		}
	}
	sort.Strings(days)
	return days
}
