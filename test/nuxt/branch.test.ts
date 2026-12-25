import { mountSuspended } from "@nuxt/test-utils/runtime";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { clearNuxtData, clearNuxtState, nextTick, useAuthState } from "#imports";
import App from "../../app/app.vue";
import { firstRead, flush, loggedIn, server } from "./server";

/*
 * The whole app with header and page: a tap changes only the branch the person sees, whether this tab switches the
 * branch (its answers may be slow) or another one does. The server's side is test/activeBranch.test.ts.
 */
const { last } = server;
let app: Awaited<ReturnType<typeof mountSuspended<typeof App>>>;

async function settle() {
  await flush();
  await nextTick();
  await flush();
}
async function open(path: string) {
  const mounting = mountSuspended(App, { attachTo: document.body, route: path });
  if (path === "/") {
    await firstRead(mounting);
    await last().answer({});
  }
  app = await mounting;
  await settle();
  server.calls = [];
}
const button = (label: string) => app.findAll("button").find((b) => b.text() === label)!;
const header = () => app.get<HTMLSelectElement>("#filiale-sidebar");
const pick = (id: string) => header().setValue(id).then(settle);
const text = () => app.get("main").text();
const writes = () => server.calls.filter((call) => !call.startsWith("GET"));
const patches = () => server.requests.filter((r) => r.method === "PATCH");
/** An answer that comes only when the test says so. */
function hold(path: string) {
  let release = () => {};
  server.hold.set(path, new Promise<void>((resolve) => (release = resolve)));
  return async () => {
    server.hold.delete(path);
    release();
    await settle();
  };
}
const refuse = (statusMessage: string, status = 404) =>
  new Response(JSON.stringify({ statusMessage }), { status, headers: { "content-type": "application/json" } });

beforeEach(() => {
  clearNuxtState();
  clearNuxtData();
  server.reset();
  useAuthState().value = loggedIn("nord");
  // Monday opens at 10 in Nord and at 17 in Süd
  server.data["/api/hours"] = (branch) => [
    { dayOfWeek: 1, openingTime: branch === "nord" ? "10:00" : "17:00", closingTime: "22:00" },
  ];
});
afterEach(() => app.unmount());

describe("another tab has switched to Süd", () => {
  it("Heute: a tap says which branch is active and changes nothing", async () => {
    await open("/");
    server.branch = "sued";
    await button("Bestellungen pausieren").trigger("click");
    await last().answer({ orderingOpen: false });
    await settle();
    expect(patches()).toHaveLength(1);
    expect(app.get("main [role=alert]").text()).toContain("Diese Anmeldung ist jetzt auf „Süd“");
    expect(app.get("#annahme").text()).toBe("Andere Filiale aktiv");
    expect(text()).not.toContain("neu laden");
    // a second Enter
    await button("Bestellungen pausieren").trigger("click");
    await settle();
    expect(patches()).toHaveLength(1);
  });

  it.each([
    ["Bei Nord bleiben", "nord"],
    ["Zu Süd wechseln", "sued"],
  ])("Heute: %s", async (label, branch) => {
    await open("/");
    server.branch = "sued";
    await button("Bestellungen pausieren").trigger("click");
    await last().answer({});
    await settle();
    await button(label).trigger("click");
    await settle();
    expect(last()).toMatchObject({ method: "GET", channel: branch });
    await last().answer({ orderingOpen: false });
    await settle();
    expect(header().element.value).toBe(branch);
    expect(app.get("#annahme").text()).toBe("Shop pausiert");
    expect(app.find("main [role=alert]").exists()).toBe(false);
    expect(document.activeElement?.id).toBe("inhalt");
  });

  it("opening hours: refused, and what was typed is still there after staying", async () => {
    await open("/oeffnungszeiten");
    server.branch = "sued";
    await app.get("#auf-0-0").setValue("12:00");
    await app.get("form").trigger("submit");
    await settle();
    expect(writes()).toEqual(["PUT /api/hours for nord"]);
    expect(app.get("main [role=alert]").text()).toContain("„Süd“");
    expect(text()).not.toContain("Öffnungszeiten gespeichert");
    await button("Bei Nord bleiben").trigger("click");
    await settle();
    expect(app.get<HTMLInputElement>("#auf-0-0").element.value).toBe("12:00");
  });

  it("opening hours: an empty week that could not be read is not saved, and is read after staying", async () => {
    server.branch = "sued";
    await open("/oeffnungszeiten");
    expect(button("Öffnungszeiten speichern").attributes("disabled")).toBeDefined();
    await button("Bei Nord bleiben").trigger("click");
    await settle();
    expect(app.get<HTMLInputElement>("#auf-0-0").element.value).toBe("10:00");
  });
});

describe("the message of the refused save", () => {
  const message = "Nicht gespeichert, inzwischen ist eine andere Filiale aktiv.";
  /** Saves Nord's hours after another tab has switched. */
  async function refusedSave() {
    server.refusal = message;
    await open("/oeffnungszeiten");
    server.branch = "sued";
    await app.get("form").trigger("submit");
    await settle();
  }

  it("goes once the person has decided to stay", async () => {
    await refusedSave();
    expect(app.get("form").text()).toContain(message);
    await button("Bei Nord bleiben").trigger("click");
    await settle();
    expect(app.get("form").text()).not.toContain("Nicht gespeichert");
  });

  it("does not ask for a decision that was made while the save was on its way", async () => {
    await open("/oeffnungszeiten");
    server.refusal = message;
    server.branch = "sued";
    const answer = hold("/api/hours");
    await app.get("form").trigger("submit");
    await app.findAll("form")[1]!.trigger("submit");
    await settle();
    await button("Bei Nord bleiben").trigger("click");
    await settle();
    await answer();
    expect(app.get("form").text()).toContain("Bitte noch einmal.");
    expect(app.find("main .bg-warning").exists()).toBe(false);
  });
});

