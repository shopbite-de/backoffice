import { FetchError } from "ofetch";
import type { LoginLimiter } from "../server/utils/loginLimit";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  call,
  cookies,
  idle,
  logIn,
  logIns,
  logOut,
  reset,
  restartServer,
  send,
  shopware,
  tokensInBrowser,
} from "./browser";

/*
 * A login while Shopware does not answer as it should, through the real middleware, handlers and cookies (browser.ts).
 * The rule is the table at `loginProblem` in server/utils/login.ts.
 */
const TOKEN = "/oauth/token";
const PROFILE = "/_info/me";
const OUTAGE = "Shopware ist gerade nicht erreichbar. Bitte gleich noch einmal versuchen.";
const HALF_WAY =
  "Shopware hat die Anmeldung angenommen, antwortet jetzt aber nicht mehr. Sie sind noch nicht angemeldet, bitte gleich noch einmal versuchen.";
const SECOND = 1000;

async function pass(ms: number) {
  await vi.advanceTimersByTimeAsync(ms);
  await idle();
}
/** by the clock of the test */
const later = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const never = () => new Promise(() => {});
const fails = (statusCode?: number, data?: unknown) => () =>
  Promise.reject(Object.assign(new FetchError(`Shopware ${statusCode}`), { statusCode, status: statusCode, data }));
/** As Shopware 6.7.17 answers for an exception of league/oauth2-server. */
const refuses = (code: string, status = 400) => fails(status, { errors: [{ code, status: String(status) }] });
const WRONG = refuses("6");
/** The person's password is "geheim". */
const checksPassword = ({ password, username }: Record<string, unknown>) =>
  password === "geheim"
    ? { access_token: `${username}|${Date.now() + 600_000}`, refresh_token: crypto.randomUUID(), expires_in: 600 }
    : WRONG();

const credential = { id: "chef", rawId: "chef", type: "public-key" };
const requests = {
  password: (password = "geheim", username = "chef") =>
    send("POST", "/api/auth/login", { body: { username, password } }),
  "passkey options": () => send("POST", "/api/auth/passkey/options"),
  passkey: () => send("POST", "/api/auth/passkey/login", { body: { credential } }),
  /** of the password, before a passkey is added */
  confirmation: (password = "geheim") => send("POST", "/api/passkeys/options", { body: { password } }),
};
type Way = keyof typeof requests;
/** Every request of a login or a confirmation that Shopware can fail, and where. */
const steps: [Way, string][] = [
  ["password", TOKEN],
  ["passkey options", "/_action/shopbite/passkey/login-options"],
  ["passkey", TOKEN],
  ["confirmation", TOKEN],
  ["confirmation", "/_action/shopbite/passkey/register-options"],
];

/** Status and message, or null while the answer is still waited for. */
async function answerOf(request: ReturnType<typeof send>) {
  const response = await Promise.race([request.done, idle()]);
  if (!(response instanceof Response)) return null;
  return { status: response.status, message: (await request.arrive()).json.statusMessage };
}
const who = async () => {
  const { json } = await call("GET", "/api/auth/session");
  return json.loggedIn ? json.username : null;
};
const asked = (path: string) => shopware.requests.filter((request) => request.endsWith(path)).length;

beforeEach(async () => {
  reset();
  // time also ends what waits
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  vi.spyOn(console, "warn").mockImplementation(() => {});
  // with an empty limiter
  await restartServer();
});
/** A confirmation is asked of somebody who is logged in, the others of nobody. */
async function start(way: Way) {
  if (way === "confirmation") await logIn();
  shopware.requests = [];
  return way === "confirmation" ? "chef" : null;
}

