import { mountSuspended } from "@nuxt/test-utils/runtime";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearNuxtData, clearNuxtState, nextTick, useAuthState } from "#imports";
import Oeffnungszeiten from "../../app/pages/oeffnungszeiten.vue";
import { flush, loggedIn, server } from "./server";

/* The week of "Öffnungszeiten"; the table is in shared/utils/openingWeek.ts. */
const PATH = "/api/hours";
type Row = { dayOfWeek: number; openingTime: string; closingTime: string };
const row = (dayOfWeek: number, openingTime: string, closingTime: string): Row => ({
  dayOfWeek,
  openingTime,
  closingTime,
});
const [MO, DI, SA, SO] = [1, 2, 6, 7];
let page: Awaited<ReturnType<typeof mountSuspended<typeof Oeffnungszeiten>>>;

const squash = (text: string | null | undefined) => (text ?? "").replace(/\s+/g, " ").trim();
async function settle() {
  await flush();
  await nextTick();
  await flush();
}
async function open(...rows: Row[]) {
  server.data[PATH] = () => rows;
  page = await mountSuspended(Oeffnungszeiten, { attachTo: document.body });
  await settle();
}
const dayOf = (day: number) => page.findAll("form ul > li")[day - 1]!;
const said = (day: number) => squash(dayOf(day).text());
const field = (name: "auf" | "zu", day: number, i = 0) => page.get<HTMLInputElement>(`#${name}-${day - 1}-${i}`);
const button = (day: number, label: string) =>
  dayOf(day)
    .findAll("button")
    .find((b) => squash(b.text()).startsWith(label))!;
async function save() {
  await page.get("form").trigger("submit");
  await settle();
}
const sent = () => server.sent.filter(({ path }) => path === PATH).map(({ body }) => body as { intervals: Row[] });

beforeEach(() => {
  clearNuxtState();
  clearNuxtData();
  server.reset();
  useAuthState().value = loggedIn("nord");
});
afterEach(() => page.unmount());

describe("a closing time after midnight", () => {
  it("is said to be of the next day before it is saved, also from Sunday to Monday", async () => {
    await open(row(SA, "18:00", "23:00"), row(SO, "18:00", "23:00"));
    expect(page.text()).not.toContain("nächsten Tag");
    await field("zu", SA).setValue("02:00");
    await field("zu", SO).setValue("01:30");
    expect(said(SA)).toContain("bis 02:00 am nächsten Tag (Sonntag)");
    expect(said(SO)).toContain("bis 01:30 am nächsten Tag (Montag)");
    expect(page.text()).not.toContain("stimmt das?");
    await save();
    expect(sent()[0]!.intervals).toEqual([row(SA, "18:00", "02:00"), row(SO, "18:00", "01:30")]);
    expect(page.text()).toContain("Öffnungszeiten gespeichert");
  });

  it("that looks like a typing mistake is asked about, but not when it is stored already", async () => {
    await open(row(MO, "18:00", "22:00"), row(SA, "18:00", "10:00"));
    await field("zu", MO).setValue("10:00");
    expect(said(MO)).toContain("bis 10:00 am nächsten Tag, stimmt das?");
    expect(said(SA)).toContain("bis 10:00 am nächsten Tag (Sonntag)");
    expect(said(SA)).not.toContain("stimmt das?");
  });

  it("belongs to its field for a screen reader", async () => {
    await open(row(SA, "18:00", "02:00"));
    const id = field("zu", SA).attributes("aria-describedby");
    expect(squash(page.get(`#${id}`).text())).toContain("am nächsten Tag");
  });

  it("has its line from the start, and a screen reader hears it once, after the typing", async () => {
    await open(row(MO, "11:00", "22:00"));
    const line = () => page.find("#nacht-0-0");
    const heard = () => page.find("form > [role=status]").text();
    expect(line().exists()).toBe(true);
    await field("zu", MO).setValue("02:00"); // on the way to 23:00
    expect(line().text()).toContain("bis 02:00");
    expect(field("zu", MO).attributes("aria-describedby")).toBeUndefined();
    expect(heard()).toBe("");
    await field("zu", MO).setValue("23:00");
    await field("zu", MO).trigger("focusout");
    expect([line().text(), heard()]).toEqual(["", ""]);
    await field("zu", MO).setValue("01:00");
    await field("zu", MO).trigger("focusout");
    expect(heard()).toBe("Montag bis 01:00 am nächsten Tag (Dienstag)");
    expect(field("zu", MO).attributes("aria-describedby")).toBe("nacht-0-0");
  });

  it("the second time of such a day starts empty instead of running for another day", async () => {
    await open(row(SA, "18:00", "02:00"), row(MO, "11:00", "14:00"));
    await button(SA, "Zweite Zeit").trigger("click");
    expect([field("auf", SA, 1).element.value, field("zu", SA, 1).element.value]).toEqual(["", ""]);
    await button(MO, "Zweite Zeit").trigger("click");
    expect([field("auf", MO, 1).element.value, field("zu", MO, 1).element.value]).toEqual(["14:00", "23:00"]);
  });
});

