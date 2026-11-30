package openim

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"

	"workbench.local/workbench/internal/telemetry"
)

const (
	receiverID      = "sunny_workbench_delivery"
	callbackCommand = "callbackAfterSendSingleMsgCommand"
	capacity        = 256
	callbackTTL     = 30 * time.Second
)

type Target struct {
	Storage string
	Thread  string
}

type Event struct {
	Target
	MessageID int64
	queuedAt  time.Time
}

type pendingEvent struct {
	event   Event
	expires time.Time
}

// Bridge carries notification events through an isolated OpenIM Server.
// Pending notices contain no message text, employee identity, or attachment.
type Bridge struct {
	ctx    context.Context
	base   string
	admin  string
	secret string
	client *http.Client
	queue  chan Event

	mu          sync.Mutex
	pending     map[string]pendingEvent
	subscribers map[Target]map[chan int64]struct{}
	inboxes     map[chan Event]map[Target]struct{}
	listeners   int

	// Accessed only by the worker.
	token      string
	expires    time.Time
	registered bool
}

func New(ctx context.Context, address, admin, secret string) (*Bridge, error) {
	if address == "" && admin == "" && secret == "" {
		return nil, nil
	}
	parsed, err := url.Parse(address)
	if err != nil || parsed.Hostname() == "" || parsed.User != nil || parsed.RawQuery != "" ||
		parsed.Fragment != "" || (parsed.Scheme != "http" && parsed.Scheme != "https") ||
		strings.TrimSpace(admin) == "" || admin == receiverID || len(secret) < 32 {
		return nil, errors.New("set a valid OpenIM API URL, admin ID, and secret of at least 32 bytes")
	}
	transport := http.DefaultTransport.(*http.Transport).Clone()
	transport.Proxy = nil
	bridge := &Bridge{
		ctx: ctx, base: strings.TrimRight(parsed.String(), "/"), admin: admin, secret: secret,
		client: &http.Client{
			Transport:     transport,
			Timeout:       3 * time.Second,
			CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
		},
		queue: make(chan Event, capacity), pending: make(map[string]pendingEvent),
		subscribers: make(map[Target]map[chan int64]struct{}),
		inboxes:     make(map[chan Event]map[Target]struct{}),
	}
	go bridge.run()
	return bridge, nil
}

func (b *Bridge) Done() <-chan struct{} { return b.ctx.Done() }

func (b *Bridge) Publish(event Event) {
	// The database write has already committed. Periodic synchronization covers
	// outages, queue pressure, and process restarts.
	event.queuedAt = time.Now()
	select {
	case b.queue <- event:
	default:
		telemetry.OpenIM(b.ctx, "queue_full", 0)
	}
}

func (b *Bridge) Subscribe(target Target) (<-chan int64, func(), bool) {
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.listeners >= capacity {
		return nil, nil, false
	}
	ch := make(chan int64, 1)
	if b.subscribers[target] == nil {
		b.subscribers[target] = make(map[chan int64]struct{})
	}
	b.subscribers[target][ch] = struct{}{}
	b.listeners++
	return ch, func() {
		b.mu.Lock()
		defer b.mu.Unlock()
		delete(b.subscribers[target], ch)
		if len(b.subscribers[target]) == 0 {
			delete(b.subscribers, target)
		}
		b.listeners--
	}, true
}

// SubscribeInbox uses a single listener for a user's visible conversations.
func (b *Bridge) SubscribeInbox(targets map[Target]struct{}) (<-chan Event, func(map[Target]struct{}), func(), bool) {
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.listeners >= capacity {
		return nil, nil, nil, false
	}
	ch := make(chan Event, 1)
	b.inboxes[ch] = targets
	b.listeners++
	return ch, func(current map[Target]struct{}) {
			b.mu.Lock()
			defer b.mu.Unlock()
			b.inboxes[ch] = current
		}, func() {
			b.mu.Lock()
			defer b.mu.Unlock()
			delete(b.inboxes, ch)
			b.listeners--
		}, true
}

func (b *Bridge) Callback(w http.ResponseWriter, req *http.Request) {
	var callback struct {
		Command string `json:"callbackCommand"`
		Sender  string `json:"sendID"`
		Target  string `json:"recvID"`
		Nonce   string `json:"ex"`
	}
	defer req.Body.Close()
	body := json.NewDecoder(http.MaxBytesReader(w, req.Body, 4096))
	if body.Decode(&callback) != nil || body.Decode(new(any)) != io.EOF ||
		callback.Command != callbackCommand || callback.Sender != b.admin || callback.Target != receiverID ||
		len(callback.Nonce) != 48 {
		http.NotFound(w, req)
		return
	}
	b.mu.Lock()
	event, found := b.pending[callback.Nonce]
	delete(b.pending, callback.Nonce)
	delivered := found && time.Now().Before(event.expires)
	if delivered {
		for ch := range b.subscribers[event.event.Target] {
			// A refresh reads the latest authorized snapshot. Coalesce bursts.
			select {
			case <-ch:
			default:
			}
			ch <- event.event.MessageID
		}
		for ch, targets := range b.inboxes {
			if _, ok := targets[event.event.Target]; !ok {
				continue
			}
			select {
			case <-ch:
			default:
			}
			ch <- event.event
		}
	}
	b.mu.Unlock()
	if delivered && !event.event.queuedAt.IsZero() {
		telemetry.OpenIM(req.Context(), "delivered", time.Since(event.event.queuedAt))
	}
	w.Header().Set("Content-Type", "application/json")
	_, _ = io.WriteString(w, `{"actionCode":0,"errCode":0,"nextCode":0}`)
}

