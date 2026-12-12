variable "kubeconfig_path" {
  description = "Path to the kubeconfig file."
  type        = string
  default     = "~/.kube/config"
}

variable "kube_context" {
  description = "kubectl context to deploy to."
  type        = string
  default     = "docker-desktop"
}

variable "environment" {
  description = "local or cloud."
  type        = string
  default     = "local"

  validation {
    condition     = contains(["local", "cloud"], var.environment)
    error_message = "environment must be \"local\" or \"cloud\"."
  }
}

variable "image_registry" {
  description = "Registry prefix for the taskman-* images, e.g. ghcr.io/<user>. Empty uses local images."
  type        = string
  default     = ""
}

variable "image_tag" {
  description = "Image tag (the deploy script passes the git short sha)."
  type        = string
  default     = "latest"
}

variable "host" {
  description = "Public host of the app."
  type        = string
  default     = "taskman.localhost"
}

variable "storage_class" {
  description = "StorageClass for the MongoDB volume. Empty uses the cluster default."
  type        = string
  default     = ""
}

variable "enable_metrics_server" {
  description = "Install metrics-server (needed by the HPA). Set false where the cluster ships it."
  type        = bool
  default     = true
}

variable "metrics_server_insecure_tls" {
  description = "Pass --kubelet-insecure-tls to metrics-server (needed on docker-desktop)."
  type        = bool
  default     = true
}

variable "traefik_service_type" {
  description = "Service type of the Traefik controller."
  type        = string
  default     = "LoadBalancer"
}

variable "enable_monitoring" {
  description = "Install kube-prometheus-stack and the TaskMan ServiceMonitor, alerts and dashboard."
  type        = bool
  default     = true
}

variable "claude_api_key" {
  description = "Optional Claude API key for AI plan generation."
  type        = string
  sensitive   = true
  default     = ""
}

variable "grafana_host" {
  description = "Host of the Grafana ingress."
  type        = string
  default     = "grafana.localhost"
}

variable "dev_auto_verify" {
  description = "Let signups skip email verification (local only)."
  type        = bool
  default     = true
}

variable "datadog_api_key" {
  description = "Datadog API key. Leave empty to skip Datadog. Pass it with TF_VAR_datadog_api_key, never in a tfvars file."
  type        = string
  sensitive   = true
  default     = ""
}

variable "datadog_site" {
  description = "Datadog site."
  type        = string
  default     = "datadoghq.eu"
}

variable "datadog_kubelet_tls_verify" {
  description = "Verify the kubelet TLS certificate (false on docker-desktop, true on real clusters)."
  type        = bool
  default     = false
}

variable "sentry_dsn" {
  description = "Optional Sentry DSN for API error tracking (export TF_VAR_sentry_dsn; never commit it). Empty = Sentry off."
  type        = string
  sensitive   = true
  default     = ""
}

variable "node_exporter_host_rootfs" {
  description = "Mount the node's root filesystem into node-exporter (filesystem metrics). Docker Desktop cannot: set false locally."
  type        = bool
  default     = true
}
