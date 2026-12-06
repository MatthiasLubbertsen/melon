package store

import (
	"context"
	"database/sql"
	"errors"
)

// Feedback is one suggestion or bug report: a thread between the profile that
// sent it and the admins.
type Feedback struct {
	ID     string
	UserID string
	Kind   string // idea | bug
	Status string // open | closed
	Page   string
	// AccountName is the linked account that was open when it was sent.
	AccountName string
	CreatedAt   int64
	UpdatedAt   int64
	// Preview is the first message, for lists.
	Preview string
	// Unread is true when the other side wrote since this side last looked.
	Unread   bool
	Messages int
	// The last message each side has seen, and when each side last opened
	// the thread: the read receipts.
	UserSeen, AdminSeen     int64
	UserReadAt, AdminReadAt int64
}

type FeedbackMessage struct {
	ID        int64
	FromAdmin bool
	Author    string
	Body      string
	At        int64
	// EditedAt is when the text last changed; 0 when it never did.
	EditedAt int64
}

const feedbackSchema = `
CREATE TABLE IF NOT EXISTS feedback (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'open', page TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
  -- The last message id each side has seen.
  user_seen INTEGER NOT NULL DEFAULT 0, admin_seen INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS feedback_user ON feedback(user_id, updated_at);
CREATE TABLE IF NOT EXISTS feedback_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  feedback_id TEXT NOT NULL REFERENCES feedback(id) ON DELETE CASCADE,
  from_admin INTEGER NOT NULL, author TEXT NOT NULL, body TEXT NOT NULL, at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS feedback_messages_thread ON feedback_messages(feedback_id, id);
`

// feedbackColumns reads a thread for either side: it is unread when the other
// side wrote a message after the last one this side has seen.
const feedbackColumns = `f.id, f.user_id, f.kind, f.status, f.page, f.account_name, f.created_at, f.updated_at,
	COALESCE((SELECT body FROM feedback_messages WHERE feedback_id = f.id ORDER BY id LIMIT 1), ''),
	EXISTS (SELECT 1 FROM feedback_messages m WHERE m.feedback_id = f.id AND m.from_admin = ? AND m.id > (CASE WHEN ? THEN f.admin_seen ELSE f.user_seen END)),
	(SELECT COUNT(*) FROM feedback_messages WHERE feedback_id = f.id),
	f.user_seen, f.admin_seen, f.user_read_at, f.admin_read_at`

func scanFeedback(row interface{ Scan(...any) error }) (Feedback, error) {
	var f Feedback
	err := row.Scan(&f.ID, &f.UserID, &f.Kind, &f.Status, &f.Page, &f.AccountName, &f.CreatedAt, &f.UpdatedAt, &f.Preview, &f.Unread, &f.Messages, &f.UserSeen, &f.AdminSeen, &f.UserReadAt, &f.AdminReadAt)
	return f, err
}

// CreateFeedback opens a thread with its first message.
func (s *Store) CreateFeedback(ctx context.Context, id, userID, kind, page, accountName, body string) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	n := now()
	if _, err := tx.ExecContext(ctx, `INSERT INTO feedback (id, user_id, kind, page, account_name, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)`, id, userID, kind, page, accountName, n, n); err != nil {
		return err
	}
	res, err := tx.ExecContext(ctx, `INSERT INTO feedback_messages (feedback_id, from_admin, author, body, at) VALUES (?, 0, ?, ?, ?)`, id, userID, body, n)
	if err != nil {
		return err
	}
	msg, _ := res.LastInsertId()
	if _, err := tx.ExecContext(ctx, `UPDATE feedback SET user_seen = ?, user_read_at = ? WHERE id = ?`, msg, n, id); err != nil {
		return err
	}
	return tx.Commit()
}

