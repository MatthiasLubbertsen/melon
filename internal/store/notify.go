package store

import (
	"context"
	"strings"
	"time"
)

// NotifySettings is a profile's push notifications: where they go and which
// kinds it wants.
type NotifySettings struct {
	UserID string
	// TopicEnc is the sealed ntfy topic. The topic is a secret: whoever knows
	// it can read the notifications.
	TopicEnc []byte
	Kinds    []string
	// Lang is the language the notifications are written in (nl or en).
	Lang      string
	CreatedAt int64
}

const notifySchema = `
CREATE TABLE IF NOT EXISTS notify_settings (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  topic_enc BLOB NOT NULL,
  kinds TEXT NOT NULL DEFAULT '',
  lang TEXT NOT NULL DEFAULT 'nl',
  created_at INTEGER NOT NULL
);
-- What was already sent (or seen while getting started), so nothing is sent twice.
CREATE TABLE IF NOT EXISTS notify_sent (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  key TEXT NOT NULL,
  value TEXT NOT NULL DEFAULT '',
  at INTEGER NOT NULL,
  PRIMARY KEY (user_id, key)
);
-- How many notifications went out per local day and kind, for the admin
-- dashboard. Not tied to a profile. failed counts tries the ntfy server did
-- not take; the poller may try again. Kept for good.
CREATE TABLE IF NOT EXISTS notify_daily (
  day TEXT NOT NULL, kind TEXT NOT NULL,
  sent INTEGER NOT NULL DEFAULT 0, failed INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, kind)
);
`

// notifyBackfill keeps notifications coming for profiles that had them before
// they were set per account. Demo accounts linked next to a real one are left
// off: their lessons are made up.
const notifyBackfill = `
UPDATE accounts SET notify = 1
WHERE user_id IN (SELECT user_id FROM notify_settings)
  AND (school != '` + demoSchool + `'
    OR NOT EXISTS (SELECT 1 FROM accounts o WHERE o.user_id = accounts.user_id AND o.school != '` + demoSchool + `'))
`

// SetAccountNotify turns one account's notifications on or off.
func (s *Store) SetAccountNotify(ctx context.Context, userID, id string, on bool) error {
	return affected(s.db.ExecContext(ctx, `UPDATE accounts SET notify = ? WHERE user_id = ? AND id = ?`, on, userID, id))
}

func (s *Store) NotifySettings(ctx context.Context, userID string) (NotifySettings, error) {
	n := NotifySettings{UserID: userID}
	var kinds string
	err := s.db.QueryRowContext(ctx, `SELECT topic_enc, kinds, lang, created_at FROM notify_settings WHERE user_id = ?`, userID).
		Scan(&n.TopicEnc, &kinds, &n.Lang, &n.CreatedAt)
	n.Kinds = split(kinds)
	return n, one(err)
}

// AllNotifySettings lists every profile that has notifications on.
func (s *Store) AllNotifySettings(ctx context.Context) ([]NotifySettings, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT user_id, topic_enc, kinds, lang, created_at FROM notify_settings ORDER BY user_id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []NotifySettings
	for rows.Next() {
		var n NotifySettings
		var kinds string
		if err := rows.Scan(&n.UserID, &n.TopicEnc, &kinds, &n.Lang, &n.CreatedAt); err != nil {
			return nil, err
		}
		n.Kinds = split(kinds)
		out = append(out, n)
	}
	return out, rows.Err()
}

// SetNotifySettings stores the profile's settings. A nil topic keeps the
// one it has; there must be one already then.
func (s *Store) SetNotifySettings(ctx context.Context, userID string, topicEnc []byte, kinds []string, lang string) error {
	if topicEnc == nil {
		return affected(s.db.ExecContext(ctx, `UPDATE notify_settings SET kinds = ?, lang = ? WHERE user_id = ?`, strings.Join(kinds, ","), lang, userID))
	}
	_, err := s.db.ExecContext(ctx, `INSERT INTO notify_settings (user_id, topic_enc, kinds, lang, created_at) VALUES (?, ?, ?, ?, ?)
		ON CONFLICT (user_id) DO UPDATE SET topic_enc = excluded.topic_enc, kinds = excluded.kinds, lang = excluded.lang`,
		userID, topicEnc, strings.Join(kinds, ","), lang, now())
	return err
}

// DeleteNotify turns notifications off and forgets what was sent.
func (s *Store) DeleteNotify(ctx context.Context, userID string) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if _, err := tx.ExecContext(ctx, `DELETE FROM notify_settings WHERE user_id = ?`, userID); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM notify_sent WHERE user_id = ?`, userID); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, `UPDATE accounts SET notify = 0 WHERE user_id = ?`, userID); err != nil {
		return err
	}
	return tx.Commit()
}

// NotifySent returns what was sent to the profile, by key.
func (s *Store) NotifySent(ctx context.Context, userID string) (map[string]string, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT key, value FROM notify_sent WHERE user_id = ?`, userID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string]string{}
	for rows.Next() {
		var k, v string
		if err := rows.Scan(&k, &v); err != nil {
			return nil, err
		}
		out[k] = v
	}
	return out, rows.Err()
}

