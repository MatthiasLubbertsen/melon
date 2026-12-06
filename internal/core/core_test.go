package core

import (
	"strings"
	"testing"
	"time"

	"github.com/matthiaslubbertsen/melon/internal/secret"
	"github.com/matthiaslubbertsen/melon/internal/subjects"
	"github.com/matthiaslubbertsen/melon/internal/zermelo"
)

func TestBoxBindsContext(t *testing.T) {
	box, err := secret.NewBox([]byte("0123456789abcdef"))
	if err != nil {
		t.Fatal(err)
	}
	sealed := box.Seal("token", "acc_1")
	if strings.Contains(string(sealed), "token") {
		t.Fatal("plaintext visible in ciphertext")
	}
	if got, err := box.Open(sealed, "acc_1"); err != nil || got != "token" {
		t.Fatalf("roundtrip: %q %v", got, err)
	}
	if _, err := box.Open(sealed, "acc_2"); err == nil {
		t.Fatal("ciphertext opened under another row's context")
	}
}

func TestNormalizeSchool(t *testing.T) {
	for in, want := range map[string]string{"jfc": "jfc", " JFC ": "jfc", "https://jfc.zportal.nl/app": "jfc", "jfc.zportal.nl": "jfc"} {
		if got, ok := zermelo.NormalizeSchool(in); !ok || got != want {
			t.Errorf("%q: got %q %v", in, got, ok)
		}
	}
	for _, in := range []string{"", "evil.com", "jfc.zportal.nl.evil.com", "jfc@evil", "-x"} {
		if got, ok := zermelo.NormalizeSchool(in); ok {
			t.Errorf("%q accepted as %q", in, got)
		}
	}
}

func TestWeekStart(t *testing.T) {
	loc, _ := time.LoadLocation("Europe/Amsterdam")
	for week, want := range map[string]string{"202646": "2026-11-09", "202601": "2025-12-29", "202053": "2020-12-28"} {
		got, err := zermelo.WeekStart(week, loc)
		if err != nil || got.Format(time.DateOnly) != want {
			t.Errorf("%s: got %s %v", week, got.Format(time.DateOnly), err)
		}
	}
}

func TestSubjectResolve(t *testing.T) {
	if n, _ := subjects.Resolve("WI", "nl", nil, nil); n != "Wiskunde" {
		t.Errorf("wi: %q", n)
	}
	if n, _ := subjects.Resolve("wi2", "en", nil, nil); n != "Mathematics" {
		t.Errorf("wi2: %q", n)
	}
	if n, _ := subjects.Resolve("wi", "nl", map[string]string{"wi": "Wis B"}, nil); n != "Wis B" {
		t.Errorf("override: %q", n)
	}
	if n, known := subjects.Resolve("xyz", "nl", nil, nil); n != "xyz" || known {
		t.Errorf("unknown: %q %v", n, known)
	}
}

func TestChangeStatus(t *testing.T) {
	loc := time.UTC
	l := toLesson(zermelo.Appointment{ID: 1, Subjects: []string{"wi"}, TeacherChanged: true, TimeChanged: true, Teachers: []string{"DKR", "xyz"}}, loc, "nl", nil, nil, map[string]string{"dkr": "M. Dekker"}, nil)
	if len(l.Teachers) != 2 || l.Teachers[0].Name != "M. Dekker" || l.Teachers[1].Name != "xyz" {
		t.Errorf("teacher names: %+v", l.Teachers)
	}
	if l.Status != "changed" || strings.Join(l.Changes, ",") != "teacher,time" {
		t.Errorf("changed: %+v", l)
	}
	l = toLesson(zermelo.Appointment{ID: 1, Cancelled: true, LocationChanged: true}, loc, "nl", nil, nil, nil, nil)
	if l.Status != "cancelled" {
		t.Errorf("cancelled must win: %+v", l)
	}
}

func TestNameTeachers(t *testing.T) {
	names := map[string]string{"dkr": "Mevrouw Dekker", "was": "Meneer Was"}
	for in, want := range map[string]string{
		"De docent is gewijzigd (was dkr).": "De docent is gewijzigd (Meneer Was Mevrouw Dekker).",
		"DKR -> ozt":                        "Mevrouw Dekker -> ozt",
		"dkrx en xdkr":                      "dkrx en xdkr",
		"":                                  "",
	} {
		if got := nameTeachers(in, names); got != want {
			t.Errorf("%q: got %q, want %q", in, got, want)
		}
	}
	// Only a changed teacher makes the note worth rewriting.
	loc := time.UTC
	ap := zermelo.Appointment{ChangeDescription: "Het lokaal was 112.", LocationChanged: true}
	if got := toLesson(ap, loc, "nl", nil, nil, names, nil).ChangeNote; got != "Het lokaal was 112." {
		t.Errorf("room change rewritten: %q", got)
	}
	ap = zermelo.Appointment{ChangeDescription: "Nu ozt, eerst dkr.", TeacherChanged: true}
	if got := toLesson(ap, loc, "nl", nil, nil, names, nil).ChangeNote; got != "Nu ozt, eerst Mevrouw Dekker." {
		t.Errorf("teacher change: %q", got)
	}
}