// OpenFeedbackCount is how many open threads a profile has, to keep one
// profile from flooding the admins.
func (s *Store) OpenFeedbackCount(ctx context.Context, userID string) (int, error) {
	var n int
	err := s.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM feedback WHERE user_id = ? AND status = 'open'`, userID).Scan(&n)
	return n, err
}

// UserFeedback lists a profile's own threads, newest activity first.
func (s *Store) UserFeedback(ctx context.Context, userID string) ([]Feedback, error) {
	return s.listFeedback(ctx, `SELECT `+feedbackColumns+` FROM feedback f WHERE f.user_id = ? ORDER BY f.updated_at DESC LIMIT 100`, true, false, userID)
}

// AllFeedback lists every thread for the admins, filtered on status unless
// that is empty.
func (s *Store) AllFeedback(ctx context.Context, status string, limit int) ([]Feedback, error) {
	return s.listFeedback(ctx, `SELECT `+feedbackColumns+` FROM feedback f WHERE ? = '' OR f.status = ? ORDER BY f.updated_at DESC LIMIT ?`, false, true, status, status, limit)
}

func (s *Store) listFeedback(ctx context.Context, query string, otherIsAdmin, asAdmin bool, args ...any) ([]Feedback, error) {
	rows, err := s.db.QueryContext(ctx, query, append([]any{otherIsAdmin, asAdmin}, args...)...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Feedback{}
	for rows.Next() {
		f, err := scanFeedback(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, f)
	}
	return out, rows.Err()
}

// UnreadFeedback counts threads with news for the admins.
func (s *Store) UnreadFeedback(ctx context.Context) (int, error) {
	var n int
	err := s.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM feedback f WHERE EXISTS (SELECT 1 FROM feedback_messages m WHERE m.feedback_id = f.id AND m.from_admin = 0 AND m.id > f.admin_seen)`).Scan(&n)
	return n, err
}

// FeedbackOwner is who sent a thread and whether it is an idea or a bug,
// without marking anything seen.
func (s *Store) FeedbackOwner(ctx context.Context, id string) (userID, kind string, err error) {
	err = s.db.QueryRowContext(ctx, `SELECT user_id, kind FROM feedback WHERE id = ?`, id).Scan(&userID, &kind)
	if errors.Is(err, sql.ErrNoRows) {
		err = ErrNotFound
	}
	return userID, kind, err
}

// FeedbackThread loads one thread and its messages and marks it seen by the
// side asking. userID limits it to that profile's threads; admins pass "".
func (s *Store) FeedbackThread(ctx context.Context, id, userID string, asAdmin bool) (Feedback, []FeedbackMessage, error) {
	return s.feedbackThread(ctx, id, userID, asAdmin, true)
}

// PeekFeedbackThread loads a thread like FeedbackThread without marking it
// seen, for agents reading on an admin's behalf: the admins still get to
// see what is new themselves.
func (s *Store) PeekFeedbackThread(ctx context.Context, id string) (Feedback, []FeedbackMessage, error) {
	return s.feedbackThread(ctx, id, "", true, false)
}

func (s *Store) feedbackThread(ctx context.Context, id, userID string, asAdmin, markSeen bool) (Feedback, []FeedbackMessage, error) {
	f, err := scanFeedback(s.db.QueryRowContext(ctx, `SELECT `+feedbackColumns+` FROM feedback f WHERE f.id = ? AND (? = '' OR f.user_id = ?)`, !asAdmin, asAdmin, id, userID, userID))
	if errors.Is(err, sql.ErrNoRows) {
		return f, nil, ErrNotFound
	} else if err != nil {
		return f, nil, err
	}
	rows, err := s.db.QueryContext(ctx, `SELECT id, from_admin, author, body, at, COALESCE(edited_at, 0) FROM feedback_messages WHERE feedback_id = ? ORDER BY id`, id)
	if err != nil {
		return f, nil, err
	}
	defer rows.Close()
	msgs := []FeedbackMessage{}
	for rows.Next() {
		var m FeedbackMessage
		if err := rows.Scan(&m.ID, &m.FromAdmin, &m.Author, &m.Body, &m.At, &m.EditedAt); err != nil {
			return f, nil, err
		}
		msgs = append(msgs, m)
	}
	if err := rows.Err(); err != nil {
		return f, nil, err
	}
	if !markSeen {
		return f, msgs, nil
	}
	seen, readAt := "user_seen", "user_read_at"
	if asAdmin {
		seen, readAt = "admin_seen", "admin_read_at"
	}
	last := int64(0)
	if len(msgs) > 0 {
		last = msgs[len(msgs)-1].ID
	}
	n := now()
	_, err = s.db.ExecContext(ctx, `UPDATE feedback SET `+seen+` = MAX(`+seen+`, ?), `+readAt+` = ? WHERE id = ?`, last, n, id)
	// Answer with this side's own receipt as it is now.
	if asAdmin {
		f.AdminSeen, f.AdminReadAt = max(f.AdminSeen, last), n
	} else {
		f.UserSeen, f.UserReadAt = max(f.UserSeen, last), n
	}
	return f, msgs, err
}