describe.each(steps)("%s, when %s", (way, path) => {
  it.each<[string, () => unknown, number]>([
    ["has no connection", fails(), 502],
    ["answers 500", fails(500), 500],
    ["answers 503 with a page", fails(503, "<h1>Wartung</h1>"), 503],
    ["answers 408", fails(408), 502],
    ["answers 404 with a page", fails(404, "<h1>404</h1>"), 502],
    ["answers 403 with a page", fails(403, "<h1>403</h1>"), 502],
    ["answers a page with status 200", () => "<h1>Wartung</h1>", 502],
    ["answers half", () => Promise.reject(new TypeError("terminated")), 502],
    ["answers without content", () => ({}), 502],
    ["answers nothing", () => undefined, 502],
  ])("%s, says so and changes nothing", async (_name, answer, status) => {
    const person = await start(way);
    shopware.answers[path] = answer;
    // more often than any limit
    for (let i = 0; i < 25; i++) expect(await answerOf(requests[way]())).toEqual({ status, message: OUTAGE });
    expect(await who()).toBe(person);
    shopware.answers = {};
    expect((await logIn()).status).toBe(200);
  });

  it("does not answer, gives up after 20 s", async () => {
    const person = await start(way);
    shopware.answers[path] = never;
    const request = requests[way]();
    await idle();
    await pass(19 * SECOND);
    expect(await answerOf(request)).toBeNull();
    await pass(2 * SECOND);
    expect(await answerOf(request)).toEqual({ status: 504, message: OUTAGE });
    expect(await who()).toBe(person);
  });

  it("has its own limit, says when to try again", async () => {
    const person = await start(way);
    shopware.answers[path] = fails(429, { errors: [{ meta: { parameters: { seconds: 70 } } }] });
    const request = requests[way]();
    const message = "Shopware nimmt gerade keine Anmeldung an. Bitte in 2 Minuten erneut versuchen.";
    expect(await answerOf(request)).toEqual({ status: 429, message });
    expect((await request.done).headers.get("Retry-After")).toBe("70");
    shopware.answers[path] = fails(429, "Too many requests");
    expect((await answerOf(requests[way]()))?.message).toContain("in einer Minute");
    expect(await who()).toBe(person);
  });
});

describe("Shopware refuses", () => {
  const refused = {
    password: { status: 401, message: "Benutzername oder Passwort stimmt nicht" },
    passkey: { status: 401, message: "Dieser Fingerabdruck ist hier nicht bekannt. Bitte mit Passwort anmelden." },
    confirmation: { status: 400, message: "Falsches Passwort" },
  };
  const ways = Object.keys(refused) as (keyof typeof refused)[];

  // a deactivated person gets the same answer as a wrong password
  it.each(ways)("the person (%s)", async (way) => {
    const person = await start(way);
    for (const answer of [WRONG, fails(401), refuses("10")]) {
      shopware.answers[TOKEN] = answer;
      expect(await answerOf(requests[way]())).toEqual(refused[way]);
    }
    expect(await who()).toBe(person);
  });

  it.each(["password", "passkey"] as const)("the person right after the token (%s)", async (way) => {
    shopware.answers[PROFILE] = fails(401);
    expect(await answerOf(requests[way]())).toEqual(refused[way]);
    expect(cookies.size).toBe(0);
  });

  it.each(ways)("this app, not the person (%s)", async (way) => {
    const person = await start(way);
    const message = "Das Backoffice ist bei Shopware nicht richtig eingerichtet. Bitte bei ShopBite melden.";
    const codes = [
      ["4", 401],
      ["5", 400],
      ["14", 400],
      ["FRAMEWORK__API_INVALID_ACCESS_KEY", 403],
    ] as const;
    for (const [code, status] of codes) {
      shopware.answers[TOKEN] = refuses(code, status);
      for (let i = 0; i < 6; i++) expect(await answerOf(requests[way]())).toEqual({ status: 502, message });
    }
    expect(await who()).toBe(person);
  });

  it("a passkey because the plugin does not have them, or they are not configured", async () => {
    const missing = { status: 404, message: "Anmeldung mit Fingerabdruck ist hier nicht eingerichtet" };
    shopware.answers[TOKEN] = refuses("2");
    expect(await answerOf(requests.passkey())).toEqual(missing);
    for (const status of [400, 404]) {
      shopware.answers["/_action/shopbite/passkey/login-options"] = refuses("0", status);
      expect(await answerOf(requests["passkey options"]())).toEqual(missing);
    }
  });

  it.each(["password", "passkey"] as const)("nothing, but the person has no role here (%s)", async (way) => {
    const person = { username: "gast", firstName: "", lastName: "", admin: false, customFields: null, aclRoles: [] };
    shopware.answers[PROFILE] = () => ({ data: person });
    const message = "Dieser Zugang hat keine Rolle für das Backoffice. Bitte beim Management melden.";
    expect(await answerOf(requests[way]())).toEqual({ status: 403, message });
    expect(await who()).toBeNull();
  });
});

