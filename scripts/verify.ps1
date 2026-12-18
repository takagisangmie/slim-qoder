# Run on Windows with a packed binary. Use an absolute Go path even in the restricted test.
$ErrorActionPreference = 'Stop'
$go = (Get-Command go -CommandType Application).Source
$old = @{}
foreach ($key in 'Path','GOOS','GOARCH','CGO_ENABLED','QODER_CLONE_BIN','QODER_ASSETS_DIR') {
    $old[$key] = [Environment]::GetEnvironmentVariable($key)
}
Push-Location (Join-Path $PSScriptRoot '..')
try {
    $env:CGO_ENABLED = '0'
    $env:QODER_CLONE_BIN = (Resolve-Path bin/slim-qoder.exe).Path
    if (Test-Path .build/assets/rg.exe) { $env:QODER_ASSETS_DIR = (Resolve-Path .build/assets).Path }
    foreach ($target in 'linux-amd64','linux-arm64','darwin-amd64','darwin-arm64','windows-amd64') {
        $env:GOOS, $env:GOARCH = $target.Split('-')
        Write-Host "Vet $target"
        & $go vet ./...
        if ($LASTEXITCODE) { throw "Vet failed on $target" }
        if ($env:GOOS -ne 'windows') {
            $dir = New-Item -ItemType Directory -Force -Path ".build/$target"
            & $go test -c -o $dir.FullName ./...
            if ($LASTEXITCODE) { throw "Test compilation failed on $target" }
            & $go build -trimpath -buildvcs=false -ldflags="-s -w" -o ".build/$target/slim-qoder" ./cmd/slim-qoder
            if ($LASTEXITCODE) { throw "Build failed on $target" }
        }
    }
    foreach ($pass in 'default','restricted') {
        if ($pass -eq 'restricted') { $env:Path = "$env:SystemRoot\System32;$env:SystemRoot" }
        $events = & $go test -json -count=1 ./...
        $code = $LASTEXITCODE
        $items = @($events | ForEach-Object { ConvertFrom-Json -InputObject $_ })
        $failed = @($items | Where-Object { $_.Action -eq 'fail' })
        $skipped = @($items | Where-Object { $_.Action -eq 'skip' -and $_.Test })
        $passed = @($items | Where-Object { $_.Action -eq 'pass' -and $_.Test })
        Write-Host "$pass PATH passed $($passed.Count), failed $($failed.Count), skipped $($skipped.Count)"
        if ($code -or $failed.Count -or $skipped.Count -or !$passed.Count) {
            $items | ForEach-Object { $_.Output }
            throw 'Unexpected test outcome'
        }
    }
} finally {
    foreach ($key in $old.Keys) { [Environment]::SetEnvironmentVariable($key, $old[$key]) }
    Pop-Location
}