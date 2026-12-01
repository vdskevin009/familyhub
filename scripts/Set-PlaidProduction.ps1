param(
  [Parameter(Mandatory = $true)]
  [string]$DataDirectory
)

$ErrorActionPreference = 'Stop'
if ($env:OS -ne 'Windows_NT') { throw 'Windows user-scoped DPAPI is required.' }
Import-Module (Join-Path $PSHOME 'Modules/Microsoft.PowerShell.Security/Microsoft.PowerShell.Security.psd1')

$privateDirectory = (Resolve-Path -LiteralPath $DataDirectory).Path
if (!(Test-Path -LiteralPath (Join-Path $privateDirectory 'pairing-key.txt') -PathType Leaf)) {
  throw 'Select the existing private FamilyHub worker data directory.'
}
$financeDirectory = Join-Path $privateDirectory 'finance'
$credentialPath = Join-Path $financeDirectory 'plaid-production-credentials.dpapi'
if (Test-Path -LiteralPath $credentialPath) {
  throw 'Plaid credentials are already configured. Review rotation separately.'
}

$client = Read-Host 'Plaid Production client ID' -AsSecureString
$secret = Read-Host 'Plaid Production secret' -AsSecureString
$clientPointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($client)
$secretPointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secret)
try {
  $clientId = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($clientPointer).Trim()
  $secretValue = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($secretPointer).Trim()
  if ($clientId -notmatch '^[A-Za-z0-9_-]{1,160}$' -or $secretValue -notmatch '^[A-Za-z0-9_-]{1,160}$') {
    throw 'The supplied Plaid values are invalid.'
  }
  $payload = @{ clientId = $clientId; secret = $secretValue; ownerId = [guid]::NewGuid().ToString(); environment = 'production' } | ConvertTo-Json -Compress
  $protected = ConvertTo-SecureString -String $payload -AsPlainText -Force
  $envelope = @{ encrypted = (ConvertFrom-SecureString -SecureString $protected) } | ConvertTo-Json -Compress
  [void][IO.Directory]::CreateDirectory($financeDirectory)
  $temporary = Join-Path $financeDirectory ('plaid-setup-' + [guid]::NewGuid().ToString() + '.tmp')
  try {
    [IO.File]::WriteAllText($temporary, $envelope, [Text.UTF8Encoding]::new($false))
    [IO.File]::Move($temporary, $credentialPath)
  } finally {
    if (Test-Path -LiteralPath $temporary) { Remove-Item -LiteralPath $temporary }
  }
  Write-Host 'Plaid Production credentials are protected for the current Windows user.'
} finally {
  [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($clientPointer)
  [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($secretPointer)
  $client.Dispose()
  $secret.Dispose()
}
