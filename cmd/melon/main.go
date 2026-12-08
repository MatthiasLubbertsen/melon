// Melon: Zermelo, but intuitive.
package main

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"
	_ "time/tzdata"

	"github.com/matthiaslubbertsen/melon/api"
	"github.com/matthiaslubbertsen/melon/internal/analytics"
	"github.com/matthiaslubbertsen/melon/internal/core"
	"github.com/matthiaslubbertsen/melon/internal/ntfy"
	"github.com/matthiaslubbertsen/melon/internal/places"
	"github.com/matthiaslubbertsen/melon/internal/secret"
	"github.com/matthiaslubbertsen/melon/internal/server"
	"github.com/matthiaslubbertsen/melon/internal/store"
	"github.com/matthiaslubbertsen/melon/internal/zermelo"
	"github.com/matthiaslubbertsen/melon/web"
)

var version = "dev"

func env(key, fallback string) string {
	if v := strings.TrimSpace(os.Getenv(key)); v != "" {
		return v
	}
	return fallback
}

func truthy(key string) bool {
	switch strings.ToLower(env(key, "")) {
	case "1", "true", "yes", "on":
		return true
	}
	return false
}

func main() {
	if err := run(); err != nil {
		slog.Error("melon stopped", "err", err)
		os.Exit(1)
	}
}

func run() error {
	addr := env("MELON_ADDR", ":8080")
	dataDir := env("MELON_DATA_DIR", "./data")
	demo := truthy("MELON_DEMO")

	if err := os.MkdirAll(dataDir, 0o700); err != nil {
		return err
	}
	master, generated, err := secret.LoadMaster(os.Getenv("MELON_SECRET"), dataDir)
	if err != nil {
		return err
	}
	if generated {
		slog.Warn("MELON_SECRET is not set; generated a key in the data directory. Set MELON_SECRET in production so the key lives apart from the database.")
	}
	box, err := secret.NewBox(master)
	if err != nil {
		return err
	}
	loc, err := time.LoadLocation(env("MELON_TIMEZONE", "Europe/Amsterdam"))
	if err != nil {
		return err
	}
	db, err := store.Open(dataDir)
	if err != nil {
		return err
	}
	defer db.Close()

	defaultSchool := ""
	if v := env("MELON_DEFAULT_SCHOOL", ""); v != "" {
		school, ok := zermelo.NormalizeSchool(v)
		if !ok {
			return fmt.Errorf("MELON_DEFAULT_SCHOOL %q is not a portal name like \"jfc\"", v)
		}
		defaultSchool = school
	}

	admins, err := server.ParseAdmins(env("MELON_ADMINS", ""), defaultSchool)
	if err != nil {
		return fmt.Errorf("MELON_ADMINS: %w", err)
	}
	for _, school := range admins.Schools() {
		if school == zermelo.DemoSchool {
			slog.Warn("MELON_ADMINS names a demo account: anyone who opens the demo is an admin. Only do this on a throwaway server.")
		}
	}

	up := zermelo.Router{Real: zermelo.NewHTTP()}
	if demo {
		up.Demo = zermelo.Demo{Loc: loc}
	}
	svc := &core.Service{Store: db, Up: up, Cache: zermelo.NewCache(), Box: box, Loc: loc, Demo: demo, Usage: core.NewUsage(), Analytics: analytics.New()}
	// The first start with statistics counts the homework and feedback already stored.
	if n, err := db.BackfillEvents(context.Background(), time.Now().Unix(), func(t int64) string { return time.Unix(t, 0).In(loc).Format(time.DateOnly) }); err != nil {
		slog.Warn("cannot count earlier events", "err", err)
	} else if n > 0 {
		slog.Info("counted earlier homework and feedback", "events", n)
	}
	if demo {
		t := places.DemoTown
		if err := db.EnsureSchoolPlaces(context.Background(), zermelo.DemoSchool, []store.SchoolPlace{{ID: t.ID, Name: t.Name, Municipality: t.Municipality, Province: t.Province, Lat: t.Lat, Lon: t.Lon}}); err != nil {
			slog.Warn("cannot place the demo school", "err", err)
		}
	}
	srv := &server.Server{
		Core: svc, Store: db,
		PublicURL:  strings.TrimRight(env("MELON_PUBLIC_URL", ""), "/"),
		TrustProxy: truthy("MELON_TRUST_PROXY"),
		Demo:       demo, Version: version, DefaultSchool: defaultSchool, Admins: admins,
		Static: web.Dist(), OpenAPI: api.OpenAPI,
	}
	// Push notifications, when an ntfy server is configured. Melon publishes
	// to MELON_NTFY_URL (an internal address is fine); people subscribe to
	// MELON_NTFY_PUBLIC_URL, which defaults to the same.
	if ntfyURL := strings.TrimRight(env("MELON_NTFY_URL", ""), "/"); ntfyURL != "" {
		srv.Notify = &core.Notifier{
			S: svc, Pub: ntfy.New(ntfyURL, env("MELON_NTFY_TOKEN", "")),
			Server: strings.TrimRight(env("MELON_NTFY_PUBLIC_URL", ntfyURL), "/"),
			Base:   srv.PublicURL,
		}
	}
	httpServer := &http.Server{
		Addr: addr, Handler: srv.Handler(),
		ReadHeaderTimeout: 10 * time.Second, ReadTimeout: 30 * time.Second,
		WriteTimeout: 60 * time.Second, IdleTimeout: 2 * time.Minute,
	}

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()
	go func() {
		<-ctx.Done()
		shutdown, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		_ = httpServer.Shutdown(shutdown)
	}()
	go srv.Notify.Run(ctx)
	slog.Info("melon is listening", "addr", addr, "demo", demo, "version", version, "admins", admins.Count(), "notifications", srv.Notify != nil)
	if err := httpServer.ListenAndServe(); !errors.Is(err, http.ErrServerClosed) {
		return err
	}
	// Keep the last minute of usage counts.
	if err := svc.Analytics.Flush(context.Background(), db); err != nil {
		slog.Warn("cannot save statistics", "err", err)
	}
	return svc.Usage.Flush(context.Background(), db)
}
