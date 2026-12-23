# Render a staging release locally

Use Helm 3 and a POSIX shell with `grep` from the repository root.
The [staging override](staging.yaml) inherits the image repository,
resource limits and target port from the [chart defaults](../../helm/workload-governor/values.yaml).
Rendering needs no cluster, registry login or credentials. Helm does not
pull the image, so replace the illustrative tag with a published build
before deployment.

```sh
helm template governor-rc ./helm/workload-governor --namespace staging \
  --values docs/helm-charts/staging.yaml > staging-rendered.yaml
grep -nE 'kind:|image:|requests:|cpu:|memory:|type:|port:|targetPort:' staging-rendered.yaml
```

Open `staging-rendered.yaml` and inspect these fields by resource. Keep
the generated manifest out of version control.

- In the [Deployment](../../helm/workload-governor/templates/deployment.yaml),
  find `ghcr.io/faveteamz/workload-governor:1.0.0-rc.1`. Under
  `resources.requests`, expect 150m CPU and 192Mi memory per pod.
  The inherited limits remain 500m and 512Mi.
- In the [Service](../../helm/workload-governor/templates/service.yaml),
  expect `ClusterIP` on port 8080 forwarding to container port 3000.
  Check that no `kind: Ingress` appears. The chart enables Ingress by
  default, so the override disables it to keep staging internal.
