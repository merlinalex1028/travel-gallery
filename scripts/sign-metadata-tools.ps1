param([switch]$VerifyOnly)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
if ($env:RELEASE_SIGNING -cne 'signed') { throw 'Metadata signing requires signed release mode.' }
$directory = Join-Path $PSScriptRoot '../src-tauri/resources/metadata-tools'
if (-not $VerifyOnly) {
    & node (Join-Path $PSScriptRoot 'prepare-metadata-tools.mjs') --verify
    if ($LASTEXITCODE -ne 0) { throw 'Metadata inputs failed verification before signing.' }
}
$programs = @(Get-ChildItem -LiteralPath $directory -Recurse -File | Where-Object { $_.Extension -in @('.exe', '.dll') })
if ($programs.Count -lt 3) { throw 'Metadata runtime executables are incomplete.' }
foreach ($program in $programs) {
    if ($VerifyOnly) {
        & (Join-Path $PSScriptRoot 'sign-windows.ps1') -VerifyOnly -FilePath $program.FullName
    } else {
        & (Join-Path $PSScriptRoot 'sign-windows.ps1') -FilePath $program.FullName
    }
}
if (-not $VerifyOnly) {
    & node (Join-Path $PSScriptRoot 'prepare-metadata-tools.mjs') --seal-signed
    if ($LASTEXITCODE -ne 0) { throw 'Metadata signing seal failed.' }
}
