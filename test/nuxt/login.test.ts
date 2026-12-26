import { mountSuspended } from "@nuxt/test-utils/runtime";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearNuxtData, clearNuxtState, nextTick, useAuthState, useRouter } from "#imports";
import App from "../../app/app.vue";
import { flush, loggedIn, server } from "./server";

/* What the pages do when a login or a confirmation fails. The server's side is test/login.test.ts. */
vi.mock("@simplewebauthn/browser", async (original) => ({
  ...(await original<object>()),
  browserSupportsWebAuthn: () => true,
}));

const OUTAGE = "Shopware ist gerade nicht erreichbar. Bitte gleich noch einmal versuchen.";
let app: Awaited<ReturnType<typeof mountSuspended<typeof App>>>;

async function settle() {
  for (let i = 0; i < 3; i++) {
    await flush();
    await nextTick();
  }
}
async function open(route: string, person: ReturnType<typeof useAuthState>["value"]) {
  useAuthState().value = person;
  app = await mountSuspended(App, { attachTo: document.body, route });
  await settle();
}
const answers = (status: number, statusMessage: string) => () =>
  new Response(JSON.stringify({ statusMessage }), { status, headers: { "content-type": "application/json" } });
const value = (id: string) => app.get<HTMLInputElement>(id).element.value;
const button = (label: string) => app.findAll("button").find((b) => b.text().startsWith(label))!;

beforeEach(() => {
  clearNuxtState();
  clearNuxtData();
  server.reset();
});
afterEach(() => {
  vi.restoreAllMocks();
  app.unmount();
});

describe("the login page", () => {
  beforeEach(async () => {
    await open("/login", { loggedIn: false });
    await app.get("#username").setValue("chef");
    await app.get("#password").setValue("geheim");
  });
  const submit = () => app.get("form").trigger("submit").then(settle);
  function expectReady(message: string) {
    expect(app.get("[role=alert]").text()).toBe(message);
    expect([value("#username"), value("#password")]).toEqual(["chef", "geheim"]);
    expect(button("Anmelden").attributes("disabled")).toBeUndefined();
    expect(button("Mit Fingerabdruck").attributes("disabled")).toBeUndefined();
  }

  it("says that Shopware is unreachable, keeps what was typed, and the next try works", async () => {
    server.data["/api/auth/login"] = answers(503, OUTAGE);
    await submit();
    expectReady(OUTAGE);
    server.data = {};
    await submit();
    await vi.waitFor(() => expect(useRouter().currentRoute.value.path).toBe("/"));
  });

  it("keeps it for a passkey too", async () => {
    server.data["/api/auth/passkey/options"] = answers(504, OUTAGE);
    await button("Mit Fingerabdruck").trigger("click");
    await settle();
    expectReady(OUTAGE);
  });

  it.each(["/api/auth/login", "/api/auth/session"])("does not wait for %s for ever", async (path) => {
    // the clock of `AbortSignal.timeout` is none of the test's
    const stops: AbortController[] = [];
    const timeout = vi.spyOn(AbortSignal, "timeout").mockImplementation(() => {
      stops.push(new AbortController());
      return stops.at(-1)!.signal;
    });
    server.hold.set(path, new Promise(() => {}));
    await submit();
    expect(button("Anmelden").attributes("disabled")).toBeDefined();
    expect(timeout).toHaveBeenLastCalledWith(30_000);
    stops.at(-1)!.abort(new DOMException("timed out", "TimeoutError"));
    await settle();
    expectReady("Das dauert zu lange. Bitte gleich noch einmal versuchen.");
  });
});

describe("the password confirmation for a passkey", () => {
  beforeEach(async () => {
    server.data["/api/passkeys"] = () => ({ enabled: true, passkeys: [] });
    await open("/zugang", loggedIn("nord"));
    await button("Dieses Gerät einrichten").trigger("click");
    await settle();
    await app.get("#passkey-password").setValue("geheim");
  });

  it.each([
    [503, OUTAGE, "geheim"],
    [400, "Falsches Passwort", ""],
  ])("answered with %i shows it and asks again", async (status, message, password) => {
    server.data["/api/passkeys/options"] = answers(status, message);
    await app.get("form").trigger("submit");
    await settle();
    expect(app.get("[role=alert]").text()).toBe(message);
    expect(value("#passkey-password")).toBe(password);
    expect(button("Weiter").attributes("disabled")).toBeUndefined();
  });
});
