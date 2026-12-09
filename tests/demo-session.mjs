import assert from "node:assert/strict";

export function isLoopback(base) {
  return ["localhost", "127.0.0.1", "[::1]"].includes(new URL(base).hostname);
}

// Existing chat suites exercise iOS's standalone flag. The launch suite installs and opens the actual PWA.
export function emulateStandalone(page) {
  return page.addInitScript(() => Object.defineProperty(navigator, "standalone", { value: true }));
}

export async function loginFixture(context, base, account) {
  assert.ok(isLoopback(base), "Fixture accounts require a local test instance");
  const response = await context.request.post(base + "/api/login", {
    headers: { Origin: base },
    data: { account },
    maxRedirects: 0,
  });
  assert.equal(response.status(), 200);
}
