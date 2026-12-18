# Distributed Asynchronous Image Processing Pipeline on Kubernetes

A cloud-native, event-driven microservice pipeline built with **Node.js**, **TypeScript**, **Redis**, **PostgreSQL (Prisma)**, **Sharp**, **NGINX Ingress**, **Prometheus**, **Grafana**, and **Kubernetes (Kind)**.

---

## Architecture

```text
                           +---> /upload, /status, /files ---> Service X (Gateway :3000) ---> Redis Queue (image_queue)

                           |                                            |                               |
Client ---> NGINX Ingress -+                                            v                               v
            (:8080)        |                                      PostgreSQL (imagedb) <--------- Service Y (Worker :3001)
                           |                                            ^                     [HPA: 2 -> 10 Replicas]

                           |                                            |                               |
                           +---> /analytics -------------------> Service Z (Analytics :3002)            |

                                                                        |                               |
                                                                        v                               v
                                                           Prometheus & Grafana (:3003)    Shared PVC (/data/processed)
```

### Microservices
- **Service X (`service-x` — Port `3000`):** REST API gateway (`POST /upload`, `GET /status/:jobId`, `GET /files/:filename`, `GET /health`, `GET /ready`) that validates multipart image uploads, creates `pending` job records in PostgreSQL, pushes job IDs onto the Redis queue, and serves processed files.
- **Service Y (`service-y` — Port `3001`):** Asynchronous worker that consumes jobs from Redis (`BRPOP`), runs CPU-intensive image transformations with `sharp` (`resize`, `grayscale`, `watermark`, `blur`, `webp`), writes processed outputs to the shared PersistentVolumeClaim, updates job statuses in PostgreSQL, and scales horizontally from **2 to 10 pods** via HPA.
- **Service Z (`service-z` — Port `3002`):** Analytics and observability microservice (`GET /analytics`, `GET /metrics`, `GET /health`, `GET /ready`) that aggregates job totals, failure counts, and average processing latency per operation from PostgreSQL via Prisma and exposes custom Prometheus metrics via `prom-client`.

---

## Project Folder Structure

```text
Kubernetes/
├── pnpm-workspace.yaml         # Links service-x, service-y, and service-z in a pnpm monorepo
├── package.json                # Shared devDependencies & root build scripts
├── tsconfig.base.json          # Shared TypeScript compiler configuration
├── .dockerignore               # Excludes node_modules, dist, and logs from Docker contexts
├── service-x/                  # API Gateway & Image Upload Microservice
├── service-y/                  # Async Image Processing Worker Microservice
├── service-z/                  # Analytics & Prometheus Metrics Microservice
├── k8s/                        # Ordered Kubernetes Manifests
│   ├── 00-namespace.yaml       # Isolated 'image-pipeline' namespace
│   ├── 01-configmap.yaml       # Non-sensitive environment configuration
│   ├── 02-secret.yaml          # Base64-encoded credentials (app-secrets)
│   ├── 03-pvc.yaml             # PersistentVolumeClaims for PostgreSQL & shared images
│   ├── 04-redis.yaml           # Password-protected Redis Deployment & ClusterIP Service
│   ├── 05-postgres.yaml        # PostgreSQL Deployment & ClusterIP Service
│   ├── 06-db-migrate-job.yaml  # One-time Kubernetes Job (prisma db push)
│   ├── 07-service-x.yaml       # Service X Deployment & ClusterIP Service
│   ├── 08-service-y.yaml       # Service Y Worker Deployment & ClusterIP Service
│   ├── 09-hpa.yaml             # HorizontalPodAutoscaler (2 -> 10 replicas at 70% CPU)
│   ├── 10-network-policy.yaml  # Restricts Redis/PostgreSQL ingress to app pods
│   ├── 11-service-z.yaml       # Service Z Analytics Deployment & ClusterIP Service
│   ├── 12-ingress.yaml         # NGINX Ingress path-based routing rules
│   └── 14-monitoring.yaml      # Prometheus & Grafana observability stack
├── grafana-dashboard.json      # Pre-built Grafana dashboard definition
└── README.md                   # Project architecture & deployment guide
```

### Why Manifests Are Numbered (`00` – `14`)
Kubernetes workloads depend on foundational objects existing before pods start:
1. **`00` – `03` (Foundation & Storage):** Creates the `image-pipeline` namespace, ConfigMap, Secrets (`app-secrets`), and PersistentVolumeClaims (`postgres-pvc` and `processed-images-pvc`) shared across `service-x` and `service-y`.
2. **`04` – `06` (Data Layer & Schema):** Starts Redis and PostgreSQL first, then runs `06-db-migrate-job.yaml` to initialize tables via `prisma db push`.
3. **`07` – `11` (Microservices & Autoscaling):** Deploys `service-x`, `service-y`, `service-z`, NetworkPolicies, and the `service-y-hpa` autoscaler.
4. **`12` & `14` (Ingress & Observability):** Exposes all public routes through a single NGINX Ingress Controller entrypoint and deploys Prometheus + Grafana in the `monitoring` namespace.

---

## Step-by-Step Setup & Deployment Guide (Kind)

### Prerequisites
- Windows with VS Code (PowerShell terminal)
- Docker Desktop
- `pnpm`, `kind`, and `kubectl`

