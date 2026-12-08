import { test, expect } from "@playwright/test";

test.describe("Transfer UI", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("/");
  });

  test("quote shows the fee and the amount the recipient gets", async ({ page }) => {
    await page.getByTestId("amount").fill("100");
    await page.getByTestId("get-quote").click();

    await expect(page.getByTestId("fee")).toHaveText("3.99 USD");
    await expect(page.getByTestId("receive-amount")).toHaveText("1728.18 MXN");
  });

  test("sending a transfer shows the confirmation", async ({ page }) => {
    await page.getByTestId("amount").fill("100");
    await page.getByTestId("get-quote").click();
    await expect(page.getByTestId("receive-amount")).toHaveText("1728.18 MXN");

    await page.getByTestId("recipient").fill("Ana López");
    await page.getByTestId("send").click();

    await expect(page.getByTestId("confirmation")).toContainText("Ana López gets 1728.18 MXN");
  });
});
