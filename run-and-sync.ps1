param(
  [switch]$SkipWellfound,
  [switch]$SkipNaukri,
  [switch]$SkipPush
)

$ErrorActionPreference = "Continue"
$Root = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $Root

$DataJson = Join-Path $Root "career-hub\data\jobs.json"
$LastRunJson = Join-Path $Root "career-hub\data\last-run.json"

function Get-CurrentCounts {
  if (Test-Path $DataJson) {
    try {
      $d = Get-Content $DataJson -Raw | ConvertFrom-Json
      return @{
        total = [int]$d.stats.total
        applied = [int]$d.stats.applied
      }
    } catch {}
  }
  return @{ total = 0; applied = 0 }
}

$StartTime = Get-Date
$Before = Get-CurrentCounts
$NaukriStatus = "skipped"
$WellfoundStatus = "skipped"

Write-Host "=== Job Agent Run & Mobile Sync ===" -ForegroundColor Cyan
Write-Host "Started at: $($StartTime.ToString('yyyy-MM-dd HH:mm:ss'))"

if (-not $SkipNaukri) {
  Write-Host "`n[1/4] Running Naukri 24-hr IT sweep..." -ForegroundColor Yellow
  npm run daily
  if ($LASTEXITCODE -eq 0) { $NaukriStatus = "done" } else { $NaukriStatus = "error ($LASTEXITCODE)" }
}

if (-not $SkipWellfound) {
  Write-Host "`n[2/4] Running Wellfound IT sweep..." -ForegroundColor Yellow
  Push-Location (Join-Path $Root "wellfound-agent")
  npm run auto
  $wfExit = $LASTEXITCODE
  Pop-Location
  if ($wfExit -eq 0) { $WellfoundStatus = "done" } else { $WellfoundStatus = "error ($wfExit)" }
}

Write-Host "`n[3/4] Syncing Career Hub data..." -ForegroundColor Yellow
npm run hub

$After = Get-CurrentCounts
$EndTime = Get-Date
$Elapsed = $EndTime - $StartTime
$DurationText = "{0}m {1}s" -f [Math]::Floor($Elapsed.TotalMinutes), $Elapsed.Seconds

$LastRun = [ordered]@{
  startedAt = $StartTime.ToUniversalTime().ToString("o")
  finishedAt = $EndTime.ToUniversalTime().ToString("o")
  durationSeconds = [int][Math]::Round($Elapsed.TotalSeconds)
  durationText = $DurationText
  newJobs = [Math]::Max(0, $After.total - $Before.total)
  appliedThisRun = [Math]::Max(0, $After.applied - $Before.applied)
  totalJobs = $After.total
  totalApplied = $After.applied
  naukriStatus = $NaukriStatus
  wellfoundStatus = $WellfoundStatus
}

$DataDir = Join-Path $Root "career-hub\data"
if (-not (Test-Path $DataDir)) { New-Item -ItemType Directory -Path $DataDir | Out-Null }
$LastRun | ConvertTo-Json -Depth 4 | Set-Content -Path $LastRunJson -Encoding UTF8

# Rebuild once more so lastRun is embedded inside jobs.json and jobs-data.js
npm run hub | Out-Null

Write-Host "`n--- Run Summary ---" -ForegroundColor Green
Write-Host "Time Taken       : $DurationText"
Write-Host "New Jobs Found   : $($LastRun.newJobs)"
Write-Host "Applied This Run : $($LastRun.appliedThisRun)"
Write-Host "Total Applied    : $($LastRun.totalApplied) / $($LastRun.totalJobs) tracked"

if (-not $SkipPush) {
  Write-Host "`n[4/4] Pushing update to GitHub Pages..." -ForegroundColor Yellow
  git add -f career-hub/data/jobs-data.js career-hub/data/jobs.json career-hub/data/last-run.json
  git diff --cached --quiet
  if ($LASTEXITCODE -ne 0) {
    $msg = "Sync jobs: +$($LastRun.newJobs) new, +$($LastRun.appliedThisRun) applied ($DurationText)"
    git commit -m $msg
    git push origin main
    Write-Host "`nMobile dashboard will update in ~45s: https://rakshiediga.github.io/job/" -ForegroundColor Cyan
  } else {
    Write-Host "No data changes to push." -ForegroundColor Gray
  }
}
