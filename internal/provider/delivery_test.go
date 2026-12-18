package provider

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
)

func TestNoReplay(t *testing.T) {
	for _, v := range []struct {
		kind, data   string
		status       int
		tool, unsafe bool
		count        int32
	}{
		{"openai", "stream unsupported", 400, false, false, 1},
		{"openai", `data: {"choices":[{"delta":{"tool_calls":[{"id":"x","function":{"name":"Edit"}}]}}]}`, 200, true, true, 1},
		{"openai", `data: {"choices":[{"delta":{"content":"partial"}}]}`, 200, false, true, 1},
		{"anthropic", `data: {"type":"content_block_start","content_block":{"type":"tool_use","name":"Write","id":"c"}}`, 200, true, true, 1},
		{"responses", `data: {"type":"response.function_call_arguments.delta","delta":"abc"}`, 200, false, true, 1},
		{"openai", `data: {"choices":[{"delta":{"reasoning_content":"thinking"}}]}`, 200, false, false, 2},
	} {
		var count atomic.Int32
		s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			count.Add(1)
			w.WriteHeader(v.status)
			fmt.Fprint(w, v.data+"\n\n")
		}))
		got, e := (Client{Provider: v.kind, BaseURL: s.URL}).Do(t.Context(), Request{})
		s.Close()
		if e == nil || count.Load() != v.count || got.DeliveredTool != v.tool || got.UnsafePayload != v.unsafe {
			t.Fatalf("%s count=%d flags=%v %v err=%v", v.data, count.Load(), got.DeliveredTool, got.UnsafePayload, e)
		}
	}
}
