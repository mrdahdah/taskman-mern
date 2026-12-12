<#
.SYNOPSIS
  Shows pods, services, ingresses, HPAs and PVCs of the taskman, monitoring, traefik and datadog namespaces.
#>
param([string]$Context = 'docker-desktop')
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot '_common.ps1')
Assert-Tool 'kubectl'
foreach ($ns in 'taskman', 'monitoring', 'traefik', 'datadog') {
  & kubectl --context $Context get namespace $ns 2>$null | Out-Null
  if ($LASTEXITCODE -ne 0) { continue }
  Write-Host ''
  Write-Host "=== namespace: $ns ===" -ForegroundColor Cyan
  & kubectl --context $Context get pods,svc,ingress,hpa,pvc -n $ns
}
Write-Host ''
Write-Host '=== kubectl top pods -n taskman ===' -ForegroundColor Cyan
& kubectl --context $Context top pods -n taskman
