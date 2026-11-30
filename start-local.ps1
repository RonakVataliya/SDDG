# SDDG local launcher (Windows PowerShell 5.1 or later). Run it through start-local.cmd.
#
#   1st run  : creates apps\api\.env, services\ai-extraction\.env and apps\web\.env.local, opens them in Notepad, stops.
#   next runs: checks the .env values, installs dependencies once (again only when requirements.txt or
#              package-lock.json change), checks the database, wakes the hosted Kroki, starts the AI service,
#              the API and the web app in three windows, and opens http://localhost:5173.
#
#   start-local.cmd -Reinstall   forces a fresh dependency install.
#   Stop: close the three windows.
param([switch]$Reinstall)
$ErrorActionPreference = 'Stop'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12  # Windows PowerShell 5.1 and https

$Root  = $PSScriptRoot
$Api   = Join-Path $Root 'apps\api'
$Web   = Join-Path $Root 'apps\web'
$Ai    = Join-Path $Root 'services\ai-extraction'
$Kroki = 'https://sddg-kroki.onrender.com'
$AiPort = 8001; $ApiPort = 8000; $WebPort = 5173
$ApiEnv = Join-Path $Api '.env'; $AiEnv = Join-Path $Ai '.env'; $WebEnv = Join-Path $Web '.env.local'

function Say([string]$Text, [string]$Color = 'Gray') { Write-Host $Text -ForegroundColor $Color }
function Stop-Here([string]$Text) { Say ''; Say $Text 'Yellow'; exit 1 }
function Quote([string]$s) { "'" + $s.Replace("'", "''") + "'" }

