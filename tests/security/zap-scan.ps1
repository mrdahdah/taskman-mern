<#
 OWASP ZAP via Docker. Reports are written to docs/evidence/security/.
 Modes:
   baseline  (default) passive web scan  -> zap-web-report.html/.json/.md
   api       zap-api-scan.py (openapi)   -> zap-api-report.html/.json/.md   (active scan: only with your consent on the target)
   api-plan  Automation Framework plan   -> zap-api-report.* via zap-api-plan.yaml
 Usage: powershell -NoProfile -ExecutionPolicy Bypass -File tests/security/zap-scan.ps1 [-Mode baseline|api|api-plan] [-Target URL]
#>
param(
  [ValidateSet('baseline', 'api', 'api-plan')][string]$Mode = 'baseline',
  [string]$Target = 'https://taskman-mauve.vercel.app'
)

$root = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$out = Join-Path $root 'docs\evidence\security'
New-Item -ItemType Directory -Force -Path $out | Out-Null
$image = 'ghcr.io/zaproxy/zaproxy:stable'
$Target = $Target.TrimEnd('/')
# Make the folder writable by the non-root zap user inside the container (Docker Desktop on Windows handles this).
$mount = "${out}:/zap/wrk:rw"

switch ($Mode) {
  'baseline' {
    & docker run --rm -v $mount $image zap-baseline.py -t $Target -r zap-web-report.html -J zap-web-report.json -w zap-web-report.md -I
  }
  'api' {
    & docker run --rm -v $mount $image zap-api-scan.py -t "$Target/api/openapi.json" -f openapi -r zap-api-report.html -J zap-api-report.json -w zap-api-report.md -I
  }
  'api-plan' {
    Copy-Item (Join-Path $PSScriptRoot 'zap-api-plan.yaml') (Join-Path $out 'zap-api-plan.yaml') -Force
    & docker run --rm -v $mount $image zap.sh -cmd -autorun /zap/wrk/zap-api-plan.yaml
  }
}
$code = $LASTEXITCODE
Write-Host "ZAP exit code $code (0 = clean, 1 = failures, 2 = warnings with -I ignored). Reports in $out"
exit 0