describe("a stored 24:00", () => {
  it("is shown as midnight and sent as it was, unless its row is changed", async () => {
    await open(row(MO, "11:00", "22:00"), row(SA, "18:00", "24:00"), row(SO, "18:00", "24:00"));
    expect(field("zu", SA).element.value).toBe("00:00");
    expect(said(SA)).toContain("bis Mitternacht");
    await field("zu", MO).setValue("21:00");
    await field("auf", SO).setValue("17:00");
    await save();
    expect(sent()[0]!.intervals).toEqual([
      row(MO, "11:00", "21:00"),
      row(SA, "18:00", "24:00"),
      row(SO, "17:00", "00:00"),
    ]);
  });

  it("from 00:00 on is 24 hours", async () => {
    await open(row(MO, "00:00", "24:00"));
    expect(said(MO)).toContain("24 Stunden geöffnet");
    await save();
    expect(sent()[0]!.intervals).toEqual([row(MO, "00:00", "24:00")]);
  });

  it("from 00:00 on is 24 hours on the days it is copied to as well", async () => {
    await open(row(MO, "00:00", "24:00"), row(DI, "11:00", "22:00"));
    await button(MO, "Für alle Tage").trigger("click");
    expect(said(DI)).toContain("24 Stunden geöffnet");
    await save();
    expect(sent()[0]!.intervals).toEqual([row(MO, "00:00", "24:00"), row(DI, "00:00", "24:00")]);
  });
});

describe("what cannot be saved", () => {
  it("is named at both days and beside the button, and goes with the mistake", async () => {
    await open(row(SA, "18:00", "23:00"), row(SO, "01:00", "05:00"));
    const sentence = "Samstag 18:00 bis 02:00 und Sonntag 01:00 bis 05:00 überschneiden sich.";
    await field("zu", SA).setValue("02:00");
    // not while somebody is typing
    expect(page.text()).not.toContain(sentence);
    await save();
    expect(sent()).toEqual([]);
    expect(said(SA)).toContain(sentence);
    expect(said(SO)).toContain(sentence);
    expect(squash(page.get("form [role=alert]").text())).toBe(`Nicht gespeichert. ${sentence}`);
    await field("auf", SO).setValue("02:00");
    expect(page.text()).not.toContain(sentence);
    await save();
    expect(sent()).toHaveLength(1);
  });

  it("closing when it opens", async () => {
    await open(row(MO, "11:00", "22:00"));
    await field("zu", MO).setValue("11:00");
    await save();
    expect(sent()).toEqual([]);
    expect(page.get("form [role=alert]").text()).toContain("Montag öffnet und schließt um 11:00.");
  });
});

describe("rows as they are stored", () => {
  it("that overlap are named at once, and another day can be saved", async () => {
    await open(row(DI, "11:00", "22:00"), row(SA, "18:00", "02:00"), row(SO, "01:00", "05:00"));
    expect(said(SA)).toContain("überschneiden sich");
    await field("zu", DI).setValue("21:00");
    await save();
    expect(sent()).toHaveLength(1);
  });

  it("that the page cannot show are named, stay with a closed day, and go only by hand", async () => {
    await open(row(SA, "9:00", "22:00"), row(MO, "11:00", "22:00"));
    expect(said(SA)).toContain("Ruhetag");
    expect(said(SA)).toContain("Gespeichert ist auch „9:00 bis 22:00“.");
    await save();
    expect(sent()[0]!.intervals).toContainEqual(row(SA, "9:00", "22:00"));
    await button(SA, "Entfernen").trigger("click");
    await save();
    expect(sent()[1]!.intervals).toEqual([row(MO, "11:00", "22:00")]);
  });
});

it("removing such a row leaves the focus on the next one of the day, then on its switch", async () => {
  await open(row(SA, "9:00", "12:00"), row(SA, "7:00", "8:00"), row(SO, "9:00", "12:00"));
  const remove = async () => {
    const used = button(SA, "Entfernen");
    (used.element as HTMLElement).focus();
    await used.trigger("click");
    await settle();
  };
  await remove();
  expect(squash(document.activeElement!.textContent)).toBe("Entfernen (Samstag 7:00)");
  await remove();
  expect(document.activeElement!.id).toBe("offen-5");
});

