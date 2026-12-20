// Package core is Melon's domain layer. The REST API, the MCP server and the
// calendar feed are all thin shells around this one Service, so they cannot
// drift apart or disagree about who may see what.
package core

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode"

	"github.com/matthiaslubbertsen/melon/internal/analytics"
	"github.com/matthiaslubbertsen/melon/internal/secret"
	"github.com/matthiaslubbertsen/melon/internal/store"
	"github.com/matthiaslubbertsen/melon/internal/subjects"
	"github.com/matthiaslubbertsen/melon/internal/zermelo"
)

// Error is a failure that is safe and useful to show to API clients.
type Error struct {
	Status  int    `json:"-"`
	Code    string `json:"code"`
	Message string `json:"message"`
}

func (e *Error) Error() string { return e.Code + ": " + e.Message }

func Errf(status int, code, format string, args ...any) *Error {
	return &Error{Status: status, Code: code, Message: fmt.Sprintf(format, args...)}
}

var (
	ErrNotFound = Errf(http.StatusNotFound, "not_found", "That does not exist, or this credential has no access to it.")
)

// Principal is who is asking, and which linked accounts they may touch.
type Principal struct {
	UserID string
	Kind   string // "session", "api_key" or "oauth"
	// All grants every account of the user (browser sessions only).
	All        bool
	AccountIDs []string
	// Admin is set when the credential opted in to the admin tools and its
	// profile is an admin right now.
	Admin bool
}

func (p Principal) allows(id string) bool {
	if p.All {
		return true
	}
	for _, a := range p.AccountIDs {
		if a == id {
			return true
		}
	}
	return false
}

type Service struct {
	Store *store.Store
	Up    zermelo.Upstream
	Cache *zermelo.Cache
	Box   *secret.Box
	Loc   *time.Location
	Demo  bool
	// Usage counts schedule traffic for the admin overview; nil counts nothing.
	Usage *Usage
	// Analytics counts named events (homework added, ...); nil counts nothing.
	Analytics *analytics.Tracker
}

const (
	scheduleTTL  = 30 * time.Second
	directoryTTL = 10 * time.Minute
	coursesTTL   = 6 * time.Hour
	MaxRangeDays = 42
)

// ---- models ----

type Account struct {
	ID       string `json:"id"`
	School   string `json:"school"`
	Name     string `json:"name"`
	Role     string `json:"role"`
	UserCode string `json:"userCode"`
	// CanViewOthers is true when the Zermelo token sees more than its owner.
	CanViewOthers bool `json:"canViewOthers"`
	// Nickname is the name the user gave the account; Name shows it when set.
	Nickname string `json:"nickname"`
	// ZermeloName is the name Zermelo has for the account's person.
	ZermeloName string `json:"zermeloName"`
	// ParentCode is set on a child's account linked through a parent: the
	// parent's own code. UserCode is then the child's.
	ParentCode string `json:"parentCode,omitempty"`
	// ParentName is that parent's own name, when Melon knows it.
	ParentName string `json:"parentName,omitempty"`
}

type Person struct {
	Code string `json:"code"`
	Name string `json:"name"`
	Type string `json:"type"` // "student" or "employee"
}

type Subject struct {
	Code string `json:"code"`
	Name string `json:"name"`
}

// Teacher is a teacher code with the name to show for it. Name equals Code
// when nobody has told Melon who it is.
type Teacher struct {
	Code string `json:"code"`
	Name string `json:"name"`
}

// GroupEntry is a name the account gave a group (a class or cluster).
type GroupEntry struct {
	Code string `json:"code"`
	Name string `json:"name"`
}

type TeacherEntry struct {
	Code string `json:"code"`
	Name string `json:"name"`
	// Custom is true when the account set this name itself; otherwise it
	// comes from the school's staff list.
	Custom bool `json:"custom"`
}

type Period struct {
	From int `json:"from"`
	To   int `json:"to"`
}

type Lesson struct {
	ID string `json:"id"`
	// Instance stays the same when Zermelo moves or changes the lesson, while
	// ID does not. Homework hangs on it.
	Instance  string    `json:"instance"`
	Date      string    `json:"date"`
	Start     time.Time `json:"start"`
	End       time.Time `json:"end"`
	Period    *Period   `json:"period"`
	Type      string    `json:"type"`
	Title     string    `json:"title"`
	Subjects  []Subject `json:"subjects"`
	Teachers  []Teacher `json:"teachers"`
	Locations []string  `json:"locations"`
	// Groups are the classes or clusters, by the name the account gave them
	// or else as Zermelo codes them. GroupCodes holds the codes, in the same order.
	Groups     []string `json:"groups"`
	GroupCodes []string `json:"groupCodes"`
	Status     string   `json:"status"`  // scheduled | changed | cancelled
	Changes    []string `json:"changes"` // teacher | location | group | time
	ChangeNote string   `json:"changeNote"`
	// Previous holds what a changed lesson was before, per entry in Changes
	// ("location": "112"), read from ChangeNote. Not every change has one.
	Previous map[string]string `json:"previous"`
	// ChangeRest is the part of ChangeNote that Previous does not already say.
	// Empty when the chips with their old values tell the whole story.
	ChangeRest string `json:"changeRest"`
	Note       string `json:"note"`
	// Label is the kind of appointment, on type "detention" only (Nakomen, SO, ...).
	Label     string     `json:"label,omitempty"`
	Online    bool       `json:"online"`
	OnlineURL string     `json:"onlineUrl,omitempty"`
	Optional  bool       `json:"optional"`
	UpdatedAt *time.Time `json:"updatedAt"`
	// Homework is what the account wrote on this lesson. Always empty when
	// looking at someone else's schedule.
	Homework []Homework `json:"homework"`
	// WeekPlan is the link the account saved for this lesson's subject in
	// this week (an itslearning plan, say). Empty when there is none.
	WeekPlan string `json:"weekPlan"`
	// weekPlanUpdated is when WeekPlan was saved, for the calendar feed.
	weekPlanUpdated *time.Time
	// Options are the lessons an open choice slot (type "choice", nothing
	// picked yet) lets the student choose from. Read-only: choosing happens in
	// Zermelo. Left out on every other lesson.
	Options []ChoiceOption `json:"options,omitempty"`
}

