import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

const source = await readFile(new URL("../cloudflare/r2-share-worker.js", import.meta.url), "utf8");
const { default: worker } = await import(`data:text/javascript;base64,${Buffer.from(source).toString("base64")}`);
const originalPath = "/admin/catalog/package_images/photo";
const thumbnailPath = "/admin/catalog-thumbnail/package_images/photo";

test("teacher thumbnails use the same token and file checks as originals", async (t) => {
  let expires = null;
  let printItemId = "piece";
  t.mock.method(globalThis, "fetch", async (address) => {
    const { pathname } = new URL(address);
    if (pathname.endsWith("/print_items")) return Response.json([{ id: "piece", approval_token_expires_at: expires }]);
    assert.ok(pathname.endsWith("/job_files") || pathname.endsWith("/package_images"));
    return Response.json([{ r2_key: "private", print_item_id: printItemId }]);
  });
  const env = { SUPABASE_URL: "https://database.invalid" };
  const get = (path) => worker.fetch(new Request(`https://worker.invalid${path}`), env);
  for (const path of ["/catalog-thumbnail/package_images/photo", "/print-item-thumbnail/photo"]) {
    assert.equal((await get(path)).status, 400);
    expires = "2000-01-01T00:00:00Z";
    assert.equal((await get(`${path}?item_token=example`)).status, 404);
    expires = null;
    assert.equal((await get(`${path}?item_token=example`)).status, 503);
  }
  printItemId = "other-piece";
  assert.equal((await get("/print-item-thumbnail/photo?item_token=example")).status, 404);
});

test("package thumbnail and original use the existing role checks and separate responses", async (t) => {
  let role = "assistant";
  let bucketReads = 0;
  let transforms = 0;
  let fileExists = true;
  let catalogTable = "package_images";
  t.mock.method(globalThis, "fetch", async (address) => {
    const { pathname } = new URL(address);
    if (pathname === "/auth/v1/user") return Response.json({ id: "user" });
    if (pathname === "/rest/v1/staff_roles") return Response.json([{ role }]);
    assert.equal(pathname, `/rest/v1/${catalogTable}`);
    return Response.json(fileExists ? [{ r2_key: "original", content_type: "image/jpeg" }] : []);
  });
  const env = {
    SUPABASE_URL: "https://database.invalid",
    PHOTO_BUCKET: {
      async get(key) {
        bucketReads++;
        assert.equal(key, "original");
        return { body: new Response("original bytes").body, writeHttpMetadata() {}, httpEtag: '"original"' };
      }
    },
    IMAGES: {
      input(body) {
        assert.ok(body instanceof ReadableStream);
        return {
          transform(options) {
            assert.deepEqual(options, { width: 360, height: 360, fit: "scale-down" });
            return {
              async output(options) {
                assert.equal(options.format, "image/webp");
                transforms++;
                return { response: ({ headers }) => new Response("thumbnail bytes", {
                  headers: { ...headers, "content-type": "image/webp" }
                }) };
              }
            };
          }
        };
      }
    }
  };
  const request = (path, token = "Bearer fake-session", bindings = env) => worker.fetch(
    new Request(`https://worker.invalid${path}`, { headers: { authorization: token } }), bindings
  );

  assert.equal((await request(thumbnailPath, "")).ok, false);
  role = "editor";
  assert.equal((await request(thumbnailPath)).ok, false);
  role = "assistant";
  assert.equal((await request(`${thumbnailPath}?download=1`)).status, 403);
  assert.equal((await request(thumbnailPath, undefined, { ...env, IMAGES: undefined })).status, 503);
  fileExists = false;
  assert.equal((await request(thumbnailPath)).status, 404);
  assert.equal(bucketReads, 0);

  fileExists = true;
  for (role of ["assistant", "owner"]) {
    const thumbnail = await request(thumbnailPath);
    assert.equal(thumbnail.headers.get("content-type"), "image/webp");
    assert.match(thumbnail.headers.get("cache-control"), /^private/);
    assert.equal(await thumbnail.text(), "thumbnail bytes");
  }
  const original = await request(originalPath);
  assert.equal(original.headers.get("content-type"), "image/jpeg");
  assert.equal(await original.text(), "original bytes");
  assert.equal(transforms, 2);
  assert.equal(bucketReads, 3);
  for (catalogTable of ["diploma_templates", "folder_templates"]) {
    const thumbnail = await request(`/admin/catalog-thumbnail/${catalogTable}/photo`);
    assert.equal(thumbnail.headers.get("content-type"), "image/webp");
    assert.equal(await thumbnail.text(), "thumbnail bytes");
  }
  assert.equal(transforms, 4);
});
