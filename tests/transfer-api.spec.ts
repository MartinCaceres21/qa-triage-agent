import { test, expect } from "@playwright/test";
import { randomUUID } from "node:crypto";

test.describe("Transfer API", () => {
  test("quote returns the fee and the amount received for 100 USD", async ({ request }) => {
    const res = await request.post("/api/quote", { data: { amountUsd: 100 } });

    expect(res.status()).toBe(200);
    expect(await res.json()).toMatchObject({ fee: 3.99, rate: 18, receiveMxn: 1728.18 });
  });

  test("rejects amounts above the 2999 USD limit", async ({ request }) => {
    const res = await request.post("/api/quote", { data: { amountUsd: 3000 } });

    expect(res.status()).toBe(400);
    expect((await res.json()).error).toContain("at most 2999");
  });

  test("the same idempotency key does not create a second transfer", async ({ request }) => {
    const headers = { "idempotency-key": randomUUID() };
    const data = { amountUsd: 50, recipient: "Juan Pérez" };

    const first = await request.post("/api/transfers", { headers, data });
    const retry = await request.post("/api/transfers", { headers, data });

    expect(first.status()).toBe(201);
    expect(retry.status()).toBe(200);
    expect((await retry.json()).id).toBe((await first.json()).id);
  });
});
