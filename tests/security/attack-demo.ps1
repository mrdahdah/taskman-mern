<#
 Runs the scripted, non-destructive attack demo and stores the output as evidence.
 Usage: powershell -NoProfile -ExecutionPolicy Bypass -File tests/security/attack-demo.ps1 [-Base URL]
 Output: docs/evidence/security/attack-demo-<date>.md
#>
param([string]$Base = 'https://taskman-mauve.vercel.app')

$ErrorActionPreference = 'Continue'
$root = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$date = Get-Date -Format 'yyyy-MM-dd'
$commit = (& git -C $root rev-parse --short HEAD 2>$null)
if (-not $commit) { $commit = 'unknown' }
$outDir = Join-Path $root 'docs\evidence\security'
New-Item -ItemType Directory -Force -Path $outDir | Out-Null
$out = Join-Path $outDir "attack-demo-$date.md"

$text = (& node (Join-Path $root 'scripts\quality\attack-demo.mjs') --base $Base 2>&1 | Out-String)
$text = [regex]::Replace($text, '\x1b\[[0-9;]*m', '')
$code = $LASTEXITCODE
Write-Host $text

$md = @"
# Attack demo $date

- Target: $Base
- Date: $date
- Commit: $commit
- Command: ``node scripts/quality/attack-demo.mjs --base $Base``
- Exit code: $code

``````text
$($text.TrimEnd())
``````
"@
Set-Content -Path $out -Value $md -Encoding utf8
Write-Host "Wrote $out"
exit $code
