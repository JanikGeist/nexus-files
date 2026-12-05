import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { Readable } from "stream";
import { OIDC_CONFIG } from "@nexusofconstructs/authz";
import { createTestOidc } from "@nexusofconstructs/authz/testing";
import { AmqpConnection } from "@nexusofconstructs/messaging";
import {
  createTestBroker,
  createTestDatabase,
  type TestBroker,
} from "@nexusofconstructs/testing";
import { AppModule } from "../../src/app.module";
import { configureApp } from "../../src/app.setup";
import { PrismaService } from "../../src/prisma/prisma.service";
import { ResourceOwnerClientService } from "../../src/sharing/resource-owner-client.service";
import {
  ObjectNotFoundError,
  STORAGE_ADAPTER,
  type StorageAdapter,
} from "../../src/storage/storage.interface";

export const ALICE = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
export const BOB = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
/** Holds ROLE_ADMIN. */
export const ADMIN = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

/** Signs share access tokens; nexus-sharing holds the same secret. */
export const SHARING_JWT_SECRET = "integration-test-secret";

export interface IntegrationApp {
  app: INestApplication;
  prisma: PrismaService;
  broker: TestBroker;
  /** The stored bytes, by object key (MinIO's stand-in). */
  objects: Map<string, { body: Buffer; contentType: string }>;
  /** Signed identity headers of a browser session, verified for real. */
  as(userId: string): Record<string, string>;
  /** Another service's Keycloak token for this service. */
  service(caller: string): Promise<Record<string, string>>;
  close(): Promise<void>;
}

/** MinIO's stand-in: keeps the bytes in memory. */
function memoryStorage(objects: IntegrationApp["objects"]): StorageAdapter {
  return {
    async upload({ objectKey, stream, contentType }) {
      const chunks: Buffer[] = [];
      for await (const chunk of stream) chunks.push(Buffer.from(chunk));
      objects.set(objectKey, { body: Buffer.concat(chunks), contentType });
    },
    download({ objectKey }) {
      const object = objects.get(objectKey);
      if (!object) return Promise.reject(new ObjectNotFoundError(objectKey));
      return Promise.resolve({
        stream: Readable.from(object.body),
        contentType: object.contentType,
        sizeBytes: BigInt(object.body.length),
        statusCode: 200,
      });
    },
    headObject({ objectKey }) {
      const object = objects.get(objectKey);
      return Promise.resolve(
        object
          ? {
              sizeBytes: object.body.length,
              etag: "etag",
              contentType: object.contentType,
            }
          : null,
      );
    },
    deleteObject({ objectKey }) {
      objects.delete(objectKey);
      return Promise.resolve();
    },
    deleteObjects(objectKeys) {
      for (const objectKey of objectKeys) objects.delete(objectKey);
      return Promise.resolve([]);
    },
  };
}

/**
 * The real app on its own migrated MySQL database and broker vhost. Stand-ins:
 * the OIDC issuer (a local test issuer the guards verify against), MinIO (an
 * in-memory store) and the owner registration at nexus-sharing (over HTTP).
 */
export async function startApp(): Promise<IntegrationApp> {
  process.env["DATABASE_URL"] = await createTestDatabase();
  const broker = await createTestBroker();
  process.env["AMQP_URL"] = await broker.urlFor("files");
  // Set here so a local .env (which Prisma loads) can't make the suite pass
  // where CI would fail.
  process.env["SHARING_JWT_SECRET"] = SHARING_JWT_SECRET;

  const oidc = await createTestOidc();
  const headers = new Map<string, Record<string, string>>();
  for (const userId of [ALICE, BOB, ADMIN]) {
    headers.set(
      userId,
      await oidc.headers({
        userId,
        email: `${userId.slice(0, 5)}@example.com`,
        username: userId.slice(0, 5),
        roles: userId === ADMIN ? ["ROLE_USER", "ROLE_ADMIN"] : ["ROLE_USER"],
      }),
    );
  }

  const objects: IntegrationApp["objects"] = new Map();
  const owners: Pick<
    ResourceOwnerClientService,
    "register" | "registerOrThrow" | "unregister"
  > = {
    register: () => Promise.resolve(),
    registerOrThrow: () => Promise.resolve(),
    unregister: () => Promise.resolve(),
  };

  const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(OIDC_CONFIG)
    .useValue(oidc.config)
    .overrideProvider(STORAGE_ADAPTER)
    .useValue(memoryStorage(objects))
    .overrideProvider(ResourceOwnerClientService)
    .useValue(owners)
    .compile();
  const app = moduleRef.createNestApplication({ bodyParser: false });
  configureApp(app);
  await app.init();
  // Consumers declare their queues once the broker connection is up. Waiting
  // here keeps a short test file from closing the app mid-setup, which
  // amqp-connection-manager reports as an unhandled "Channel ended" error.
  const amqp = app.get(AmqpConnection);
  await Promise.all([
    amqp.consumeChannel.waitForConnect(),
    amqp.publishChannel.waitForConnect(),
  ]);

  return {
    app,
    prisma: app.get(PrismaService),
    broker,
    objects,
    as(userId) {
      const set = headers.get(userId);
      if (!set) throw new Error(`no identity for ${userId}`);
      return set;
    },
    async service(caller) {
      const token = await oidc.serviceToken(caller, "nexus-files");
      return { Authorization: `Bearer ${token}` };
    },
    async close() {
      await app.close();
      await broker.close();
    },
  };
}

/** Polls `check` until it stops throwing (consumers attach asynchronously). */
export async function eventually<T>(
  check: () => Promise<T>,
  timeoutMs = 10_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      return await check();
    } catch (error) {
      if (Date.now() > deadline) throw error;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
}
