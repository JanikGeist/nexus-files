# Nexus Files Service V1 Plan (Admin/User Route Split)

## Summary
Build one deployable `nexus-files` service (Node + NestJS + TypeScript), with:
- User API under `/api/files/*`
- Admin API under `/api/files/admin/*`

Folder/file logic stays in one service with split-ready internal modules, while route groups are separated to simplify authorization and policy enforcement.

## Locked Decisions
- Topology: single service now, split-ready internals and explicit future split triggers.
- Stack: NestJS (TypeScript-first), Prisma ORM, MySQL metadata, pluggable Flysystem-style storage adapters (MinIO/S3 as initial adapter).
- Ownership: user-scoped folders/files.
- Admin policy: admins have full cross-user control while keeping their own private tree.
- Folder model: real hierarchy with `parent_id`.
- File versioning: latest version only in v1.
- Upload flow: direct signed upload + finalize call.
- Delete model: soft delete + retention-window hard delete worker.
- Sharing: out of scope in v1 (minimal readiness only).
- Limits: balanced profile (100MB max, block executable/script MIME classes, no AV scanner in v1).

## Route Segmentation

### User Routes (`/api/files/*`)
- Operate only on caller-owned resources.
- Reject cross-user `owner_user_id` values.
- Guard: authenticated user.

Endpoints:
- `POST /api/files/folders`
- `GET /api/files/folders/:id`
- `GET /api/files/folders/:id/children?cursor=&limit=`
- `PATCH /api/files/folders/:id`
- `DELETE /api/files/folders/:id?recursive=false`
- `POST /api/files/uploads/sessions`
- `POST /api/files/uploads/:upload_id/complete`
- `GET /api/files/files/:id`
- `GET /api/files/files/:id/download-url`
- `PATCH /api/files/files/:id`
- `DELETE /api/files/files/:id`

### Admin Routes (`/api/files/admin/*`)
- Full cross-user visibility and control.
- Explicit target user scope in route params/query/body.
- Guard: `ROLE_ADMIN` at route-group level.

Endpoints:
- `GET /api/files/admin/users/:user_id/folders/root`
- `GET /api/files/admin/users/:user_id/folders/:id/children`
- `POST /api/files/admin/users/:user_id/folders`
- `PATCH /api/files/admin/folders/:id`
- `DELETE /api/files/admin/folders/:id`
- `GET /api/files/admin/users/:user_id/files?folder_id=&cursor=&limit=`
- `GET /api/files/admin/files/:id`
- `PATCH /api/files/admin/files/:id`
- `DELETE /api/files/admin/files/:id`
- `GET /api/files/admin/files/:id/download-url`

## Upload and Storage Model

### Direct Signed Upload Flow
1. Client requests upload session: `filename`, `size_bytes`, `content_type`, `folder_id`.
2. Service validates policy and returns:
   - `upload_id`
   - `storage_backend`
   - `object_key`
   - `signed_upload_url`
   - required headers
   - `expires_at`
3. Client uploads bytes directly to backend storage.
4. Client calls complete endpoint; service verifies object and writes file metadata.

### Storage Strategy
- Per-tenant backend policy selects write backend.
- Each file records `storage_backend` and `object_key`.
- Storage abstraction interface:
  - `createSignedUpload(...)`
  - `createSignedDownload(...)`
  - `headObject(...)`
  - `deleteObject(...)`
- **Initial adapter**: MinIO (S3-compatible, runs in Docker on `nexus-net`). Implemented via `@aws-sdk/client-s3` — same SDK works against real AWS S3 with an env var swap. New adapters implement the interface above.

## Data Model (MySQL via Prisma)
- `folders`
  - `id (uuid)`, `owner_user_id`, `parent_id (nullable)`, `name`, `path_cache (nullable)`, timestamps, `deleted_at`
  - Note: `path_cache` is optional in v1 — compute folder paths via recursive CTE on demand until breadcrumb display is needed in the frontend, then populate as an optimization.
- `files`
  - `id (uuid)`, `owner_user_id`, `folder_id`, `filename`, `size_bytes`, `content_type`, `checksum_sha256`, `storage_backend`, `object_key`, timestamps, `deleted_at`, `hard_deleted_at`
- `upload_sessions`
  - `id (uuid)`, `owner_user_id`, `folder_id`, `filename`, `declared_size`, `declared_type`, `storage_backend`, `object_key`, `status`, `expires_at`, timestamps
- `deletion_jobs`
  - `id`, `resource_type`, `resource_id`, `hard_delete_after`, `status`, `attempts`, `last_error`

Constraints:
- Unique folder name by `(owner_user_id, parent_id, lower(name))` for non-deleted rows.
- Enforce acyclic folder moves.
- Owner-scope indexes including `deleted_at`.

## Internal Architecture (Split-Ready)
- `PrismaModule`: global `PrismaService`, single connection pool.
- `FolderModule`: tree rules, move/rename/delete semantics.
- `FileModule`: upload lifecycle, metadata, move/rename/delete.
- `StorageModule`: backend adapters and policy-based selection.
- `AuthzModule`: owner/admin authorization from trusted identity headers.
- `RetentionWorker`: async hard-delete execution.

Split triggers (documented):
- independent deploy cadence,
- separate ownership teams,
- or sustained cross-domain scaling bottlenecks.

## TypeScript and Quality Baseline
- TypeScript-first NestJS project.
- Strict TS settings:
  - `strict: true`
  - `noImplicitAny: true`
  - `noUncheckedIndexedAccess: true`
  - `exactOptionalPropertyTypes: true` (where practical)
- Typed DTOs with `class-validator` and `class-transformer`.
- ESLint + Prettier + `tsc --noEmit` in CI.

## Security and Policy
- Trust identity headers only from Traefik-protected path.
- Enforce owner scope on user routes; admin scope on admin routes.
- Signed URL TTL:
  - upload: 10 minutes
  - download: 5 minutes
- Soft-delete retention default: 30 days.
- No AV in v1; add as async pipeline later if needed.

## Tests and Acceptance Criteria

### Route/Auth Tests
- User token denied on `/api/files/admin/*`.
- Admin token allowed on admin routes.
- User routes cannot access/modify other users' resources.
- Admin routes can list/modify/delete any user resources.

### Domain Tests
- Folder cycle prevention.
- Folder name uniqueness collisions.
- MIME and size policy enforcement.
- Upload session expiry and complete invariants.
- Soft-delete visibility behavior.

### Integration/E2E
- Nested folder CRUD and moves.
- Upload session -> direct upload mock -> finalize.
- File rename/move across folders.
- Retention worker hard-deletes object and metadata after window.
- Signed download URL expires as expected.

## Rollout Steps
0. **nexus-infra**: Add MinIO to `docker-compose.yml` (joins `nexus-net`, ports 9000/9001). Add `nexus_files` MySQL DB to `init-services.sh`. Add Traefik routers for `/api/files/*` and `/api/files/admin/*` to `routers.yml`.
1. Scaffold `nexus-files` (NestJS + TypeScript) with `/health`, `PrismaModule`, and `AuthzModule` (header trust wiring).
2. Add Prisma schema and run initial migration.
3. Implement `StorageModule` with MinIO adapter (`@aws-sdk/client-s3`).
4. Implement folder routes.
5. Implement upload session + file routes.
6. Add soft-delete + retention worker.
7. Add admin routes.
8. Add CI checks (tsc --noEmit, ESLint, Prettier, Jest).

## Assumptions
- Admin role is `ROLE_ADMIN`.
- Traefik continues JWT validation and identity header injection.
- Sharing service will be added later and integrated on top of stable file/folder resource IDs.
