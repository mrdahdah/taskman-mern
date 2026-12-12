{{- define "taskman.labels" -}}
app.kubernetes.io/part-of: taskman
app.kubernetes.io/managed-by: {{ .Release.Service }}
helm.sh/chart: {{ .Chart.Name }}-{{ .Chart.Version }}
{{- end -}}

{{/* Selector labels: pass (dict "component" "api") */}}
{{- define "taskman.selector" -}}
app.kubernetes.io/name: taskman
app.kubernetes.io/component: {{ .component }}
{{- end -}}

{{- define "taskman.secretName" -}}
{{- default "taskman-secrets" .Values.existingSecret -}}
{{- end -}}

{{/* Image reference: pass (dict "root" . "name" "taskman-api") */}}
{{- define "taskman.image" -}}
{{- if .root.Values.image.registry -}}
{{ .root.Values.image.registry }}/{{ .name }}:{{ .root.Values.image.tag }}
{{- else -}}
{{ .name }}:{{ .root.Values.image.tag }}
{{- end -}}
{{- end -}}
