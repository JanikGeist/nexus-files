# nexus-files — Implementation Status

## What Is Built

The service is fully implemented and verified working locally. All routes pass smoke tests.

### Infrastructure (nexus-infra)
- MinIO added to `docker-compose.yml` (joins `nexus-net`, ports 9000/9001, private bucket policy on init)
- `nexus_files` database and `nexus_files_user` added to `mysql/init/init-services.sh`
- Traefik routers added to `traefik/dynamic/routers.yml`:
  - `files-health` — `GET /api/files/health` (no JWT, priority 136)
  - `api-files` — `/api/files/*` (JWT required, priority 135)
  - `minio-api` — `Host(minio.localhost)` for MinIO console/API access

### Service (nexus-files)
- NestJS + TypeScript + Prisma + MySQL metadata store
- **All user routes** under `/api/files/*` — folders (CRUD, tree navigation, recursive delete), upload sessions (presigned PUT flow), files (metadata, rename, download URL, delete)
- **All admin routes** under `/api/files/admin/*` — cross-user visibility and control
- `GET /api/files/health` — publicly accessible, no JWT required
- **StorageModule** — MinIO adapter using `@aws-sdk/client-s3`; two-client strategy (internal client for S3 ops, presign client using public URL to avoid HMAC signature mismatch)
- **RetentionWorker** — hourly cron for hard-deletes (processes `DeletionJob` table after retention window) and upload session cleanup (expire stale pending sessions, purge terminal sessions after 1 hour)
- **Security hardening applied:**
  - Blocked MIME prefixes: `text/html`, `image/svg+xml`, `application/javascript`, `application/x-php`, `text/javascript`, and variants
  - Control character validation on filenames (`\x00–\x1f`, `\x7f`)
  - Upload size enforcement: `headObject` after PUT, reject + schedule immediate hard-delete if actual size exceeds declared size
  - Atomic recursive delete: all folder/file soft-deletes and deletion jobs in a single `$transaction`
  - Soft-delete guard on all mutations (cannot operate on already-deleted resources)
- **CI workflows** — `ci.yml` (typecheck, lint, format, test on PR to develop/main), `deploy.yml` (SSH deploy on push to main)
- **Unit tests** — `folders.service.spec.ts`, `upload.policy.spec.ts`, `parse-roles.spec.ts`

### Frontend (nexus-frontend)
- Files demo page at `/files` (`pages/files.vue`) — folder navigation with breadcrumb stack, create folder, 3-step presigned upload, download, delete
- "Files" nav link added to `layouts/default.vue`

## What Still Needs To Be Done Before Going Live

### nexus-infra — VPS deploy config
- [ ] Add `NEXUS_FILES_DB_PW` to the VPS `.env` (currently only in local `.env`)
- [ ] Add `MINIO_ROOT_USER`, `MINIO_ROOT_PASSWORD`, `MINIO_SERVER_URL` to the VPS `.env`
- [ ] Verify the VPS MySQL init script runs for new DB — or manually create `nexus_files` DB and user on the VPS MySQL instance if it was already initialised before this change
- [ ] Add Traefik router for the production domain — `NEXUS_MINIO_DOMAIN` env var sets the MinIO hostname (`minio.nexusofconstructs.de` or keep internal-only)
- [ ] Decide whether MinIO console/API should be publicly exposed on production or only on localhost (current router exposes it)

### nexus-files — VPS deploy config
- [ ] Create `~/nexus-files` on the VPS with the repo checked out to `main`
- [ ] Create `.env` on VPS with:
  ```
  DATABASE_URL=mysql://nexus_files_user:<pw>@mysql:3306/nexus_files
  MINIO_ENDPOINT=minio
  MINIO_PORT=9000
  MINIO_USE_SSL=false
  MINIO_ACCESS_KEY=<root user>
  MINIO_SECRET_KEY=<root password>
  MINIO_PUBLIC_URL=https://minio.nexusofconstructs.de   # or internal URL
  MINIO_BUCKET=nexus-files
  RETENTION_DAYS=30
  MAX_FILE_SIZE_BYTES=104857600
  ```
- [ ] Add GitHub Actions secrets to the nexus-files repo: `VPS_HOST`, `VPS_USER`, `VPS_KEY`
- [ ] First deploy: SSH in manually and run `docker compose build && docker compose up -d` (migrations run automatically on startup via `prisma migrate deploy`)

### nexus-frontend — production cleanup
- [ ] Remove the `(demo)` label from the Files page heading, or remove the page entirely if it was always temporary
- [ ] If keeping the Files page: make sure the nav link only appears for authenticated users (currently always visible — Traefik will 401 unauthenticated requests anyway, but the nav link is unconditional)

### Testing gaps
- [ ] No integration tests — the acceptance criteria in `FILES_SERVICE_PLAN.md` (upload → finalize → download cycle, retention worker, cycle prevention) are covered only by manual smoke tests at this point
- [ ] No load/quota testing — per-user storage quotas and rate limiting are explicitly out of scope for v1 but should be documented as a known gap

### Known limitations (v1 scope, not bugs)
- No per-user storage quotas
- No rate limiting on upload sessions
- No virus/malware scanning (AV pipeline deferred to a later version)
- No file sharing (resource IDs are stable and ready for a sharing layer)
- File move across folders not implemented (rename only)
- `path_cache` column exists in schema but is not populated (breadcrumbs computed client-side via stack)
