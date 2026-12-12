<#
.SYNOPSIS
  Runs the k3s bootstrap playbook from a container (Ansible does not run natively on Windows).
.EXAMPLE
  ./deploy/scripts/ansible.ps1            # playbook
  ./deploy/scripts/ansible.ps1 -SyntaxCheck
  WSL alternative: cd deploy/ansible; ansible-playbook -i inventory.ini site.yml
#>
param(
  [switch]$SyntaxCheck,
  [string]$Image = 'alpine/ansible:2.18.6'
)
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$ansibleDir = Join-Path $root 'deploy\ansible'

if (-not (Get-Command docker -ErrorAction SilentlyContinue)) { throw 'docker not found' }
if (-not $SyntaxCheck -and -not (Test-Path (Join-Path $ansibleDir 'inventory.ini'))) {
  throw 'deploy/ansible/inventory.ini is missing: copy inventory.example.ini and set ansible_host.'
}
if (-not (Test-Path (Join-Path $ansibleDir 'out'))) { New-Item -ItemType Directory -Path (Join-Path $ansibleDir 'out') | Out-Null }

$sshDir = Join-Path $HOME '.ssh'
# Inside the container: copy the keys so permissions are 600, install the collection, run the playbook.
if ($SyntaxCheck) {
  $inv = if (Test-Path (Join-Path $ansibleDir 'inventory.ini')) { 'inventory.ini' } else { 'inventory.example.ini' }
  $cmd = "ansible-galaxy collection install community.general >/dev/null && ansible-playbook -i $inv site.yml --syntax-check"
} else {
  $cmd = 'mkdir -p /root/.ssh && cp -r /ssh/. /root/.ssh/ && chmod 700 /root/.ssh && chmod 600 /root/.ssh/* 2>/dev/null; ansible-galaxy collection install community.general >/dev/null && ansible-playbook -i inventory.ini site.yml'
}
# Windows bind mounts look world-writable, so Ansible would ignore ./ansible.cfg: point ANSIBLE_CONFIG at it.
docker run --rm -e ANSIBLE_CONFIG=/work/ansible.cfg -v "${ansibleDir}:/work" -v "${sshDir}:/ssh:ro" -w /work --entrypoint sh $Image -c $cmd
if ($LASTEXITCODE -ne 0) { throw "ansible failed (exit $LASTEXITCODE)" }
if (-not $SyntaxCheck) { Write-Host "kubeconfig: deploy/ansible/out/kubeconfig-cloud.yaml (context taskman-cloud)" }
