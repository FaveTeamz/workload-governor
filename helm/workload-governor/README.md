# workload-governor Helm Chart

Deploys the **WorkloadGovernor** service on any Kubernetes cluster.
The chart includes a `Deployment`, `Service`, `Ingress`, `HPA`, `ConfigMap`, and
an `ExternalSecret` (via the [External Secrets Operator](https://external-secrets.io/)).

## Prerequisites

| Requirement | Version |
|---|---|
| Kubernetes | ≥ 1.25 |
| Helm | ≥ 3.10 |
| [External Secrets Operator](https://external-secrets.io/) | ≥ 0.9 (optional, disable with `externalSecrets.enabled=false`) |
| metrics-server | ≥ 0.6 (required for memory-based HPA) |

---

## Install

```bash
# Add the Helm repo (GitHub Pages)
helm repo add workload-governor https://faveteamz.github.io/workload-governor
helm repo update

# Dry-run first
helm install workload-governor workload-governor/workload-governor \
  --dry-run --debug \
  --set config.CONTRACT_ID=<YOUR_CONTRACT_ID>

# Install
helm install workload-governor workload-governor/workload-governor \
  --namespace vesting \
  --create-namespace \
  --set config.CONTRACT_ID=<YOUR_CONTRACT_ID>
```

### Local (kind) install

```bash
# Create a local cluster
kind create cluster --name wg-dev

# Install from local chart directory
helm install workload-governor ./helm/workload-governor \
  --namespace vesting \
  --create-namespace \
  --set externalSecrets.enabled=false \
  --set config.CONTRACT_ID=<CONTRACT_ID> \
  --set ingress.enabled=false

# Verify
kubectl get all -n vesting
helm test workload-governor -n vesting
```

---

## Upgrade

```bash
helm upgrade workload-governor workload-governor/workload-governor \
  --namespace vesting \
  --reuse-values \
  --set image.tag=<NEW_TAG>
```

---

## Uninstall

```bash
helm uninstall workload-governor --namespace vesting
```

---

## Configuration

All values can be overridden with `--set key=value` or a custom `-f values.yaml` file.

### Core

| Key | Default | Description |
|---|---|---|
| `replicaCount` | `2` | Number of pod replicas (ignored when HPA enabled) |
| `image.repository` | `ghcr.io/faveteamz/workload-governor` | Container image |
| `image.tag` | `""` (uses `appVersion`) | Image tag |
| `image.pullPolicy` | `IfNotPresent` | Image pull policy |
| `nameOverride` | `""` | Partial chart name override |
| `fullnameOverride` | `""` | Full release name override |

### Service

| Key | Default | Description |
|---|---|---|
| `service.type` | `ClusterIP` | Service type |
| `service.port` | `3000` | Service port |
| `service.targetPort` | `3000` | Container port |

### Ingress

| Key | Default | Description |
|---|---|---|
| `ingress.enabled` | `true` | Create Ingress resource |
| `ingress.className` | `nginx` | Ingress class |
| `ingress.annotations` | See values.yaml | Custom annotations (supports cert-manager) |
| `ingress.hosts` | `workload-governor.example.com` | Hostname rules |
| `ingress.tls` | See values.yaml | TLS secret mappings |
| `ingress.tls[].secretName` | `""` | TLS secret name; leave empty to auto-generate as `<release-name>-tls` |

## cert-manager TLS

The ingress template supports automatic TLS certificate provisioning via
[cert-manager](https://cert-manager.io/). When a `cert-manager.io/cluster-issuer`
annotation is set, cert-manager will issue and renew certificates automatically.

### Quick setup

1. Install cert-manager in your cluster and configure a `ClusterIssuer` (e.g. `letsencrypt-prod`).
2. Enable the annotation in your values override:

```yaml
ingress:
  annotations:
    nginx.ingress.kubernetes.io/rewrite-target: /
    nginx.ingress.kubernetes.io/proxy-body-size: "1m"
    cert-manager.io/cluster-issuer: "letsencrypt-prod"
  tls:
    - secretName: ""   # auto-generates as <release-name>-tls
      hosts:
        - your-domain.example.com
```

3. Install or upgrade the chart:

```bash
helm upgrade --install workload-governor ./helm/workload-governor \
  -f my-values.yaml \
  --namespace vesting
```

### TLS secret name

When `ingress.tls[].secretName` is left empty (the default), the template
automatically derives the secret name as `<release-name>-tls`. This matches the
secret that cert-manager will create, so no manual coordination is required.

To use a custom secret name, set it explicitly:

```yaml
ingress:
  tls:
    - secretName: "my-custom-tls-secret"
      hosts:
        - your-domain.example.com
```

### HPA

| Key | Default | Description |
|---|---|---|
| `autoscaling.enabled` | `true` | Enable HPA |
| `autoscaling.minReplicas` | `2` | Minimum replicas |
| `autoscaling.maxReplicas` | `10` | Maximum replicas |
| `autoscaling.targetCPUUtilizationPercentage` | `70` | Target CPU % |
| `autoscaling.targetMemoryUtilizationPercentage` | `80` | Target memory % |

### Application Config (ConfigMap)

| Key | Default | Description |
|---|---|---|
| `config.STELLAR_NETWORK` | `testnet` | Stellar network |
| `config.SOROBAN_RPC_URL` | `https://soroban-testnet.stellar.org` | RPC endpoint |
| `config.HORIZON_URL` | `https://horizon-testnet.stellar.org` | Horizon endpoint |
| `config.CONTRACT_ID` | `""` | Deployed contract ID — **must be set** |
| `config.NODE_ENV` | `production` | Node environment |
| `config.PORT` | `3000` | Listening port |
| `config.LOG_LEVEL` | `info` | Log verbosity |

### External Secrets

| Key | Default | Description |
|---|---|---|
| `externalSecrets.enabled` | `true` | Enable ExternalSecret resource |
| `externalSecrets.secretStoreName` | `aws-secrets-manager` | SecretStore name |
| `externalSecrets.secretStoreKind` | `ClusterSecretStore` | Store kind |
| `externalSecrets.refreshInterval` | `1h` | Refresh interval |
| `externalSecrets.secrets` | See values.yaml | Secret key mappings |
| `existingSecret` | `""` | Reference a Kubernetes Secret in the release namespace when External Secrets Operator is disabled |

For AWS Secrets Manager or Vault, configure the corresponding `SecretStore`
or `ClusterSecretStore`, then set `externalSecrets.secretStoreName` and
`externalSecrets.secretStoreKind`. Each `externalSecrets.secrets` item maps
`remoteRef.key` and an optional `remoteRef.property` to a workload environment
variable through `secretKey`.

For a pre-created Kubernetes Secret, set `externalSecrets.enabled=false`
and `existingSecret` to its name. The deployment imports its keys as
environment variables. Store and rotate secret values through the mechanism
that provisions the Secret.


Secrets synced by default:

| Env Var | AWS Secrets Manager Path |
|---|---|
| `ADMIN_TOKEN` | `workload-governor/admin-token` |
| `STELLAR_SECRET_KEY` | `workload-governor/stellar-secret-key` |
| `DATABASE_URL` | `workload-governor/database-url` |
| `REDIS_URL` | `workload-governor/redis-url` |

To disable and use a plain Kubernetes Secret instead:

```bash
helm install workload-governor ./helm/workload-governor \
  --set externalSecrets.enabled=false
```

Then create the secret manually:

```bash
kubectl create secret generic workload-governor-secrets \
  --from-literal=ADMIN_TOKEN=<token> \
  --from-literal=STELLAR_SECRET_KEY=<key> \
  --from-literal=DATABASE_URL=<url> \
  --from-literal=REDIS_URL=<url> \
  --namespace vesting
```

### Resources

| Key | Default |
|---|---|
| `resources.requests.cpu` | `100m` |
| `resources.requests.memory` | `128Mi` |
| `resources.limits.cpu` | `500m` |
| `resources.limits.memory` | `512Mi` |

---

## Publishing to GitHub Pages

The chart is published as a Helm repository on GitHub Pages.

```bash
# From repo root — package and index
helm package helm/workload-governor --destination docs/helm-charts/
helm repo index docs/helm-charts/ --url https://faveteamz.github.io/workload-governor/helm-charts

# Push and the gh-pages workflow will deploy automatically
git add docs/helm-charts/
git commit -m "chore: publish workload-governor chart"
git push
```

The GitHub Actions workflow at `.github/workflows/helm-release.yml` automates this on every tag push matching `helm-v*`.

---

## Runbooks

- [Contract upgrade](../../docs/runbooks/contract-upgrade.md)
- [Admin key rotation](../../docs/runbooks/admin-key-rotation.md)
- [Cap emergency increase](../../docs/runbooks/cap-emergency-increase.md)
- [Incident response](../../docs/runbooks/incident-response.md)

## Prometheus Operator ServiceMonitor

The chart does not require Prometheus Operator CRDs by default. Enable discovery
only in clusters that have the `monitoring.coreos.com/v1` ServiceMonitor CRD:

```yaml
serviceMonitor:
  enabled: true
  interval: 30s
  scrapeTimeout: 10s
  additionalLabels:
    release: prometheus
  # Optional when METRICS_TOKEN protects GET /metrics.
  bearerTokenSecretName: workload-governor-metrics
  bearerTokenSecretKey: token
```

The monitor selects the chart's Service labels and only scrapes the release
namespace. `additionalLabels` are applied to the ServiceMonitor metadata so a
Prometheus instance can select it. Helm stops with a clear error if monitoring
is enabled but the CRD capability is absent.

## Startup budget and pod spread

`startupProbe` is enabled by default. Helm calculates its budget as
`initialDelaySeconds + periodSeconds * failureThreshold` and rejects a budget
above `deployment.progressDeadlineSeconds` (600 seconds by default). Disable
it with `startupProbe.enabled: false` only when the process starts within the
readiness/liveness window. The rendering check covers both the disabled case
and an over-budget configuration.

Optional topology spread constraints are release scoped by the chart, so two
releases do not count each other's pods:

```yaml
topologySpreadConstraints:
  - maxSkew: 1
    topologyKey: topology.kubernetes.io/zone
    whenUnsatisfiable: ScheduleAnyway
  - maxSkew: 1
    topologyKey: kubernetes.io/hostname
    whenUnsatisfiable: DoNotSchedule
```
