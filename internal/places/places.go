// Package places looks up Dutch towns and villages (woonplaatsen) in PDOK's
// Locatieserver, the Dutch government's free, keyless address service. Melon
// uses it to put a school on the map: the admin picks the place a school is
// in, and the name and coordinates are saved from what PDOK says, never from
// what the browser sends.
package places

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"
)

// Place is one woonplaats.
type Place struct {
	ID           string  `json:"id"`
	Name         string  `json:"name"`
	Municipality string  `json:"municipality"`
	Province     string  `json:"province"`
	Lat          float64 `json:"lat"`
	Lon          float64 `json:"lon"`
}

const defaultBase = "https://api.pdok.nl/bzk/locatieserver/search/v3_1"

var idPattern = regexp.MustCompile(`^wpl-[0-9a-f]{32}$`)

// ValidID reports whether id looks like a PDOK woonplaats id.
func ValidID(id string) bool { return idPattern.MatchString(id) }

// Client talks to PDOK. The zero value works.
type Client struct {
	// Base overrides the PDOK address in tests.
	Base string
	HTTP *http.Client
}

const fields = "id,woonplaatsnaam,gemeentenaam,provincienaam,centroide_ll"

type doc struct {
	ID           string `json:"id"`
	Name         string `json:"woonplaatsnaam"`
	Municipality string `json:"gemeentenaam"`
	Province     string `json:"provincienaam"`
	Centre       string `json:"centroide_ll"`
}

func (d doc) place() (Place, bool) {
	// centroide_ll is "POINT(5.58 52.24)": longitude first.
	var lon, lat float64
	inner := strings.TrimSuffix(strings.TrimPrefix(d.Centre, "POINT("), ")")
	f := strings.Fields(inner)
	if len(f) != 2 || d.Name == "" || !ValidID(d.ID) {
		return Place{}, false
	}
	var err1, err2 error
	lon, err1 = strconv.ParseFloat(f[0], 64)
	lat, err2 = strconv.ParseFloat(f[1], 64)
	if err1 != nil || err2 != nil {
		return Place{}, false
	}
	return Place{ID: d.ID, Name: d.Name, Municipality: d.Municipality, Province: d.Province, Lat: lat, Lon: lon}, true
}

func (c *Client) get(ctx context.Context, path string, q url.Values) ([]doc, error) {
	base := c.Base
	if base == "" {
		base = defaultBase
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, base+path+"?"+q.Encode(), nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", "melon")
	hc := c.HTTP
	if hc == nil {
		hc = &http.Client{Timeout: 10 * time.Second}
	}
	res, err := hc.Do(req)
	if err != nil {
		return nil, fmt.Errorf("places: %w", err)
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("places: PDOK answered %d", res.StatusCode)
	}
	var out struct {
		Response struct {
			Docs []doc `json:"docs"`
		} `json:"response"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(nil, res.Body, 1<<20)).Decode(&out); err != nil {
		return nil, fmt.Errorf("places: %w", err)
	}
	return out.Response.Docs, nil
}

// Search finds places whose name matches q, best first.
func (c *Client) Search(ctx context.Context, q string) ([]Place, error) {
	q = strings.TrimSpace(q)
	if len([]rune(q)) < 2 || len(q) > 60 {
		return []Place{}, nil
	}
	docs, err := c.get(ctx, "/suggest", url.Values{"q": {q}, "fq": {"type:woonplaats"}, "rows": {"8"}, "fl": {fields}})
	if err != nil {
		return nil, err
	}
	out := []Place{}
	for _, d := range docs {
		if p, ok := d.place(); ok {
			out = append(out, p)
		}
	}
	return out, nil
}

// Lookup returns the place with this id, and false when PDOK has none.
func (c *Client) Lookup(ctx context.Context, id string) (Place, bool, error) {
	if !ValidID(id) {
		return Place{}, false, nil
	}
	docs, err := c.get(ctx, "/lookup", url.Values{"id": {id}, "fl": {fields}})
	if err != nil {
		return Place{}, false, err
	}
	for _, d := range docs {
		if p, ok := d.place(); ok && p.ID == id {
			return p, true, nil
		}
	}
	return Place{}, false, nil
}

// DemoTown is where the demo school stands, so a demo server has a dot on its
// map without asking PDOK. The id and point are PDOK's own for Barneveld.
var DemoTown = Place{ID: "wpl-134b7b7d7d6796792b8939608c130b46", Name: "Barneveld", Municipality: "Barneveld", Province: "Gelderland", Lat: 52.14116473, Lon: 5.58285034}
