param(
  [Parameter(Mandatory=$true)][string]$DataDirectory,
  [Parameter(Mandatory=$true)][string]$NodePath,
  [Parameter(Mandatory=$true)][ValidatePattern('^[0-9a-fA-F]{64}$')][string]$WorkerSha256,
  [Parameter(Mandatory=$true)][ValidatePattern('^[0-9a-fA-F]{64}$')][string]$RequestSecuritySha256,
  [ValidateRange(1,65535)][int]$Port = 4713,
  [string]$AllowedOrigins = 'https://vdskevin009.github.io'
)
$ErrorActionPreference = 'Stop'
$data = [IO.Path]::GetFullPath($DataDirectory)
$entry = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../apps/worker/dist/index.js'))
$node = (Get-Command $NodePath -ErrorAction Stop).Source
if (-not (Test-Path -LiteralPath $entry -PathType Leaf)) { throw 'Installed worker build is missing.' }
function Assert-VerifiedBuild {
  $security = Join-Path (Split-Path $entry) 'request-security.js'
  if ((Get-FileHash -LiteralPath $entry -Algorithm SHA256).Hash -ne $WorkerSha256 -or
      (Get-FileHash -LiteralPath $security -Algorithm SHA256).Hash -ne $RequestSecuritySha256 -or
      -not (Select-String -LiteralPath $entry -Pattern 'worker-startup-preservation-v1' -SimpleMatch -Quiet)) {
    throw 'Worker build does not match the reviewed startup-safe release.'
  }
}
Assert-VerifiedBuild
if (-not (Test-Path -LiteralPath (Join-Path $data 'pairing-key.txt') -PathType Leaf)) { throw 'Existing pairing key is required; supervisor never initializes a new installation.' }
$key = [IO.File]::ReadAllText((Join-Path $data 'pairing-key.txt')).Trim()
if (-not $key) { throw 'Existing pairing key is empty; no worker started.' }
if ($AllowedOrigins -ne 'https://vdskevin009.github.io') { throw 'This production supervisor requires the exact FamilyHub Pages origin.' }
$mutex = New-Object Threading.Mutex($false, ('Local\FamilyHubWorkerSupervisor-' + $Port))
$ownsMutex = $false
try {
  try { $ownsMutex = $mutex.WaitOne(0) } catch [Threading.AbandonedMutexException] { $ownsMutex = $true }
  if (-not $ownsMutex) { return }
  $env:FAMILYHUB_WORKER_DATA = $data
  $env:FAMILYHUB_WORKER_HOST = '127.0.0.1'
  $env:FAMILYHUB_WORKER_PORT = [string]$Port
  $env:FAMILYHUB_ALLOWED_ORIGINS = $AllowedOrigins
  $unhealthy = 0
  $launched = $null
  $owned = $null
  $lastReady = 0
  # Match only this installation's ordinary absolute entry point. An unfamiliar
  # launcher or a missing process identity requires operator inspection.
  $nodePattern = [regex]::Escape($node)
  $entryPattern = [regex]::Escape($entry)
  $commandPattern = '^\s*(?:"' + $nodePattern + '"|' + $nodePattern + '|"?node(?:\.exe)?"?)\s+(?:"' + $entryPattern + '"|' + $entryPattern + ')\s*$'
  $escaped = $entry.Replace('\','\\').Replace("'","\'").Replace('[','[[]').Replace('%','[%]').Replace('_','[_]')
  $processFilter = "Name='node.exe' AND CommandLine LIKE '%" + $escaped + "%'"
  while ($true) {
    $listeners = @(Get-CimInstance -Namespace root/StandardCimv2 -ClassName MSFT_NetTCPConnection -Filter "LocalPort=$Port AND State=2" -ErrorAction Stop)
    $verifiedIds = @(Get-CimInstance -ClassName Win32_Process -Filter $processFilter -Property ProcessId,ExecutablePath,CommandLine -ErrorAction Stop | Where-Object {
      $_.ExecutablePath -eq $node -and $_.CommandLine -and $_.CommandLine.Replace('/','\') -match $commandPattern
    } | ForEach-Object { $_.ProcessId })
    # This open OS process handle came from launching exactly the pinned entry.
    # It remains authoritative across different Windows argv quoting conventions.
    if ($null -ne $owned -and -not $owned.HasExited -and $owned.Id -notin $verifiedIds) { $verifiedIds += $owned.Id }
    if ($verifiedIds.Count -gt 1) { throw 'Multiple installed worker processes detected; manual inspection required.' }
    foreach ($listener in $listeners) {
      if ($listener.LocalAddress -ne '127.0.0.1' -or $listener.OwningProcess -notin $verifiedIds) {
        throw 'Unexpected listener; supervisor will not replace or expose it.'
      }
    }
    if ($verifiedIds.Count -eq 0 -and $listeners.Count -eq 0) {
      if ($null -ne $launched) { throw 'Worker exited before readiness; inspect its private startup log before retrying.' }
      Assert-VerifiedBuild
      $log = Join-Path $data ('supervisor-' + [guid]::NewGuid().ToString('N'))
      $launched = Start-Process -PassThru -FilePath $node -ArgumentList @('"' + $entry + '"') -WorkingDirectory (Split-Path $entry) -WindowStyle Hidden -RedirectStandardOutput ($log + '.log') -RedirectStandardError ($log + '-error.log')
      $owned = $launched
      Start-Sleep -Seconds 5
      continue
    }
    try {
      if ($listeners.Count -ne 1) { throw 'Waiting for the verified process to listen.' }
      $response = Invoke-WebRequest "http://127.0.0.1:$Port/health" -Headers @{'x-familyhub-key'=$key; Origin=$AllowedOrigins} -MaximumRedirection 0 -UseBasicParsing -TimeoutSec 5
      $health = $response.Content | ConvertFrom-Json
      if ($health.status -ne 'ok' -or $health.capabilities -notcontains 'worker-startup-preservation-v1' -or $response.Headers['X-Content-Type-Options'] -ne 'nosniff') { throw 'Unexpected worker health.' }
      if ($listeners[0].OwningProcess -ne $lastReady) {
        Write-Output 'Verified worker ready.'
        $lastReady = $listeners[0].OwningProcess
      }
      $launched = $null
      $unhealthy = 0
    } catch {
      $unhealthy++
      # Never kill an active collector or retry an unknown write to fix health.
      if ($unhealthy -ge 12) { throw 'Worker health unavailable; existing process and data retained.' }
    }
    Start-Sleep -Seconds 10
  }
} finally {
  if ($ownsMutex) { $mutex.ReleaseMutex() }
  $mutex.Dispose()
}
