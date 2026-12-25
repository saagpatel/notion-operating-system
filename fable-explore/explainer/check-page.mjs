// Plays the page itself in a real browser and answers by keyboard. Compile first, then:
//
//   node check-page.mjs [path to a playwright index.mjs]
//
// The repository does not depend on Playwright. Without it this check says so and stops;
// a path that does not work fails.
// Set CHROMIUM to use a test Chromium that is already installed.
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

let chromium;
try {
  ({ chromium } = await import(process.argv[2] ? pathToFileURL(process.argv[2]).href : "playwright"));
} catch {
  if (process.argv[2]) {
    console.log("FAIL: no Playwright at the path you gave");
    process.exit(1);
  }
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
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(url);

  const wrong = { 1: "one page", 2: "Queue", 3: "two pages", 4: "give up and alert", 5: "everything", 6: "duplicates" };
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
    const answer = page.locator(`[data-answer="${wrong[act]}"]`);
    const name = await answer.getAttribute("data-answer");
    check(await page.evaluate(() => document.activeElement === document.querySelector("[data-answer]")), `Act ${act}: the keyboard is taken to the first answer`);
    check((await page.locator("#toggle-controls :enabled, [data-edit-field]:enabled, #sync-button:enabled, #again-button:enabled").count()) === 0, `Act ${act}: only the answers work while the question is open`);
    // Press everything else while the question is open. None of it may change what is asked.
    const seen = () => page.evaluate(() => [...document.querySelectorAll("#simulation .panels, #toggle-controls, #event-log")].map((part) => part.innerHTML).join("|"));
    const before = await seen();
    await page.evaluate(() => {
      for (const part of document.querySelectorAll("#simulation [data-field], #simulation [data-writer], #simulation [data-edit-field], #toggle-controls button, #toggle-controls input, #sync-button, #again-button")) {
        part.click();
        for (const key of ["Enter", " "]) part.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
      }
      for (const chip of document.querySelectorAll("[data-field]")) {
        for (const writer of ["control-tower", "signal-sync"]) {
          chip.dispatchEvent(new DragEvent("dragstart", { bubbles: true }));
          document.querySelector(`[data-writer="${writer}"]`).dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true }));
        }
      }
    });
    if (act === 2) await page.locator('[data-field="Queue"]').tap({ force: true });
    await page.locator(`#act-${act}-tab`).click();
    check((await seen()) === before, `Act ${act}: nothing but an answer changes the open question`);
    check((await page.locator("#beat-copy").textContent()).includes("?"), `Act ${act}: the question is on the page`);
    await answer.focus();
    await page.keyboard.press("Enter");
    const after = await focused(page);
    await page.locator("#reveal").waitFor({ state: "visible", timeout: 20000 });
    check(after === name && (await focused(page)) === name, `Act ${act}: Enter answers and the focus stays on "${name}"`);
    const verdict = await page.locator("#reveal").textContent();
    check(verdict.includes("✗") && !verdict.includes("Correct."), `Act ${act}: "${name}" is marked wrong`);
    check(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `Act ${act}: nothing runs off a phone screen`);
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
  // The right answer is graded right in every act, even with everything else pressed first.
  const answers = { 1: "two pages", 2: "none of them", 3: "one page", 4: "try a blunter write shape", 5: "the two drifted fields", 6: "zero" };
  for (const [act, right] of Object.entries(answers)) {
    await page.locator(`#act-${act}-tab`).click();
    if (act === "1" || act === "3") {
      await page.locator("#next-button").click();
      await page.locator('[data-toggle="drop"]').click();
    } else {
      for (const toggle of await page.locator("#toggle-controls button").all()) await toggle.click();
      if (act === "2") {
        await page.locator('[data-field="PR Status"]').tap();
        const badge = (writer) => page.locator(`[data-writer="${writer}"]`).textContent();
        const moved = (await badge("control-tower")).includes("PR Status") && !(await badge("signal-sync")).includes("PR Status");
        check(moved && (await page.locator('[data-field="PR Status"]').getAttribute("aria-label")).includes("control-tower"), "Act 2: a tap moves a field to the other writer");
        await page.locator("#act-2-tab").click();
        check((await badge("control-tower")).includes("PR Status"), "Act 2: pressing the act you are in keeps your changes");
      }
      if (act === "5") for (const field of ["Review Date", "Notes"]) await page.locator(`[data-edit-field="${field}"]`).click();
    }
    await page.locator("#sync-button").click();
    await page.locator("#next-button:enabled").click({ timeout: 15000 });
    if (act !== "1" && act !== "3") await page.locator("#next-button:enabled").click({ timeout: 15000 });
    await page.locator(`[data-answer="${right}"]`).click();
    await page.locator("#reveal").waitFor({ state: "visible", timeout: 20000 });
    check((await page.locator("#reveal").textContent()).includes("Correct."), `Act ${act}: "${right}" is right, whatever was tried before`);
    await page.locator(`#act-${act}-tab`).click();
    check(await page.locator("#reveal").isVisible(), `Act ${act}: pressing the act you are in keeps the answer on the page`);
  }

  // Walking away from a question, before or after answering, starts clean and leaves no verdict behind.
  for (const answered of [false, true]) {
    for (const way of ["#reset-button", "#act-1-tab"]) {
      await page.locator("#act-6-tab").click();
      await page.locator("#reset-button").click();
      await page.locator("#sync-button").click();
      await page.locator("#next-button:enabled").click({ timeout: 15000 });
      await page.locator("#next-button:enabled").click({ timeout: 15000 });
      if (answered) await page.locator('[data-answer="zero"]').click();
      await page.locator(way).click();
      await page.waitForTimeout(1500);
      const clean = await page.evaluate(() => document.querySelector("#beat-label").textContent.includes("BEAT 1") && document.querySelector("#reveal").hidden && document.querySelector("#prediction").hidden && document.querySelector("#remote-count").textContent === "0 pages");
      check(clean, `${way} leaves act 6's question ${answered ? "while its pass runs" : "unanswered"} and starts clean`);
    }
  }

  // The burst slider always shows what the next run will do.
  await page.locator("#act-6-tab").click();
  await page.locator("[data-burst]").fill("20");
  await page.locator("#reset-button").click();
  const shown = await page.locator("[data-burst]").inputValue();
  await page.locator("#sync-button").click();
  await page.locator("#next-button:enabled").waitFor({ timeout: 15000 });
  check((await page.locator("#remote-count").textContent()) === `${shown} pages`, `Act 6: the slider shows ${shown} after a reset, and the run makes that many pages`);
  await page.locator("[data-burst]").fill("7");
  await page.locator("#sync-button").click();
  await page.locator("#sync-button:enabled").waitFor({ timeout: 15000 });
  check((await page.locator("#remote-count").textContent()) === `${Number(shown) + 7} pages`, "Act 6: a moved slider is what the next run uses");

  // Act 5's buttons do what they say: "dry run again" only reads, and only "live run" writes.
  await page.locator("#act-1-tab").click();
  await page.locator("#act-5-tab").click();
  const main = page.locator("#sync-button");
  const again = page.locator("#again-button");
  const remoteNow = () => page.locator("[data-edit-field] span:nth-child(2)").allTextContents().then(String);
  const run = async (button, kind) => {
    const [label, before] = [await button.textContent(), await remoteNow()];
    await button.focus();
    await page.keyboard.press("Enter");
    await page.locator("#again-button:enabled").waitFor({ timeout: 15000 });
    await page.waitForTimeout(300);
    const newest = await page.locator("#event-log li").first().textContent();
    const wrote = (await remoteNow()) !== before;
    const kept = await page.evaluate(() => ["sync-button", "again-button"].includes(document.activeElement?.id));
    check(label.includes(kind) && newest.includes(`· ${kind}:`) && wrote === (kind === "live run") && kept, `Act 5: "${label}" is a ${kind}${wrote ? " and writes" : " and writes nothing"} (${newest})`);
  };
  await run(main, "dry run");
  check(await main.isDisabled(), "Act 5: no live run when the dry run found no drift");
  await page.locator('[data-edit-field="Queue"]').click();
  check(await main.isDisabled(), "Act 5: no live run on a dry run older than the drift");
  await run(again, "dry run");
  await run(again, "dry run");
  await run(main, "live run");
  check(await main.isDisabled(), "Act 5: a live run uses up its dry run");
  await page.locator('[data-edit-field="Queue"]').click();
  await page.locator('[data-toggle="read"]').click();
  await run(again, "dry run");
  check(await main.isDisabled(), "Act 5: a failed read blocks the live run");
  await page.locator('[data-toggle="read"]').click();
  await run(again, "dry run");
  await run(main, "live run");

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
  route.push(await seek('[data-field="PR Status"]', "Shift+Tab"));
  await page.keyboard.press("Enter");
  route.push(await page.evaluate(() => document.activeElement?.matches('[data-field="PR Status"]')));
  route.push((await page.locator('[data-writer="control-tower"]').textContent()).includes("PR Status"));
  check(route.every(Boolean), `Act 2 from start to end by Tab, Shift+Tab and Enter (${route.map((ok) => (ok ? "ok" : "LOST")).join(", ")})`);

  check(errors.length === 0, `no page errors ${errors.join("; ")}`);

  const plain = await browser.newPage({ javaScriptEnabled: false });
  await plain.goto(url);
  check((await plain.locator(".act-tab:visible, .beat-status:visible, #simulation:visible").count()) === 0, "with scripts off no dead control shows");
  check(await plain.locator(".explainer-noscript").isVisible(), "with scripts off the text explanation shows");
} finally {
  await browser.close();
  server.close();
}
if (failed) process.exitCode = 1;
