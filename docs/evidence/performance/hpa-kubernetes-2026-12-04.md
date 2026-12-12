# HPA autoscaling under load — Kubernetes (Docker Desktop)

- Date: 2026-12-04 (local cluster, Kubernetes v1.34.1)
- Command: `.\deploy\scripts\loadtest.ps1 -DurationSeconds 180 -Workers 64 -WatchSeconds 200`
- Target: `http://taskman-api:5000` (in-cluster), image `taskman-api:c5ee02b`
- HPA: min 1, max 5 pods, target 70% CPU (requests 100m)
- Load generator result (pod `taskman-loadtest` log): `done ok=106201 failed=0`
- Outcome: CPU 237% -> 391% of the target; the HPA scaled the API from 1 to 4, then 5 pods (the maximum); 0 failed requests.

## Raw output

```text
Starting 64 keep-alive workers for 180 s against http://taskman-api:5000 (image taskman-api:c5ee02b) ...
pod/taskman-loadtest created
Watching the HPA for 200 s (Ctrl+C to stop early) ...
taskman-api   Deployment/taskman-api   cpu: 237%/70%   1     5     4     6m17s
taskman-api   Deployment/taskman-api   cpu: 237%/70%   1     5     4     6m26s
taskman-api   Deployment/taskman-api   cpu: 237%/70%   1     5     4     6m39s
taskman-api   Deployment/taskman-api   cpu: 290%/70%   1     5     5     6m48s
taskman-api   Deployment/taskman-api   cpu: 290%/70%   1     5     5     6m58s
taskman-api   Deployment/taskman-api   cpu: 290%/70%   1     5     5     7m10s
taskman-api   Deployment/taskman-api   cpu: 290%/70%   1     5     5     7m21s
taskman-api   Deployment/taskman-api   cpu: 290%/70%   1     5     5     7m30s
taskman-api   Deployment/taskman-api   cpu: 290%/70%   1     5     5     7m43s
taskman-api   Deployment/taskman-api   cpu: 322%/70%   1     5     5     7m53s
taskman-api   Deployment/taskman-api   cpu: 322%/70%   1     5     5     8m2s
taskman-api   Deployment/taskman-api   cpu: 322%/70%   1     5     5     8m15s
taskman-api   Deployment/taskman-api   cpu: 322%/70%   1     5     5     8m25s
taskman-api   Deployment/taskman-api   cpu: 322%/70%   1     5     5     8m45s
taskman-api   Deployment/taskman-api   cpu: 391%/70%   1     5     5     8m55s
taskman-api   Deployment/taskman-api   cpu: 391%/70%   1     5     5     9m6s
taskman-api   Deployment/taskman-api   cpu: 391%/70%   1     5     5     9m24s
taskman-api   Deployment/taskman-api   cpu: 391%/70%   1     5     5     9m35s

Load runs for 180 s in total. Watch more: kubectl get hpa -n taskman -w
Cleanup: kubectl delete pod taskman-loadtest -n taskman
```
