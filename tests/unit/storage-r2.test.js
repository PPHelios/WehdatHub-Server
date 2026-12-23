// tests/unit/storage-r2.test.js — lib/supabase.js on Cloudflare R2 (R2_* set): links, old Supabase links, presigned PUT,
// uploads and chunked deletes. The network is a fake fetch; nothing leaves the machine.
"use strict";

const R2_ENV = {
  R2_ACCOUNT_ID: "acc123",
  R2_ACCESS_KEY_ID: "AKIDTEST",
  R2_SECRET_ACCESS_KEY: "secret",
  R2_BUCKET: "media",
  R2_PUBLIC_URL: "https://media.example.com/",
  SUPABASE_URL: "https://proj.supabase.co"
};

let Storage;
let calls;
const realFetch = global.fetch;

beforeEach(() => {
  Object.assign(process.env, R2_ENV);
  calls = [];
  global.fetch = jest.fn(async (req) => {
    const url = typeof req === "string" ? req : req.url;
    calls.push({ url, method: req.method, headers: req.headers, body: req.method === "POST" ? await req.text() : null });
    return new Response("<DeleteResult></DeleteResult>", { status: 200 });
  });
  jest.isolateModules(() => {
    Storage = require("../../lib/supabase");
  });
});

afterEach(() => {
  for (const k of Object.keys(R2_ENV)) delete process.env[k];
  delete process.env.R2_JURISDICTION;
  global.fetch = realFetch;
});

test("photoUrl builds the R2 public link from a key, keeps other https links, rewrites old Supabase bucket links", () => {
  expect(Storage.photoUrl("listings/a 1/x.jpg")).toBe("https://media.example.com/listings/a%201/x.jpg");
  expect(Storage.thumbUrl("listings/a/x.jpg")).toBe("https://media.example.com/thumbs/listings/a/x.jpg");
  expect(Storage.photoUrl("https://cdn.other.com/p.jpg")).toBe("https://cdn.other.com/p.jpg");
  expect(Storage.photoUrl("https://proj.supabase.co/storage/v1/object/public/listing-images/listings/a/x.jpg")).toBe("https://media.example.com/listings/a/x.jpg");
});

test("createSignedUpload is a presigned PUT on the S3 endpoint, valid 2 hours, signing only the host", async () => {
  const url = new URL(await Storage.createSignedUpload("listings/a/x.jpg"));
  expect(url.origin + url.pathname).toBe("https://acc123.r2.cloudflarestorage.com/media/listings/a/x.jpg");
  expect(url.searchParams.get("X-Amz-Expires")).toBe("7200");
  expect(url.searchParams.get("X-Amz-SignedHeaders")).toBe("host");
  expect(url.searchParams.get("X-Amz-Credential")).toMatch(/^AKIDTEST\/\d{8}\/auto\/s3\/aws4_request$/);
  expect(url.searchParams.get("X-Amz-Signature")).toMatch(/^[0-9a-f]{64}$/);
});

test("R2_JURISDICTION=eu uses the EU endpoint", async () => {
  process.env.R2_JURISDICTION = "eu";
  jest.isolateModules(() => {
    Storage = require("../../lib/supabase");
  });
  expect(await Storage.createSignedUpload("k.jpg")).toMatch(/^https:\/\/acc123\.eu\.r2\.cloudflarestorage\.com\/media\/k\.jpg\?/);
});

