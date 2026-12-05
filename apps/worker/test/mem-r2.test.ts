import { test } from "node:test";
import assert from "node:assert/strict";
import { testWorker } from "./helpers/worker";

// The in-memory R2 must list the way R2 does: an object's customMetadata comes back only when the
// list asks for it (include: ["customMetadata"]). A mock that always returned it let a list without
// `include` pass the tests while the live job read every file as untagged and redid it each hour.

test("R2 list gives customMetadata only when asked for", async () => {
  const { env } = testWorker();
  await env.OAQ_R2.put("t/a.json", "{}", { customMetadata: { v: "2" } });
  const plain = await env.OAQ_R2.list({ prefix: "t/" });
  assert.equal(plain.objects[0].customMetadata, undefined);
  const asked = await env.OAQ_R2.list({ prefix: "t/", include: ["customMetadata"] } as R2ListOptions);
  assert.deepEqual(asked.objects[0].customMetadata, { v: "2" });
});
