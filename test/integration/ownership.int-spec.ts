import { randomUUID } from "node:crypto";
import { DocumentBuilder, SwaggerModule } from "@nestjs/swagger";
import * as jwt from "jsonwebtoken";
import request = require("supertest");
import { openApiOperations } from "@nexusofconstructs/testing";
import {
  ALICE,
  BOB,
  SHARING_JWT_SECRET,
  startApp,
  type IntegrationApp,
} from "./harness";

/**
 * Bob against Alice's files and folders on a real database, rebuilt before
 * every case: her folder `shared` with file `inside`, and her folder `other`
 * with file `outside`. Bob holds share tokens (as nexus-sharing issues them)
 * for `shared` only, read-only. Each case is one thing he must not do: reach
 * her data without a share, use a share beyond what it covers (another
 * folder, a file outside it, writing with read access), misuse a token (one
 * issued to someone else, forged, expired, public on the user route), act as
 * admin, or call /internal from a browser. Her rows and stored bytes must be
 * unchanged afterwards, and no response may reveal her ids or names that he
 * didn't send. Every route of the API is listed: a new one without an entry
 * fails "covers every route".
 */
interface Alice {
  shared: string;
  other: string;
  inside: string;
  outside: string;
  tag: string;
}

type Method = "get" | "post" | "patch" | "delete";

interface Call {
  path: string;
  body?: object;
  /** Raw upload body (POST /uploads and the shared folder uploads). */
  upload?: string;
  token?: string;
}

interface Case {
  name?: string;
  operation: string;
  call: (a: Alice, t: Tokens) => Call;
  status: number | number[];
}

interface Tokens {
  /** Bob's user share of `shared`, read-only. */
  userRead: string;
  /** Bob's user share of `inside` (a file), read-only. */
  userFileRead: string;
  /** A public link to `shared`, read-only. */
  publicRead: string;
  /** A public link to `inside`, read-only. */
  publicFileRead: string;
  /** A share of `shared` with every permission, issued to Carol. */
  carolsFull: string;
  /** Like userRead, signed with another secret. */
  forged: string;
  /** Like userRead, expired an hour ago. */
  expired: string;
}

const READ = { read: true, write: false, delete: false, modify: false };
const FULL = { read: true, write: true, delete: true, modify: true };
const CAROL = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";

function shareToken(
  resourceType: "file" | "folder",
  resourceId: string,
  permissions: typeof READ,
  actorId: string | null,
  { secret = SHARING_JWT_SECRET, expiresIn = 600 } = {},
): string {
  return jwt.sign(
    {
      sub: resourceId,
      resourceType,
      permissions,
      ownerUserId: ALICE,
      ...(actorId
        ? { actorId, actorUsername: "bob", shareId: randomUUID() }
        : {}),
    },
    secret,
    { algorithm: "HS256", issuer: "nexus-sharing", expiresIn },
  );
}