test("photo uploads never overwrite (If-None-Match); flyers overwrite; both are cached a year", async () => {
  await Storage.uploadFlyerImage("ag", "flyers/f.jpg", Buffer.from("f"));
  const put = calls.find((c) => c.method === "PUT");
  expect(put.url).toBe("https://acc123.r2.cloudflarestorage.com/media/flyers/f.jpg");
  expect(put.headers.get("content-type")).toBe("image/jpeg");
  expect(put.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
  expect(put.headers.get("if-none-match")).toBeNull();
  expect(put.headers.get("authorization")).toMatch(/^AWS4-HMAC-SHA256 /);

  calls = [];
  await Storage.uploadProjectFile("ag", "p/doc.pdf", Buffer.from("x"), "application/pdf");
  expect(calls[0].headers.get("if-none-match")).toBe("*");
  expect(calls[0].headers.get("content-type")).toBe("application/pdf");
});

test("a refused upload (412: already there) is a failure, like Supabase's duplicate error", async () => {
  jest.spyOn(console, "error").mockImplementation(() => {});
  global.fetch = jest.fn(async () => new Response("", { status: 412 }));
  expect(await Storage.uploadProjectFile("ag", "p/doc.pdf", Buffer.from("x"), "application/pdf")).toBeNull();
  console.error.mockRestore();
});

test("deleteStorageFiles sends DeleteObjects in chunks of 1000, keys escaped, old links reduced to keys, thumbnails with their photos", async () => {
  const paths = Array.from({ length: 1001 }, (_, i) => `listings/a/${i}.jpg`);
  paths[0] = "https://proj.supabase.co/storage/v1/object/public/listing-images/listings/a/<&>.jpg";
  expect(await Storage.deleteStorageFiles(paths)).toBe(true);
  expect(calls.map((c) => c.method)).toEqual(["POST", "POST", "POST"]);
  expect(calls[2].body).toContain("<Key>thumbs/listings/a/1000.jpg</Key>");
  expect(calls[0].url).toBe("https://acc123.r2.cloudflarestorage.com/media?delete");
  expect(calls.map((c) => (c.body.match(/<Object>/g) || []).length)).toEqual([1000, 1000, 2]);
  expect(calls[0].body).toContain("<Key>listings/a/&#60;&#38;&#62;.jpg</Key>");
  expect(calls[0].headers.get("content-md5")).toMatch(/==$/);
});

test("a delete answer with an <Error> entry is a failure", async () => {
  jest.spyOn(console, "error").mockImplementation(() => {});
  global.fetch = jest.fn(async () => new Response("<DeleteResult><Error><Key>k</Key></Error></DeleteResult>", { status: 200 }));
  expect(await Storage.deleteStorageFiles(["listings/a/1.jpg"])).toBe(false);
  console.error.mockRestore();
});

test("downloadListingImage only fetches under the R2 public prefix", async () => {
  global.fetch = jest.fn(async () => new Response(Buffer.from("img"), { status: 200, headers: { "content-type": "image/jpeg" } }));
  expect((await Storage.downloadListingImage("listings/a/x.jpg")).buffer.toString()).toBe("img");
  expect(await Storage.downloadListingImage("https://evil.example.com/x.jpg")).toBeNull();
  expect(await Storage.downloadListingImage("listings/../x.jpg")).toBeNull();
});

test("downloadListingImage stops at the size cap, whatever length the answer states", async () => {
  const chunk = new Uint8Array(4 * 1024 * 1024);
  let sent = 0;
  const body = () => new ReadableStream({ pull: (c) => { sent++; c.enqueue(chunk); } }); // never ends
  global.fetch = jest.fn(async () => new Response(body(), { status: 200 }));
  expect(await Storage.downloadListingImage("listings/a/x.jpg")).toBeNull();
  expect(sent).toBeLessThan(8);
});

describe("copyImage", () => {
  const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1]);
  /** Storage where the source and the copy answer these bytes and sizes. */
  const storage = ({ from = JPEG, to = from, size = 5000 } = {}) => {
    global.fetch = jest.fn(async (req) => {
      const url = typeof req === "string" ? req : req.url;
      const method = typeof req === "string" ? "GET" : req.method;
      calls.push({ url, method, headers: req.headers, body: method === "POST" ? await req.text() : null });
      if (method === "PUT") return new Response("<CopyObjectResult></CopyObjectResult>", { status: 200 });
      if (method === "POST") return new Response("<DeleteResult></DeleteResult>", { status: 200 });
      return new Response(url.endsWith("new.jpg") ? to : from, { status: 206, headers: { "content-type": "image/jpeg", "content-range": `bytes 0-11/${size}` } });
    });
  };

  test("copies inside storage under the type the bytes have", async () => {
    storage();
    expect(await Storage.copyImage("listings/a/old 1.jpg", "listings/a/new.jpg", 10000)).toBe(true);
    const put = calls.find((c) => c.method === "PUT");
    expect(put.url).toBe("https://acc123.r2.cloudflarestorage.com/media/listings/a/new.jpg");
    expect(put.headers.get("x-amz-copy-source")).toBe("/media/listings/a/old%201.jpg");
    expect(put.headers.get("x-amz-metadata-directive")).toBe("REPLACE");
    expect(put.headers.get("content-type")).toBe("image/jpeg");
  });

  test("refuses a file that is too big or not a picture, without copying it", async () => {
    storage({ size: 10001 });
    expect(await Storage.copyImage("a.jpg", "new.jpg", 10000)).toBe(false);
    storage({ from: Buffer.from("<svg xmlns='x'></svg>") });
    expect(await Storage.copyImage("a.jpg", "new.jpg", 10000)).toBe(false);
    expect(calls.some((c) => c.method === "PUT")).toBe(false);
  });

  test("the copy itself is checked, and removed when it is not a picture", async () => {
    storage({ to: Buffer.from("not a picture at all") });
    expect(await Storage.copyImage("a.jpg", "new.jpg", 10000)).toBe(false);
    expect(calls.find((c) => c.method === "POST").body).toContain("<Key>new.jpg</Key>");
  });
});

