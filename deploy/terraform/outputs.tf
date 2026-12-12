output "app_url" {
  value = "${local.scheme}://${var.host}"
}

output "grafana_url" {
  value = var.enable_monitoring ? "${local.scheme}://${var.grafana_host}" : null
}

output "grafana_admin_user" {
  value = "admin"
}

output "grafana_admin_password" {
  value     = random_password.grafana_admin_password.result
  sensitive = true
}

output "kubectl_commands" {
  value = <<-EOT
    kubectl --context ${var.kube_context} get pods,svc,ingress,hpa,pvc -n taskman
    kubectl --context ${var.kube_context} get servicemonitor,prometheusrule -n taskman
    kubectl --context ${var.kube_context} logs -n taskman deploy/taskman-api -f
    terraform output -raw grafana_admin_password
  EOT
}

output "datadog_enabled" {
  value = local.datadog_enabled
}
