# Changelog

All notable changes to this project are documented here. The format is based on
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project follows
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [1.8.3] - 2027-01-02

### Fixed

- A message that keeps failing is parked after 6 deliveries on RabbitMQ 4.3 and later too (nexus-messaging 1.0.2), instead of being redelivered forever

### Changed

- Updated NestJS to 11.2.16, class-validator to 0.15, sharp, the S3 client, Prettier and the test tools
- The integration tests run on MySQL 8.4.13.1 and RabbitMQ 4.4

## [1.8.2] - 2027-01-01

### Security

- `semver` 7.8.6, which closes a denial-of-service advisory (the service never parses version ranges from a request); patched versions of the development tools behind open advisories

## [1.8.1] - 2027-01-01

### Changed

- The shared libraries come from npmjs.com as `@nexusofconstructs/*` 1.0.1 (authz, http, messaging, config, testing) instead of `@janikgeist/nexus-*` on GitHub Packages: `npm ci` and the Docker build need no token, so `.npmrc`, the `npm_token` build secret and the Dependabot registry token are gone (TKT-138)
- The shared workflows are pinned to nexus-packages v1.0.1

### Fixed

- An upload with a repeated `filename` or `folderId` parameter is refused with `400`; a repeated `filename` was stored as one joined name before, a repeated `folderId` failed with `500`

## [1.8.0] - 2026-12-03

### Added

- A shared file has a thumbnail route (`GET /shared/public/files/:id/thumbnail` and the same for user shares), with the same access as its content: a share page can show a small preview instead of downloading the original. The share token may travel as `?shareToken`, like for videos
- Thumbnail routes take `?width` and `?height`: the larger one is rounded up to 64, 128, 256 or 400 px (never enlarged beyond the file), so a 32 px icon loads a few KB instead of 400 px of WebP; at most four thumbnails are cached per file

### Changed

- Container memory limit lowered from 2 GiB to 640 MiB, with the V8 heap capped at 384 MiB (`NODE_OPTIONS`), and the connection pool set explicitly (`connection_limit=3`, `pool_timeout=10` in the `DATABASE_URL` of `.env.example`)
- Thumbnail generation is bounded, so a large gallery or a public share link can't exhaust memory or CPU: at most `THUMBNAIL_CONCURRENCY` (default 2) are generated at once, concurrent requests for the same thumbnail share one generation, images over 50 megapixels get no thumbnail, and ffmpeg is stopped after 20 seconds
- A cached thumbnail is read with one storage request instead of two
- The hourly hard-delete pass works through every due file and folder in batches instead of at most 50 per hour, and removes objects with bulk deletes
- A hard-deleted file's cached thumbnail is removed from storage along with its bytes
- Done deletion jobs and the rows of hard-deleted files are purged 30 days later (daily at 03:00)
- File and folder listings are read in filename/name order from an index instead of being sorted; two redundant file indexes are dropped
- Folder checks on shared links and the move-cycle check look up the parent chain in one query instead of one per level
- Deleting a folder tree, and deleting a user's data, write in statements of at most 1,000 rows; a tree's folders are collected with one query before the transaction opens

## [1.7.0] - 2026-12-02

### Fixed

- Someone else's file or folder is a 404 instead of a 403, so file and folder ids can no longer be probed

### Changed

- Broker messages are handled once: a consumer's database changes and the record that it handled the message commit in one transaction, and at most two are handled at a time
- The outbox no longer stalls on a message the broker refuses (e.g. a command no service consumes): it is retried with a growing delay and parked after 5 attempts while later messages keep flowing; two instances never publish the same message
- Releases are built once in CI and deployed by image digest: the VPS no longer builds, the migration runs before the swap, and a failed smoke test rolls back to the previous release (also by hand with the Rollback workflow)

## [1.6.1] - 2026-12-01

### Security

- Updated body-parser, multer and @nestjs/platform-express to fix denial-of-service advisories; cross-spawn updated

## [1.6.0] - 2026-10-18

### Added

- Published under the Apache License 2.0, with NOTICE, SECURITY.md, CONTRIBUTING.md, a README and this changelog

### Changed

- Calls to other services use Keycloak service-account tokens with one audience per target, instead of a shared HMAC secret; the owner of a file is named in the request body
- NestJS 11 on Express 5
- The container runs as a non-root user with tini, a healthcheck and no capabilities; migrations run once as a one-off container, not on start
- Joins `nexus-edge` and its own backend network instead of the flat `nexus-net`
- CI runs the shared workflows from nexus-packages, with a blocking dependency audit
- sharp 0.35.5 at least

### Fixed

- Routes for files shared with a user take the caller from the verified access token

### Security

- Every user request is authenticated by verifying the Keycloak access token Traefik passes on (`X-Auth-Request-Access-Token`) against the realm's keys, instead of trusting the forwarded headers
- Stored files are served with `nosniff` and `Content-Security-Policy: default-src 'none'; sandbox`

