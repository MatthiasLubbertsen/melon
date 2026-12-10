package ntfy

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestPublish(t *testing.T) {
	var got Message
	var auth string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		auth = r.Header.Get("Authorization")
		if r.Method != http.MethodPost || r.URL.Path != "/" {
			t.Errorf("%s %s", r.Method, r.URL.Path)
		}
		json.NewDecoder(r.Body).Decode(&got)
		if got.Topic == "melon-denied" {
			http.Error(w, `{"error":"forbidden"}`, http.StatusForbidden)
		}
	}))
	defer srv.Close()

	c := New(srv.URL+"/", "tk_secret")
	m := Message{Topic: "melon-x", Title: "3e uur vervalt", Message: "Wiskündé", Tags: []string{"x"}, Priority: 4}
	if err := c.Publish(context.Background(), m); err != nil {
		t.Fatal(err)
	}
	if auth != "Bearer tk_secret" || got.Topic != "melon-x" || got.Title != m.Title || got.Message != m.Message || got.Priority != 4 || got.Tags[0] != "x" {
		t.Fatalf("%q %+v", auth, got)
	}
	var method, path string
	del := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		method, path, auth = r.Method, r.URL.Path, r.Header.Get("Authorization")
	}))
	defer del.Close()
	if err := New(del.URL, "tk_secret").Delete(context.Background(), "melon-x", "m1a2"); err != nil {
		t.Fatal(err)
	}
	if method != http.MethodDelete || path != "/melon-x/m1a2" || auth != "Bearer tk_secret" {
		t.Fatalf("delete: %s %s %q", method, path, auth)
	}

	err := c.Publish(context.Background(), Message{Topic: "melon-denied"})
	if err == nil || !strings.Contains(err.Error(), "403") {
		t.Fatalf("want a 403 error, got %v", err)
	}
}