it("an answer in which the server has not confirmed the branch does not end the notice", async () => {
  await open("/oeffnungszeiten");
  server.branch = "sued";
  await app.get("form").trigger("submit");
  await settle();
  expect(app.find("main .bg-warning").exists()).toBe(true);
  server.data["/api/holidays"] = () => new Response("[]", { headers: { "content-type": "application/json" } });
  await app.findAll("form")[1]!.trigger("submit");
  await settle();
  expect(writes().at(-1)).toBe("POST /api/holidays for nord");
  expect(app.find("main .bg-warning").exists()).toBe(true);
});

it.each([
  [
    "Heute",
    "/",
    () =>
      button("Bestellungen pausieren")
        .trigger("click")
        .then(() => last().fail(412)),
  ],
  [
    "opening hours",
    "/oeffnungszeiten",
    () => {
      server.data["/api/hours"] = () => refuse(server.failure, 412);
      return app.get("form").trigger("submit");
    },
  ],
])("a 412 of Shopware is an error like any other: %s", async (_name, path, fail) => {
  await open(path);
  server.failure = "Shopware hat die Anfrage abgelehnt";
  await fail();
  await settle();
  if (path === "/") await last().answer({});
  await settle();
  expect(text()).toContain("Shopware hat die Anfrage abgelehnt");
  expect(app.find("main .bg-warning").exists()).toBe(false);
});

describe("this tab switches to Süd", () => {
  it("Heute: nothing can be tapped until the server has confirmed it", async () => {
    await open("/");
    const confirm = hold("/api/channels/active");
    await pick("sued");
    expect(header().element.value).toBe("sued");
    expect(app.get("#annahme").text()).toBe("Shop-Status wird geladen");
    app.findAll("section button").forEach((b) => (b.element as HTMLElement).click());
    await settle();
    expect(patches()).toEqual([]);
    await confirm();
    expect(last()).toMatchObject({ method: "GET", channel: "sued" });
  });

  it("goes back to the shown branch and says so when it fails", async () => {
    await open("/");
    server.data["/api/channels/active"] = () => {
      server.branch = "nord";
      return refuse("Verkaufskanal gehört nicht zu diesem Restaurant");
    };
    await pick("sued");
    expect(header().element.value).toBe("nord");
    expect(app.get("main [role=alert]").text()).toContain("Die Filiale wurde nicht gewechselt");
  });

  it("the last of two quick choices wins, not the last answer", async () => {
    await open("/");
    const first = hold("/api/channels/active");
    await pick("sued");
    await pick("nord");
    expect(writes()).toHaveLength(1);
    await first();
    expect(writes()).toHaveLength(2);
    expect(server.branch).toBe("nord");
    expect(header().element.value).toBe("nord");
  });

  it("opening hours: Nord's week is never saved for Süd while Süd's is on its way", async () => {
    await open("/oeffnungszeiten");
    const answer = hold("/api/hours");
    await pick("sued");
    expect(app.get<HTMLInputElement>("#auf-0-0").element.value).toBe("10:00");
    await app.get("form").trigger("submit");
    await settle();
    expect(writes()).toEqual(["PUT /api/channels/active"]);
    expect(text()).toContain("die Filiale wird gerade gewechselt");
    await answer();
    expect(app.get<HTMLInputElement>("#auf-0-0").element.value).toBe("17:00");
    await app.get("form").trigger("submit");
    await settle();
    expect(writes().at(-1)).toBe("PUT /api/hours for sued");
  });

  it("opening hours: the message of a save for Nord does not show on Süd's page", async () => {
    await open("/oeffnungszeiten");
    const answer = hold("/api/hours");
    await app.get("form").trigger("submit");
    await settle();
    server.hold.delete("/api/hours");
    await pick("sued");
    await answer();
    expect(app.get<HTMLInputElement>("#auf-0-0").element.value).toBe("17:00");
    expect(text()).not.toContain("Öffnungszeiten gespeichert");
  });

  it("sections: a late answer for Nord does not replace Süd's list", async () => {
    const section = (branch: string) => [
      {
        id: `pizza-${branch}`,
        name: `Pizza ${branch}`,
        parentId: null,
        visible: true,
        dishCount: 0,
        children: [],
        seo: { title: "", description: "", path: "", pathIsCustom: false },
      },
    ];
    server.data["/api/sections"] = section;
    server.data["/api/sections/pizza-nord"] = () => section("nord");
    await open("/speisekarte/abschnitte");
    const answer = hold("/api/sections/pizza-nord");
    await app.findAll("main [role=switch]")[0]!.trigger("click");
    await settle();
    expect(writes()).toEqual(["PATCH /api/sections/pizza-nord for nord"]);
    await pick("sued");
    await answer();
    expect(text()).toContain("Pizza sued");
    expect(text()).not.toContain("Pizza nord");
  });
});