## [1.5.1] - 2026-10-09

### Fixed

- Share tokens only reach files their owner of record still owns

## [1.5.0] - 2026-10-08

### Added

- Declare ownership of files and folders to nexus-sharing
- Download a folder as a zip

## [1.4.0] - 2026-10-08

### Added

- RFC 9457 Problem Details for every error

### Changed

- Lint, format and tsconfig from the shared preset

## [1.3.0] - 2026-10-03

### Added

- Internal thumbnail route for calling services

## [1.2.0] - 2026-10-01

### Added

- Drop nexus-plants from ALLOWED_CALLERS example
- Send share notifications through the RabbitMQ outbox
- Announce hard-deleted files and folders
- Clean up a deleted user's data on user.user.deleted

## [1.1.7] - 2026-09-29

### Changed

- Use @janikgeist/nexus-authz

## [1.1.6] - 2026-08-23

### Added

- Report filename, media type and size on the internal file route

## [1.1.5] - 2026-07-01

### Fixed

- Serve correct MIME so mobile downloads land in the gallery

## [1.1.4] - 2026-06-28

### Added

- Filter file listings by type
- Video poster thumbnails and inline playback support

## [1.1.3] - 2026-06-28

### Fixed

- Make sharp import callable at runtime

## [1.1.2] - 2026-06-28

### Fixed

- Prevent MinIO socket exhaustion and add lazy thumbnails

## [1.1.1] - 2026-06-14

### Added

- Expose OpenAPI spec via @nestjs/swagger

## [1.1.0] - 2026-06-12

### Added

- Read OAuth2 Proxy forward-auth identity headers

### Changed

- Remove invalid legacy workflow stubs

## [1.0.3] - 2026-04-28

### Added

- Feature/internal file stream

## [1.0.2] - 2026-04-26

### Added

- Feature/split public user share routes

## [1.0.1] - 2026-04-11

### Added

- Add shared folder browser API with granular access control

## [1.0.0] - 2026-04-03

### Added

- Initial release

### Changed

- Merge CI and deploy into ci-cd.yml, deploy on v* tags

[Unreleased]: https://github.com/JanikGeist/nexus-files/compare/v1.8.3...HEAD
[1.8.3]: https://github.com/JanikGeist/nexus-files/compare/v1.8.2...v1.8.3
[1.8.2]: https://github.com/JanikGeist/nexus-files/compare/v1.8.1...v1.8.2
[1.8.1]: https://github.com/JanikGeist/nexus-files/compare/v1.8.0...v1.8.1
[1.8.0]: https://github.com/JanikGeist/nexus-files/compare/v1.7.0...v1.8.0
[1.7.0]: https://github.com/JanikGeist/nexus-files/compare/v1.6.1...v1.7.0
[1.6.1]: https://github.com/JanikGeist/nexus-files/compare/v1.6.0...v1.6.1
[1.6.0]: https://github.com/JanikGeist/nexus-files/compare/v1.5.1...v1.6.0
[1.5.1]: https://github.com/JanikGeist/nexus-files/compare/v1.5.0...v1.5.1
[1.5.0]: https://github.com/JanikGeist/nexus-files/compare/v1.4.0...v1.5.0
[1.4.0]: https://github.com/JanikGeist/nexus-files/compare/v1.3.0...v1.4.0
[1.3.0]: https://github.com/JanikGeist/nexus-files/compare/v1.2.0...v1.3.0
[1.2.0]: https://github.com/JanikGeist/nexus-files/compare/v1.1.7...v1.2.0
[1.1.7]: https://github.com/JanikGeist/nexus-files/compare/v1.1.6...v1.1.7
[1.1.6]: https://github.com/JanikGeist/nexus-files/compare/v1.1.5...v1.1.6
[1.1.5]: https://github.com/JanikGeist/nexus-files/compare/v1.1.4...v1.1.5
[1.1.4]: https://github.com/JanikGeist/nexus-files/compare/v1.1.3...v1.1.4
[1.1.3]: https://github.com/JanikGeist/nexus-files/compare/v1.1.2...v1.1.3
[1.1.2]: https://github.com/JanikGeist/nexus-files/compare/v1.1.1...v1.1.2
[1.1.1]: https://github.com/JanikGeist/nexus-files/compare/v1.1.0...v1.1.1
[1.1.0]: https://github.com/JanikGeist/nexus-files/compare/v1.0.3...v1.1.0
[1.0.3]: https://github.com/JanikGeist/nexus-files/compare/v1.0.2...v1.0.3
[1.0.2]: https://github.com/JanikGeist/nexus-files/compare/v1.0.1...v1.0.2
[1.0.1]: https://github.com/JanikGeist/nexus-files/compare/v1.0.0...v1.0.1
[1.0.0]: https://github.com/JanikGeist/nexus-files/releases/tag/v1.0.0