// ChoiceOption is one lesson a student can pick in an open choice slot.
type ChoiceOption struct {
	ID        string    `json:"id"`
	Title     string    `json:"title"`
	Start     time.Time `json:"start"`
	End       time.Time `json:"end"`
	Subjects  []Subject `json:"subjects"`
	Teachers  []Teacher `json:"teachers"`
	Locations []string  `json:"locations"`
	// Full is set when Zermelo says no places are left.
	Full bool `json:"full"`
	// CanEnroll is whether Zermelo lets the student pick it right now; null
	// when Zermelo does not say.
	CanEnroll *bool `json:"canEnroll"`
}

// OpenChoiceTitle is the title of a choice slot the student has not filled yet.
func OpenChoiceTitle(lang string) string {
	if lang == "en" {
		return "Elective, still to choose"
	}
	return "Keuzeles, nog kiezen"
}

type Schedule struct {
	Person  Person   `json:"person"`
	From    string   `json:"from"`
	To      string   `json:"to"`
	Lessons []Lesson `json:"lessons"`
	// ShortDays are days with shorter lessons than usual (class meetings, say).
	ShortDays []string  `json:"shortDays"`
	FetchedAt time.Time `json:"-"`
	Stale     bool      `json:"-"`
}

type Announcement struct {
	ID    string    `json:"id"`
	Title string    `json:"title"`
	Text  string    `json:"text"`
	Start time.Time `json:"start"`
	End   time.Time `json:"end"`
}

type SubjectEntry struct {
	Code string `json:"code"`
	Name string `json:"name"`
	// DefaultName is what Melon would call it without the user's override.
	DefaultName string `json:"defaultName"`
	Custom      bool   `json:"custom"`
}

// ---- accounts ----

// wideRechecked remembers when an account last had its "can see others" flag
// re-checked, so an account that really cannot is not probed on every request.
var wideRechecked sync.Map

const wideRecheckEvery = 10 * time.Minute

// healWide re-checks a teacher account saved as unable to see others. The
// check made when linking can fail for a moment and would otherwise stick for
// good, leaving the account without its search bar.
func (s *Service) healWide(ctx context.Context, a store.Account, token string) store.Account {
	if a.Wide || a.Role != "employee" {
		return a
	}
	if t, ok := wideRechecked.Load(a.ID); ok && time.Since(t.(time.Time)) < wideRecheckEvery {
		return a
	}
	wideRechecked.Store(a.ID, time.Now())
	users, err := s.directory(ctx, a, token)
	// Logged so a teacher without a search bar can be told apart from a
	// Zermelo failure: no names or codes, only what Zermelo answered.
	slog.Info("re-checked whether the account can see others", "account", a.ID, "school", a.School, "users", len(users), "error", err)
	if err != nil || len(users) < 2 {
		return a
	}
	if err := s.Store.SetWide(ctx, a.ID, true); err != nil {
		slog.Warn("cannot save that the account can see others", "account", a.ID, "error", err)
		return a
	}
	a.Wide = true
	return a
}

// nameParent looks up the parent's own name for a child's account and stores
// it on all of that parent's children. It reports whether it did.
func (s *Service) nameParent(ctx context.Context, userID string, a store.Account) bool {
	if t, ok := parentsRechecked.Load(a.ID); ok && time.Since(t.(time.Time)) < wideRecheckEvery {
		return false
	}
	parentsRechecked.Store(a.ID, time.Now())
	token, err := s.Box.Open(a.TokenEnc, a.ID)
	if err != nil {
		return false
	}
	me, err := s.Up.Me(ctx, a.School, token)
	if err != nil || me.Code != a.OwnerCode {
		return false
	}
	name := me.Name()
	if name == "" {
		name = me.Code
	}
	if err := s.Store.SetOwnerName(ctx, userID, a.School, a.OwnerCode, name); err != nil {
		slog.Warn("cannot save a parent's name", "account", a.ID, "error", err)
		return false
	}
	return true
}

// parentsRechecked remembers when a childless parent account was last looked
// up, so a parent Zermelo really lists no children for is not probed on every
// request.
var parentsRechecked sync.Map

// upgradeParents turns parent accounts linked before Melon knew about
// children (one account for the parent's own code, which has no schedule)
// into one account per child, the same as linking again would. It reports
// whether anything changed.
func (s *Service) upgradeParents(ctx context.Context, userID string, rows []store.Account) bool {
	changed := false
	named := map[string]bool{}
	for _, a := range rows {
		if a.Role == "parent" && a.OwnerCode != "" && a.OwnerName == "" && !named[a.School+"/"+a.OwnerCode] {
			// Children saved before Melon kept the parent's own name.
			named[a.School+"/"+a.OwnerCode] = true
			if s.nameParent(ctx, userID, a) {
				changed = true
			}
			continue
		}
		if a.Role != "parent" || a.OwnerCode != "" {
			continue
		}
		if t, ok := parentsRechecked.Load(a.ID); ok && time.Since(t.(time.Time)) < wideRecheckEvery {
			continue
		}
		parentsRechecked.Store(a.ID, time.Now())
		token, err := s.Box.Open(a.TokenEnc, a.ID)
		if err != nil {
			continue
		}
		kids, err := s.Up.Children(ctx, a.School, token, a.ZermeloUser)
		slog.Info("looked up the children of an old parent account", "account", a.ID, "school", a.School, "children", len(kids), "error", err)
		if err != nil || len(kids) == 0 {
			continue
		}
		pending := Pending{token: token, parent: a.ZermeloUser}
		for _, k := range kids {
			name := k.Name()
			if name == "" {
				name = k.Code
			}
			pending.accs = append(pending.accs, store.Account{ID: secret.ID("acc"), School: a.School, ZermeloUser: k.Code, DisplayName: name, Role: "parent", TokenExpires: a.TokenExpires, OwnerCode: a.ZermeloUser, OwnerName: a.DisplayName})
		}
		if _, err := s.Save(ctx, userID, pending); err != nil {
			slog.Warn("cannot save the children of an old parent account", "account", a.ID, "error", err)
			continue
		}
		parentsRechecked.Delete(a.ID)
		changed = true
	}
	return changed
}

