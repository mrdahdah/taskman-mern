# Docker Desktop (Kubernetes enabled), locally built images.
environment                 = "local"
kube_context                = "docker-desktop"
image_registry              = ""
host                        = "taskman.localhost"
grafana_host                = "grafana.localhost"
storage_class               = ""
enable_metrics_server       = true
metrics_server_insecure_tls = true
traefik_service_type        = "LoadBalancer"
dev_auto_verify             = true
node_exporter_host_rootfs   = false