function New-Secret {
    $bytes = New-Object byte[] 32
    [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
    [Convert]::ToBase64String($bytes).TrimEnd('=').Replace('+', '-').Replace('/', '_')
}

# A Fernet key (what DATA_ENCRYPTION_KEY must be): 32 random bytes, url-safe base64 with padding.
function New-FernetKey {
    $bytes = New-Object byte[] 32
    [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
    [Convert]::ToBase64String($bytes).Replace('+', '-').Replace('/', '_')
}

# KEY=VALUE lines of a .env file; comments and blank lines ignored, surrounding quotes removed.
function Read-Env([string]$Path) {
    $values = @{}
    foreach ($line in Get-Content -LiteralPath $Path) {
        if ($line -match '^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$') {
            $values[$Matches[1]] = $Matches[2].Trim().Trim('"').Trim("'")
        }
    }
    $values
}

# The example file's lines with the given keys set (keys the example lacks are added at the end).
function New-EnvLines([string]$Example, [hashtable]$Set, [string[]]$Header) {
    $done = @{}
    $lines = foreach ($line in Get-Content -LiteralPath $Example) {
        if ($line -match '^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=' -and $Set.ContainsKey($Matches[1])) {
            $done[$Matches[1]] = $true
            "$($Matches[1])=$($Set[$Matches[1]])"
        } else { $line }
    }
    $extra = foreach ($k in $Set.Keys) { if (-not $done[$k]) { "$k=$($Set[$k])" } }
    @($Header) + '' + @($lines) + @($extra)
}

function Write-Lines([string]$Path, [string[]]$Lines) { [IO.File]::WriteAllLines($Path, $Lines) }  # UTF-8, no BOM

function Test-Port([int]$Port) {
    $client = New-Object Net.Sockets.TcpClient
    try { $client.Connect('127.0.0.1', $Port); $true } catch { $false } finally { $client.Close() }
}

function Test-Url([string]$Url, [int]$Seconds = 5) {
    try { (Invoke-WebRequest -Uri $Url -UseBasicParsing -TimeoutSec $Seconds).StatusCode -lt 500 } catch { $false }
}

Say ''
Say '=== SDDG local start ===' 'Cyan'
Say "Folder: $Root"

# ---------------------------------------------------------------------------------------------------------------
# 1. The .env files: made on the first run, then filled in by you in Notepad
# ---------------------------------------------------------------------------------------------------------------
$missing = @($ApiEnv, $AiEnv, $WebEnv) | Where-Object { -not (Test-Path -LiteralPath $_) }
if ($missing) {
    $internal = New-Secret  # the API and the AI service must share this value
    if (-not (Test-Path -LiteralPath $ApiEnv)) {
        Write-Lines $ApiEnv (New-EnvLines (Join-Path $Api '.env.example') @{
            KROKI_URL = $Kroki; INTERNAL_API_KEY = $internal; DATA_ENCRYPTION_KEY = (New-FernetKey)
            DEV_AUTH_BYPASS = 'true'; AI_SERVICE_URL = "http://127.0.0.1:$AiPort/api/v1"; CORS_ORIGINS = "http://localhost:$WebPort"
        } @(
            '# ===== SDDG API, made by start-local. FILL IN: =====',
            '# DATABASE_URL  your TEST database (Supabase > Connect > Session pooler, or a local PostgreSQL URL).',
            '#               Never the live database: start-local can set up an empty database and add migrations 0018 and 0019.',
            '# DATA_ENCRYPTION_KEY  a new key was made for you. If DATABASE_URL already holds SDDG data, put the key that',
            '#               data was saved with here instead, or it cannot be read.',
            '# Login: leave SUPABASE_URL empty and DEV_AUTH_BYPASS=true to sign in with any email (mock login).',
            '#        For real Supabase login set SUPABASE_URL + SUPABASE_PUBLISHABLE_KEY, DEV_AUTH_BYPASS=false, and the',
            '#        same Supabase values in apps\web\.env.local.'
        ))
    }
    if (-not (Test-Path -LiteralPath $AiEnv)) {
        if (Test-Path -LiteralPath $ApiEnv) { $internal = (Read-Env $ApiEnv)['INTERNAL_API_KEY'] }
        Write-Lines $AiEnv (New-EnvLines (Join-Path $Ai '.env.example') @{
            KROKI_BASE_URL = $Kroki; INTERNAL_API_KEY = $internal
        } @(
            '# ===== SDDG AI service, made by start-local. FILL IN: =====',
            '# GROQ_API_KEY (console.groq.com) and/or GOOGLE_API_KEY (aistudio.google.com). At least one.',
            '# INTERNAL_API_KEY must stay the same as in apps\api\.env (already done).'
        ))
    }
    if (-not (Test-Path -LiteralPath $WebEnv)) {
        Write-Lines $WebEnv (New-EnvLines (Join-Path $Web '.env.example') @{
            VITE_API_URL = "http://localhost:$ApiPort/api/v1"; VITE_USE_MOCKS = 'false'
        } @(
            '# ===== SDDG web app, made by start-local =====',
            '# Leave the Supabase values empty for the mock login (any email), matching DEV_AUTH_BYPASS=true in the API.',
            '# For real Supabase login fill VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY (same project as the API).'
        ))
    }
    Say ''
    Say 'Created the settings files and opened them in Notepad:' 'Green'
    $missing | ForEach-Object { Say "  $_" }
    Say ''
    Say 'Fill in DATABASE_URL (apps\api\.env) and GROQ_API_KEY or GOOGLE_API_KEY (services\ai-extraction\.env),' 'Yellow'
    Say 'save the files, then run start-local.cmd again.' 'Yellow'
    $missing | ForEach-Object { Start-Process notepad.exe -ArgumentList ('"' + $_ + '"') }
    exit 0
}

# Check what you filled in before installing anything.
$apiCfg = Read-Env $ApiEnv; $aiCfg = Read-Env $AiEnv; $webCfg = Read-Env $WebEnv
$problems = @(); $toOpen = @()
if (-not $apiCfg['DATABASE_URL'] -or $apiCfg['DATABASE_URL'] -match '<project-ref>|<password>|<region>') {
    $problems += 'apps\api\.env: set DATABASE_URL to your TEST database.'; $toOpen += $ApiEnv
}
if (-not $apiCfg['DATA_ENCRYPTION_KEY']) { $problems += 'apps\api\.env: DATA_ENCRYPTION_KEY is empty.'; $toOpen += $ApiEnv }
if (-not $aiCfg['GROQ_API_KEY'] -and -not $aiCfg['GOOGLE_API_KEY']) {
    $problems += 'services\ai-extraction\.env: set GROQ_API_KEY or GOOGLE_API_KEY.'; $toOpen += $AiEnv
}
if (-not $apiCfg['INTERNAL_API_KEY'] -or $apiCfg['INTERNAL_API_KEY'] -ne $aiCfg['INTERNAL_API_KEY']) {
    $problems += 'INTERNAL_API_KEY must be set and the same in apps\api\.env and services\ai-extraction\.env.'
    $toOpen += $ApiEnv, $AiEnv
}
$apiSupabase = [bool]$apiCfg['SUPABASE_URL']; $webSupabase = [bool]$webCfg['VITE_SUPABASE_URL']
if ($apiSupabase -ne $webSupabase) {
    $problems += 'Login: set Supabase in BOTH apps\api\.env and apps\web\.env.local, or in neither (mock login).'
    $toOpen += $ApiEnv, $WebEnv
} elseif ($apiSupabase -and $apiCfg['DEV_AUTH_BYPASS'] -eq 'true') {
    $problems += 'apps\api\.env: with SUPABASE_URL set, DEV_AUTH_BYPASS must be false.'; $toOpen += $ApiEnv
} elseif (-not $apiSupabase -and $apiCfg['DEV_AUTH_BYPASS'] -ne 'true') {
    $problems += 'apps\api\.env: without Supabase login, set DEV_AUTH_BYPASS=true (mock login).'; $toOpen += $ApiEnv
}
if ($problems) {
    Say ''
    Say 'Some settings still need you:' 'Yellow'
    $problems | ForEach-Object { Say "  - $_" 'Yellow' }
    $toOpen | Select-Object -Unique | ForEach-Object { Start-Process notepad.exe -ArgumentList ('"' + $_ + '"') }
    Stop-Here 'Save the files in Notepad, then run start-local.cmd again.'
}
Say 'Settings: OK' 'Green'

# ---------------------------------------------------------------------------------------------------------------
# 2. Tools: Python 3.11 or newer (3.12 is what the servers use; 3.14 also works) and Node.js 20.19 or newer
# ---------------------------------------------------------------------------------------------------------------
# "--version" output is read instead of running "python -c ...": Windows PowerShell 5.1 strips the double quotes
# inside such an argument, so the check failed even with a good Python installed.
$Python = $null; $version = $null
$ErrorActionPreference = 'Continue'  # a missing "py -3.12" writes to stderr; that only means "try the next one"
foreach ($candidate in @(@('py', '-3.12'), @('py', '-3.13'), @('python'), @('py'))) {
    try {
        $out = (& $candidate[0] @($candidate | Select-Object -Skip 1) --version 2>&1 | Out-String)
        if ($LASTEXITCODE -eq 0 -and $out -match 'Python (\d+\.\d+)' -and [version]$Matches[1] -ge [version]'3.11') {
            $Python = $candidate; $version = $Matches[1]; break
        }
    } catch { }
}
$ErrorActionPreference = 'Stop'
if (-not $Python) { Stop-Here 'Python 3.11 or newer is needed: install it from python.org (tick "Add python.exe to PATH") and run again.' }
try { $node = (& node --version) -replace '^v', '' } catch { $node = $null }
if (-not $node -or [version]$node -lt [version]'20.19') { Stop-Here 'Node.js 22 LTS is needed: install it from nodejs.org and run again.' }
Say "Tools: Python $version ($($Python -join ' ')), Node $node" 'Green'

# ---------------------------------------------------------------------------------------------------------------
# 3. Dependencies: installed once, and again only when the requirement files change
# ---------------------------------------------------------------------------------------------------------------
function Install-Python([string]$Dir, [string]$Name) {
    $venv = Join-Path $Dir '.venv'; $marker = Join-Path $venv '.sddg-installed'
    $hash = (Get-FileHash -LiteralPath (Join-Path $Dir 'requirements.txt')).Hash
    if (-not $Reinstall -and (Test-Path -LiteralPath $marker) -and (Get-Content -LiteralPath $marker) -eq $hash) {
        Say "$Name packages: already installed" 'Green'; return
    }
    Say "$Name packages: installing (a few minutes the first time)..." 'Cyan'
    if (-not (Test-Path -LiteralPath (Join-Path $venv 'Scripts\python.exe'))) {
        & $Python[0] @($Python | Select-Object -Skip 1) -m venv $venv
        if ($LASTEXITCODE -ne 0) { Stop-Here "Could not create $venv." }
    }
    Remove-Item -LiteralPath $marker -ErrorAction SilentlyContinue
    $py = Join-Path $venv 'Scripts\python.exe'
    & $py -m pip install --disable-pip-version-check -q --upgrade pip
    & $py -m pip install --disable-pip-version-check -r (Join-Path $Dir 'requirements.txt')
    if ($LASTEXITCODE -ne 0) { Stop-Here "$Name packages failed to install (see above). Fix the cause and run again." }
    Set-Content -LiteralPath $marker -Value $hash
    Say "$Name packages: installed" 'Green'
}
Install-Python $Ai 'AI service'
Install-Python $Api 'API'

$nodeMarker = Join-Path $Web 'node_modules\.sddg-installed'
$lockHash = (Get-FileHash -LiteralPath (Join-Path $Web 'package-lock.json')).Hash
if ($Reinstall -or -not (Test-Path -LiteralPath $nodeMarker) -or (Get-Content -LiteralPath $nodeMarker) -ne $lockHash) {
    Say 'Web packages: installing (a few minutes the first time)...' 'Cyan'
    Push-Location $Web
    try { & npm.cmd ci --no-audit --no-fund } finally { Pop-Location }
    if ($LASTEXITCODE -ne 0) { Stop-Here 'Web packages failed to install (see above). Fix the cause and run again.' }
    Set-Content -LiteralPath $nodeMarker -Value $lockHash
    Say 'Web packages: installed' 'Green'
} else { Say 'Web packages: already installed' 'Green' }

# ---------------------------------------------------------------------------------------------------------------
# 4. Database: reachable, set up, and has migrations 0018 and 0019 (asks before changing anything)
# ---------------------------------------------------------------------------------------------------------------
$ApiPy = Join-Path $Api '.venv\Scripts\python.exe'
$DbTool = Join-Path $Root 'start-local-db.py'
$state = (& $ApiPy $DbTool check | Select-Object -First 1)
switch ($state) {
    'unreachable' {
        Start-Process notepad.exe -ArgumentList ('"' + $ApiEnv + '"')
        Stop-Here 'The database in apps\api\.env (DATABASE_URL) cannot be reached. Check it, save, and run again.'
    }
    'empty' {
        Say ''
        Say 'The database has no SDDG tables yet.' 'Yellow'
        $answer = Read-Host 'Set it up now (schema.sql and every migration)? Only do this on a TEST database. [y/N]'
        if ($answer -notmatch '^(y|yes)$') { Stop-Here 'Nothing changed. Set up the database, then run again.' }
        & $ApiPy $DbTool setup
        if ($LASTEXITCODE -ne 0) { Stop-Here 'Setting up the database failed (see above).' }
        Say 'Database: set up' 'Green'
    }
    'needs-migrations' {
        Say ''
        Say 'The database is missing migration 0018 (use_case_flows) and/or 0019 (its at_step column).' 'Yellow'
        Say 'Without it, test design and the use case flows fail.' 'Yellow'
        $answer = Read-Host 'Apply migrations 0018 and 0019 now? Only do this on a TEST database. [y/N]'
        if ($answer -match '^(y|yes)$') {
            & $ApiPy $DbTool migrate
            if ($LASTEXITCODE -ne 0) { Stop-Here 'Applying the migrations failed (see above).' }
            Say 'Database: migrations 0018 and 0019 applied' 'Green'
        } else { Say 'Database: starting WITHOUT the migrations; use case descriptions, Test cases and the report will fail.' 'Yellow' }
    }
    'ready' { Say 'Database: ready' 'Green' }
    default { Stop-Here "The database check gave an unexpected answer: $state" }
}

# ---------------------------------------------------------------------------------------------------------------
# 5. Kroki (hosted on Render; it sleeps when idle, so wake it now)
# ---------------------------------------------------------------------------------------------------------------
Say "Kroki: waking $Kroki (up to a minute)..." 'Cyan'
if (Test-Url "$Kroki/health" 90) { Say 'Kroki: OK' 'Green' } else { Say 'Kroki: not answering yet; diagrams may fail until it wakes up.' 'Yellow' }

# ---------------------------------------------------------------------------------------------------------------
# 6. Start the three services, each in its own window
# ---------------------------------------------------------------------------------------------------------------
$busy = @(@($AiPort, 'AI service'), @($ApiPort, 'API'), @($WebPort, 'web app')) | Where-Object { Test-Port $_[0] }
if ($busy) {
    $busy | ForEach-Object { Say "Port $($_[0]) ($($_[1])) is already in use." 'Yellow' }
    Stop-Here 'Close the old SDDG windows (or whatever uses those ports) and run again.'
}

function Start-Window([string]$Title, [string]$Dir, [string]$Command) {
    $script = "`$host.UI.RawUI.WindowTitle = $(Quote $Title); Set-Location -LiteralPath $(Quote $Dir); $Command"
    Start-Process powershell.exe -ArgumentList @('-NoExit', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', $script)
}
Start-Window 'SDDG - AI service' $Ai "& .\.venv\Scripts\python.exe -m uvicorn app.main:app --port $AiPort"
Start-Window 'SDDG - API' $Api "& .\.venv\Scripts\python.exe -m uvicorn main:app --port $ApiPort"
Start-Window 'SDDG - web app' $Web "& npm.cmd run dev -- --port $WebPort --strictPort"

Say ''
Say 'Starting... (the windows show each service''s log)' 'Cyan'
$checks = [ordered]@{
    'AI service' = "http://127.0.0.1:$AiPort/api/v1/health"
    'API'        = "http://127.0.0.1:$ApiPort/health"
    'Web app'    = "http://localhost:$WebPort/"
}
$deadline = (Get-Date).AddSeconds(90); $up = @{}
while ((Get-Date) -lt $deadline -and $up.Count -lt $checks.Count) {
    foreach ($name in $checks.Keys) { if (-not $up[$name] -and (Test-Url $checks[$name] 3)) { $up[$name] = $true } }
    if ($up.Count -lt $checks.Count) { Start-Sleep -Seconds 2 }
}
foreach ($name in $checks.Keys) {
    if ($up[$name]) { Say ("  {0,-11} OK    {1}" -f $name, $checks[$name]) 'Green' }
    else { Say ("  {0,-11} DOWN  {1}  (see its window)" -f $name, $checks[$name]) 'Red' }
}

Say ''
Say "Open SDDG:  http://localhost:$WebPort" 'Cyan'
Say "API docs:   http://localhost:$ApiPort/docs"
if (-not $apiSupabase) { Say 'Login: mock login, any email and password.' }
Say 'To stop: close the three SDDG windows.'
if ($up['Web app']) { Start-Process "http://localhost:$WebPort" }
