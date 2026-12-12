<#
.SYNOPSIS
  Destroys everything Terraform created (apps, monitoring, Traefik, namespaces; the MongoDB volume is lost).
#>
param(
  [Parameter(Mandatory = $true)][ValidateSet('local', 'cloud')][string]$Environment,
  [switch]$Force
)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot '_common.ps1')
foreach ($t in 'terraform', 'kubectl') { Assert-Tool $t }

if (-not $Force) {
  $answer = Read-Host "Destroy the $Environment stack, including the MongoDB data? Type 'yes' to continue"
  if ($answer -ne 'yes') { Write-Host 'Cancelled.'; return }
}
& terraform "-chdir=$TfDir" destroy -auto-approve -input=false -var-file "envs/$Environment.tfvars"
if ($LASTEXITCODE -ne 0) { throw 'terraform destroy failed' }
Write-Host 'Done. PVCs left behind (if any): kubectl get pvc -A'