describe.each(["password", "passkey"] as const)("the profile cannot be read after the login (%s)", (way) => {
  it.each<[string, () => unknown]>([
    ["no connection", fails()],
    ["500", fails(500)],
    ["429", fails(429)],
    ["404", fails(404)],
    ["403", fails(403)],
    ["a page with status 200", () => "<h1>Wartung</h1>"],
    ["half an answer", () => ({ data: {} })],
    ["never", never],
  ])("%s: not logged in, says so, and takes the token back", async (_name, answer) => {
    shopware.answers[PROFILE] = answer;
    const request = requests[way]();
    await idle();
    await pass(20 * SECOND);
    expect(await answerOf(request)).toEqual({ status: 502, message: HALF_WAY });
    expect(cookies.size).toBe(0);
    await idle();
    // the token of the login is used up, its successor thrown away
    expect([...shopware.refreshTokens.values()].map(({ used }) => used)).toEqual([true, false]);
    shopware.answers = {};
    expect(await answerOf(requests[way]())).toMatchObject({ status: 200 });
    expect(await who()).toBe("chef");
  });

  it("does not touch the login of before", async () => {
    await logIns.password("theke");
    const before = await tokensInBrowser();
    shopware.answers[PROFILE] = fails(503);
    expect(await answerOf(requests[way]())).toMatchObject({ status: 502 });
    shopware.answers = {};
    expect(await tokensInBrowser()).toEqual(before);
    expect(await who()).toBe("theke");
  });
});

