# Distributed Asynchronous Image Processing Pipeline on Kubernetes

A cloud-native, event-driven microservice pipeline built with **Node.js**, **TypeScript**, **Redis**, **PostgreSQL (Prisma)**, **Sharp**, and **Kubernetes (Kind)**.

## Architecture

    Client --> Service X (Gateway :3000) --> Redis Queue (image_queue)

                 |                                |
                 v                                v
           PostgreSQL (imagedb) <----------- Service Y (Worker :3001)

                 |                                |
                 +--- Shared PVC (/data/processed)

- **Service X (`service-x`):** REST API gateway (`POST /upload`, `GET /status/:jobId`, `GET /files/:filename`, `GET /health`, `GET /ready`) that validates uploads, saves job metadata in PostgreSQL, pushes job IDs to Redis, and serves processed images.
- **Service Y (`service-y`):** Background worker that blocks on Redis (`BRPOP`), processes images with `sharp` (`grayscale`, `resize`, `blur`, `webp`), saves output to the shared PersistentVolumeClaim, and updates job status in PostgreSQL.

## Kubernetes Manifests (`k8s/`)

- `00-namespace.yaml` - Isolated `image-pipeline` namespace
- `01-configmap.yaml` & `02-secret.yaml` - Non-sensitive config and Base64-encoded credentials
- `03-pvc.yaml` - Persistent storage for PostgreSQL (`postgres-pvc`) and shared processed files (`processed-images-pvc`)
- `04-redis.yaml` & `05-postgres.yaml` - Password-protected Redis and PostgreSQL Deployments + ClusterIP Services
- `06-db-migrate-job.yaml` - One-time Kubernetes Job (`prisma db push`)
- `07-service-x.yaml` & `08-service-y.yaml` - App Deployments with liveness/readiness probes and resource limits
- `09-hpa.yaml` - HorizontalPodAutoscaler scaling `service-y` from 1 to 4 replicas at 50% CPU
- `10-network-policy.yaml` - Restricts PostgreSQL and Redis ingress strictly to `service-x` and `service-y` Pods

## Quick Start (Kind)

    # 1. Create Kind cluster and load local images
    kind create cluster --name image-pipeline
    kind load docker-image service-x:1.0 --name image-pipeline
    kind load docker-image service-y:1.0 --name image-pipeline

    # 2. Apply base configuration, storage, and databases
    kubectl apply -f k8s/00-namespace.yaml
    kubectl apply -f k8s/01-configmap.yaml
    kubectl apply -f k8s/02-secret.yaml
    kubectl apply -f k8s/03-pvc.yaml
    kubectl apply -f k8s/04-redis.yaml
    kubectl apply -f k8s/05-postgres.yaml

    # 3. Push Prisma schema and deploy services
    kubectl apply -f k8s/06-db-migrate-job.yaml
    kubectl wait --for=condition=complete job/prisma-db-push -n image-pipeline --timeout=90s
    kubectl apply -f k8s/07-service-x.yaml
    kubectl apply -f k8s/08-service-y.yaml
    kubectl apply -f k8s/09-hpa.yaml
    kubectl apply -f k8s/10-network-policy.yaml

    # 4. Forward Service X locally
    kubectl port-forward svc/service-x-svc 3000:3000 -n image-pipeline
