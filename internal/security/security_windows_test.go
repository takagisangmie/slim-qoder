//go:build windows

package security

import (
	"path/filepath"
	"strings"
	"syscall"
	"testing"
	"unsafe"
)

func TestPrivateUserDACL(t *testing.T) {
	file := filepath.Join(t.TempDir(), ".slim-qoder", "auth.json")
	token, e := syscall.OpenCurrentProcessToken()
	if e != nil {
		t.Fatal(e)
	}
	defer token.Close()
	u, e := token.GetTokenUser()
	if e != nil {
		t.Fatal(e)
	}
	sid, e := u.User.Sid.String()
	if e != nil {
		t.Fatal(e)
	}
	api := syscall.NewLazyDLL("advapi32.dll")
	p, e := syscall.UTF16PtrFromString(file)
	if e != nil {
		t.Fatal(e)
	}
	wantSDDL := "D:P(A;;FA;;;" + sid + ")"
	wantPtr, e := syscall.UTF16PtrFromString(wantSDDL)
	if e != nil {
		t.Fatal(e)
	}
	var wantSD uintptr
	ok, _, err := api.NewProc("ConvertStringSecurityDescriptorToSecurityDescriptorW").Call(uintptr(unsafe.Pointer(wantPtr)), 1, uintptr(unsafe.Pointer(&wantSD)), 0)
	if ok == 0 {
		t.Fatal(err)
	}
	defer syscall.LocalFree(syscall.Handle(wantSD))
	var wantDesc *uint16
	var wantLen uint32
	ok, _, err = api.NewProc("ConvertSecurityDescriptorToStringSecurityDescriptorW").Call(wantSD, 1, 4, uintptr(unsafe.Pointer(&wantDesc)), uintptr(unsafe.Pointer(&wantLen)))
	if ok == 0 {
		t.Fatal(err)
	}
	want := syscall.UTF16ToString(unsafe.Slice(wantDesc, int(wantLen)))
	syscall.LocalFree(syscall.Handle(uintptr(unsafe.Pointer(wantDesc))))

	for _, key := range []string{"first-example", "second-example"} {
		if e = SaveAuth(file, Auth{Provider: "openai", Key: key}); e != nil {
			t.Fatal(e)
		}
		var size uint32
		sd := make([]byte, 65536)
		ok, _, err := api.NewProc("GetFileSecurityW").Call(uintptr(unsafe.Pointer(p)), 4, uintptr(unsafe.Pointer(&sd[0])), uintptr(len(sd)), uintptr(unsafe.Pointer(&size)))
		if ok == 0 {
			t.Fatal(err)
		}
		var desc *uint16
		ok, _, err = api.NewProc("ConvertSecurityDescriptorToStringSecurityDescriptorW").Call(uintptr(unsafe.Pointer(&sd[0])), 1, 4, uintptr(unsafe.Pointer(&desc)), uintptr(unsafe.Pointer(&size)))
		if ok == 0 {
			t.Fatal(err)
		}
		actual := syscall.UTF16ToString(unsafe.Slice(desc, int(size)))
		syscall.LocalFree(syscall.Handle(uintptr(unsafe.Pointer(desc))))
		if actual != want || !strings.HasPrefix(actual, "D:P(") || strings.Count(actual, "(") != 1 {
			t.Fatalf("protected single-user DACL mismatch: got %q want %q (raw sid %q)", actual, want, sid)
		}
	}
}
