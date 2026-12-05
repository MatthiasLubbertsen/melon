package server

import (
	"net/http"
	"net/http/httptest"
	"testing"
	"testing/fstest"
)

func TestStaticCaching(t *testing.T) {
	srv := &Server{Static: fstest.MapFS{
		"index.html":  {Data: []byte("app")},
		"sw.js":       {Data: []byte("worker")},
		"assets/a.js": {Data: []byte("chunk")},
	}}
	h := srv.staticHandler()
	for path, want := range map[string]string{
		"/sw.js":       "no-cache",
		"/assets/a.js": "public, max-age=31536000, immutable",
		"/settings":    "no-cache", // client-side routes get the shell
	} {
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, path, nil))
		if rec.Code != 200 {
			t.Errorf("%s: got %d", path, rec.Code)
		}
		if got := rec.Header().Get("Cache-Control"); got != want {
			t.Errorf("%s: Cache-Control %q, want %q", path, got, want)
		}
	}
}