// MarkNotifySent remembers keys as sent, with the value they were sent for.
func (s *Store) MarkNotifySent(ctx context.Context, userID string, sent map[string]string) error {
	if len(sent) == 0 {
		return nil
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	at := now()
	for k, v := range sent {
		if _, err := tx.ExecContext(ctx, `INSERT INTO notify_sent (user_id, key, value, at) VALUES (?, ?, ?, ?)
			ON CONFLICT (user_id, key) DO UPDATE SET value = excluded.value, at = excluded.at`, userID, k, v, at); err != nil {
			return err
		}
	}
	return tx.Commit()
}

// ForgetNotifySent drops keys, such as notifications that were deleted.
func (s *Store) ForgetNotifySent(ctx context.Context, userID string, keys []string) error {
	for _, k := range keys {
		if _, err := s.db.ExecContext(ctx, `DELETE FROM notify_sent WHERE user_id = ? AND key = ?`, userID, k); err != nil {
			return err
		}
	}
	return nil
}

// SweepNotifySent forgets lessons and reminders sent longer ago than keep:
// lessons that far back cannot change anymore. Announcements can run for
// months, so they are kept until notifications are turned off.
func (s *Store) SweepNotifySent(ctx context.Context, keep time.Duration) error {
	_, err := s.db.ExecContext(ctx, `DELETE FROM notify_sent WHERE at < ? AND key NOT LIKE 'base:%' AND key NOT LIKE 'ann:%'`, time.Now().Add(-keep).Unix())
	return err
}

// CountNotify counts one notification that was sent, or that failed to.
func (s *Store) CountNotify(ctx context.Context, day, kind string, ok bool) error {
	_, err := s.db.ExecContext(ctx, `INSERT INTO notify_daily (day, kind, sent, failed) VALUES (?, ?, ?, ?)
		ON CONFLICT DO UPDATE SET sent = sent + excluded.sent, failed = failed + excluded.failed`, day, kind, ok, !ok)
	return err
}

// NotifyDay is one day of notifications of one kind.
type NotifyDay struct {
	Day, Kind    string
	Sent, Failed int64
}

// NotifyDays lists every day notifications were counted on, oldest first.
func (s *Store) NotifyDays(ctx context.Context) ([]NotifyDay, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT day, kind, sent, failed FROM notify_daily ORDER BY day, kind`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []NotifyDay
	for rows.Next() {
		var d NotifyDay
		if err := rows.Scan(&d.Day, &d.Kind, &d.Sent, &d.Failed); err != nil {
			return nil, err
		}
		out = append(out, d)
	}
	return out, rows.Err()
}

// NotifyUse is how many profiles and accounts have notifications on. Demo
// accounts, and profiles with nothing else, are left out.
type NotifyUse struct {
	Profiles   int `json:"profiles"`
	ProfilesOn int `json:"profilesOn"`
	// Active are the profiles that opened Melon since the given time.
	Active     int `json:"active"`
	ActiveOn   int `json:"activeOn"`
	Accounts   int `json:"accounts"`
	AccountsOn int `json:"accountsOn"`
	// Kinds is how many of the profiles with notifications on want each kind.
	Kinds map[string]int `json:"-"`
}

func (s *Store) NotifyUse(ctx context.Context, activeSince int64) (NotifyUse, error) {
	u := NotifyUse{Kinds: map[string]int{}}
	const with = `WITH
		profiles AS (SELECT user_id, SUM(notify) > 0 AS notifies, COUNT(*) AS accounts, SUM(notify) AS accounts_on
			FROM accounts WHERE school != '` + demoSchool + `' GROUP BY user_id),
		active AS (SELECT DISTINCT user_id FROM sessions WHERE last_seen > ? AND impersonator IS NULL) `
	err := s.db.QueryRowContext(ctx, with+`SELECT COUNT(*), COALESCE(SUM(notifies), 0),
			COALESCE(SUM(user_id IN (SELECT user_id FROM active)), 0),
			COALESCE(SUM(notifies AND user_id IN (SELECT user_id FROM active)), 0),
			COALESCE(SUM(accounts), 0), COALESCE(SUM(accounts_on), 0) FROM profiles`, activeSince).
		Scan(&u.Profiles, &u.ProfilesOn, &u.Active, &u.ActiveOn, &u.Accounts, &u.AccountsOn)
	if err != nil {
		return u, err
	}
	rows, err := s.db.QueryContext(ctx, with+`SELECT n.kinds FROM notify_settings n JOIN profiles p ON p.user_id = n.user_id WHERE p.notifies`, activeSince)
	if err != nil {
		return u, err
	}
	defer rows.Close()
	for rows.Next() {
		var kinds string
		if err := rows.Scan(&kinds); err != nil {
			return u, err
		}
		for _, k := range split(kinds) {
			u.Kinds[k]++
		}
	}
	return u, rows.Err()
}
