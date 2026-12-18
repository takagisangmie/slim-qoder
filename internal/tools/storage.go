package tools

import (
	"fmt"
	"os"
	"path/filepath"
	"runtime"
)

type replacement struct {
	path           string
	old, new       []byte
	exists, remove bool
	mode, original os.FileMode
}

func commit(writes []replacement) error {
	var e error
	for i, w := range writes {
		if w.remove {
			e = os.Remove(w.path)
		} else {
			e = atomicFile(w.path, w.new, w.mode)
		}
		if e != nil {
			for j := i - 1; j >= 0; j-- {
				v := writes[j]
				var undo error
				if v.exists {
					undo = atomicFile(v.path, v.old, v.original)
				} else {
					undo = os.Remove(v.path)
				}
				if undo != nil {
					e = fmt.Errorf("%w; rollback failed: %v", e, undo)
				}
			}
			return e
		}
	}
	return nil
}
func atomicFile(path string, b []byte, mode os.FileMode) error {
	if e := os.MkdirAll(filepath.Dir(path), 0700); e != nil {
		return e
	}
	f, e := os.CreateTemp(filepath.Dir(path), ".write-*")
	if e != nil {
		return e
	}
	defer os.Remove(f.Name())
	// Retain Unix executable bits on replaced scripts.
	if runtime.GOOS != "windows" && mode != 0 {
		if e = f.Chmod(mode); e != nil {
			f.Close()
			return e
		}
	}
	_, e = f.Write(b)
	ce := f.Close()
	if e != nil {
		return e
	}
	if ce != nil {
		return ce
	}
	return os.Rename(f.Name(), path)
}