func TestTestsAreNotActivities(t *testing.T) {
	loc, _ := time.LoadLocation("Europe/Amsterdam")
	for _, c := range []struct {
		name     string
		subjects []string
		note     string
		want     string
	}{
		{"toets by code", []string{"ttswi"}, "", "exam"},
		{"toets by name", []string{"Toets Engels"}, "", "exam"},
		{"plain activity", []string{"Act"}, "GASTSPREKER", "activity"},
		{"mentor day", nil, "Activiteit: V3 PROFIELDAG", "activity"},
	} {
		l := toLesson(zermelo.Appointment{ID: 1, Type: "activity", Subjects: c.subjects, SchedulerRemark: c.note}, loc, "nl", nil, nil, nil, nil)
		if l.Type != c.want {
			t.Errorf("%s: type = %q, want %q", c.name, l.Type, c.want)
		}
	}
}

func TestOpenChoiceSlot(t *testing.T) {
	loc, _ := time.LoadLocation("Europe/Amsterdam")
	yes, no := true, false
	free, none, cap20 := 4, 0, 20
	slot := zermelo.Appointment{Type: "choice", Start: 1796911800, End: 1796916600, Actions: []zermelo.Action{
		{Appointment: zermelo.Appointment{ID: 31000001, Start: 1796911800, End: 1796916600, Subjects: []string{"ckv"}, Teachers: []string{"OZT"}, Locations: []string{"A04"}, AvailableSpace: &free, Capacity: &cap20}, Allowed: &yes},
		{Appointment: zermelo.Appointment{ID: 31000002, Start: 1796911800, End: 1796916600, Subjects: []string{"lo"}, Teachers: []string{"mul"}, Locations: []string{"gym1"}, AvailableSpace: &none, Capacity: &cap20}, Allowed: &no},
		{Appointment: zermelo.Appointment{ID: 31000003, Start: 1796911800, End: 1796916600, Subjects: []string{"mu"}, Locations: []string{"A02"}}},
		{Appointment: zermelo.Appointment{ID: 31000004, Start: 1796911800, End: 1796916600, Subjects: []string{"tn"}, Cancelled: true}},
	}}
	teachers := map[string]string{"ozt": "E. Öztürk"}
	overrides := map[string]string{"ckv": "Kunst"}

	l := toLesson(slot, loc, "nl", overrides, nil, teachers, nil)
	if l.Title != "Keuzeles, nog kiezen" || l.Type != "choice" || l.ID != "0" || len(l.Subjects) != 0 {
		t.Errorf("nl slot = %q type %q id %q subjects %v, want the untouched placeholder titled 'Keuzeles, nog kiezen'", l.Title, l.Type, l.ID, l.Subjects)
	}
	if en := toLesson(slot, loc, "en", nil, nil, nil, nil); en.Title != "Elective, still to choose" {
		t.Errorf("en title = %q", en.Title)
	}
	// The cancelled lesson is no option; the other three come through in order.
	if len(l.Options) != 3 {
		t.Fatalf("got %d options, want 3: %+v", len(l.Options), l.Options)
	}
	o := l.Options[0]
	if o.ID != "31000001" || o.Title != "Kunst" || o.Subjects[0].Name != "Kunst" || o.Teachers[0].Name != "E. Öztürk" || o.Locations[0] != "A04" || o.Full || o.CanEnroll == nil || !*o.CanEnroll {
		t.Errorf("first option = %+v", o)
	}
	if !o.Start.Equal(time.Unix(1796911800, 0)) || !o.End.Equal(time.Unix(1796916600, 0)) {
		t.Errorf("first option times = %v - %v", o.Start, o.End)
	}
	if o := l.Options[1]; !o.Full || o.CanEnroll == nil || *o.CanEnroll || o.Teachers[0].Name != "mul" {
		t.Errorf("second option = %+v, want full, not allowed, teacher code as name", o)
	}
	if o := l.Options[2]; o.Full || o.CanEnroll != nil || len(o.Teachers) != 0 {
		t.Errorf("third option = %+v, want unknown enrolment and no teachers", o)
	}
}

func TestOptionsOnlyOnOpenChoiceSlots(t *testing.T) {
	loc := time.UTC
	alt := zermelo.Action{Appointment: zermelo.Appointment{ID: 5, Subjects: []string{"sk"}}}
	// A lesson that merely lists an alternative it could swap to.
	l := toLesson(zermelo.Appointment{ID: 1, Type: "lesson", Subjects: []string{"wi"}, Actions: []zermelo.Action{alt}}, loc, "nl", nil, nil, nil, nil)
	if l.Options != nil || l.Title == "Keuzeles, nog kiezen" {
		t.Errorf("lesson with an alternative = %q options %+v, want no options", l.Title, l.Options)
	}
	// A choice the student already made is just that lesson.
	l = toLesson(zermelo.Appointment{ID: 2, Type: "choice", Subjects: []string{"oo"}}, loc, "nl", map[string]string{"oo": "Onderzoek"}, nil, nil, nil)
	if l.Title != "Onderzoek" || l.Options != nil {
		t.Errorf("chosen slot = %q options %+v", l.Title, l.Options)
	}
	// Conflicts and dropped-out slots are expanded upstream into their lessons;
	// should one reach here unexpanded, it gets no options either.
	dropped := zermelo.Action{Appointment: zermelo.Appointment{ID: 6, Subjects: []string{"oo"}, Cancelled: true}}
	for _, ap := range []zermelo.Appointment{
		{Type: "conflict", Actions: []zermelo.Action{alt}},
		{Type: "lesson", Cancelled: true, Actions: []zermelo.Action{dropped}},
	} {
		if l := toLesson(ap, loc, "nl", nil, nil, nil, nil); l.Options != nil {
			t.Errorf("%s slot got options %+v", ap.Type, l.Options)
		}
	}
}