func (b *Bridge) run() {
	var retryAfter time.Time
	for {
		select {
		case <-b.ctx.Done():
			return
		case event := <-b.queue:
			if time.Now().Before(retryAfter) {
				telemetry.OpenIM(b.ctx, "backoff", 0)
				continue
			}
			if err := b.deliver(event); err != nil && b.ctx.Err() == nil {
				telemetry.OpenIM(b.ctx, "failed", 0)
				log.Printf("workbench OpenIM delivery unavailable: %v", err)
				retryAfter = time.Now().Add(3 * time.Second)
			}
		}
	}
}

func (b *Bridge) deliver(event Event) error {
	if err := b.ensureRegistered(); err != nil {
		return err
	}
	var random [24]byte
	if _, err := rand.Read(random[:]); err != nil {
		return err
	}
	nonce := hex.EncodeToString(random[:])
	b.mu.Lock()
	now := time.Now()
	for id, item := range b.pending {
		if !now.Before(item.expires) {
			delete(b.pending, id)
		}
	}
	if len(b.pending) >= capacity {
		b.mu.Unlock()
		return errors.New("callback capacity reached")
	}
	b.pending[nonce] = pendingEvent{event: event, expires: now.Add(callbackTTL)}
	b.mu.Unlock()

	if err := b.post("/msg/send_msg", b.token, map[string]any{
		"sendID": b.admin, "recvID": receiverID, "senderPlatformID": 10,
		"content":     map[string]string{"content": "sunny-workbench-update"},
		"contentType": 101, "sessionType": 1, "isOnlineOnly": true, "notOfflinePush": true, "ex": nonce,
	}, nil); err != nil {
		b.token = ""
		b.registered = false
		// Preserve the pending notice in case OpenIM accepted the send before an HTTP timeout.
		return err
	}
	return nil
}

func (b *Bridge) ensureRegistered() error {
	if b.token == "" || !time.Now().Before(b.expires) {
		var result struct {
			Token   string `json:"token"`
			Expires int    `json:"expireTimeSeconds"`
		}
		if err := b.post("/auth/get_admin_token", "", map[string]string{"secret": b.secret, "userID": b.admin}, &result); err != nil {
			return err
		}
		if result.Token == "" || result.Expires <= 0 {
			return errors.New("admin token response is incomplete")
		}
		b.token = result.Token
		b.expires = time.Now().Add(time.Duration(result.Expires) * time.Second / 2)
		b.registered = false
	}
	if b.registered {
		return nil
	}
	var result struct {
		Results []struct {
			ID     string `json:"userID"`
			Status int    `json:"accountStatus"`
		} `json:"results"`
	}
	if err := b.post("/user/account_check", b.token, map[string][]string{"checkUserIDs": {receiverID}}, &result); err != nil {
		b.token = ""
		return err
	}
	if len(result.Results) != 1 || result.Results[0].ID != receiverID {
		return errors.New("relay account check returned an unexpected response")
	}
	if result.Results[0].Status != 1 {
		if err := b.post("/user/user_register", b.token, map[string]any{
			"users": []map[string]string{{"userID": receiverID, "nickname": "Sunny delivery"}},
		}, nil); err != nil {
			return err
		}
	}
	b.registered = true
	return nil
}

func (b *Bridge) post(path, token string, payload any, data any) error {
	body, err := json.Marshal(payload)
	if err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(b.ctx, http.MethodPost, b.base+path, bytes.NewReader(body))
	if err != nil {
		return fmt.Errorf("%s: invalid request", path)
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("operationID", rand.Text())
	if token != "" {
		req.Header.Set("token", token)
	}
	response, err := b.client.Do(req)
	if err != nil {
		return fmt.Errorf("%s: request failed", path)
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		return fmt.Errorf("%s: HTTP %d", path, response.StatusCode)
	}
	var envelope struct {
		Code *int            `json:"errCode"`
		Data json.RawMessage `json:"data"`
	}
	if json.NewDecoder(io.LimitReader(response.Body, 1<<20)).Decode(&envelope) != nil || envelope.Code == nil {
		return fmt.Errorf("%s: invalid response", path)
	}
	if *envelope.Code != 0 {
		return fmt.Errorf("%s: OpenIM error %d", path, *envelope.Code)
	}
	if data != nil && json.Unmarshal(envelope.Data, data) != nil {
		return fmt.Errorf("%s: invalid response data", path)
	}
	return nil
}
