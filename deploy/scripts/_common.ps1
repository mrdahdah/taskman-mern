# Shared helpers (dot-sourced by the other scripts). PowerShell 5.1 compatible.
$script:RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$script:TfDir = Join-Path $script:RepoRoot 'deploy\terraform'

function Assert-Tool([string]$Name) {
  if (-not (Get-Command $Name -ErrorAction SilentlyContinue)) {
    throw "$Name was not found on PATH. Install it first (see deploy/README.md)."
  }
}

function Get-EnvContext([string]$Environment) {
  if ($Environment -eq 'local') { return 'docker-desktop' }
  # cloud: read kube_context from the cloud tfvars if present
  $f = Join-Path $script:TfDir 'envs\cloud.tfvars'
  if (Test-Path $f) {
    $m = Select-String -Path $f -Pattern '^\s*kube_context\s*=\s*"([^"]+)"' | Select-Object -First 1
    if ($m) { return $m.Matches[0].Groups[1].Value }
  }
  return 'taskman-cloud'
}