func toAccount(a store.Account) Account {
	name := a.DisplayName
	if a.Nickname != "" {
		name = a.Nickname
	}
	return Account{ID: a.ID, School: a.School, Name: name, Role: a.Role, UserCode: a.ZermeloUser, CanViewOthers: a.Wide, Nickname: a.Nickname, ZermeloName: a.DisplayName, ParentCode: a.OwnerCode, ParentName: a.OwnerName}
}

// Pending is a Zermelo login that was verified but not yet stored: one
// account, or for a parent one account per child.
type Pending struct {
	accs  []store.Account
	token string
	// parent is the parent's own code when the accounts are their children.
	parent string
}

// Link connects a Zermelo account to the profile, from a link code or a token.
func (s *Service) Link(ctx context.Context, userID, school, code, token string) (Account, error) {
	pending, err := s.Verify(ctx, school, code, token)
	if err != nil {
		return Account{}, err
	}
	return s.Save(ctx, userID, pending)
}

// Verify checks a link code or token with Zermelo without storing anything,
// so a failed attempt leaves no trace.
func (s *Service) Verify(ctx context.Context, schoolIn, code, token string) (Pending, error) {
	fail := func(err error) (Pending, error) { return Pending{}, err }
	school, ok := zermelo.NormalizeSchool(schoolIn)
	if !ok || (school == zermelo.DemoSchool && !s.Demo) {
		return fail(Errf(http.StatusUnprocessableEntity, "school_not_found", "No Zermelo portal with that name was found."))
	}
	code = strings.Join(strings.Fields(code), "")
	token = strings.TrimSpace(token)
	switch {
	case code != "":
		var err error
		if token, err = s.Up.ExchangeCode(ctx, school, code); err != nil {
			return fail(s.upstreamErr(err))
		}
	case token == "":
		return fail(Errf(http.StatusBadRequest, "invalid_request", "Provide either a link code or an API token."))
	}
	me, err := s.Up.Me(ctx, school, token)
	if errors.Is(err, zermelo.ErrUnauthorized) {
		return fail(Errf(http.StatusUnprocessableEntity, "invalid_token", "Zermelo does not accept that token."))
	} else if err != nil {
		return fail(s.upstreamErr(err))
	}
	var expires int64
	if info, err := s.Up.TokenInfo(ctx, school, token); err == nil {
		expires = info.Expires
	}
	// A token is "wide" when Zermelo lets it list anyone besides its owner.
	users, err := s.Up.Users(ctx, school, token)
	wide := err == nil && len(users) > 1

	role := "other"
	switch {
	case me.IsStudent:
		role = "student"
	case me.IsEmployee:
		role = "employee"
	case me.IsFamilyMember:
		role = "parent"
	}
	name := me.Name()
	if name == "" {
		name = me.Code
	}
	if role == "parent" {
		// A parent has no schedule of their own: each child becomes an account
		// of its own, all holding the parent's token.
		kids, err := s.Up.Children(ctx, school, token, me.Code)
		if err != nil {
			slog.Warn("cannot list the children of a parent account", "school", school, "error", err)
		}
		if len(kids) > 0 {
			p := Pending{token: token, parent: me.Code}
			for _, k := range kids {
				kname := k.Name()
				if kname == "" {
					kname = k.Code
				}
				p.accs = append(p.accs, store.Account{ID: secret.ID("acc"), School: school, ZermeloUser: k.Code, DisplayName: kname, Role: role, TokenExpires: expires, OwnerCode: me.Code, OwnerName: name})
			}
			return p, nil
		}
		wide = false
	}
	return Pending{token: token, accs: []store.Account{{ID: secret.ID("acc"), School: school, ZermeloUser: me.Code, DisplayName: name, Role: role, Wide: wide, TokenExpires: expires}}}, nil
}

// Save stores verified accounts under the profile, encrypting the token for
// each. It returns the first. Linking a parent again updates every child's
// account and removes children Zermelo no longer lists.
func (s *Service) Save(ctx context.Context, userID string, pending Pending) (Account, error) {
	var first Account
	var codes []string
	for i, acc := range pending.accs {
		acc.UserID = userID
		id, err := s.Store.UpsertAccount(ctx, acc, func(id string) []byte { return s.Box.Seal(pending.token, id) })
		if err != nil {
			return Account{}, err
		}
		acc.ID = id
		s.Cache.Drop("acct:" + id + ":")
		codes = append(codes, acc.ZermeloUser)
		if i == 0 {
			first = toAccount(acc)
		}
	}
	if pending.parent != "" && len(codes) > 0 {
		dropped, err := s.Store.DropChildren(ctx, userID, pending.accs[0].School, pending.parent, codes)
		if err != nil {
			return Account{}, err
		}
		for _, id := range dropped {
			s.Cache.Drop("acct:" + id + ":")
		}
	}
	return first, nil
}

// SetNickname gives an account a name of the user's choosing, shown instead
// of the name from Zermelo. An empty name goes back to Zermelo's.
func (s *Service) SetNickname(ctx context.Context, p Principal, id, nickname string) (Account, error) {
	nickname = strings.Join(strings.Fields(nickname), " ")
	if len([]rune(nickname)) > 40 {
		return Account{}, Errf(http.StatusBadRequest, "invalid_request", "A nickname is at most 40 characters.")
	}
	if !p.allows(id) {
		return Account{}, ErrNotFound
	}
	if err := s.Store.SetNickname(ctx, p.UserID, id, nickname); errors.Is(err, store.ErrNotFound) {
		return Account{}, ErrNotFound
	} else if err != nil {
		return Account{}, err
	}
	return s.Account(ctx, p, id)
}

func (s *Service) Accounts(ctx context.Context, p Principal) ([]Account, error) {
	rows, err := s.Store.Accounts(ctx, p.UserID)
	if err != nil {
		return nil, err
	}
	// Only the profile itself (not an API key or app scoped to some accounts)
	// may swap a parent's old account for its children, since the ids change.
	if p.All && s.upgradeParents(ctx, p.UserID, rows) {
		if rows, err = s.Store.Accounts(ctx, p.UserID); err != nil {
			return nil, err
		}
	}
	out := []Account{}
	for _, a := range rows {
		if !p.allows(a.ID) {
			continue
		}
		if !a.Wide && a.Role == "employee" {
			if token, err := s.Box.Open(a.TokenEnc, a.ID); err == nil {
				a = s.healWide(ctx, a, token)
			}
		}
		out = append(out, toAccount(a))
	}
	return out, nil
}

