locals {
  # Chart pull policy: local images are never pulled from a registry that does not have them.
  pull_policy = "IfNotPresent"
  scheme      = "http"

  # Datadog is opt-in: it is on only when an API key was provided.
  datadog_enabled = nonsensitive(var.datadog_api_key != "")
}

# ---- generated secrets (kept in the local state; never committed) ----

resource "random_password" "jwt_secret" {
  length  = 64
  special = false
}

resource "random_password" "analyzer_token" {
  length  = 48
  special = false
}

resource "random_password" "mongo_root_password" {
  length  = 32
  special = false
}

resource "random_password" "mongo_keyfile" {
  length  = 756
  special = false
}

resource "random_password" "grafana_admin_password" {
  length  = 24
  special = false
}

# ---- namespaces ----

resource "kubernetes_namespace" "taskman" {
  metadata {
    name = "taskman"
  }
}

resource "kubernetes_namespace" "monitoring" {
  metadata {
    name = "monitoring"
  }
}

resource "kubernetes_namespace" "traefik" {
  metadata {
    name = "traefik"
  }
}

# ---- platform ----

resource "helm_release" "traefik" {
  name       = "traefik"
  namespace  = kubernetes_namespace.traefik.metadata[0].name
  repository = "https://traefik.github.io/charts"
  chart      = "traefik"
  version    = "43.0.1"
  timeout    = 600

  values = [yamlencode({
    # Chart 43 takes Service fields under service.spec (service.type is refused by its schema)
    service = {
      spec = { type = var.traefik_service_type }
    }
    ingressClass = {
      enabled        = true
      isDefaultClass = true
    }
    resources = {
      requests = { cpu = "50m", memory = "64Mi" }
      limits   = { cpu = "300m", memory = "256Mi" }
    }
  })]
}

resource "helm_release" "metrics_server" {
  count = var.enable_metrics_server ? 1 : 0

  name       = "metrics-server"
  namespace  = "kube-system"
  repository = "https://kubernetes-sigs.github.io/metrics-server/"
  chart      = "metrics-server"
  version    = "3.14.0"
  timeout    = 300

  values = [yamlencode({
    args = var.metrics_server_insecure_tls ? ["--kubelet-insecure-tls"] : []
  })]
}

resource "helm_release" "kube_prometheus_stack" {
  count = var.enable_monitoring ? 1 : 0

  name       = "kube-prometheus-stack"
  namespace  = kubernetes_namespace.monitoring.metadata[0].name
  repository = "https://prometheus-community.github.io/helm-charts"
  chart      = "kube-prometheus-stack"
  version    = "94.5.0"
  timeout    = 900

  values = [yamlencode({
    grafana = {
      ingress = {
        enabled          = true
        ingressClassName = "traefik"
        hosts            = [var.grafana_host]
        path             = "/"
      }
      sidecar = {
        dashboards = {
          enabled         = true
          label           = "grafana_dashboard"
          labelValue      = "1"
          searchNamespace = "ALL"
        }
      }
      resources = {
        requests = { cpu = "50m", memory = "128Mi" }
        limits   = { cpu = "300m", memory = "384Mi" }
      }
    }
    alertmanager = {
      enabled = true
      alertmanagerSpec = {
        resources = {
          requests = { cpu = "10m", memory = "32Mi" }
          limits   = { cpu = "100m", memory = "128Mi" }
        }
      }
    }
    prometheus = {
      prometheusSpec = {
        serviceMonitorSelectorNilUsesHelmValues = false
        ruleSelectorNilUsesHelmValues           = false
        podMonitorSelectorNilUsesHelmValues     = false
        retention                               = "24h"
        resources = {
          requests = { cpu = "100m", memory = "400Mi" }
          limits   = { cpu = "500m", memory = "900Mi" }
        }
      }
    }
    prometheusOperator = {
      resources = {
        requests = { cpu = "20m", memory = "64Mi" }
        limits   = { cpu = "200m", memory = "200Mi" }
      }
    }
    # Control-plane components are not scrapable on docker-desktop and would only raise noise.
    kubeEtcd              = { enabled = false }
    kubeScheduler         = { enabled = false }
    kubeControllerManager = { enabled = false }
    kubeProxy             = { enabled = false }
    # Docker Desktop mounts / as private, so node-exporter's host-root mount (HostToContainer propagation) fails
    # with "path / is mounted on / but it is not a shared or slave mount". Off locally, on in real clusters.
    "prometheus-node-exporter" = {
      hostRootFsMount = { enabled = var.node_exporter_host_rootfs }
    }
  })]

  set_sensitive {
    name  = "grafana.adminPassword"
    value = random_password.grafana_admin_password.result
  }

  depends_on = [helm_release.traefik]
}

