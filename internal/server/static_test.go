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

func TestStaticUnknownRouteIs404(t *testing.T) {
	srv := &Server{Static: fstest.MapFS{"index.html": {Data: []byte("app")}}}
	h := srv.staticHandler()
	for path, want := range map[string]int{
		"/": 200, "/settings": 200, "/docs": 200, "/info": 200, "/admin": 200, "/admin/feedback/3": 200,
		"/nonexistent": 404, "/settings/x": 404, "/administrator": 404,
	} {
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, path, nil))
		if rec.Code != want {
			t.Errorf("%s: got %d, want %d", path, rec.Code, want)
		}
		if rec.Body.String() != "app" {
			t.Errorf("%s: body %q, want the app shell", path, rec.Body.String())
		}
	}
}
