package main

import (
	"flag"
	"log"
	"path/filepath"

	"github.com/takagisangmie/slim-qoder/internal/overlay"
)

func main() {
	in := flag.String("in", "", "base PE")
	assets := flag.String("assets", ".build/assets", "asset directory")
	out := flag.String("out", "bin/slim-qoder.exe", "destination")
	flag.Parse()
	if err := overlay.Pack(*in, filepath.Join(*assets, "rg.exe"), *out); err != nil {
		log.Fatal(err)
	}
}
