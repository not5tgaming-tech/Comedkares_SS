param(
    [int]$Port = 8080,
    [switch]$ForceReseed,
    [switch]$Rebuild
)

$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $MyInvocation.MyCommand.Path
$Csc = "C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe"

if (-not (Test-Path $Csc)) {
    throw "C# compiler not found at $Csc"
}

$SeedExe = Join-Path $Root "SeedDatabase.exe"
$ServerExe = Join-Path $Root "SocialSyncWeb.exe"
$DbPath = Join-Path $Root "social_sync.db"
if (-not [string]::IsNullOrWhiteSpace($env:SOCIAL_SYNC_DB)) {
    $DbPath = [IO.Path]::GetFullPath($env:SOCIAL_SYNC_DB)
}
$dbDirectory = Split-Path -Parent $DbPath
if ($dbDirectory) { [IO.Directory]::CreateDirectory($dbDirectory) | Out-Null }
$SeedDir = Join-Path $Root "seed_data"

if ($Rebuild -or -not (Test-Path $SeedExe)) {
    Get-Process -Name "SocialSyncServer" -ErrorAction SilentlyContinue | Stop-Process -Force
    Write-Host "Compiling SeedDatabase.exe..."
    & $Csc -nologo -platform:x64 -define:SEED_MAIN -reference:System.Web.Extensions.dll -out:$SeedExe (Join-Path $Root "src\SqliteDb.cs") (Join-Path $Root "src\SeedDatabase.cs")
    if ($LASTEXITCODE -ne 0) { throw "Failed to compile SeedDatabase.exe" }
}

if ($Rebuild -or -not (Test-Path $ServerExe)) {
    Get-Process -Name "SocialSyncServer" -ErrorAction SilentlyContinue | Stop-Process -Force
    Write-Host "Compiling SocialSyncServer.exe..."
    & $Csc -nologo -platform:x64 -reference:System.Web.Extensions.dll -out:$ServerExe (Join-Path $Root "src\SqliteDb.cs") (Join-Path $Root "src\SeedDatabase.cs") (Join-Path $Root "src\SocialSyncServer.cs") (Join-Path $Root "src\RandomSocialActivity.cs")
    if ($LASTEXITCODE -ne 0) { throw "Failed to compile SocialSyncServer.exe" }
}

if ($ForceReseed) {
    Write-Host "Seeding SQLite database from JSON files..."
    $seedArgs = @($SeedDir, $DbPath)
    if ($ForceReseed) { $seedArgs += "--force" }
    & $SeedExe @seedArgs
    if ($LASTEXITCODE -ne 0) { throw "Database seeding failed" }
}

Write-Host "Starting Social Sync at http://localhost:$Port/ ..."
& $ServerExe --port $Port --db $DbPath --static (Join-Path $Root "static") --seed $SeedDir
