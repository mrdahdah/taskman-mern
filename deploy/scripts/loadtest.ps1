<#
.SYNOPSIS
  Generates in-cluster load on the API so the HPA scales it out, then watches the HPA.
.EXAMPLE
  ./deploy/scripts/loadtest.ps1 -DurationSeconds 180
#>
param(
  [int]$DurationSeconds = 120,
  [int]$Workers = 8,
  [int]$WatchSeconds = 60,
  [string]$Context = 'docker-desktop'
)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot '_common.ps1')
Assert-Tool 'kubectl'

$name = 'taskman-loadtest'
& kubectl --context $Context delete pod $name -n taskman --ignore-not-found --wait=true | Out-Null

# Load generator: Node.js from the API image that is already on the cluster (no extra image to pull), with
# keep-alive connections and $Workers concurrent request loops. A shell loop of wget starts a process per request
# and could not push the API past ~15% CPU; this saturates it so the HPA has something to react to.
$image = (& kubectl --context $Context get deploy taskman-api -n taskman -o jsonpath='{.spec.template.spec.containers[0].image}')
if (-not $image) { throw 'taskman-api is not deployed' }
$js = @"
const http = require('http');
const agent = new http.Agent({ keepAlive: true, maxSockets: $Workers });
const end = Date.now() + $DurationSeconds * 1000;
let ok = 0, failed = 0;
const paths = ['/api/health', '/api/health', '/api/health', '/api/auth/currentuser'];
const once = (i) => new Promise((resolve) => {
  const req = http.get({ host: 'taskman-api', port: 5000, path: paths[i % paths.length], agent }, (res) => {
    res.resume(); res.on('end', () => { ok++; resolve(); });
  });
  req.on('error', () => { failed++; resolve(); });
});
const loop = async (w) => { let i = w; while (Date.now() < end) { await once(i++); } };
const timer = setInterval(() => console.log('requests ok=' + ok + ' failed=' + failed), 10000);
Promise.all(Array.from({ length: $Workers }, (_, w) => loop(w))).then(() => { clearInterval(timer); console.log('done ok=' + ok + ' failed=' + failed); });
"@
Write-Host "Starting $Workers keep-alive workers for $DurationSeconds s against http://taskman-api:5000 (image $image) ..."
& kubectl --context $Context run $name -n taskman --image=$image --restart=Never --labels=app=taskman-loadtest --command -- node -e $js
if ($LASTEXITCODE -ne 0) { throw 'could not start the load pod' }

Write-Host "Watching the HPA for $WatchSeconds s (Ctrl+C to stop early) ..."
$end = (Get-Date).AddSeconds($WatchSeconds)
while ((Get-Date) -lt $end) {
  & kubectl --context $Context get hpa taskman-api -n taskman --no-headers
  Start-Sleep -Seconds 10
}
Write-Host ''
Write-Host "Load runs for $DurationSeconds s in total. Watch more: kubectl get hpa -n taskman -w"
Write-Host "Cleanup: kubectl delete pod $name -n taskman"
