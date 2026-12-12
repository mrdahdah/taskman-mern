<#
.SYNOPSIS
  Stops the local TaskMan demo so it uses no CPU or RAM: port-forwards, local dev servers, Docker Desktop
  (and with it the Kubernetes cluster) and the WSL VM behind it. Nothing is deleted: images, the MongoDB
  volume, the Terraform state and the generated secrets stay, and demo-start.ps1 brings everything back.
.EXAMPLE
  .\deploy\scripts\demo-stop.ps1
#>
$ErrorActionPreference = 'Continue'

Write-Host 'Stopping kubectl port-forwards ...'
Get-CimInstance Win32_Process -Filter "Name='kubectl.exe'" |
  Where-Object { $_.CommandLine -match 'port-forward' } |
  ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }

Write-Host 'Stopping TaskMan dev servers (tsx / vite), if any ...'
Get-CimInstance Win32_Process -Filter "Name='node.exe'" |
  Where-Object { $_.CommandLine -match 'task-man' } |
  ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }

Write-Host 'Stopping Docker Desktop (Kubernetes stops with it) ...'
& docker desktop stop 2>$null | Out-Null
$deadline = (Get-Date).AddMinutes(2)
while ((Get-Process 'Docker Desktop', 'com.docker.backend' -ErrorAction SilentlyContinue) -and (Get-Date) -lt $deadline) { Start-Sleep -Seconds 3 }
Get-Process 'Docker Desktop', 'com.docker.backend', 'com.docker.build' -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue

Write-Host 'Shutting down the WSL VM (frees its memory) ...'
& wsl --shutdown 2>$null | Out-Null

$left = @(Get-Process 'Docker Desktop', 'com.docker.backend', 'vmmem', 'vmmemWSL' -ErrorAction SilentlyContinue)
if ($left.Count -eq 0) { Write-Host 'Done: Docker, Kubernetes and the VM are stopped.' -ForegroundColor Green }
else { Write-Host ("Still running: " + (($left | ForEach-Object { $_.Name }) -join ', ')) -ForegroundColor Yellow }
Write-Host 'Bring it back with: .\deploy\scripts\demo-start.ps1'