describe("the login limit", () => {
  const statuses = async (list: ReturnType<typeof send>[]) =>
    (await Promise.all(list.map((request) => request.done))).map(({ status }) => status);
  const many = (count: number, one: (i: number) => ReturnType<typeof send>) =>
    Array.from({ length: count }, (_, i) => one(i));
  const count = (list: number[], status: number) => list.filter((s) => s === status).length;

  it.each<[string, () => unknown]>([
    ["500", fails(500)],
    ["no connection", fails()],
  ])("does not count parallel attempts that say nothing: %s", async (_name, answer) => {
    shopware.answers[TOKEN] = async () => (await idle(), answer());
    // five at Shopware at once, again and again
    for (let i = 0; i < 6; i++) expect(count(await statuses(many(30, () => requests.password())), 429)).toBe(25);
    expect(asked(TOKEN)).toBe(30);
    shopware.answers = {};
    expect((await logIn()).status).toBe(200);
  });

  it("does not count parallel attempts that hang", async () => {
    shopware.answers[TOKEN] = never;
    for (let i = 0; i < 4; i++) {
      const attempts = many(5, () => requests.password());
      await idle();
      await pass(20 * SECOND);
      for (const attempt of attempts) expect(await answerOf(attempt)).toEqual({ status: 504, message: OUTAGE });
    }
    shopware.answers = {};
    expect((await logIn()).status).toBe(200);
  });

  it("has no place left over after slow, failed, refused and timed out attempts in any mix", async () => {
    await logIn();
    let state = 7;
    const next = (n: number) => (state = (state * 48271) % 2147483647) % n;
    // refused last: from the fifth on nothing gets to Shopware any more
    for (const kinds of [5, 5, 5, 6]) {
      const answers = [never, fails(500), fails(), () => "<h1>Wartung</h1>", checksPassword, WRONG];
      const list = [];
      for (let i = 0; i < 40; i++) {
        const [answer, slow] = [answers[next(kinds)]!, next(2)];
        shopware.answers[TOKEN] = async (body) => (await later(slow * next(20)), answer(body));
        shopware.answers[PROFILE] = next(3) ? fails(503) : never;
        list.push(next(3) ? requests.password("geheim", `name${next(4)}`) : requests.confirmation());
        await pass(next(5));
      }
      expect(running()).toBeGreaterThan(0);
      await pass(20 * SECOND);
      await statuses(list);
      expect(running()).toBe(0);
    }
  });

  it("lets five wrong passwords through, one after the other", async () => {
    shopware.answers[TOKEN] = checksPassword;
    for (let i = 0; i < 5; i++) expect((await answerOf(requests.password(`falsch${i}`)))?.status).toBe(401);
    expect(await answerOf(requests.password())).toEqual({
      status: 429,
      message: "Zu viele Fehlversuche. Bitte in 15 Minuten erneut versuchen.",
    });
    expect(asked(TOKEN)).toBe(5);
  });

  // Each of these logged the same person in on Shopware 6.7.17 (MariaDB 11.8, `utf8mb4_unicode_ci`).
  it.each<[string, string, string]>([
    ["upper case", "chef", "CHEF"],
    ["accents", "chef", "çhéf"],
    ["an accent left out", "müller", "MULLER"],
    ["combining marks", "chef", `che${"\u0301".repeat(50)}f`],
    ["full width letters", "chef", "ＣＨＥＦ"],
    ["letters in circles", "chef", "ⓒⓗⓔⓕ"],
    ["a raised letter", "chef", "cʰef"],
    ["a Roman numeral", "chef", "ⅽhef"],
    ["ß for ss", "strauss", "strauß"],
    ["ss for ß", "strauß", "STRAUSS"],
    ["long s", "strauss", "strauſſ"],
    ["a ligature", "suffix", "suﬃx"],
    ["zero width characters", "chef", "\u200ec\u200bh\u200de\u2060f\ufeff"],
    ["a variation selector", "chef", "c\ufe0fhef"],
    ["control characters", "chef", "\u0001ch\0e\u007f\u0080f\0"],
    ["spaces at the ends", "chef", "  chef \t\n"],
    ["wide spaces at the end", "chef", "chef\u00a0\u2003\u3000"],
    ["spaces before a zero width one", "chef", "chef  \u200b"],
    ["nothing but length", "chef", `chef${"\u200b".repeat(251)}`],
    ["Cyrillic upper case", "мария", "МАРИЯ"],
    ["Katakana for Hiragana", "さくら", "サクラ"],
    ["another emoji", "x😀y", "x😁y"],
  ])("counts another spelling of the same name: %s", async (_kind, name, spelling) => {
    shopware.answers[TOKEN] = checksPassword;
    const wrong = [name, spelling, name, spelling, spelling];
    for (const username of wrong) expect((await requests.password("falsch", username).done).status).toBe(401);
    expect((await requests.password("falsch", name).done).status).toBe(429);
    expect((await requests.password("falsch", spelling).done).status).toBe(429);
    expect(asked(TOKEN)).toBe(5);
  });

  // Shopware did not log these in as each other
  it.each<[string, string, string]>([
    ["ue for ü", "müller", "mueller"],
    ["a space inside", "chef", "ch ef"],
    ["Cyrillic letters that look the same", "chef", "сhеf"],
    ["Cyrillic", "мария", "марія"],
    ["a Hindi vowel sign", "पिता", "पुता"],
    ["Chinese", "山田", "山本"],
    ["an emoji left out", "x😀y", "xy"],
  ])("gives another person their own attempts: %s", async (_kind, name, other) => {
    shopware.answers[TOKEN] = checksPassword;
    for (let i = 0; i < 5; i++) await requests.password("falsch", name).done;
    expect((await requests.password("falsch", name).done).status).toBe(429);
    expect((await requests.password("geheim", other).done).status).toBe(200);
  });

  it("forgets the wrong ones after a right one", async () => {
    shopware.answers[TOKEN] = checksPassword;
    const passwords = ["a", "b", "c", "d", "geheim", "e", "f", "g", "h"];
    const list = [];
    for (const password of passwords) list.push((await requests.password(password).done).status);
    expect(list).toEqual([401, 401, 401, 401, 200, 401, 401, 401, 401]);
  });

  it("does not forget with a right one the attempts that are still running", async () => {
    let answerWrong = () => {};
    const held = new Promise<void>((resolve) => (answerWrong = resolve));
    shopware.answers[TOKEN] = async (body) => {
      if (body.password !== "geheim") await held;
      return checksPassword(body);
    };
    const first = many(4, (i) => requests.password(`falsch${i}`));
    await idle();
    expect((await requests.password().done).status).toBe(200);
    // four are still at Shopware, so there is one place
    const second = many(5, (i) => requests.password(`noch${i}`));
    await idle();
    expect(asked(TOKEN)).toBe(6);
    answerWrong();
    expect(count(await statuses(first), 401)).toBe(4);
    const list = await statuses(second);
    expect([count(list, 401), count(list, 429)]).toEqual([1, 4]);
    expect((await requests.password().done).status).toBe(429);
    expect(running()).toBe(0);
  });

  it("lets five wrong passwords through, sent at once", async () => {
    shopware.answers[TOKEN] = async (body) => (await idle(), checksPassword(body));
    const list = await statuses(many(30, (i) => requests.password(`falsch${i}`)));
    expect([count(list, 401), count(list, 429)]).toEqual([5, 25]);
    expect(asked(TOKEN)).toBe(5);
  });

  it("lets twenty of one address through, sent at once with other names", async () => {
    shopware.answers[TOKEN] = async (body) => (await idle(), checksPassword(body));
    const list = await statuses(many(40, (i) => requests.password("falsch", `name${i}`)));
    expect([count(list, 401), count(list, 429)]).toEqual([20, 20]);
  });

  it.each<[string, (i: number) => string, number]>([
    ["one IPv4 address", () => "192.0.2.7", 20],
    ["it, written as IPv6", (i) => (i % 2 ? "192.0.2.7" : i % 4 ? "::ffff:192.0.2.7" : "::FFFF:C000:0207"), 20],
    ["one IPv6 network", (i) => `2001:db8:1:2:${i + 1}::${i}`, 20],
    ["made-up values", (i) => `made up ${i}`, 20],
    ["other IPv4 addresses", (i) => `192.0.2.${i}`, 40],
    ["other IPv6 networks", (i) => `2001:db8:1:${i}::1`, 40],
  ])("lets so many wrong passwords for other names through from %s", async (_kind, from, allowed) => {
    shopware.answers[TOKEN] = checksPassword;
    const list = [];
    for (let i = 0; i < 40; i++) {
      const body = { username: `name${i}`, password: "falsch" };
      list.push((await send("POST", "/api/auth/login", { body, from: `6.6.6.${i}, ${from(i)}` }).done).status);
    }
    expect([count(list, 401), count(list, 429)]).toEqual([allowed, 40 - allowed]);
  });

  it("lets five of one person in who log in at once, the others a moment later", async () => {
    shopware.answers[TOKEN] = async (body) => (await idle(), checksPassword(body));
    for (let i = 0; i < 3; i++) {
      const list = await statuses(many(30, () => requests.password()));
      expect([count(list, 200), count(list, 429)]).toEqual([5, 25]);
    }
  });

  it("answers one attempt too many at once, without a word about wrong passwords", async () => {
    shopware.answers[TOKEN] = never;
    const running = many(5, () => requests.password());
    await idle();
    const refused = requests.password();
    expect(await answerOf(refused)).toEqual({
      status: 429,
      message: "Gerade laufen schon zu viele Anmeldungen. Bitte in 5 Sekunden erneut versuchen.",
    });
    expect((await refused.done).headers.get("Retry-After")).toBe("5");
    await pass(20 * SECOND);
    expect(await statuses(running)).toEqual([504, 504, 504, 504, 504]);
  });

  const running = () => (globalThis as unknown as { loginLimiter: LoginLimiter }).loginLimiter.size.running;

  it("serves the others while thousands try one name", async () => {
    shopware.answers[TOKEN] = (body) => (body.username === "chef" ? never() : checksPassword(body));
    const flood = many(2000, () => requests.password("falsch"));
    await idle();
    // all but five have their answer already, and Shopware has seen no more than those
    const rest = idle().then(() => null);
    const answered = await Promise.all(flood.map(({ done }) => Promise.race([done, rest])));
    expect(answered.filter((response) => response?.status === 429)).toHaveLength(1995);
    expect(asked(TOKEN)).toBe(5);
    expect((await call("POST", "/api/auth/login", { body: { username: "theke", password: "geheim" } })).status).toBe(
      200,
    );
    expect(asked(TOKEN)).toBe(6);
    await pass(20 * SECOND);
    expect(count(await statuses(flood), 504)).toBe(5);
    expect(running()).toBe(0);
  });

  it("counts the wrong ones among failures, for the login and the confirmation together", async () => {
    await logIn();
    const wrong = [
      requests.password,
      requests.confirmation,
      requests.password,
      requests.confirmation,
      requests.password,
    ];
    for (const attempt of wrong) {
      for (const answer of [fails(500), refuses("4", 401), fails(429)]) {
        shopware.answers[TOKEN] = answer;
        await attempt("falsch").done;
      }
      shopware.answers[TOKEN] = checksPassword;
      expect((await attempt("falsch").done).status).toBeLessThan(402);
    }
    expect((await requests.password().done).status).toBe(429);
    expect((await requests.confirmation().done).status).toBe(429);
  });

  it("gives no answer about a password that Shopware checks too late", async () => {
    for (const password of ["falsch", "geheim"]) {
      let check = () => {};
      shopware.answers[TOKEN] = async (body) => {
        await new Promise<void>((resolve) => (check = resolve));
        return checksPassword(body);
      };
      const attempt = requests.password(password);
      await idle();
      await pass(20 * SECOND);
      check();
      expect(await answerOf(attempt)).toEqual({ status: 504, message: OUTAGE });
    }
    expect(cookies.size).toBe(0);
  });
});