describe("with a private bucket (R2_PRIVATE_BUCKET)", () => {
  const load = () => jest.isolateModules(() => { Storage = require("../../lib/supabase"); });
  beforeEach(() => { process.env.R2_PRIVATE_BUCKET = "hidden"; load(); });
  afterEach(() => { delete process.env.R2_PRIVATE_BUCKET; });

  test("internal project files are stored there and linked for 10 minutes only; the rest is unchanged", async () => {
    const key = await Storage.uploadProjectFile("ag", "ag/projects/p/plan.pdf", Buffer.from("x"), "application/pdf", { internal: true });
    expect(key).toBe("private/ag/projects/p/plan.pdf");
    expect(calls[0].url).toBe("https://acc123.r2.cloudflarestorage.com/hidden/ag/projects/p/plan.pdf");
    const url = new URL(Storage.photoUrl(key));
    expect(url.origin + url.pathname).toBe("https://acc123.r2.cloudflarestorage.com/hidden/ag/projects/p/plan.pdf");
    expect(url.searchParams.get("X-Amz-Expires")).toBe("600");
    expect(url.searchParams.get("X-Amz-Signature")).toMatch(/^[0-9a-f]{64}$/);
    expect(Storage.photoUrl("ag/x.jpg")).toBe("https://media.example.com/ag/x.jpg");
    expect(await Storage.uploadProjectFile("ag", "ag/projects/p/open.pdf", Buffer.from("x"), "application/pdf")).toBe("ag/projects/p/open.pdf");
  });

  test("the link is signed the same way as the storage client signs", async () => {
    const { AwsClient } = require("aws4fetch");
    const PrivateStorage = require("../../lib/privateStorage");
    const now = new Date("2026-12-23T10:00:00Z");
    const mine = new URL(PrivateStorage.presignGet({ endpoint: "https://acc123.r2.cloudflarestorage.com", bucket: "hidden", key: "a b/x(1).pdf", accessKeyId: "AKIDTEST", secretAccessKey: "secret", now }));
    const url = new URL("https://acc123.r2.cloudflarestorage.com/hidden/a%20b/x%281%29.pdf");
    url.searchParams.set("X-Amz-Expires", "600");
    const client = new AwsClient({ accessKeyId: "AKIDTEST", secretAccessKey: "secret", service: "s3", region: "auto" });
    const theirs = new URL((await client.sign(url.toString(), { aws: { signQuery: true, datetime: "20261223T100000Z" } })).url);
    expect(mine.searchParams.get("X-Amz-Signature")).toBe(theirs.searchParams.get("X-Amz-Signature"));
  });

  test("moving a file copies it between the buckets; deleting picks the right bucket", async () => {
    expect(await Storage.copyForPrivacy("ag/doc.jpg", true)).toBe("private/ag/doc.jpg");
    expect(calls[0].url).toBe("https://acc123.r2.cloudflarestorage.com/hidden/ag/doc.jpg");
    expect(calls[0].headers.get("x-amz-copy-source")).toBe("/media/ag/doc.jpg");
    expect(await Storage.copyForPrivacy("private/ag/doc.jpg", true)).toBe("private/ag/doc.jpg");
    calls = [];
    expect(await Storage.deleteStorageFiles(["private/ag/doc.jpg", "ag/open.jpg"])).toBe(true);
    expect(calls.map((c) => c.url)).toEqual(["https://acc123.r2.cloudflarestorage.com/media?delete", "https://acc123.r2.cloudflarestorage.com/hidden?delete"]);
    expect(calls[1].body).toContain("<Key>ag/doc.jpg</Key>");
  });
});

test("without a private bucket internal files stay where they were", async () => {
  expect(await Storage.uploadProjectFile("ag", "ag/projects/p/plan.pdf", Buffer.from("x"), "application/pdf", { internal: true })).toBe("ag/projects/p/plan.pdf");
  expect(await Storage.copyForPrivacy("ag/doc.jpg", true)).toBe("ag/doc.jpg");
  expect(Storage.photoUrl("private/ag/doc.jpg")).toBeNull();
});

test("listFiles reads one page of the bucket and refuses a failed answer", async () => {
  global.fetch = jest.fn(async (req) => {
    calls.push({ url: typeof req === "string" ? req : req.url });
    return new Response(`<?xml version="1.0"?><ListBucketResult><IsTruncated>true</IsTruncated><NextContinuationToken>a&amp;b=</NextContinuationToken>
      <Contents><Key>listings/a/x&#39;1.jpg</Key><LastModified>2026-12-01T10:00:00.000Z</LastModified><Size>12</Size></Contents></ListBucketResult>`, { status: 200 });
  });
  expect(await Storage.listFiles("listings/", "t1")).toEqual({ files: [{ key: "listings/a/x'1.jpg", size: 12, modified: new Date("2026-12-01T10:00:00.000Z") }], next: "a&b=" });
  const url = new URL(calls[0].url);
  expect(url.pathname).toBe("/media");
  expect(Object.fromEntries(url.searchParams)).toMatchObject({ "list-type": "2", prefix: "listings/", "continuation-token": "t1" });
  global.fetch = jest.fn(async () => new Response("<Error/>", { status: 403 }));
  await expect(Storage.listFiles("listings/")).rejects.toThrow("R2 list 403");
});