// account loads one account the principal may use, with its decrypted token.
// The token stays inside this package.
func (s *Service) account(ctx context.Context, p Principal, id string) (store.Account, string, error) {
	if !p.allows(id) {
		return store.Account{}, "", ErrNotFound
	}
	a, err := s.Store.Account(ctx, p.UserID, id)
	if errors.Is(err, store.ErrNotFound) {
		return a, "", ErrNotFound
	} else if err != nil {
		return a, "", err
	}
	token, err := s.Box.Open(a.TokenEnc, a.ID)
	if err != nil {
		slog.Error("cannot decrypt account token; was MELON_SECRET changed?", "account", a.ID)
		return a, "", Errf(http.StatusConflict, "account_link_expired", "This account needs to be linked again.")
	}
	return s.healWide(ctx, a, token), token, nil
}

func (s *Service) Account(ctx context.Context, p Principal, id string) (Account, error) {
	a, _, err := s.account(ctx, p, id)
	return toAccount(a), err
}

func (s *Service) Unlink(ctx context.Context, p Principal, id string) error {
	if !p.allows(id) {
		return ErrNotFound
	}
	if err := s.Store.DeleteAccount(ctx, p.UserID, id); errors.Is(err, store.ErrNotFound) {
		return ErrNotFound
	} else if err != nil {
		return err
	}
	s.Cache.Drop("acct:" + id + ":")
	return nil
}

func (s *Service) upstreamErr(err error) error {
	switch {
	case errors.Is(err, zermelo.ErrBadCode):
		return Errf(http.StatusUnprocessableEntity, "invalid_link_code", "That link code is wrong or has expired. Codes are only valid for a short time.")
	case errors.Is(err, zermelo.ErrNoSchool):
		return Errf(http.StatusUnprocessableEntity, "school_not_found", "No Zermelo portal with that name was found.")
	case errors.Is(err, zermelo.ErrUnauthorized):
		return Errf(http.StatusConflict, "account_link_expired", "Zermelo no longer accepts this account's token. Link the account again.")
	case errors.Is(err, zermelo.ErrForbidden):
		return Errf(http.StatusForbidden, "forbidden", "Zermelo does not allow this account to see that.")
	case errors.Is(err, zermelo.ErrRateLimited):
		return Errf(http.StatusServiceUnavailable, "upstream_rate_limited", "Zermelo is receiving too many requests. Try again in a moment.")
	case errors.Is(err, zermelo.ErrUnavailable), errors.Is(err, context.DeadlineExceeded):
		slog.Warn("zermelo unavailable", "err", err)
		return Errf(http.StatusBadGateway, "upstream_unavailable", "Zermelo cannot be reached right now.")
	}
	return err
}

// ---- people ----

func (s *Service) directory(ctx context.Context, a store.Account, token string) ([]zermelo.User, error) {
	users, _, err := zermelo.Get(ctx, s.Cache, "acct:"+a.ID+":users", directoryTTL, func(ctx context.Context) ([]zermelo.User, error) {
		return s.Up.Users(ctx, a.School, token)
	})
	if err != nil {
		return nil, s.upstreamErr(err)
	}
	return users, nil
}

func toPerson(u zermelo.User) Person {
	p := Person{Code: u.Code, Name: u.Name(), Type: "student"}
	if u.IsEmployee && !u.IsStudent {
		p.Type = "employee"
	}
	if p.Name == "" {
		p.Name = u.Code
	}
	return p
}

// People searches the people this account can see, by name or code. An
// account whose token can list people searches Zermelo's own list. A staff
// account whose token cannot searches the names other Melon users at the same
// school gave for their own code; it only finds people who use Melon.
func (s *Service) People(ctx context.Context, p Principal, accountID, query string, limit int) ([]Person, error) {
	a, token, err := s.account(ctx, p, accountID)
	if err != nil {
		return nil, err
	}
	var candidates []Person
	switch {
	case a.Wide:
		users, err := s.directory(ctx, a, token)
		if err != nil {
			return nil, err
		}
		for _, u := range users {
			if u.IsStudent || u.IsEmployee {
				candidates = append(candidates, toPerson(u))
			}
		}
	case a.Role == "employee":
		known, err := s.Store.KnownPeople(ctx, a.School)
		if err != nil {
			return nil, err
		}
		for _, k := range known {
			candidates = append(candidates, Person{Code: k.Code, Name: k.Name, Type: k.Kind})
		}
	default:
		return nil, Errf(http.StatusForbidden, "forbidden", "This account can only see its own schedule.")
	}
	return rankPeople(candidates, query, limit), nil
}

// rankPeople keeps the people who match every word of the query, best match first.
func rankPeople(people []Person, query string, limit int) []Person {
	if limit <= 0 || limit > 100 {
		limit = 25
	}
	terms := strings.Fields(fold(query))
	type hit struct {
		p    Person
		rank int
	}
	var hits []hit
	for _, person := range people {
		hay := fold(person.Name)
		code := strings.ToLower(person.Code)
		rank, ok := 2, true
		for _, t := range terms {
			switch {
			case code == t || strings.HasPrefix(hay, t):
				rank = 0
			case strings.Contains(" "+hay, " "+t) || strings.HasPrefix(code, t):
				rank = min(rank, 1)
			case strings.Contains(hay, t):
			default:
				ok = false
			}
		}
		if ok {
			hits = append(hits, hit{person, rank})
		}
	}
	sort.SliceStable(hits, func(i, j int) bool {
		if hits[i].rank != hits[j].rank {
			return hits[i].rank < hits[j].rank
		}
		return hits[i].p.Name < hits[j].p.Name
	})
	out := []Person{}
	for i := 0; i < len(hits) && i < limit; i++ {
		out = append(out, hits[i].p)
	}
	return out
}

// validCode accepts what Zermelo user codes look like (digits or letters, a
// few separators) and nothing that could change the request it goes into.
func validCode(code string) bool {
	if code == "" || len(code) > 32 {
		return false
	}
	for _, r := range code {
		if !(r >= 'a' && r <= 'z' || r >= '0' && r <= '9' || r == '.' || r == '-' || r == '_') {
			return false
		}
	}
	return true
}