it.each([
  ["Bun", { code: "ECONNRESET", stack: undefined }],
  ["Node", { cause: { code: "UND_ERR_SOCKET" } }],
])("logs an answer that breaks off as an outage (%s)", async (_name, details) => {
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  for (const path of [TOKEN, PROFILE]) {
    warn.mockClear();
    shopware.answers = { [path]: () => Promise.reject(Object.assign(new TypeError("cut off"), details)) };
    expect((await answerOf(requests.password()))?.status).toBe(502);
    expect(warn).toHaveBeenCalledWith("[shopware unreachable]", "TypeError: cut off");
  }
  expect(error).not.toHaveBeenCalled();
});

it("writes the stack of a mistake of ours to the log, not of an outage", async () => {
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  for (const answer of [fails(), fails(500), () => "<h1>Wartung</h1>"])
    for (const path of [TOKEN, PROFILE]) {
      shopware.answers = { [path]: answer };
      expect((await answerOf(requests.password()))?.status).toBeGreaterThanOrEqual(500);
    }
  expect(error).not.toHaveBeenCalled();
  shopware.answers = { [TOKEN]: () => Promise.reject(new TypeError("undefined is not a function")) };
  expect((await answerOf(requests.password()))?.status).toBe(502);
  expect(error).toHaveBeenCalledWith(expect.any(String), expect.stringMatching(/undefined is not a function\n +at /));
  // an error without a stack at least says what it is, and a code of the runtime for a wrong call is no outage
  for (const details of [{ stack: undefined }, { stack: undefined, code: "ERR_INVALID_ARG_TYPE" }]) {
    error.mockClear();
    shopware.answers = { [TOKEN]: () => Promise.reject(Object.assign(new TypeError("no stack"), details)) };
    expect((await answerOf(requests.password()))?.status).toBe(502);
    expect(error).toHaveBeenCalledWith(expect.any(String), "TypeError: no stack");
  }
});

it("a login that gives up late neither replaces a newer one nor comes back after its logout", async () => {
  shopware.answers[TOKEN] = never;
  const old = requests.password();
  await idle();
  shopware.answers = {};
  await pass(SECOND);
  await logIns.password("theke");
  await pass(19 * SECOND);
  expect((await old.done).status).toBe(504);
  expect(await who()).toBe("theke");
  await logOut().arrive();
  await old.arrive();
  expect(await who()).toBeNull();
});
