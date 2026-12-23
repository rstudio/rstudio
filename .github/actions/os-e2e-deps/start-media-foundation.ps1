$ErrorActionPreference = 'Stop'
# Install-WindowsFeature exists only on Windows Server; client images
# ship Media Foundation, so there is nothing to install.
if (-not (Get-Command Install-WindowsFeature -ErrorAction SilentlyContinue)) {
  Write-Output "::notice::Not a Windows Server image; skipping the Media Foundation install."
  exit 0
}

$marker = Join-Path $env:RUNNER_TEMP 'media-foundation.done'
$outLog = Join-Path $env:RUNNER_TEMP 'media-foundation.out'
$script = Join-Path $env:RUNNER_TEMP 'install-media-foundation.ps1'

# The desktop workflow starts this just after checkout. Other callers
# start it in os-e2e-deps. A prepared script also covers a failed launch,
# since the wait step will run that same script synchronously.
if (Test-Path $script) {
  Write-Host "Media Foundation install already prepared."
  exit 0
}

# Task Scheduler runs outside the runner's process tree. A detached child
# of this step would be killed before the feature install finished. SYSTEM
# has a clean environment, so bake the runner paths into the task script.
$lines = @(
  "`$marker = '$marker'",
  "`$outLog = '$outLog'",
  'try {',
  '  $r = Install-WindowsFeature -Name Server-Media-Foundation -ErrorAction Stop',
  '  $r | Out-String | Out-File -FilePath $outLog -Append',
  '  $status = if ($r.Success) { ''ok'' } else { "failed: exit code $($r.ExitCode)" }',
  '} catch {',
  '  $_ | Out-String | Out-File -FilePath $outLog -Append',
  '  $status = "failed: $($_.Exception.Message)"',
  '}',
  'Set-Content -Path $marker -Value $status'
)
Set-Content -Path $script -Value ($lines -join "`n") -Encoding utf8

# Failures here only cost the overlap, not the install: the wait step
# runs the same script synchronously whenever the marker is missing.
schtasks /create /f /tn 'rstudio-e2e-mf-install' /sc once /st 23:59 /ru SYSTEM `
  /tr "powershell -NoProfile -ExecutionPolicy Bypass -File $script"
if ($LASTEXITCODE -ne 0) {
  Write-Host "::warning::schtasks /create failed ($LASTEXITCODE); Media Foundation will install synchronously in the wait step."
  exit 0
}

schtasks /run /tn 'rstudio-e2e-mf-install'
if ($LASTEXITCODE -ne 0) {
  Write-Host "::warning::schtasks /run failed ($LASTEXITCODE); Media Foundation will install synchronously in the wait step."
  exit 0
}
Write-Host "Media Foundation install started in the background (scheduled task)."