// fold lowercases and strips the diacritics common in Dutch names, so that
// "zoe" finds "Zoë".
func fold(s string) string {
	return strings.NewReplacer("ë", "e", "é", "e", "è", "e", "ê", "e", "ï", "i", "í", "i", "ö", "o", "ó", "o", "ü", "u", "ú", "u", "á", "a", "à", "a", "ä", "a", "ç", "c", "ñ", "n").Replace(strings.ToLower(s))
}

// ---- schedule ----

type ScheduleQuery struct {
	From, To time.Time // inclusive dates in the school's timezone
	Person   string    // empty: the account's own schedule
	Lang     string
	// Fresh skips the cache (down to a small floor that protects Zermelo).
	Fresh  bool
	MaxAge time.Duration
}

func (s *Service) Schedule(ctx context.Context, p Principal, accountID string, q ScheduleQuery) (Schedule, error) {
	a, token, err := s.account(ctx, p, accountID)
	if err != nil {
		return Schedule{}, err
	}
	if q.To.Before(q.From) {
		return Schedule{}, Errf(http.StatusBadRequest, "invalid_request", "'to' must not be before 'from'.")
	}
	if q.To.Sub(q.From) > MaxRangeDays*24*time.Hour {
		return Schedule{}, Errf(http.StatusBadRequest, "invalid_request", "A schedule request can span at most %d days.", MaxRangeDays)
	}

	if a.Role == "parent" && a.OwnerCode == "" {
		// A parent's own code has no schedule; only their children's do.
		return Schedule{}, Errf(http.StatusNotFound, "no_children", "This parent account has no students linked to it in Zermelo.")
	}
	person := Person{Code: a.ZermeloUser, Name: a.DisplayName, Type: "student"}
	if a.Role == "employee" {
		person.Type = "employee"
	}
	// A teacher whose token cannot list users still reads others by code.
	byCode := false
	if q.Person != "" && q.Person != a.ZermeloUser {
		if !a.Wide && a.Role == "employee" {
			code := strings.ToLower(strings.TrimSpace(q.Person))
			if !validCode(code) {
				return Schedule{}, Errf(http.StatusBadRequest, "invalid_request", "That is not a user code.")
			}
			person = Person{Code: code, Name: code, Type: "employee"}
			if _, err := strconv.Atoi(code); err == nil {
				person.Type = "student"
			}
			byCode = true
		} else if !a.Wide {
			return Schedule{}, Errf(http.StatusForbidden, "forbidden", "This account can only see its own schedule.")
		}
	}
	if q.Person != "" && q.Person != a.ZermeloUser && !byCode {
		users, err := s.directory(ctx, a, token)
		if err != nil {
			return Schedule{}, err
		}
		found := false
		for _, u := range users {
			if u.Code == q.Person {
				person, found = toPerson(u), true
				break
			}
		}
		if !found {
			return Schedule{}, Errf(http.StatusNotFound, "person_not_found", "This account cannot see anyone with code %q.", q.Person)
		}
	}
	kind := "student"
	if person.Type == "employee" {
		kind = "teacher"
	}

	ttl := scheduleTTL
	if q.MaxAge > 0 {
		ttl = q.MaxAge
	}
	if q.Fresh {
		ttl = zermelo.MinAge
	}
	overrides, err := s.Store.SubjectOverrides(ctx, a.ID)
	if err != nil {
		return Schedule{}, err
	}
	global, err := s.globalSubjects(ctx)
	if err != nil {
		return Schedule{}, err
	}
	teachers, _, err := s.teacherNames(ctx, a, token)
	if err != nil {
		return Schedule{}, err
	}
	groups, err := s.Store.GroupNames(ctx, a.ID)
	if err != nil {
		return Schedule{}, err
	}

	// One upstream request per ISO week, in parallel.
	var weeks []string
	for d := mondayOf(q.From); !d.After(q.To); d = d.AddDate(0, 0, 7) {
		y, w := d.ISOWeek()
		weeks = append(weeks, fmt.Sprintf("%04d%02d", y, w))
	}
	type weekResult struct {
		appts []zermelo.Appointment
		res   zermelo.Result
		err   error
	}
	results := make([]weekResult, len(weeks))
	done := make(chan int, len(weeks))
	for i, week := range weeks {
		go func() {
			key := fmt.Sprintf("acct:%s:schedule:%s:%s:%s", a.ID, kind, person.Code, week)
			if byCode {
				key = fmt.Sprintf("acct:%s:appointments:%s:%s", a.ID, person.Code, week)
			}
			r := &results[i]
			r.appts, r.res, r.err = zermelo.Get(ctx, s.Cache, key, ttl, func(ctx context.Context) ([]zermelo.Appointment, error) {
				if byCode {
					from, err := zermelo.WeekStart(week, s.Loc)
					if err != nil {
						return nil, err
					}
					return s.Up.Appointments(ctx, a.School, token, person.Code, from, from.AddDate(0, 0, 7))
				}
				return s.Up.LiveSchedule(ctx, a.School, token, kind, person.Code, week)
			})
			done <- i
		}()
	}
	for range weeks {
		<-done
	}

	out := Schedule{Person: person, From: q.From.Format(time.DateOnly), To: q.To.Format(time.DateOnly), Lessons: []Lesson{}, ShortDays: []string{}, FetchedAt: time.Now()}
	end := q.To.AddDate(0, 0, 1)
	for _, r := range results {
		if r.err != nil {
			return Schedule{}, s.upstreamErr(r.err)
		}
		if r.res.FetchedAt.Before(out.FetchedAt) {
			out.FetchedAt = r.res.FetchedAt
		}
		out.Stale = out.Stale || r.res.Stale
		for _, ap := range r.appts {
			start := time.Unix(ap.Start, 0).In(s.Loc)
			if start.Before(q.From) || !start.Before(end) {
				continue
			}
			out.Lessons = append(out.Lessons, toLesson(ap, s.Loc, q.Lang, overrides, global, teachers, groups))
		}
	}
	out.ShortDays = normalizeShortDays(out.Lessons)
	// Detentions are the account's own; someone else's schedule never shows them.
	if !byCode && person.Code == a.ZermeloUser {
		extra, err := s.detentionLessons(ctx, a, q.From, q.To, q.Lang, overrides, global)
		if err != nil {
			return Schedule{}, err
		}
		out.Lessons = append(out.Lessons, extra...)
	}
	sort.SliceStable(out.Lessons, func(i, j int) bool {
		a, b := out.Lessons[i], out.Lessons[j]
		if !a.Start.Equal(b.Start) {
			return a.Start.Before(b.Start)
		}
		// Within one slot, show what is happening before what was cancelled.
		return a.Status != "cancelled" && b.Status == "cancelled"
	})
	if q.Person == "" || q.Person == a.ZermeloUser {
		// Parents have no homework; their lessons carry an empty list.
		if a.Role == "parent" {
			for i := range out.Lessons {
				out.Lessons[i].Homework = []Homework{}
			}
		} else if err := s.attachHomework(ctx, a.ID, &out, q.From, end); err != nil {
			return Schedule{}, err
		}
		if err := s.attachWeekPlans(ctx, a.ID, &out); err != nil {
			return Schedule{}, err
		}
	}
	// The notification poller reads every minute; that is not people looking.
	if p.Kind != "notify" {
		s.Usage.Record(time.Now().In(s.Loc), p.Kind, len(out.Lessons))
	}
	return out, nil
}

