& {
    $ErrorActionPreference = 'Stop'
    $url = 'https://raw.githubusercontent.com/CASru-IT/CASruDiscordArchive/main/install/v0.1.0/compose.json'
    $hash = '597f1f4ac500f02023c62a7171d6134682c7a0a1829a154bdde8f382bfedf3e0'
    function Assert-ArchiveConfig($path) {
        if ((Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash -ne $hash) {
            throw 'Unexpected compose.json. Installation stopped.'
        }
    }
    docker info | Out-Null
    if ($LASTEXITCODE) { throw 'Start Docker Desktop first.' }
    $dir = Join-Path $HOME 'casru-v0.1.0'
    New-Item -ItemType Directory -Force -Path $dir | Out-Null
    $config = Join-Path $dir 'compose.json'
    if (!(Test-Path -LiteralPath $config)) {
        $file = Join-Path $dir ([IO.Path]::GetRandomFileName())
        try {
            Invoke-WebRequest -UseBasicParsing -Uri $url -OutFile $file
            Assert-ArchiveConfig $file
            docker compose -p casru-archive -f $file run --rm setup
            if ($LASTEXITCODE) { throw 'Setup failed.' }
            [IO.File]::Move($file, $config)
        } finally {
            if (Test-Path -LiteralPath $file) { Remove-Item -LiteralPath $file }
        }
    }
    Assert-ArchiveConfig $config
    docker compose -p casru-archive -f $config up -d --wait --wait-timeout 300 web search
    if ($LASTEXITCODE) { throw 'Startup failed.' }
    Write-Output 'http://127.0.0.1:4100'
    Start-Process 'http://127.0.0.1:4100'
}
