package openim

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestCallbackOnlyDeliversPendingNoticeOnce(t *testing.T) {
	scope := Target{Storage: "A", Thread: "group-test"}
	other := Target{Storage: "B", Thread: scope.Thread}
	valid := strings.Repeat("c", 48)
	expired := strings.Repeat("d", 48)
	bridge := Bridge{
		admin: "imAdmin", subscribers: make(map[Target]map[chan int64]struct{}),
		pending: map[string]pendingEvent{
			valid:   {Event{Target: scope, MessageID: 8}, time.Now().Add(time.Minute)},
			expired: {Event{Target: scope, MessageID: 9}, time.Now().Add(-time.Minute)},
		},
	}
	live, release, _ := bridge.Subscribe(scope)
	defer release()
	separate, releaseOther, _ := bridge.Subscribe(other)
	defer releaseOther()
	callback := func(nonce string) {
		t.Helper()
		body := `{"callbackCommand":"callbackAfterSendSingleMsgCommand","sendID":"imAdmin","recvID":"sunny_workbench_delivery","ex":"` + nonce + `"}`
		response := httptest.NewRecorder()
		bridge.Callback(response, httptest.NewRequest(http.MethodPost, "/", strings.NewReader(body)))
		if response.Code != http.StatusOK {
			t.Fatalf("callback returned %d", response.Code)
		}
	}
	none := func(ch <-chan int64) {
		t.Helper()
		select {
		case id := <-ch:
			t.Fatalf("unexpected update %d", id)
		default:
		}
	}
	callback(strings.Repeat("e", 48))
	callback(expired)
	none(live)
	callback(valid)
	select {
	case id := <-live:
		if id != 8 {
			t.Fatalf("got update %d, want 8", id)
		}
	default:
		t.Fatal("pending notice did not deliver")
	}
	callback(valid)
	none(live)
	none(separate)
}
