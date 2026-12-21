import test from "node:test";
import assert from "node:assert/strict";
import { probeD1 } from "../src/d1-health.ts";

function mockDatabase(present: number) {
  return {
    prepare(_sql: string) {
      return {
        async first<T>() {
          return { present } as T;
        }
      };
    }
  };
}

test("D1 health is ready only when all required runtime tables exist", async () => {
  const response = await probeD1(mockDatabase(9));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json().then((value: any) => ({ ok: value.ok, status: value.status })), {
    ok: true,
    status: "ready"
  });
});

test("D1 health fails when a required runtime table is missing", async () => {
  const response = await probeD1(mockDatabase(8));
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json().then((value: any) => ({ ok: value.ok, status: value.status })), {
    ok: false,
    status: "temporarily_unavailable"
  });
});

test("D1 health fails when no database binding is available", async () => {
  const response = await probeD1(undefined);
  assert.equal(response.status, 503);
});