func toLesson(ap zermelo.Appointment, loc *time.Location, lang string, overrides map[string]string, global map[string]subjects.Name, teachers, groups map[string]string) Lesson {
	start := time.Unix(ap.Start, 0).In(loc)
	l := Lesson{
		ID:         fmt.Sprint(ap.ID),
		Instance:   fmt.Sprint(ap.ID),
		Homework:   []Homework{},
		Date:       start.Format(time.DateOnly),
		Start:      start,
		End:        time.Unix(ap.End, 0).In(loc),
		Type:       strings.ToLower(ap.Type),
		Subjects:   []Subject{},
		Teachers:   []Teacher{},
		Locations:  dedupe(ap.Locations),
		Groups:     []string{},
		GroupCodes: dedupe(ap.Groups),
		Status:     "scheduled",
		Changes:    []string{},
		ChangeNote: strings.TrimSpace(ap.ChangeDescription),
		Note:       strings.TrimSpace(ap.SchedulerRemark),
		Online:     ap.Online,
		OnlineURL:  ap.OnlineLocationURL,
		Optional:   ap.Optional,
	}
	if ap.Instance > 0 {
		l.Instance = fmt.Sprint(ap.Instance)
	}
	if l.Type == "" {
		l.Type = "lesson"
	}
	if ap.StartSlot != nil {
		l.Period = &Period{From: *ap.StartSlot, To: *ap.StartSlot}
		if ap.EndSlot != nil {
			l.Period.To = *ap.EndSlot
		}
	}
	for _, code := range l.GroupCodes {
		name := groups[strings.ToLower(code)]
		if name == "" {
			name = code
		}
		l.Groups = append(l.Groups, name)
	}
	for _, code := range dedupe(ap.Teachers) {
		name := teachers[strings.ToLower(code)]
		if name == "" {
			name = code
		}
		l.Teachers = append(l.Teachers, Teacher{Code: code, Name: name})
	}
	var names []string
	for _, code := range dedupe(ap.Subjects) {
		name, _ := subjects.Resolve(code, lang, overrides, global)
		l.Subjects = append(l.Subjects, Subject{Code: code, Name: name})
		names = append(names, name)
	}
	switch {
	case len(names) > 0:
		l.Title = strings.Join(names, ", ")
	case l.Note != "":
		l.Title = l.Note
	case l.Type == "choice":
		l.Title = OpenChoiceTitle(lang)
	default:
		l.Title = l.Type
	}
	if zermelo.IsOpenChoice(ap) {
		l.Options = choiceOptions(ap.Actions, loc, lang, overrides, global, teachers)
	}
	if l.Type == "activity" && looksLikeTest(l.Title, l.Subjects) {
		l.Type = "exam"
	}
	for name, changed := range map[string]bool{"teacher": ap.TeacherChanged, "location": ap.LocationChanged, "group": ap.GroupChanged, "time": ap.TimeChanged} {
		if changed {
			l.Changes = append(l.Changes, name)
		}
	}
	sort.Strings(l.Changes)
	if ap.TeacherChanged {
		l.ChangeNote = nameTeachers(l.ChangeNote, teachers)
	}
	switch {
	case ap.Cancelled:
		l.Status = "cancelled"
	case len(l.Changes) > 0:
		l.Status = "changed"
	}
	l.Previous, l.ChangeRest = map[string]string{}, l.ChangeNote
	if l.Status == "changed" {
		l.Previous, l.ChangeRest = parseChangeNote(l.ChangeNote, l.Changes, lang)
	}
	if ap.LastModified > 0 {
		t := time.Unix(ap.LastModified, 0).In(loc)
		l.UpdatedAt = &t
	}
	return l
}

// choiceOptions turns the lessons an open choice slot offers into options,
// with subject and teacher names as Melon shows them everywhere else. Lessons
// that were cancelled are no option and are left out.
func choiceOptions(actions []zermelo.Action, loc *time.Location, lang string, overrides map[string]string, global map[string]subjects.Name, teachers map[string]string) []ChoiceOption {
	out := []ChoiceOption{}
	for _, a := range actions {
		ap := a.Appointment
		if ap.Cancelled {
			continue
		}
		o := ChoiceOption{
			ID:        fmt.Sprint(ap.ID),
			Start:     time.Unix(ap.Start, 0).In(loc),
			End:       time.Unix(ap.End, 0).In(loc),
			Subjects:  []Subject{},
			Teachers:  []Teacher{},
			Locations: dedupe(ap.Locations),
			Full:      ap.Full(),
			CanEnroll: a.Allowed,
		}
		var names []string
		for _, code := range dedupe(ap.Subjects) {
			name, _ := subjects.Resolve(code, lang, overrides, global)
			o.Subjects = append(o.Subjects, Subject{Code: code, Name: name})
			names = append(names, name)
		}
		for _, code := range dedupe(ap.Teachers) {
			name := teachers[strings.ToLower(code)]
			if name == "" {
				name = code
			}
			o.Teachers = append(o.Teachers, Teacher{Code: code, Name: name})
		}
		switch {
		case len(names) > 0:
			o.Title = strings.Join(names, ", ")
		case strings.TrimSpace(ap.SchedulerRemark) != "":
			o.Title = strings.TrimSpace(ap.SchedulerRemark)
		default:
			o.Title = strings.ToLower(ap.Type)
		}
		out = append(out, o)
	}
	return out
}