/** Every shared-route case, once for /shared/user and once for /shared/public. */
function sharedCases(kind: "user" | "public"): Case[] {
  const p = `/shared/${kind}`;
  const folderToken = (t: Tokens) =>
    kind === "user" ? t.userRead : t.publicRead;
  const fileToken = (t: Tokens) =>
    kind === "user" ? t.userFileRead : t.publicFileRead;
  const outsideScope = [403, 404];
  return [
    // A folder share doesn't reach another folder or a file outside it.
    ...["", "/children", "/files"].map(
      (suffix): Case => ({
        operation: `GET ${p}/folders/{id}${suffix}`,
        call: (a, t) => ({
          path: `${p}/folders/${a.other}${suffix}`,
          token: folderToken(t),
        }),
        status: outsideScope,
      }),
    ),
    ...["", "/content", "/download-url", "/thumbnail"].map(
      (suffix): Case => ({
        operation: `GET ${p}/folders/{id}/files/{fileId}${suffix}`,
        call: (a, t) => ({
          path: `${p}/folders/${a.shared}/files/${a.outside}${suffix}`,
          token: folderToken(t),
        }),
        status: outsideScope,
      }),
    ),
    // A file share doesn't reach another file.
    ...["", "/content", "/download-url", "/thumbnail"].map(
      (suffix): Case => ({
        operation: `GET ${p}/files/{id}${suffix}`,
        call: (a, t) => ({
          path: `${p}/files/${a.outside}${suffix}`,
          token: fileToken(t),
        }),
        status: outsideScope,
      }),
    ),
    // Read access doesn't write, rename or delete.
    {
      operation: `PATCH ${p}/files/{id}`,
      call: (a, t) => ({
        path: `${p}/files/${a.inside}`,
        body: { filename: "x.txt" },
        token: fileToken(t),
      }),
      status: 403,
    },
    {
      operation: `DELETE ${p}/files/{id}`,
      call: (a, t) => ({ path: `${p}/files/${a.inside}`, token: fileToken(t) }),
      status: 403,
    },
    {
      operation: `PATCH ${p}/folders/{id}`,
      call: (a, t) => ({
        path: `${p}/folders/${a.shared}`,
        body: { name: "x" },
        token: folderToken(t),
      }),
      status: 403,
    },
    {
      operation: `DELETE ${p}/folders/{id}`,
      call: (a, t) => ({
        path: `${p}/folders/${a.shared}`,
        token: folderToken(t),
      }),
      status: 403,
    },
    {
      operation: `PATCH ${p}/folders/{id}/files/{fileId}`,
      call: (a, t) => ({
        path: `${p}/folders/${a.shared}/files/${a.inside}`,
        body: { filename: "x.txt" },
        token: folderToken(t),
      }),
      status: 403,
    },
    {
      operation: `DELETE ${p}/folders/{id}/files/{fileId}`,
      call: (a, t) => ({
        path: `${p}/folders/${a.shared}/files/${a.inside}`,
        token: folderToken(t),
      }),
      status: 403,
    },
    {
      operation: `POST ${p}/folders/{id}/files`,
      call: (a, t) => ({
        path: `${p}/folders/${a.shared}/files?filename=x.txt`,
        upload: "bob's bytes",
        token: folderToken(t),
      }),
      status: 403,
    },
  ];
}

const id = (a: Alice) => a.inside;

