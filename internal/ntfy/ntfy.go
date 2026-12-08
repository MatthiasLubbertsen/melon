// Package ntfy publishes push notifications to an ntfy server
// (https://ntfy.sh, or a self-hosted one).
package ntfy

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"
)

// Message is one notification. Only Topic is required.
type Message struct {
	Topic    string   `json:"topic"`
	Title    string   `json:"title,omitempty"`
	Message  string   `json:"message,omitempty"`
	Tags     []string `json:"tags,omitempty"`
	Priority int      `json:"priority,omitempty"` // 1 (min) to 5 (max), 3 is the default
	Click    string   `json:"click,omitempty"`
}

// Client publishes to one ntfy server.
type Client struct {
	// URL is where Melon publishes, such as http://ntfy on an internal
	// network. Subscribers may use another address for the same server.
	URL string
	// Token is an access token that may write to Melon's topics; empty for
	// a server that lets anyone publish.
	Token string
	HTTP  *http.Client
}

func New(url, token string) *Client {
	return &Client{URL: strings.TrimRight(url, "/"), Token: token, HTTP: &http.Client{Timeout: 10 * time.Second}}
}

// Publish sends the message as JSON, so titles and text may hold any UTF-8.
func (c *Client) Publish(ctx context.Context, m Message) error {
	body, err := json.Marshal(m)
	if err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.URL+"/", bytes.NewReader(body))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	if c.Token != "" {
		req.Header.Set("Authorization", "Bearer "+c.Token)
	}
	res, err := c.HTTP.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	if res.StatusCode/100 != 2 {
		msg, _ := io.ReadAll(io.LimitReader(res.Body, 512))
		return fmt.Errorf("ntfy: %s: %s", res.Status, strings.TrimSpace(string(msg)))
	}
	return nil
}
