# Third-Party Notices

`slim-qoder` is derived from `@qoder-ai/qodercli` (`1.2.9`), licensed under the Apache License, Version 2.0. Upstream copyright, license, and third-party dependency attributions are preserved verbatim in:

- [LICENSE](LICENSE)
- [NOTICE](NOTICE)
- [THIRD-PARTY-LICENSES](THIRD-PARTY-LICENSES)
- [PDF-THIRD-PARTY-NOTICES.txt](PDF-THIRD-PARTY-NOTICES.txt)

The 1.2.8 and 1.2.9 packages retain the 1.2.7 `THIRD-PARTY-LICENSES` file byte for byte (SHA-256 `438c50d03d7f7a517421a04b9f5b46c0764ed02580e3f981325676b103c6ce68`).

When built with `./scripts/fetch-rg.ps1` on Windows x64 (`SLIM_QODER_RG_PATH` or `.build/assets/rg.exe`), the standalone SEA binary optionally embeds:

1. **ripgrep 16.0.0 (`rg.exe`)**
   - License: Dual-licensed under MIT License and The Unlicense
   - Upstream: https://github.com/BurntSushi/ripgrep
   - Pinned SHA-256: `a140ac0ec5346e6aa59e13bdb09f001237632bafcede54c13b885e08efcecf64`

2. **Node.js 24 Single Executable Application (SEA) runtime**
   - License: MIT License (see Node.js upstream LICENSE)
   - Used as the standalone JavaScript/ESM->CJS runtime host.