const CASES: Case[] = [
  // Her files and folders, without a share.
  ...["", "/content", "/download-url", "/thumbnail"].map(
    (suffix): Case => ({
      operation: `GET /files/{id}${suffix}`,
      call: (a) => ({ path: `/files/${id(a)}${suffix}` }),
      status: 404,
    }),
  ),
  {
    operation: "PATCH /files/{id}",
    call: (a) => ({ path: `/files/${a.inside}`, body: { filename: "x.txt" } }),
    status: 404,
  },
  {
    operation: "DELETE /files/{id}",
    call: (a) => ({ path: `/files/${a.inside}` }),
    status: 404,
  },
  {
    operation: "DELETE /files/bulk",
    call: (a) => ({ path: "/files/bulk", body: { ids: [a.inside] } }),
    status: 404,
  },
  {
    operation: "PATCH /files/bulk/move",
    call: (a) => ({
      path: "/files/bulk/move",
      body: { ids: [a.inside], folderId: null },
    }),
    status: 404,
  },
  ...["", "/children", "/download"].map(
    (suffix): Case => ({
      operation: `GET /folders/{id}${suffix}`,
      call: (a) => ({ path: `/folders/${a.shared}${suffix}` }),
      status: 404,
    }),
  ),
  {
    operation: "PATCH /folders/{id}",
    call: (a) => ({ path: `/folders/${a.shared}`, body: { name: "x" } }),
    status: 404,
  },
  {
    operation: "DELETE /folders/{id}",
    call: (a) => ({ path: `/folders/${a.shared}` }),
    status: 404,
  },
  {
    operation: "DELETE /folders/bulk",
    call: (a) => ({ path: "/folders/bulk", body: { ids: [a.shared] } }),
    status: 404,
  },
  {
    operation: "PATCH /folders/bulk/move",
    call: (a) => ({
      path: "/folders/bulk/move",
      body: { ids: [a.shared], parentId: null },
    }),
    status: 404,
  },
  // Putting his own things into her folder.
  {
    name: "POST /folders inside Alice's folder",
    operation: "POST /folders",
    call: (a) => ({
      path: "/folders",
      body: { name: "bob", parentId: a.shared },
    }),
    status: 404,
  },
  {
    name: "POST /uploads into Alice's folder",
    operation: "POST /uploads",
    call: (a) => ({
      path: `/uploads?filename=bob.txt&folderId=${a.shared}`,
      upload: "bob's bytes",
    }),
    status: 404,
  },
  // Admin routes need ROLE_ADMIN.
  ...[
    "DELETE /admin/files/{id}",
    "GET /admin/files/{id}",
    "GET /admin/files/{id}/content",
    "GET /admin/files/{id}/download-url",
    "GET /admin/files/{id}/thumbnail",
    "PATCH /admin/files/{id}",
  ].map(
    (operation): Case => ({
      operation,
      call: (a) => ({
        path: operation.split(" ")[1]!.replace("{id}", a.inside),
        body: { filename: "x.txt" },
      }),
      status: 403,
    }),
  ),
  ...[
    "DELETE /admin/folders/{id}",
    "GET /admin/folders/{id}/download",
    "PATCH /admin/folders/{id}",
  ].map(
    (operation): Case => ({
      operation,
      call: (a) => ({
        path: operation.split(" ")[1]!.replace("{id}", a.shared),
        body: { name: "x" },
      }),
      status: 403,
    }),
  ),
  ...[
    "GET /admin/users/{user_id}/files",
    "GET /admin/users/{user_id}/folders/root",
    "GET /admin/users/{user_id}/folders/{id}/children",
    "POST /admin/users/{user_id}/folders",
  ].map(
    (operation): Case => ({
      operation,
      call: (a) => ({
        path: operation
          .split(" ")[1]!
          .replace("{user_id}", ALICE)
          .replace("{id}", a.shared),
        body: { name: "x" },
      }),
      status: 403,
    }),
  ),
  // /internal is for services.
  ...["", "/stream", "/thumbnail"].map(
    (suffix): Case => ({
      operation: `GET /internal/files/{id}${suffix}`,
      call: (a) => ({ path: `/internal/files/${a.inside}${suffix}` }),
      status: 401,
    }),
  ),
  // Shares, used beyond what they cover.
  ...sharedCases("user"),
  ...sharedCases("public"),
  // Tokens used by the wrong person or in the wrong place.
  {
    name: "Carol's full share, used by Bob",
    operation: "DELETE /shared/user/folders/{id}",
    call: (a, t) => ({
      path: `/shared/user/folders/${a.shared}`,
      token: t.carolsFull,
    }),
    status: 403,
  },
  {
    name: "a forged share token",
    operation: "GET /shared/user/folders/{id}",
    call: (a, t) => ({
      path: `/shared/user/folders/${a.shared}`,
      token: t.forged,
    }),
    status: 401,
  },
  {
    name: "an expired share token",
    operation: "GET /shared/user/folders/{id}",
    call: (a, t) => ({
      path: `/shared/user/folders/${a.shared}`,
      token: t.expired,
    }),
    status: 401,
  },
  {
    name: "a public link's token on the user route",
    operation: "GET /shared/user/folders/{id}",
    call: (a, t) => ({
      path: `/shared/user/folders/${a.shared}`,
      token: t.publicRead,
    }),
    status: 403,
  },
  {
    name: "a user share's token on the public route",
    operation: "GET /shared/public/folders/{id}",
    call: (a, t) => ({
      path: `/shared/public/folders/${a.shared}`,
      token: t.userRead,
    }),
    status: 403,
  },
];

/** Bob's own collections: allowed, but they never show Alice's data. */
const OWN = [
  { operation: "GET /health", path: "/health" },
  { operation: "GET /files", path: "/files" },
  { operation: "GET /folders/root", path: "/folders/root" },
];