// AddFeedbackMessage adds a reply. A reply from the user reopens a closed
// thread, so nothing they write goes unseen.
func (s *Store) AddFeedbackMessage(ctx context.Context, id, author string, fromAdmin bool, body string) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	var exists int
	if err := tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM feedback WHERE id = ?`, id).Scan(&exists); err != nil {
		return err
	} else if exists == 0 {
		return ErrNotFound
	}
	n := now()
	res, err := tx.ExecContext(ctx, `INSERT INTO feedback_messages (feedback_id, from_admin, author, body, at) VALUES (?, ?, ?, ?, ?)`, id, fromAdmin, author, body, n)
	if err != nil {
		return err
	}
	msg, _ := res.LastInsertId()
	// Writing means having seen everything before it.
	update := `UPDATE feedback SET updated_at = ?, user_seen = ?, user_read_at = ?, status = 'open' WHERE id = ?`
	if fromAdmin {
		update = `UPDATE feedback SET updated_at = ?, admin_seen = ?, admin_read_at = ? WHERE id = ?`
	}
	if err := affected(tx.ExecContext(ctx, update, n, msg, n, id)); err != nil {
		return err
	}
	return tx.Commit()
}

func (s *Store) SetFeedbackStatus(ctx context.Context, id, status string) error {
	return affected(s.db.ExecContext(ctx, `UPDATE feedback SET status = ? WHERE id = ?`, status, id))
}

// FeedbackMessageInfo is one message of a thread with whose thread it is
// and whether it opened the thread, for deciding who may change it.
func (s *Store) FeedbackMessageInfo(ctx context.Context, threadID string, msgID int64) (m FeedbackMessage, threadUser string, first bool, err error) {
	err = s.db.QueryRowContext(ctx, `SELECT m.id, m.from_admin, m.author, m.body, m.at, COALESCE(m.edited_at, 0), f.user_id,
		m.id = (SELECT MIN(id) FROM feedback_messages WHERE feedback_id = f.id)
		FROM feedback_messages m JOIN feedback f ON f.id = m.feedback_id WHERE m.feedback_id = ? AND m.id = ?`, threadID, msgID).
		Scan(&m.ID, &m.FromAdmin, &m.Author, &m.Body, &m.At, &m.EditedAt, &threadUser, &first)
	if errors.Is(err, sql.ErrNoRows) {
		err = ErrNotFound
	}
	return m, threadUser, first, err
}

// EditFeedbackMessage replaces a message's text and notes when.
func (s *Store) EditFeedbackMessage(ctx context.Context, threadID string, msgID int64, body string) error {
	return affected(s.db.ExecContext(ctx, `UPDATE feedback_messages SET body = ?, edited_at = ? WHERE feedback_id = ? AND id = ?`, body, now(), threadID, msgID))
}

// DeleteFeedbackMessage removes a message. The first message is what the
// thread is about, so removing it removes the whole thread.
func (s *Store) DeleteFeedbackMessage(ctx context.Context, threadID string, msgID int64) (threadDeleted bool, err error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return false, err
	}
	defer tx.Rollback()
	var first sql.NullInt64
	if err := tx.QueryRowContext(ctx, `SELECT MIN(id) FROM feedback_messages WHERE feedback_id = ?`, threadID).Scan(&first); err != nil {
		return false, err
	}
	if !first.Valid {
		return false, ErrNotFound
	}
	if first.Int64 == msgID {
		if _, err := tx.ExecContext(ctx, `DELETE FROM feedback_messages WHERE feedback_id = ?`, threadID); err != nil {
			return false, err
		}
		if err := affected(tx.ExecContext(ctx, `DELETE FROM feedback WHERE id = ?`, threadID)); err != nil {
			return false, err
		}
		return true, tx.Commit()
	}
	if err := affected(tx.ExecContext(ctx, `DELETE FROM feedback_messages WHERE feedback_id = ? AND id = ?`, threadID, msgID)); err != nil {
		return false, err
	}
	return false, tx.Commit()
}