### 1. Install Workspace Dependencies, Build Docker Images & Load into Kind
```powershell
# Install shared pnpm workspace dependencies
pnpm install

# Create the local Kubernetes cluster
kind create cluster --name image-pipeline

# Build Docker images from the root context (includes tsconfig.base.json)
pnpm run docker:build

# Load images into the Kind cluster
kind load docker-image service-x:1.0 --name image-pipeline
kind load docker-image service-y:1.0 --name image-pipeline
kind load docker-image service-z:1.0 --name image-pipeline
```

### 2. Install Metrics Server & NGINX Ingress Controller
```powershell
# Install NGINX Ingress Controller for Kind
kubectl apply -f https://githubusercontent.com

# Install Kubernetes Metrics Server (required for HPA CPU metrics)
kubectl apply -f https://github.com
kubectl patch deployment metrics-server -n kube-system --type='json' `
  -p='[{"op": "add", "path": "/spec/template/spec/containers/0/args/-", "value": "--kubelet-insecure-tls"}]'
```

### 3. Deploy Core Infrastructure, Databases & Microservices
```powershell
# Apply namespace, config, secrets, storage, Redis, and PostgreSQL
kubectl apply -f k8s/00-namespace.yaml
kubectl apply -f k8s/01-configmap.yaml
kubectl apply -f k8s/02-secret.yaml
kubectl apply -f k8s/03-pvc.yaml
kubectl apply -f k8s/04-redis.yaml
kubectl apply -f k8s/05-postgres.yaml

# Push Prisma schema to PostgreSQL
kubectl apply -f k8s/06-db-migrate-job.yaml
kubectl wait --for=condition=complete job/prisma-db-push -n image-pipeline --timeout=90s

# Deploy Service X, Service Y, HPA, NetworkPolicy, and Service Z
kubectl apply -f k8s/07-service-x.yaml
kubectl apply -f k8s/08-service-y.yaml
kubectl apply -f k8s/09-hpa.yaml
kubectl apply -f k8s/10-network-policy.yaml
kubectl apply -f k8s/11-service-z.yaml
```

### 4. Deploy NGINX Ingress & Prometheus/Grafana Monitoring
```powershell
kubectl apply -f k8s/12-ingress.yaml
kubectl apply -f k8s/14-monitoring.yaml

# Wait for Ingress and Monitoring pods to be Ready
kubectl wait --namespace ingress-nginx --for=condition=ready pod --all --timeout=150s
kubectl wait --namespace monitoring --for=condition=ready pod --all --timeout=150s
```

### 5. Forward Ports Locally (PowerShell)
```powershell
Start-Job -ScriptBlock { kubectl port-forward -n ingress-nginx svc/ingress-nginx-controller 8080:80 }
Start-Job -ScriptBlock { kubectl port-forward -n monitoring svc/grafana-svc 3003:3000 }
Start-Job -ScriptBlock { kubectl port-forward -n monitoring svc/prometheus-svc 9090:9090 }
```

---

## API Endpoints & Verification

All external traffic enters through NGINX Ingress at **`http://localhost:8080`**:

| Method | Endpoint | Routed Service | Description |
| :--- | :--- | :--- | :--- |
| `POST` | `/upload` | `service-x-svc:3000` | Upload an image (`image` file + `operation`: `resize`, `grayscale`, `watermark`) |
| `GET` | `/status/:jobId` | `service-x-svc:3000` | Check processing status (`pending`, `completed`, `failed`) and duration |
| `GET` | `/files/:filename` | `service-x-svc:3000` | Download the processed output image |
| `GET` | `/analytics` | `service-z-svc:3002` | View aggregated upload counts, failure counts, and average latency per operation |

### Example Test Commands (PowerShell)
```powershell
# 1. Upload an image for processing
curl.exe -s -X POST "http://localhost:8080/upload" `
  -F "image=@sample.png" `
  -F "operation=resize"

# 2. Check job status
curl.exe -s "http://localhost:8080/status/<jobId>"

# 3. Query real-time pipeline analytics from Service Z
curl.exe -s "http://localhost:8080/analytics"
```

---

## Observability & Horizontal Pod Autoscaling (HPA)

1. **Grafana Dashboard (`http://localhost:3003`):**
   - Sign in with `admin` / `admin` (or your configured secret password).
   - Navigate to **Dashboards → New → Import** and upload `grafana-dashboard.json`.
   - Monitors **Total Uploads Processed**, **Failed Uploads**, **Avg Processing Latency**, **Active Service-Y Worker Pods**, **Pod CPU Usage**, and **Pod Memory Usage**.

### Grafana Stress Test Dashboard
![Grafana Stress Test Dashboard](docs/grafana-stress-test.png)

#### Dashboard Observations (`1,615` Total Processed Jobs)
- **Throughput & Reliability:** Processed **1,615 total uploads** with **0 failed uploads** across all operations (`resize`, `grayscale`, `watermark`).
- **CPU & Memory Stability:** Worker pod CPU spiked cleanly to **~0.28 cores** during the 1,000-request burst before returning to idle, while pod memory stayed completely flat (**40–120 MB**), confirming zero memory leaks.
- **Latency & HPA Autoscaling:** Overall average latency settled at **0.146s** (`watermark` ~`0.16s`, `resize` ~`0.22s`, `grayscale` ~`0.44s`), with `service-y` pods scaling dynamically under load and returning to baseline after the queue drained.