# ---- application ----

resource "helm_release" "taskman" {
  name      = "taskman"
  namespace = kubernetes_namespace.taskman.metadata[0].name
  chart     = "${path.module}/../helm/taskman"
  timeout   = 900
  wait      = true

  values = [yamlencode({
    image = {
      registry   = var.image_registry
      tag        = var.image_tag
      pullPolicy = local.pull_policy
    }
    host = var.host
    ingress = {
      className = "traefik"
    }
    api = {
      devAutoVerify = tostring(var.dev_auto_verify)
    }
    mongodb = {
      storageClass = var.storage_class
    }
    monitoring = {
      enabled = var.enable_monitoring
    }
    datadog = {
      enabled = local.datadog_enabled
      env     = var.environment
    }
  })]

  set_sensitive {
    name  = "secrets.jwtSecret"
    value = random_password.jwt_secret.result
  }
  set_sensitive {
    name  = "secrets.analyzerToken"
    value = random_password.analyzer_token.result
  }
  set_sensitive {
    name  = "secrets.mongoRootPassword"
    value = random_password.mongo_root_password.result
  }
  set_sensitive {
    name  = "secrets.mongoKeyfile"
    value = random_password.mongo_keyfile.result
  }
  set_sensitive {
    name  = "secrets.claudeApiKey"
    value = var.claude_api_key
  }
  set_sensitive {
    name  = "secrets.sentryDsn"
    value = var.sentry_dsn
  }
  # The helm provider does not see edits to a local chart's templates (only its version and values), so a hash
  # of every chart file is passed as a value: any change to the chart makes Terraform upgrade the release.
  set {
    name  = "chartHash"
    value = sha1(join("", [for f in sort(fileset("${path.module}/../helm/taskman", "**")) : filesha1("${path.module}/../helm/taskman/${f}")]))
  }
  set {
    name  = "observability.environment"
    value = var.environment
  }

  # kube-prometheus-stack installs the ServiceMonitor / PrometheusRule CRDs; metrics-server feeds the HPA.
  depends_on = [
    helm_release.traefik,
    helm_release.kube_prometheus_stack,
    helm_release.metrics_server,
    helm_release.datadog,
  ]
}

# ---- Datadog (opt-in) ----

resource "kubernetes_namespace" "datadog" {
  count = local.datadog_enabled ? 1 : 0

  metadata {
    name = "datadog"
  }
}

resource "kubernetes_secret" "datadog" {
  count = local.datadog_enabled ? 1 : 0

  metadata {
    name      = "datadog-secret"
    namespace = kubernetes_namespace.datadog[0].metadata[0].name
  }

  data = {
    "api-key" = var.datadog_api_key
  }
}

resource "helm_release" "datadog" {
  count = local.datadog_enabled ? 1 : 0

  name       = "datadog"
  namespace  = kubernetes_namespace.datadog[0].metadata[0].name
  repository = "https://helm.datadoghq.com"
  chart      = "datadog"
  version    = "3.279.2"
  timeout    = 600

  values = [yamlencode({
    datadog = {
      apiKeyExistingSecret = kubernetes_secret.datadog[0].metadata[0].name
      site                 = var.datadog_site
      clusterName          = "taskman-${var.environment}"
      kubelet              = { tlsVerify = var.datadog_kubelet_tls_verify }
      logs = {
        enabled             = true
        containerCollectAll = true
      }
      apm = {
        portEnabled = true # hostPort 8126, reached through DD_AGENT_HOST = node IP
      }
      processAgent = {
        enabled = true
      }
    }
    agents = {
      containers = {
        agent = {
          resources = {
            requests = { cpu = "100m", memory = "256Mi" }
            limits   = { cpu = "400m", memory = "512Mi" }
          }
        }
      }
    }
    clusterAgent = {
      resources = {
        requests = { cpu = "50m", memory = "128Mi" }
        limits   = { cpu = "200m", memory = "256Mi" }
      }
    }
  })]
}