// nameTeachers swaps teacher codes in Zermelo's change text ("was dkr") for
// the names we know. Only whole words count, and callers only use it when the
// teacher is what changed, so a code that is also a Dutch word is left alone
// everywhere else.
func nameTeachers(note string, teachers map[string]string) string {
	if note == "" || len(teachers) == 0 {
		return note
	}
	var b strings.Builder
	word := func(w string) {
		if name := teachers[strings.ToLower(w)]; name != "" {
			w = name
		}
		b.WriteString(w)
	}
	start := -1
	for i, r := range note {
		if unicode.IsLetter(r) || unicode.IsDigit(r) {
			if start < 0 {
				start = i
			}
			continue
		}
		if start >= 0 {
			word(note[start:i])
			start = -1
		}
		b.WriteRune(r)
	}
	if start >= 0 {
		word(note[start:])
	}
	return b.String()
}

func dedupe(in []string) []string {
	out := make([]string, 0, len(in))
	seen := map[string]bool{}
	for _, v := range in {
		if v != "" && !seen[v] {
			seen[v] = true
			out = append(out, v)
		}
	}
	return out
}

func mondayOf(t time.Time) time.Time {
	wd := (int(t.Weekday()) + 6) % 7
	return time.Date(t.Year(), t.Month(), t.Day()-wd, 0, 0, 0, 0, t.Location())
}

// Today returns midnight today in the school timezone.
// Count notes that something happened, for the admin's statistics. It says
// nothing about who did it.
func (s *Service) Count(event, detail string) {
	s.Analytics.Event(s.Today().Format(time.DateOnly), event, detail)
}

func (s *Service) Today() time.Time {
	n := time.Now().In(s.Loc)
	return time.Date(n.Year(), n.Month(), n.Day(), 0, 0, 0, 0, s.Loc)
}

// ---- announcements ----

func (s *Service) Announcements(ctx context.Context, p Principal, accountID string) ([]Announcement, zermelo.Result, error) {
	a, token, err := s.account(ctx, p, accountID)
	if err != nil {
		return nil, zermelo.Result{}, err
	}
	rows, res, err := zermelo.Get(ctx, s.Cache, "acct:"+a.ID+":announcements", 2*time.Minute, func(ctx context.Context) ([]zermelo.Announcement, error) {
		return s.Up.Announcements(ctx, a.School, token)
	})
	if errors.Is(err, zermelo.ErrForbidden) {
		return []Announcement{}, zermelo.Result{FetchedAt: time.Now()}, nil
	} else if err != nil {
		return nil, res, s.upstreamErr(err)
	}
	out := []Announcement{}
	for _, r := range rows {
		out = append(out, Announcement{ID: fmt.Sprint(r.ID), Title: strings.TrimSpace(r.Title), Text: strings.TrimSpace(r.Text), Start: time.Unix(r.Start, 0).In(s.Loc), End: time.Unix(r.End, 0).In(s.Loc)})
	}
	return out, res, nil
}

// ---- teachers ----

// teacherNames maps lowercase teacher codes to names: what an admin set for
// the school, then the school's staff list when the account can see it, with
// the account's own names on top. custom holds the codes the account named
// itself.
func (s *Service) teacherNames(ctx context.Context, a store.Account, token string) (names map[string]string, custom map[string]string, err error) {
	custom, err = s.Store.TeacherNames(ctx, a.ID)
	if err != nil {
		return nil, nil, err
	}
	names, err = s.Store.SchoolTeachers(ctx, a.School)
	if err != nil {
		return nil, nil, err
	}
	if a.Wide {
		// Best effort: a schedule without full names beats no schedule.
		if users, err := s.directory(ctx, a, token); err == nil {
			for _, u := range users {
				if u.IsEmployee && u.Name() != "" {
					names[strings.ToLower(u.Code)] = u.Name()
				}
			}
		}
	}
	if a.Role != "employee" {
		// Students cannot list the staff, but their courses name the teachers
		// by code. Without a full name the code stands in for it.
		for _, code := range s.courseTeachers(ctx, a, token) {
			if _, ok := names[code]; !ok {
				names[code] = code
			}
		}
	}
	for code, name := range custom {
		names[code] = name
	}
	return names, custom, nil
}

// courseTeachers lists the teacher codes on a student's courses this school
// year. Best effort: a schedule still works without them.
func (s *Service) courseTeachers(ctx context.Context, a store.Account, token string) []string {
	year := schoolYear(time.Now().In(s.Loc))
	courses, _, err := zermelo.Get(ctx, s.Cache, fmt.Sprintf("acct:%s:courses:%d", a.ID, year), coursesTTL, func(ctx context.Context) ([]zermelo.Course, error) {
		out, err := s.Up.Courses(ctx, a.School, token, year)
		if errors.Is(err, zermelo.ErrForbidden) {
			// Zermelo refuses this for some accounts. Remember the empty answer
			// for the whole TTL instead of asking again on every schedule.
			return nil, nil
		}
		return out, err
	})
	if err != nil {
		slog.Debug("cannot read courses for teacher names", "account", a.ID, "error", err)
		return nil
	}
	var codes []string
	for _, c := range courses {
		for _, t := range c.Teachers {
			if code := strings.ToLower(strings.TrimSpace(t)); code != "" {
				codes = append(codes, code)
			}
		}
	}
	return codes
}

// schoolYear is the school year a date falls in. Years start in August, so
// November 2026 is 2026 and March 2027 is still 2026.
func schoolYear(now time.Time) int {
	if now.Month() >= time.August {
		return now.Year()
	}
	return now.Year() - 1
}