describe("owner scoping and share scope (real MySQL)", () => {
  let it_: IntegrationApp;
  let alice: Alice;
  let tokens: Tokens;

  function send(userId: string, method: Method, call: Call) {
    let req = request(it_.app.getHttpServer())
      [method](call.path)
      .set(it_.as(userId));
    if (call.token) req = req.set("X-Share-Access-Token", call.token);
    if (call.upload !== undefined) {
      return req
        .set("Content-Type", "text/plain")
        .set("Content-Length", String(Buffer.byteLength(call.upload)))
        .send(call.upload);
    }
    return call.body ? req.send(call.body) : req;
  }

  async function upload(userId: string, folderId: string, filename: string) {
    const res = await send(userId, "post", {
      path: `/uploads?filename=${encodeURIComponent(filename)}&folderId=${folderId}`,
      upload: `bytes of ${filename}`,
    });
    expect(res.status).toBe(201);
    return res.body.id as string;
  }

  async function folder(userId: string, name: string, parentId?: string) {
    const res = await send(userId, "post", {
      path: "/folders",
      body: { name, ...(parentId ? { parentId } : {}) },
    });
    expect(res.status).toBe(201);
    return res.body.id as string;
  }

  /** Everything Alice has, as stored, including her bytes. */
  async function aliceRows(): Promise<unknown> {
    const where = { ownerUserId: ALICE };
    const [folders, files] = await Promise.all([
      it_.prisma.folder.findMany({ where, orderBy: { id: "asc" } }),
      it_.prisma.file.findMany({ where, orderBy: { id: "asc" } }),
    ]);
    const bytes = files.map((f) =>
      it_.objects.get(f.objectKey)?.body.toString("base64"),
    );
    return { folders, files, bytes };
  }

  function expectNoLeak(text: string, sent: string): void {
    for (const value of Object.values(alice)) {
      if (!sent.includes(value)) expect(text).not.toContain(value);
    }
  }

  beforeAll(async () => {
    it_ = await startApp();
  });

  afterAll(async () => {
    await it_.close();
  }, 30_000);

  beforeEach(async () => {
    await it_.prisma.$transaction([
      it_.prisma.file.deleteMany({ where: { ownerUserId: ALICE } }),
      it_.prisma.folder.deleteMany({ where: { ownerUserId: ALICE } }),
    ]);
    const tag = `alice${randomUUID().slice(0, 8)}`;
    const shared = await folder(ALICE, `${tag} shared`);
    const other = await folder(ALICE, `${tag} other`);
    alice = {
      shared,
      other,
      inside: await upload(ALICE, shared, `${tag}-inside.txt`),
      outside: await upload(ALICE, other, `${tag}-outside.txt`),
      tag,
    };
    tokens = {
      userRead: shareToken("folder", shared, READ, BOB),
      userFileRead: shareToken("file", alice.inside, READ, BOB),
      publicRead: shareToken("folder", shared, READ, null),
      publicFileRead: shareToken("file", alice.inside, READ, null),
      carolsFull: shareToken("folder", shared, FULL, CAROL),
      forged: shareToken("folder", shared, READ, BOB, { secret: "not-it" }),
      expired: shareToken("folder", shared, READ, BOB, { expiresIn: -3600 }),
    };
  });

  it("covers every route of the API", () => {
    const document = SwaggerModule.createDocument(
      it_.app,
      new DocumentBuilder().build(),
    );
    const listed = new Set([
      ...CASES.map((c) => c.operation),
      ...OWN.map((c) => c.operation),
    ]);
    expect(openApiOperations(document)).toEqual([...listed].sort());
  });

  it.each(CASES.map((c) => ({ ...c, name: c.name ?? c.operation })))(
    "$name: refused, Alice's data unchanged",
    async ({ operation, call, status }) => {
      const before = await aliceRows();
      const sent = call(alice, tokens);
      const method = operation.split(" ")[0]!.toLowerCase() as Method;
      const res = await send(BOB, method, sent);
      expect([status].flat()).toContain(res.status);
      expectNoLeak(res.text, sent.path + JSON.stringify(sent.body ?? {}));
      expect(await aliceRows()).toEqual(before);
    },
  );

  it.each(OWN)(
    "$operation for Bob shows none of Alice's data",
    async ({ path }) => {
      const res = await send(BOB, "get", { path });
      expect(res.status).toBe(200);
      expectNoLeak(res.text, "");
    },
  );

  it("moves none of Bob's own things into Alice's folder", async () => {
    const before = await aliceRows();
    const bobsFolder = await folder(BOB, `bob ${randomUUID().slice(0, 8)}`);
    const bobsFile = await upload(BOB, bobsFolder, "bob.txt");
    const refused = [
      send(BOB, "patch", {
        path: `/files/${bobsFile}`,
        body: { folderId: alice.shared },
      }),
      send(BOB, "patch", {
        path: "/files/bulk/move",
        body: { ids: [bobsFile], folderId: alice.shared },
      }),
      send(BOB, "patch", {
        path: `/folders/${bobsFolder}`,
        body: { parentId: alice.shared },
      }),
      send(BOB, "patch", {
        path: "/folders/bulk/move",
        body: { ids: [bobsFolder], parentId: alice.shared },
      }),
    ];
    for (const res of await Promise.all(refused)) {
      expect([400, 404]).toContain(res.status);
    }
    expect(await aliceRows()).toEqual(before);
  });

  it("still serves the share within its scope, and Alice her own data", async () => {
    await send(BOB, "get", {
      path: `/shared/user/folders/${alice.shared}/files/${alice.inside}/content`,
      token: tokens.userRead,
    }).expect(200);
    await send(BOB, "get", {
      path: `/shared/public/folders/${alice.shared}/files`,
      token: tokens.publicRead,
    }).expect(200);
    await send(ALICE, "get", {
      path: `/files/${alice.outside}/content`,
    }).expect(200);
  });
});
