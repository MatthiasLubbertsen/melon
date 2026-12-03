package core

import (
	"reflect"
	"testing"
	"time"
)

func lessonAt(date string, h, m, period int, changes []string, prev string) Lesson {
	loc, _ := time.LoadLocation("Europe/Amsterdam")
	day, _ := time.ParseInLocation(time.DateOnly, date, loc)
	l := Lesson{
		Date: date, Start: day.Add(time.Duration(h*60+m) * time.Minute), Period: &Period{From: period, To: period},
		Status: "scheduled", Changes: []string{}, Previous: map[string]string{},
	}
	if len(changes) > 0 {
		l.Status, l.Changes, l.ChangeNote = "changed", changes, "De les is verplaatst"
		if prev != "" {
			l.Previous["time"] = prev
		}
	}
	return l
}

// Week 50 at jfc: Monday and Tuesday have 45 minute lessons, which Zermelo
// reports as every lesson having moved to its own usual time.
func TestShortDaysAreNotMoves(t *testing.T) {
	ls := []Lesson{
		lessonAt("2026-12-07", 8, 15, 1, []string{"time"}, "ma 8:15"),
		lessonAt("2026-12-07", 9, 0, 2, []string{"time"}, "ma 9:05"),
		lessonAt("2026-12-07", 9, 45, 3, []string{"time"}, "ma 9:55"),
		lessonAt("2026-12-09", 8, 15, 1, nil, ""),
		lessonAt("2026-12-09", 9, 5, 2, nil, ""),
		lessonAt("2026-12-09", 9, 55, 3, nil, ""),
	}
	days := normalizeShortDays(ls)
	if !reflect.DeepEqual(days, []string{"2026-12-07"}) {
		t.Fatalf("short days = %v", days)
	}
	for _, l := range ls[:3] {
		if l.Status != "scheduled" || len(l.Changes) != 0 || l.ChangeNote != "" || l.Previous["time"] != "" {
			t.Errorf("still changed: %+v", l)
		}
	}
}

func TestRealMovesStay(t *testing.T) {
	ls := []Lesson{
		// Moved from the 6th period on Friday to the 2nd: a real move.
		lessonAt("2026-12-11", 9, 5, 2, []string{"time"}, "vr 13:15"),
		// Moved from another day.
		lessonAt("2026-12-11", 9, 55, 3, []string{"time"}, "do 9:55"),
		lessonAt("2026-12-09", 9, 5, 2, nil, ""),
		lessonAt("2026-12-09", 9, 55, 3, nil, ""),
		lessonAt("2026-12-09", 13, 15, 6, nil, ""),
	}
	if days := normalizeShortDays(ls); len(days) != 0 {
		t.Fatalf("short days = %v", days)
	}
	if ls[0].Status != "changed" || ls[1].Status != "changed" {
		t.Fatal("a real move was dropped")
	}
}

func TestOtherChangesSurviveOnShortDay(t *testing.T) {
	ls := []Lesson{
		lessonAt("2026-12-07", 9, 0, 2, []string{"location", "time"}, "ma 9:05"),
		lessonAt("2026-12-09", 9, 5, 2, nil, ""),
	}
	normalizeShortDays(ls)
	if ls[0].Status != "changed" || !reflect.DeepEqual(ls[0].Changes, []string{"location"}) {
		t.Fatalf("got %+v", ls[0])
	}
}
