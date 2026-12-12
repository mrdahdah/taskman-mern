<#
.SYNOPSIS
  Builds the images, applies the Terraform stack and waits for the rollout.
.EXAMPLE
  ./deploy/scripts/deploy.ps1 -Environment local
  ./deploy/scripts/deploy.ps1 -Environment cloud -Registry ghcr.io/my-user
#>
param(
  [Parameter(Mandatory = $true)][ValidateSet('local', 'cloud')][string]$Environment,
  [string]$Registry = '',
  [string]$Tag = '',
  [switch]$SkipBuild
)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot '_common.ps1')

foreach ($t in 'docker', 'kubectl', 'helm', 'terraform') { Assert-Tool $t }
if ($Environment -eq 'cloud' -and -not $Registry) { throw '-Registry (e.g. ghcr.io/<user>) is required for -Environment cloud.' }

$context = Get-EnvContext $Environment
$tfvars = Join-Path $TfDir "envs\$Environment.tfvars"
if (-not (Test-Path $tfvars)) { throw "Missing $tfvars (copy envs/cloud.tfvars.example)." }

# kubeconfig for the preflight check: cloud uses the file from the tfvars when set
$kubeArgs = @('--context', $context)
if ($Environment -eq 'cloud') {
  $m = Select-String -Path $tfvars -Pattern '^\s*kubeconfig_path\s*=\s*"([^"]+)"' | Select-Object -First 1
  if ($m) {
    $kc = $m.Matches[0].Groups[1].Value
    if (-not [System.IO.Path]::IsPathRooted($kc)) { $kc = Join-Path $TfDir $kc }
    $kubeArgs = @('--kubeconfig', $kc, '--context', $context)
  }
}
& kubectl @kubeArgs get nodes | Out-Null
if ($LASTEXITCODE -ne 0) { throw "Kubernetes context '$context' is not reachable." }

Push-Location $RepoRoot
try {
  if (-not $Tag) {
    $Tag = (& git rev-parse --short HEAD).Trim()
    if ($LASTEXITCODE -ne 0 -or -not $Tag) { $Tag = 'latest' }
  }
  $prefix = ''
  if ($Registry) { $prefix = $Registry.TrimEnd('/') + '/' }

  $images = @(
    @{ Name = 'taskman-api'; File = 'services/api/Dockerfile'; Ctx = '.' },
    @{ Name = 'taskman-web'; File = 'client/Dockerfile'; Ctx = '.' },
    @{ Name = 'taskman-analyzer'; File = 'services/document-analyzer/Dockerfile'; Ctx = 'services/document-analyzer' }
  )

  if (-not $SkipBuild) {
    foreach ($i in $images) {
      $ref = "$prefix$($i.Name):$Tag"
      Write-Host "==> docker build $ref"
      & docker build -f $i.File -t $ref $i.Ctx
      if ($LASTEXITCODE -ne 0) { throw "docker build failed for $($i.Name)" }
      if ($Environment -eq 'cloud') {
        Write-Host "==> docker push $ref"
        & docker push $ref
        if ($LASTEXITCODE -ne 0) { throw "docker push failed (did you run 'docker login ghcr.io'?)" }
      }
    }
  }

  $tf = @("-chdir=$TfDir")
  & terraform @tf init -input=false
  if ($LASTEXITCODE -ne 0) { throw 'terraform init failed' }

  # The deployed image tag (and registry) is recorded in deployed.auto.tfvars, which Terraform loads by itself:
  # a later plain `terraform plan -var-file envs/<env>.tfvars` then compares against what is running and reports
  # "No changes" instead of a spurious tag change. The file is git-ignored (*.tfvars).
  $deployed = @("image_tag = `"$Tag`"")
  if ($Registry) { $deployed += "image_registry = `"$($Registry.TrimEnd('/'))`"" }
  Set-Content -Path (Join-Path $TfDir 'deployed.auto.tfvars') -Value $deployed -Encoding ascii
  $apply = @('apply', '-auto-approve', '-input=false', '-var-file', "envs/$Environment.tfvars")
  & terraform @tf @apply
  if ($LASTEXITCODE -ne 0) { throw 'terraform apply failed' }

  foreach ($d in 'taskman-api', 'taskman-web', 'taskman-analyzer') {
    & kubectl @kubeArgs rollout status "deploy/$d" -n taskman --timeout=300s
    if ($LASTEXITCODE -ne 0) { throw "rollout of $d did not finish" }
  }
  & kubectl @kubeArgs rollout status statefulset/taskman-mongodb -n taskman --timeout=300s

  $app = (& terraform @tf output -raw app_url)
  $graf = (& terraform @tf output -raw grafana_url)
  Write-Host ''
  Write-Host "App:     $app"
  Write-Host "Grafana: $graf  (user: admin)"
  Write-Host 'Grafana password: terraform -chdir=deploy/terraform output -raw grafana_admin_password'
  Write-Host "Image tag: $Tag"
} finally {
  Pop-Location
}
