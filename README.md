# nexus-files

File storage for [Nexus of Constructs](https://nexusofconstructs.de): folders
and files per user, uploads streamed to MinIO, thumbnails, folder downloads as
zip, and soft delete with a retention window. Files and folders can be shared
through nexus-sharing.
NestJS + Prisma (MySQL) + MinIO, served behind Traefik at `/api/files`.

## How it fits the platform

Nexus of Constructs is a set of independent services behind one sign-in.
Traefik routes `/api/files/*` here only after oauth2-proxy has checked the
browser session, and passes the user's Keycloak access token on as
`X-Auth-Request-Access-Token`. This service verifies that token against the
realm's JWKS (`ForwardedIdentityGuard` from `@janikgeist/nexus-authz`) and scopes
every query to its `sub`: someone else's file is a 404.

- **Sharing:** [nexus-sharing](https://github.com/JanikGeist/nexus-sharing)
  decides who may see a shared file or folder. This service tells it who owns
  every file and folder it creates (`PUT /internal/resources/owner`, with a
  Keycloak service token), and accepts the short-lived access token nexus-sharing
  issues for a share (`X-Share-Access-Token`, signed with `SHARING_JWT_SECRET`)
  on the `/shared/user/*` and `/shared/public/*` routes.
- **Other services** (notifications, vacations, meals) store attachments here
  through `/internal/files`, authenticated with their Keycloak service tokens.
- **Events:** `files.file.deleted` and `files.folder.deleted` go out on
  RabbitMQ when an item is finally removed; `user.user.deleted` (queue
  `files.user-cleanup`) deletes a deleted user's files.

Infrastructure (Traefik, Keycloak, MySQL, RabbitMQ, MinIO, networks) comes from
[nexus-infra](https://github.com/JanikGeist/nexus-infra), the shared libraries
from [nexus-packages](https://github.com/JanikGeist/nexus-packages).

## Features

- **Uploads** (`POST /api/files/uploads?filename=…&folderId=…`): the raw body is
  streamed to MinIO, up to 100 MB per file; executables, scripts and
  browser-renderable types such as HTML are refused.
- **Files and folders** (`/api/files/files`, `/api/files/folders`): list,
  rename, move (also in bulk), delete; a folder downloads as a zip.
- **Thumbnails:** images and videos get a 400 px WebP thumbnail, generated on
  first request and cached. Generation is bounded: `THUMBNAIL_CONCURRENCY` at a
  time, one generation per file however many requests ask, images over 50 MP
  refused, ffmpeg killed after 20 s.
- **Safe downloads:** stored bytes are served with `nosniff` and
  `Content-Security-Policy: default-src 'none'; sandbox`, so a stored file
  can't run as a document in the platform's origin.
- **Retention:** deleting moves an item to a pending-deletion state; an hourly
  job removes it for good after `RETENTION_DAYS`.
- **Admin** (`/api/files/admin`, `ROLE_ADMIN` only): browse and manage any user's
  files.

Errors are RFC 9457 Problem Details (`application/problem+json`).

## Run locally

Start [nexus-infra](https://github.com/JanikGeist/nexus-infra) first (see its
README): it creates the Docker networks, MySQL with this service's database,
RabbitMQ, MinIO and Keycloak. Then:

```bash
cp .env.example .env    # passwords from the nexus-infra .env
make -C ../nexus-infra keycloak-service-secret SERVICE=nexus-files   # → OIDC_CLIENT_SECRET in .env
docker compose build    # needs ~/.npm-token, see below
docker compose run --rm --no-deps nexus-files npx prisma migrate deploy   # the container doesn't migrate on start
docker compose up -d
curl http://nexus.localhost/api/files/health
```

The `@janikgeist/*` packages are installed from GitHub Packages, which needs a
token even for reading: a classic personal access token with only
`read:packages`, in `~/.npm-token` for the Docker build and in
`NODE_AUTH_TOKEN` for `npm ci`.

`npm run backfill:resource-owners` declares the owner of every existing file
and folder to nexus-sharing; it is only needed for data created before owners
were declared.

## Tests

```bash
npm ci
npm run lint:check && npm run typecheck && npm run format:check && npm test
```

The same checks run in CI on every pull request. These tests need no database,
broker or MinIO.

```bash
npm run test:integration
```

The integration suites in `test/integration` need Docker: they start MySQL and
RabbitMQ (the production images) with
[`@janikgeist/nexus-testing`](https://github.com/JanikGeist/nexus-packages/tree/main/packages/testing)
and run the real app against them, with MinIO replaced by an in-memory store and
the owner registration at nexus-sharing by a stand-in. They check every route
against another user's files and folders: without a share, with a share used
beyond what it covers (another folder, a file outside it, writing with read
access), and with a misused token (issued to someone else, forged, expired,
public on the user route). Each is refused and changes nothing (a new route
without an entry in `ownership.int-spec.ts` fails). They also check that the
migrations apply as a production service user and match `schema.prisma`, and
the user cleanup through to the hard delete and its `files.file.deleted` /
`files.folder.deleted` events. CI runs them in their own job.

## Configuration

Environment variables (see `.env.example`):

| Variable                                               | Purpose                                                                |
| ------------------------------------------------------ | ---------------------------------------------------------------------- |
| `PORT`                                                 | HTTP port (default `3000`)                                             |
| `DATABASE_URL`                                         | MySQL connection string for the `nexus_files` schema                   |
| `MINIO_ENDPOINT`, `MINIO_PORT`, `MINIO_USE_SSL`        | MinIO address inside the Docker network                                |
| `MINIO_ACCESS_KEY`, `MINIO_SECRET_KEY`, `MINIO_BUCKET` | MinIO credentials and bucket                                           |
| `MINIO_MAX_SOCKETS`                                    | Concurrent connections to MinIO (default `256`)                        |
| `RETENTION_DAYS`                                       | Days a deleted item is kept before it is removed (default `30`)        |
| `THUMBNAIL_CONCURRENCY`                                | Thumbnails generated at once (default `2`)                             |
| `SHARING_JWT_SECRET`                                   | Verifies nexus-sharing's share access tokens; must match nexus-sharing |
| `OIDC_ISSUER`                                          | Keycloak realm issuer the access tokens carry                          |
| `OIDC_JWKS_URL`                                        | Where the realm's signing keys are fetched (in-network)                |
| `OIDC_CLIENT_SECRET`                                   | This service's Keycloak client secret, for its calls to nexus-sharing  |
| `ALLOWED_CALLERS`                                      | Services allowed on `/internal/*`; empty denies all                    |
| `AMQP_URL`                                             | RabbitMQ connection as broker user `files`                             |
| `NEXUS_SHARING_INTERNAL_URL`, `SHARING_TIMEOUT_MS`     | Where and how long to call nexus-sharing                               |

## License

[Apache License 2.0](LICENSE), see also [NOTICE](NOTICE). Provided as is,
without support. Contributions are not accepted
([CONTRIBUTING.md](CONTRIBUTING.md)); security issues go through
[SECURITY.md](SECURITY.md).
