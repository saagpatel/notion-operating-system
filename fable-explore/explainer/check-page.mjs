// Plays the page itself with a keyboard, in a real browser. Compile first, then:
//
//   node check-page.mjs [path to a playwright index.mjs]
//
// The repository does not depend on Playwright. Without it this check says so and stops.
// Set CHROMIUM to use a test Chromium that is already installed.
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

let chromium;
try {
  ({ chromium } = await import(process.argv[2] ? pathToFileURL(process.argv[2]).href : "playwright"));
} catch {
  console.log("SKIP: Playwright is not installed here; pass the path to its index.mjs");
  process.exit(0);
}

const types = { html: "text/html", css: "text/css", js: "text/javascript" };
const server = createServer(async (request, response) => {
  const name = request.url === "/" ? "index.html" : request.url.slice(1).split("?")[0];
  try {
    if (!/^(dist\/)?[\w-]+\.(html|css|js)$/.test(name)) throw new Error("not served");
    const body = await readFile(new URL(name, import.meta.url));
    response.writeHead(200, { "content-type": `${types[name.split(".").pop()]}; charset=utf-8` }).end(body);
  } catch {
    response.writeHead(404).end();
  }
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const url = `http://127.0.0.1:${server.address().port}/`;

// Never a person's own Chrome, and never their keychain.
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM, args: ["--use-mock-keychain", "--password-store=basic"] });
let failed = 0;
const check = (ok, message) => {
  console.log(`${ok ? "PASS" : "FAIL"}: ${message}`);
  if (!ok) failed += 1;
};
const focused = (page) => page.evaluate(() => document.activeElement?.getAttribute("data-answer") ?? document.activeElement?.id ?? "");

try {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(url);

  for (const act of [1, 2, 3, 4, 5, 6]) {
    await page.locator(`#act-${act}-tab`).click();
    const next = page.locator("#next-button");
    if (act === 1 || act === 3) {
      await next.click();
      await page.locator('[data-toggle="drop"]').click();
      await page.locator("#sync-button").click();
    } else {
      await page.locator("#sync-button").click();
      await next.click({ timeout: 15000 });
    }
    await next.click({ timeout: 15000 });
    const answer = page.locator("[data-answer]").first();
    const name = await answer.getAttribute("data-answer");
    check((await focused(page)) === name, `Act ${act}: the keyboard is taken to the first answer`);
    check((await page.locator("#toggle-controls :enabled, [data-edit-field]:enabled, #sync-button:enabled, #again-button:enabled").count()) === 0, `Act ${act}: only the answers work while the question is open`);
    await page.keyboard.press("Enter");
    const after = await focused(page);
    await page.locator("#reveal").waitFor({ state: "visible", timeout: 20000 });
    check(after === name && (await focused(page)) === name, `Act ${act}: Enter answers and the focus stays on "${name}"`);
    if (act === 2) {
      const chip = page.locator('[data-field="Queue"]');
      await chip.focus();
      await page.keyboard.press("Enter");
      check((await page.locator('[data-writer="signal-sync"]').textContent()).includes("Queue"), "Act 2: the badge follows a field that moved");
      check(await page.locator("#reveal").isVisible(), "Act 2: moving a field keeps the answer on the page");
      check((await page.locator(".field-chip.manual[tabindex], .field-chip.manual[role]").count()) === 0, "Act 2: Notes is not a button");
      await next.click();
      check((await page.locator("#beat-label").textContent()).includes("BEAT 1"), "Act 2: the act starts again");
    }
  }
  // The whole of act 2 by Tab, Shift+Tab and Enter alone, from the top of a fresh page.
  await page.reload();
  const seek = async (what, key = "Tab") => {
    for (let step = 0; step < 60; step += 1) {
      await page.keyboard.press(key);
      if (await page.evaluate((selector) => document.activeElement?.matches(selector), what)) return true;
    }
    return false;
  };
  const route = [];
  route.push(await seek("#act-2-tab"));
  await page.keyboard.press("Enter");
  route.push(await seek("#sync-button"));
  await page.keyboard.press("Enter");
  await page.locator("#next-button:enabled").waitFor({ timeout: 15000 });
  route.push(await page.evaluate(() => document.activeElement?.id === "sync-button"));
  route.push(await seek("#next-button"));
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  route.push(await page.evaluate(() => document.activeElement?.matches("[data-answer]")));
  route.push(await seek('[data-answer="none of them"]'));
  await page.keyboard.press("Enter");
  await page.locator("#reveal").waitFor({ state: "visible", timeout: 20000 });
  route.push((await page.locator("#reveal").textContent()).includes("Correct."));
  route.push(await seek('[data-field="Freshness"]', "Shift+Tab"));
  await page.keyboard.press("Enter");
  route.push(await page.evaluate(() => document.activeElement?.matches('[data-field="Freshness"]')));
  route.push((await page.locator('[data-writer="control-tower"]').textContent()).includes("Freshness"));
  check(route.every(Boolean), `Act 2 from start to end by Tab, Shift+Tab and Enter (${route.map((ok) => (ok ? "ok" : "LOST")).join(", ")})`);

  check(errors.length === 0, `no page errors ${errors.join("; ")}`);
  check(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "nothing runs off a phone screen");

  const plain = await browser.newPage({ javaScriptEnabled: false });
  await plain.goto(url);
  check((await plain.locator(".act-tab:visible, .beat-status:visible, #simulation:visible").count()) === 0, "with scripts off no dead control shows");
  check(await plain.locator(".explainer-noscript").isVisible(), "with scripts off the text explanation shows");
} finally {
  await browser.close();
  server.close();
}
if (failed) process.exitCode = 1;