describe("somebody else has saved meanwhile", () => {
  it("their days are shown, the own entry stays, and the next save starts from there", async () => {
    await open(row(MO, "11:00", "22:00"), row(DI, "11:00", "22:00"));
    const current = [row(MO, "11:00", "21:00"), row(DI, "11:00", "22:00")];
    const refusal = { statusMessage: "Jetzt gilt: Montag 11:00 bis 21:00.", data: { current } };
    server.data[PATH] = () =>
      new Response(JSON.stringify(refusal), { status: 409, headers: { "content-type": "application/json" } });
    await field("zu", DI).setValue("23:00");
    await save();
    expect(page.get("form [role=alert]").text()).toContain("Jetzt gilt: Montag 11:00 bis 21:00.");
    expect(field("zu", MO).element.value).toBe("21:00");
    expect(field("zu", DI).element.value).toBe("23:00");
    server.data[PATH] = () => ({ ok: true });
    await save();
    expect(sent()[1]).toEqual({ was: current, intervals: [row(MO, "11:00", "21:00"), row(DI, "11:00", "23:00")] });
    // and from what was saved
    await save();
    expect(sent()[2]).toMatchObject({ was: sent()[1]!.intervals });
  });
});

/* The table at `save` in oeffnungszeiten.vue. A browser takes the focus from a disabled control, jsdom does not. */
describe("the keyboard saves the week", () => {
  const refusal = (status: number, data?: unknown) =>
    new Response(JSON.stringify({ statusMessage: "Geht nicht", data }), {
      status,
      headers: { "content-type": "application/json" },
    });
  const saveButton = () => page.get<HTMLElement>("form [type=submit]").element;
  const focused = () => {
    expect(document.activeElement!.matches(":disabled")).toBe(false);
    return document.activeElement;
  };
  /** Enter on the button, or in a field: a browser presses the button then, unless that is disabled. */
  async function enter(used: HTMLElement) {
    used.focus();
    saveButton().click();
    await settle();
  }
  function late() {
    let release = () => {};
    server.hold.set(PATH, new Promise<void>((resolve) => (release = resolve)));
    return async () => (release(), server.hold.delete(PATH), await settle());
  }

  it.each<[string, () => unknown, string]>([
    ["stored", () => ({ ok: true }), "Öffnungszeiten gespeichert"],
    ["refused", () => refusal(422), "Geht nicht"],
    ["the answer is lost", () => new TypeError("Failed to fetch"), "Das hat nicht geklappt"],
  ])("%s: the focus stays, a second Enter sends nothing, what is typed meanwhile stays", async (_, answer, text) => {
    for (const used of ["button", "field"]) {
      await open(row(MO, "11:00", "22:00"));
      server.sent = [];
      server.data[PATH] = answer;
      const element = used === "button" ? saveButton() : field("zu", MO).element;
      await field("zu", MO).setValue("21:00");
      const release = late();
      await enter(element);
      expect(focused()).toBe(element);
      expect(saveButton().getAttribute("aria-disabled")).toBe("true");
      await enter(element);
      expect(sent()).toHaveLength(1);
      await field("zu", MO).setValue("20:00");
      await release();
      expect(page.get("form").text()).toContain(text);
      expect(focused()).toBe(element);
      expect(saveButton().getAttribute("aria-disabled")).toBe("false");
      expect(field("zu", MO).element.value).toBe("20:00");
      if (used === "button") page.unmount();
      clearNuxtData();
    }
  });

  it("no answer in 30 s: the button can be used again", async () => {
    await open(row(MO, "11:00", "22:00"));
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      void late();
      await enter(saveButton());
      await vi.advanceTimersByTimeAsync(30_000);
      await settle();
    } finally {
      vi.useRealTimers();
    }
    server.hold.clear();
    expect(page.get("form [role=alert]").text()).toBe("Das hat nicht geklappt");
    expect(focused()).toBe(saveButton());
    await enter(saveButton());
    expect(sent()).toHaveLength(2);
  });

  it("somebody else has closed the day of the field meanwhile: the focus is on the button", async () => {
    await open(row(MO, "11:00", "22:00"), row(DI, "11:00", "22:00"));
    await field("zu", DI).setValue("23:00");
    server.data[PATH] = () => refusal(409, { current: [row(DI, "11:00", "22:00")] });
    await enter(field("zu", MO).element);
    expect(said(MO)).toContain("Ruhetag");
    expect(field("zu", DI).element.value).toBe("23:00");
    expect(focused()).toBe(saveButton());
  });

  // guard
  it("a week that could not be loaded is never saved", async () => {
    server.data[PATH] = () => refusal(422);
    page = await mountSuspended(Oeffnungszeiten, { attachTo: document.body });
    await settle();
    await enter(saveButton());
    expect(sent()).toEqual([]);
  });

  it("an answer that comes after the page was left does not change the week of the page opened since", async () => {
    await open(row(MO, "11:00", "22:00"));
    const release = late();
    await field("zu", MO).setValue("21:00");
    await enter(saveButton());
    const first = page;
    server.hold.delete(PATH);
    await open(row(MO, "11:00", "22:00"));
    first.unmount();
    await field("zu", MO).setValue("20:00");
    await release();
    expect(field("zu", MO).element.value).toBe("20:00");
  });
});
