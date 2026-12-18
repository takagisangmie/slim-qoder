//go:build windows

package security

import (
	"path/filepath"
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
		if actual != "D:P(A;;FA;;;"+sid+")" {
			t.Fatal("file must have a protected DACL with just the current user")
		}
	}
}