// Teachers lists every teacher code Melon has a name for on this account.
func (s *Service) Teachers(ctx context.Context, p Principal, accountID string) ([]TeacherEntry, error) {
	a, token, err := s.account(ctx, p, accountID)
	if err != nil {
		return nil, err
	}
	names, custom, err := s.teacherNames(ctx, a, token)
	if err != nil {
		return nil, err
	}
	out := []TeacherEntry{}
	for code, name := range names {
		_, isCustom := custom[code]
		out = append(out, TeacherEntry{Code: code, Name: name, Custom: isCustom})
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Code < out[j].Code })
	return out, nil
}

func (s *Service) SetTeacher(ctx context.Context, p Principal, accountID, code, name string) error {
	a, _, err := s.account(ctx, p, accountID)
	if err != nil {
		return err
	}
	code = strings.ToLower(strings.TrimSpace(code))
	name = strings.TrimSpace(name)
	if code == "" || len(code) > 32 || name == "" || len(name) > 80 {
		return Errf(http.StatusBadRequest, "invalid_request", "A teacher needs a code (max 32 characters) and a name (max 80).")
	}
	return s.Store.SetTeacherName(ctx, a.ID, code, name)
}

func (s *Service) ResetTeacher(ctx context.Context, p Principal, accountID, code string) error {
	a, _, err := s.account(ctx, p, accountID)
	if err != nil {
		return err
	}
	return s.Store.DeleteTeacherName(ctx, a.ID, strings.ToLower(strings.TrimSpace(code)))
}

// ---- groups ----

// Groups lists the names this account gave groups. Groups without one show
// their Zermelo code.
func (s *Service) Groups(ctx context.Context, p Principal, accountID string) ([]GroupEntry, error) {
	a, _, err := s.account(ctx, p, accountID)
	if err != nil {
		return nil, err
	}
	names, err := s.Store.GroupNames(ctx, a.ID)
	if err != nil {
		return nil, err
	}
	out := []GroupEntry{}
	for code, name := range names {
		out = append(out, GroupEntry{Code: code, Name: name})
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Code < out[j].Code })
	return out, nil
}

func (s *Service) SetGroup(ctx context.Context, p Principal, accountID, code, name string) error {
	a, _, err := s.account(ctx, p, accountID)
	if err != nil {
		return err
	}
	code = strings.ToLower(strings.TrimSpace(code))
	name = strings.TrimSpace(name)
	if code == "" || len(code) > 64 || name == "" || len(name) > 40 {
		return Errf(http.StatusBadRequest, "invalid_request", "A group needs a code (max 64 characters) and a name (max 40).")
	}
	return s.Store.SetGroupName(ctx, a.ID, code, name)
}

func (s *Service) ResetGroup(ctx context.Context, p Principal, accountID, code string) error {
	a, _, err := s.account(ctx, p, accountID)
	if err != nil {
		return err
	}
	return s.Store.DeleteGroupName(ctx, a.ID, strings.ToLower(strings.TrimSpace(code)))
}

// ---- subjects ----

// Subjects lists every known code with its effective name for this account.
func (s *Service) Subjects(ctx context.Context, p Principal, accountID, lang string) ([]SubjectEntry, error) {
	a, _, err := s.account(ctx, p, accountID)
	if err != nil {
		return nil, err
	}
	overrides, err := s.Store.SubjectOverrides(ctx, a.ID)
	if err != nil {
		return nil, err
	}
	global, err := s.globalSubjects(ctx)
	if err != nil {
		return nil, err
	}
	seen := map[string]bool{}
	out := []SubjectEntry{}
	add := func(code string) {
		if seen[code] {
			return
		}
		seen[code] = true
		def, _ := subjects.Resolve(code, lang, nil, global)
		name, _ := subjects.Resolve(code, lang, overrides, global)
		_, custom := overrides[code]
		out = append(out, SubjectEntry{Code: code, Name: name, DefaultName: def, Custom: custom})
	}
	for code := range overrides {
		add(code)
	}
	for code := range global {
		add(code)
	}
	for code := range subjects.Defaults {
		add(code)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Code < out[j].Code })
	return out, nil
}

func (s *Service) SetSubject(ctx context.Context, p Principal, accountID, code, name string) error {
	a, _, err := s.account(ctx, p, accountID)
	if err != nil {
		return err
	}
	code = strings.ToLower(strings.TrimSpace(code))
	name = strings.TrimSpace(name)
	if code == "" || len(code) > 32 || name == "" || len(name) > 80 {
		return Errf(http.StatusBadRequest, "invalid_request", "A subject needs a code (max 32 characters) and a name (max 80).")
	}
	if err := s.Store.SetSubjectOverride(ctx, a.ID, code, name); err != nil {
		return err
	}
	s.Count(analytics.SubjectRename, "")
	return nil
}

func (s *Service) ResetSubject(ctx context.Context, p Principal, accountID, code string) error {
	a, _, err := s.account(ctx, p, accountID)
	if err != nil {
		return err
	}
	return s.Store.DeleteSubjectOverride(ctx, a.ID, strings.ToLower(strings.TrimSpace(code)))
}

// globalSubjects is every subject name an admin set, by lowercase code.
func (s *Service) globalSubjects(ctx context.Context) (map[string]subjects.Name, error) {
	rows, err := s.Store.GlobalSubjects(ctx)
	if err != nil {
		return nil, err
	}
	out := make(map[string]subjects.Name, len(rows))
	for _, g := range rows {
		out[g.Code] = subjects.Name{NL: g.NL, EN: g.EN}
	}
	return out, nil
}

// DefaultSubjects lists the built-in and global subject names, what every
// account starts with.
func (s *Service) DefaultSubjects(ctx context.Context, lang string) ([]Subject, error) {
	global, err := s.globalSubjects(ctx)
	if err != nil {
		return nil, err
	}
	out := []Subject{}
	seen := map[string]bool{}
	for _, codes := range []map[string]subjects.Name{global, subjects.Defaults} {
		for code := range codes {
			if !seen[code] {
				seen[code] = true
				name, _ := subjects.Resolve(code, lang, nil, global)
				out = append(out, Subject{Code: code, Name: name})
			}
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Code < out[j].Code })
	return out, nil
}

// DefaultSubjectName is what a code is called before an account renames it.
func (s *Service) DefaultSubjectName(ctx context.Context, code, lang string) (string, error) {
	global, err := s.globalSubjects(ctx)
	if err != nil {
		return "", err
	}
	name, _ := subjects.Resolve(code, lang, nil, global)
	return name, nil
}
