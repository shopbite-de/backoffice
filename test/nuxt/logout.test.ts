import { mountSuspended } from "@nuxt/test-utils/runtime";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { clearNuxtData, clearNuxtState, nextTick, useAuthState, useBranch, useRouter } from "#imports";
import type { AuthState } from "../../app/composables/useBackofficeApi";
import App from "../../app/app.vue";
import { firstRead, flush, loggedIn, server } from "./server";

/* Late answers in a tab where somebody else has logged in meanwhile. The server's side is test/logout.test.ts. */
let app: Awaited<ReturnType<typeof mountSuspended<typeof App>>>;
const theke: AuthState = { ...loggedIn("nord"), username: "theke", name: "Theke" } as AuthState;

async function settle() {
  for (let i = 0; i < 3; i++) {
    await flush();
    await nextTick();
  }
}
const click = (label: string) =>
  app
    .findAll("button")
    .find((b) => b.text().startsWith(label))!
    .trigger("click")
    .then(settle);
function hold(path: string) {
  let release = () => {};
  server.hold.set(path, new Promise<void>((resolve) => (release = resolve)));
  return async () => {
    release();
    await settle();
  };
}
/** Logs out and in again as somebody else, in the same tab. */
async function changePerson() {
  await click("Abmelden");
  await vi.waitFor(() => app.get("#username"));
  expect(useRouter().currentRoute.value.path).toBe("/login");
  server.data["/api/auth/session"] = () => theke;
  await app.get("#username").setValue("theke");
  await app.get("#password").setValue("geheim");
  await app.get("form").trigger("submit");
  await vi.waitFor(() => app.get("#filiale-sidebar"));
  expect(useAuthState().value).toMatchObject({ username: "theke" });
}

beforeEach(async () => {
  clearNuxtState();
  clearNuxtData();
  server.reset();
  useAuthState().value = loggedIn("nord");
  const mounting = mountSuspended(App, { attachTo: document.body, route: "/" });
  await firstRead(mounting);
  await server.last().answer({});
  app = await mounting;
  await settle();
});
afterEach(() => app.unmount());

it("a request refused after the logout does not send the next person to the login", async () => {
  await click("Bestellungen pausieren");
  const save = server.last();
  expect(save.method).toBe("PATCH");
  await changePerson();
  await save.fail(401);
  await settle();
  expect(useAuthState().value).toMatchObject({ loggedIn: true, username: "theke" });
  expect(useRouter().currentRoute.value.path).toBe("/");
});

it("a switch that ends after the logout changes nothing for the next person", async () => {
  // the server's answer about the first person comes last
  server.data["/api/auth/session"] = loggedIn;
  const answer = hold("/api/auth/session");
  await app.get<HTMLSelectElement>("#filiale-sidebar").setValue("sued");
  await settle();
  server.hold.delete("/api/auth/session");
  await changePerson();
  expect(useBranch().shown.value).toBe("nord");
  await answer();
  expect(useAuthState().value).toMatchObject({ username: "theke", channelId: "nord" });
  expect(useBranch().shown.value).toBe("nord");
});
