<#
.SYNOPSIS
  Brings the local TaskMan demo back after demo-stop.ps1: starts Docker Desktop (turning its Kubernetes back on
  if a restart switched it off), waits for the cluster and every TaskMan / monitoring pod, opens the Prometheus and
  Alertmanager port-forwards and opens the demo tabs in Chrome. Nothing is rebuilt or redeployed; if the cluster was
  reset, run .\deploy\scripts\deploy.ps1 -Environment local -SkipBuild afterwards.
.EXAMPLE
  .\deploy\scripts\demo-start.ps1
  .\deploy\scripts\demo-start.ps1 -NoBrowser
#>
param([switch]$NoBrowser)
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$dockerExe = Join-Path $env:ProgramFiles 'Docker\Docker\Docker Desktop.exe'
$settings = Join-Path $env:APPDATA 'Docker\settings-store.json'

function Wait-Until([scriptblock]$Check, [int]$Minutes, [string]$What) {
  $deadline = (Get-Date).AddMinutes($Minutes)
  while (-not (& $Check)) {
    if ((Get-Date) -gt $deadline) { throw "Timed out after $Minutes min waiting for $What" }
    Start-Sleep -Seconds 10
  }
}

# 1. Kubernetes must be enabled in Docker Desktop. Stopping Docker Desktop has switched it off before; the setting
#    is only read at start, so fix it while Docker Desktop is closed.
if (Test-Path $settings) {
  $json = Get-Content $settings -Raw | ConvertFrom-Json
  if (-not $json.KubernetesEnabled) {
    Write-Host 'Kubernetes was disabled in Docker Desktop: turning it back on ...' -ForegroundColor Yellow
    if (Get-Process 'Docker Desktop' -ErrorAction SilentlyContinue) {
      & docker desktop stop 2>$null | Out-Null
      Wait-Until { -not (Get-Process 'Docker Desktop' -ErrorAction SilentlyContinue) } 2 'Docker Desktop to close'
    }
    Copy-Item $settings "$settings.bak" -Force
    $json.KubernetesEnabled = $true
    ($json | ConvertTo-Json -Depth 20) | Set-Content $settings -Encoding UTF8
  }
}

# 2. Docker engine
if (-not (Get-Process 'Docker Desktop' -ErrorAction SilentlyContinue)) {
  Write-Host 'Starting Docker Desktop ...'
  Start-Process $dockerExe
}
Wait-Until { (& docker desktop status 2>$null | Out-String) -match 'running' } 6 'the Docker engine'
Write-Host 'Docker engine: running'

# 3. Kubernetes
Wait-Until { (& docker desktop kubernetes status 2>$null | Out-String) -match 'State:\s+running' } 15 'Kubernetes'
& kubectl config use-context docker-desktop | Out-Null
Wait-Until { (& kubectl get nodes --no-headers 2>$null | Out-String) -match '\sReady\s' } 5 'the node'
Write-Host 'Kubernetes: node Ready'

# 4. Pods
if (-not (& kubectl get namespace taskman --no-headers 2>$null)) {
  throw 'The taskman namespace is missing (cluster was reset). Run: .\deploy\scripts\deploy.ps1 -Environment local -SkipBuild'
}
& kubectl delete pod taskman-loadtest -n taskman --ignore-not-found 2>$null | Out-Null
foreach ($ns in 'traefik', 'monitoring', 'taskman') {
  Wait-Until {
    $pods = @(& kubectl get pods -n $ns --no-headers 2>$null)
    $pods.Count -gt 0 -and -not ($pods | Where-Object { $_ -notmatch ' (\d+)/\1 +Running' -and $_ -notmatch 'Completed' })
  } 10 "pods in $ns"
  Write-Host "Pods ready: $ns"
}

# 5. Port-forwards (Prometheus and Alertmanager are not behind the ingress)
Get-CimInstance Win32_Process -Filter "Name='kubectl.exe'" |
  Where-Object { $_.CommandLine -match 'port-forward' } |
  ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
Start-Process kubectl -ArgumentList 'port-forward', '-n', 'monitoring', 'svc/kube-prometheus-stack-prometheus', '9090:9090' -WindowStyle Hidden
Start-Process kubectl -ArgumentList 'port-forward', '-n', 'monitoring', 'svc/kube-prometheus-stack-alertmanager', '9093:9093' -WindowStyle Hidden
Start-Sleep -Seconds 4

# 6. Smoke checks (PowerShell cannot resolve *.localhost, so the Host header is set by hand)
$checks = @(
  @{ Name = 'TaskMan web'; Url = 'http://127.0.0.1/'; Host = 'taskman.localhost' },
  @{ Name = 'TaskMan API'; Url = 'http://127.0.0.1/api/health/ready'; Host = 'taskman.localhost' },
  @{ Name = 'Grafana'; Url = 'http://127.0.0.1/api/health'; Host = 'grafana.localhost' },
  @{ Name = 'Prometheus'; Url = 'http://127.0.0.1:9090/-/ready'; Host = $null },
  @{ Name = 'Alertmanager'; Url = 'http://127.0.0.1:9093/-/ready'; Host = $null }
)
foreach ($c in $checks) {
  try {
    $headers = @{}; if ($c.Host) { $headers.Host = $c.Host }
    $code = (Invoke-WebRequest -UseBasicParsing -Headers $headers $c.Url -TimeoutSec 20).StatusCode
    Write-Host ("{0,-13} {1}" -f $c.Name, $code) -ForegroundColor Green
  } catch {
    Write-Host ("{0,-13} not ready yet ({1})" -f $c.Name, $_.Exception.Message) -ForegroundColor Yellow
  }
}

# 7. Demo tabs
if (-not $NoBrowser) {
  $chrome = @("$env:ProgramFiles\Google\Chrome\Application\chrome.exe", "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe",
    "$env:LOCALAPPDATA\Google\Chrome\Application\chrome.exe") | Where-Object { Test-Path $_ } | Select-Object -First 1
  $docs = ($root -replace '\\', '/') + '/docs/devops'
  $tabs = @(
    'http://taskman.localhost/login',
    'http://grafana.localhost/d/taskman-api/taskman-api?orgId=1&refresh=10s&from=now-30m&to=now',
    'http://localhost:9090/targets',
    'http://localhost:9090/alerts',
    'http://localhost:9093/#/alerts',
    "file:///$docs/taskman-k8s-architecture.png",
    "file:///$docs/taskman-k8s-commands.png"
  )
  if ($chrome) { Start-Process $chrome -ArgumentList $tabs } else { $tabs | ForEach-Object { Start-Process $_ } }
}

Write-Host ''
Write-Host 'Demo ready.' -ForegroundColor Green
Write-Host '  TaskMan:  http://taskman.localhost   (demo@taskman.test / demo1234, from the seed)'
Write-Host '  Grafana:  http://grafana.localhost   (admin; password: terraform -chdir=deploy/terraform output -raw grafana_admin_password)'
Write-Host '  Live HPA: .\deploy\scripts\loadtest.ps1 -DurationSeconds 120 -Workers 64'
Write-Host '  Stop all: .\deploy\scripts\demo-stop.ps1'
