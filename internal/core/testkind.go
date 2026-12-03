package core

import (
	"regexp"
	"strings"
)

// A test is booked as an activity named after the subject ("Toets Engels",
// code "ttsen"), so Zermelo calls it an activity. Melon calls it what it is.
var testName = regexp.MustCompile(`(?i)^(toets|proefwerk|tentamen|examen|schriftelijke overhoring|so|test)\b`)

func looksLikeTest(title string, subjects []Subject) bool {
	if testName.MatchString(strings.TrimSpace(title)) {
		return true
	}
	for _, s := range subjects {
		if testName.MatchString(strings.TrimSpace(s.Name)) {
			return true
		}
		// ttsen, ttswi, ttsgd: "toets" plus the subject.
		if len(s.Code) > 3 && strings.HasPrefix(strings.ToLower(s.Code), "tts") {
			return true
		}
	}
	return false
}
