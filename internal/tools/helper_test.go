package tools

import "testing"

func newTools(t *testing.T) *Tools {
	x := &Tools{Root: t.TempDir()}
	t.Cleanup(x.Sessions.Close)
	return x
}
