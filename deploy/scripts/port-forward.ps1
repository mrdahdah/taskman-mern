<#
.SYNOPSIS
  Port-forwards Grafana (3000), Prometheus (9090) and MongoDB (27017) as an alternative to the ingress.
  Each forward runs in the background; stop them with: Get-Job | Stop-Job
#>
param([string]$Context = 'docker-desktop')
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot '_common.ps1')
Assert-Tool 'kubectl'

$forwards = @(
  @{ Ns = 'monitoring'; Target = 'svc/kube-prometheus-stack-grafana'; Map = '3000:80'; Url = 'http://localhost:3000' },
  @{ Ns = 'monitoring'; Target = 'svc/kube-prometheus-stack-prometheus'; Map = '9090:9090'; Url = 'http://localhost:9090' },
  @{ Ns = 'taskman'; Target = 'pod/taskman-mongodb-0'; Map = '27017:27017'; Url = 'mongodb://localhost:27017 (use directConnection=true)' }
)
foreach ($f in $forwards) {
  Start-Job -ScriptBlock {
    param($ctx, $ns, $target, $map)
    kubectl --context $ctx port-forward -n $ns $target $map
  } -ArgumentList $Context, $f.Ns, $f.Target, $f.Map | Out-Null
  Write-Host "$($f.Target) -> $($f.Url)"
}
Write-Host ''
Write-Host 'Forwards run as background jobs of this PowerShell session. Stop: Get-Job | Stop-Job'
Write-Host 'Keep this window open; press Ctrl+C to stop waiting.'
try { while ($true) { Start-Sleep -Seconds 5 } } finally { Get-Job | Stop-Job; Get-Job | Remove-Job }
