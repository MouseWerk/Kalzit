import { request } from "@playwright/test";
import { Api, baseUrl, unique } from "./support/api";
import { t } from "./support/i18n";
import { expect, test } from "./support/test";
import { base32Decode, step, totp } from "./support/totp";

test("signs in with the code of an authenticator app after the password", {
  tag: "@smoke",
}, async ({ page }) => {
  const owner = await Api.owner();
  const person = await owner.createMember(unique("Totp"), "viewer");
  await owner.dispose();

  // The person sets up the app through the API, as the account page would.
  const own = await request.newContext({ baseURL: baseUrl() });
  const login = await own.post("/api/auth/login", {
    data: { email: person.email, password: person.password },
  });
  expect(login.ok()).toBe(true);
  // The first factor of an account with a password confirms the password first.
  const confirmed = await own.post("/api/me/security/confirm/password", {
    data: { password: person.password },
  });
  expect(confirmed.ok()).toBe(true);
  const setup = await (await own.post("/api/me/security/totp/setup", { data: {} })).json();
  const secret = base32Decode(String(setup.secret));
  const first = step();
  const saved = await own.post("/api/me/security/totp", { data: { code: totp(secret, first) } });
  expect(saved.ok()).toBe(true);
  await own.dispose();

  await page.goto("/login");
  await page.getByLabel(t("access.login.email")).fill(person.email);
  await page.getByLabel(t("access.login.password"), { exact: true }).fill(person.password);
  await page.getByRole("button", { name: t("access.login.submit") }).click();
  await expect(page.getByRole("heading", { name: t("security.signIn.title") })).toBeVisible();

  // Nothing of the app is reachable before the second factor.
  const me = await page.request.get("/api/me");
  expect(me.status()).toBe(401);

  // The step after the one that confirmed the key: each step works once, one ahead is accepted.
  await page.getByLabel(t("security.factor.code")).fill(totp(secret, first + 1));
  await expect(page.getByRole("navigation", { name: t("nav.label") })).toBeVisible();
  expect((await page.request.get("/api/me")).status()).toBe(200);
});
