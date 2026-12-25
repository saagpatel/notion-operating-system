// Headless verification for every storyboard act. The reducer is driven with
// caller-supplied ticks so these checks never depend on a wall clock or RNG.
import {
  createFocusedState,
  createInitialState,
  setDropOneAck,
  setAct4Obstacle,
  setReadFailure,
  handEditField,
  setBurstSize,
  setAct6Toggle,
  beginSync,
  beginDryRun,
  beginLiveRun,
  runTicks,
  isIdle,
  duplicateRemoteIds,
  moveFieldOwnership,
  predictionScene,
  outcomeOf,
  ownedBy,
  killProcess,
  step,
} from "./dist/explainer.js";

function assert(condition, message) {
  if (!condition) {
    console.error(`FAIL: ${message}`);
    process.exitCode = 1;
  }
}

function settle(state) {
  const settled = runTicks(state, state.lastTick + 1, state.lastTick + 200);
  if (!isIdle(settled)) throw new Error("simulation did not settle within 200 ticks");
  return settled;
}

function droppedAckThenRetry(act) {
  let state = createFocusedState(act);
  state = setDropOneAck(state, true);
  state = beginSync(state);
  state = settle(state);
  state = beginSync(state);
  return settle(state);
}

// --- Act 1: naive sync has no key check, so the retry appends a second page. ---
{
  const state = droppedAckThenRetry(1);
  const duplicates = duplicateRemoteIds(state);
  assert(state.remote.length === 2, `Act 1 expected 2 remote rows, got ${state.remote.length}`);
  assert(duplicates.size === 2, `Act 1 expected both rows flagged as duplicates, got ${duplicates.size}`);
  if (state.remote.length === 2 && duplicates.size === 2) console.log("PASS: Act 1 duplicate after dropped ack + retry");
}

// --- Act 2: ownership partitions writes; the manual field stays untouched. ---
{
  let state = createInitialState(2);
  state = settle(beginSync(state));
  const owned = state.fields.filter((field) => field.owner !== "manual");
  const notes = state.fields.find((field) => field.name === "Notes");
  assert(owned.every((field) => field.local === field.remote), "Act 2 expected owned fields to converge");
  assert(notes?.remote === "Operator note", "Act 2 expected the manual Notes field to remain untouched");
  if (owned.every((field) => field.local === field.remote) && notes?.remote === "Operator note") console.log("PASS: Act 2 ownership partitions fields without touching Notes");
}

// --- Act 3: query-by-key means the retry recovers instead of re-creating. ---
{
  const state = droppedAckThenRetry(3);
  const duplicates = duplicateRemoteIds(state);
  const row = state.outbox[0];
  assert(state.remote.length === 1, `Act 3 expected 1 remote row, got ${state.remote.length}`);
  assert(duplicates.size === 0, `Act 3 expected no duplicates, got ${duplicates.size}`);
  assert(Boolean(row.receipt), "Act 3 expected the outbox row to have a receipt written back");
  assert(row.status === "recovered", `Act 3 expected row status \"recovered\", got ${row.status}`);
  if (state.remote.length === 1 && duplicates.size === 0 && row.receipt && row.status === "recovered") console.log("PASS: Act 3 convergence + receipt after dropped ack + retry");
}

// --- Act 4: the firewall path descends to the anchored insert rung. ---
{
  let markers = settle(beginSync(setAct4Obstacle(createInitialState(4), "markersCorrupted", true)));
  assert(markers.ladder.resolved === 3, `Act 4 markers expected rung 3 to resolve, got ${markers.ladder.resolved}`);
  assert(markers.sections.every((section) => !section.markersIntact), "Act 4 markers expected the page markers to be visibly corrupted");

  let firewall = settle(beginSync(setAct4Obstacle(createInitialState(4), "firewallBlocks", true)));
  assert(firewall.ladder.resolved === 4, `Act 4 firewall expected rung 4 to resolve, got ${firewall.ladder.resolved}`);
  assert(firewall.ladder.active === 4, `Act 4 firewall expected rung 4 active, got ${firewall.ladder.active}`);
  assert(firewall.events.some((entry) => entry.text.includes("403")), "Act 4 expected the WAF 403 event");

  let transport = settle(beginSync(setAct4Obstacle(createInitialState(4), "transportError", true)));
  assert(transport.ladder.resolved === 5, `Act 4 transport expected rung 5 to resolve, got ${transport.ladder.resolved}`);
  assert(transport.events.some((entry) => entry.text.includes("read_back_converged")), "Act 4 expected read-back convergence");
  if (markers.ladder.resolved === 3 && firewall.ladder.resolved === 4 && transport.ladder.resolved === 5) console.log("PASS: Act 4 markers, firewall, and transport paths descend the ladder");
}

// --- Act 5: dry run names owned drift, then live run patches only that drift. ---
{
  let state = createInitialState(5);
  state = handEditField(state, "Queue");
  state = handEditField(state, "Review Date");
  state = handEditField(state, "Notes");
  state = settle(beginSync(state));
  const drifted = state.dryRun.drifted;
  assert(drifted.length === 2, `Act 5 expected 2 owned drifted fields, got ${drifted.length}`);
  assert(state.dryRun.failures === 0, "Act 5 expected a clean preflight");
  assert(state.fields.find((field) => field.name === "Notes")?.remote.includes("hand edit"), "Act 5 expected manual Notes to remain hand-edited");
  state = settle(beginSync(state));
  assert(state.driftCount === 0, `Act 5 expected zero remaining drift, got ${state.driftCount}`);
  assert(state.fields.filter((field) => field.owner !== "manual").every((field) => field.local === field.remote), "Act 5 expected owned fields to converge after live run");
  if (drifted.length === 2 && state.driftCount === 0) console.log("PASS: Act 5 dry run gates surgical drift repair");

  let broken = createInitialState(5);
  broken = handEditField(broken, "Queue");
  broken = setReadFailure(broken, true);
  broken = settle(beginSync(broken));
  const blocked = beginSync(broken);
  assert(broken.dryRun.failures === 1, "Act 5 expected the failed preflight to record one read failure");
  assert(blocked.operations.length === 0 && !blocked.specialReady, "Act 5 expected the failed preflight to block live writes");
}

// --- Act 6: the sandbox keeps key-routed burst rows duplicate-free. ---
{
  let state = createInitialState(6);
  state = setBurstSize(state, 4);
  state = setAct6Toggle(state, "renameRemote", true);
  state = setAct6Toggle(state, "chaos", true);
  state = settle(beginSync(state));
  assert(state.pagesCreated === 4, `Act 6 expected 4 created pages, got ${state.pagesCreated}`);
  assert(duplicateRemoteIds(state).size === 0, "Act 6 expected zero duplicate page ids");
  assert(state.unrouted === 1, `Act 6 expected one unrouted row, got ${state.unrouted}`);
  assert(state.recovered === 4, `Act 6 expected deterministic ack recovery for 4 rows, got ${state.recovered}`);
  if (state.pagesCreated === 4 && duplicateRemoteIds(state).size === 0 && state.unrouted === 1) console.log("PASS: Act 6 burst keeps duplicates at zero while exposing unrouted work");
}

{
  // The stylesheet marks the chosen act by the same attribute the page sets on it.
  const { readFileSync } = await import("node:fs");
  const read = (name) => readFileSync(new URL(name, import.meta.url), "utf8");
  for (const name of ["dist/explainer.js", "index.html"]) assert(!/\u2014|\\u2014|&mdash;|&#8212;|&#x2014;/i.test(read(name)), `${name} has an em dash`);
  const states = [...read("styles.css").matchAll(/\.act-tab\[([\w-]+)="true"\]/g)].map((match) => match[1]);
  const sets = read("src/explainer.ts").match(/tab\.setAttribute\("([\w-]+)"/)?.[1];
  const starts = read("index.html").match(/class="act-tab"[^>]*?([\w-]+)="true"/)?.[1];
  const agree = states.length > 0 && states.every((name) => name === sets) && starts === sets;
  assert(agree, `The chosen act is set by ${sets}, starts as ${starts} and is styled by ${states}`);
  if (agree) console.log("PASS: the chosen act is highlighted by the attribute the page sets");
}

// --- Act 2: ownership moves only while nobody writes, and never for a person's field. ---
{
  const start = createInitialState(2);
  const owner = (state, name) => state.fields.find((field) => field.name === name)?.owner;
  const running = moveFieldOwnership(beginSync(start), "PR Status", "control-tower");
  const wrote = settle(running).events.filter((entry) => entry.text.includes("patched PR Status")).map((entry) => entry.text);
  assert(owner(running, "PR Status") === "signal-sync", "Act 2 let a field move while its patch was queued");
  assert(wrote.length === 1 && wrote[0].startsWith("signal-sync"), `Act 2 expected the owner to write PR Status, got ${wrote}`);
  const moved = moveFieldOwnership(start, "Queue", "signal-sync");
  assert(ownedBy(moved, "signal-sync").includes("Queue") && !ownedBy(moved, "control-tower").includes("Queue"), "Act 2 badges do not follow the owners");
  assert(owner(moveFieldOwnership(start, "Notes", "signal-sync"), "Notes") === "manual", "Act 2 let a bot take Notes");
  if (!process.exitCode) console.log("PASS: Act 2 moves ownership only while idle, and never Notes");
}

// --- Act 3: a kill leaves nothing on the wire, at any moment it is allowed. ---
{
  let kills = 0;
  let state = beginSync(settle(beginSync(setDropOneAck(createInitialState(3), true))));
  while (!isIdle(state)) {
    const stopped = killProcess(state);
    if (stopped.halted) {
      kills += 1;
      assert(isIdle(stopped) && !stopped.transitions.some((motion) => motion.kind === "query"), `Act 3 left a lookup on the wire at tick ${state.lastTick}`);
    }
    state = step(state, state.lastTick + 1);
  }
  assert(kills > 0, "Act 3 never allowed a kill");
  if (!process.exitCode) console.log("PASS: a kill in act 3 leaves no lookup on the wire");
}

// --- Every question has one scene, and the answer is read from the record that scene leaves. ---
{
  const answers = { 1: "two pages", 2: "none of them", 3: "one page", 4: "try a blunter write shape", 5: "the two drifted fields", 6: "zero" };
  for (const [act, answer] of Object.entries(answers)) {
    const scene = predictionScene(Number(act));
    assert(isIdle(scene), `Act ${act} asks while its scene is still moving`);
    const settled = settle(beginSync(scene));
    assert(outcomeOf(settled) === answer, `Act ${act} expected "${answer}", the record says "${outcomeOf(settled)}"`);
    if (act === "1") assert(settled.remote.length === 2, "Act 1 says two pages but REMOTE disagrees");
    if (act === "5") {
      const wrote = settled.fields.filter((field) => field.remote !== scene.fields.find((before) => before.name === field.name).remote).map((field) => field.name);
      assert(wrote.join() === "Queue,PR Status", `Act 5 says two fields were written, the pass wrote ${wrote}`);
    }
  }
  // The verdict follows the record, not the script.
  const lostTwice = settle(beginSync(setDropOneAck(predictionScene(1), true)));
  assert(outcomeOf(lostTwice) === "two pages" && !lostTwice.outbox[0].receipt, "Act 1 needs a receipt before it can count pages");
  assert(outcomeOf(settle(beginSync(lostTwice))) === "3 pages", "Act 1 calls three pages something else");
  const blocked = settle(beginSync(settle(beginSync(setReadFailure(handEditField(createInitialState(5), "Queue"), true)))));
  assert(outcomeOf(blocked) === "nothing", `Act 5 graded a blocked live pass as "${outcomeOf(blocked)}"`);
  if (!process.exitCode) console.log("PASS: every question has its own scene, and its answer comes from the record");
}

// --- Act 4: the log names what stopped a rung, and only a refused rung is struck out. ---
{
  const kinds = ["markersCorrupted", "firewallBlocks", "transportError"];
  for (let mask = 0; mask < 8; mask += 1) {
    const on = kinds.filter((_, index) => mask & (1 << index));
    const { ladder, events } = settle(beginSync(on.reduce((state, kind) => setAct4Obstacle(state, kind, true), createInitialState(4))));
    const log = events.filter((entry) => entry.tick > 0).map((entry) => entry.text).join(" | ");
    const markers = on.includes("markersCorrupted");
    const firewall = on.includes("firewallBlocks");
    const struck = firewall ? "2,3" : markers ? "2" : "";
    assert(ladder.failed.join() === struck, `Act 4 with [${on}] struck out rungs [${ladder.failed}], expected [${struck}]`);
    assert(ladder.failed.every((rung) => rung < ladder.resolved), `Act 4 with [${on}] struck out the rung that worked`);
    if (firewall && !markers) assert(log.includes("swap: blocked by the firewall") && !log.includes("trustworthy"), `Act 4 with [${on}] blames the markers: ${log}`);
  }
  if (!process.exitCode) console.log("PASS: Act 4 strikes out only refused rungs, under every mix of obstacles");
}

// --- Act 5: a dry run never writes. A live run says so, and needs a clean dry run that found work. ---
{
  const remote = (state) => JSON.stringify(state.fields.map((field) => field.remote));
  const newest = (state) => state.events[0].text;
  const start = createInitialState(5);
  const drift = handEditField(start, "Queue");
  const dry = settle(beginDryRun(drift));
  const failed = settle(beginDryRun(setReadFailure(drift, true)));
  const live = settle(beginLiveRun(dry));
  const states = { start, drift, dry, "dry with no drift": settle(beginDryRun(start)), failed, "failure cleared": setReadFailure(failed, false), live, "edited after live": handEditField(live, "Queue") };
  for (const [name, state] of Object.entries(states)) {
    const after = settle(beginDryRun(state));
    assert(remote(after) === remote(state), `Act 5: a dry run after "${name}" wrote to REMOTE`);
    assert(newest(after).startsWith("dry run"), `Act 5: a dry run after "${name}" logged "${newest(after)}"`);
    const tried = settle(beginLiveRun(state));
    if (name === "dry") assert(newest(tried).startsWith("live run: patched 1") && remote(tried) !== remote(state), "Act 5: a ready live run did not write and say so");
    else assert(remote(tried) === remote(state) && tried.pass === state.pass, `Act 5: a live run started after "${name}"`);
  }
  const cleared = settle(beginLiveRun(settle(beginDryRun(states["failure cleared"]))));
  assert(newest(cleared).startsWith("live run: patched 1"), "Act 5: a cleared failure still blocks the live run after a new dry run");
  if (!process.exitCode) console.log("PASS: Act 5 a dry run never writes, and a live run needs work and says so");
}

// --- Act 6: the counts come from rows that really were sent again. ---
{
  let state = setAct6Toggle(createInitialState(6), "chaos", true);
  const seen = [];
  for (let run = 0; run < 3; run += 1) {
    state = settle(beginSync(state));
    seen.push(state.events[0].text);
  }
  assert(seen[0].endsWith("recovered 3") && seen[1].endsWith("bounced 1"), `Act 6 lines do not count the key hits: ${seen}`);
  assert(state.remote.length === 9 && duplicateRemoteIds(state).size === 0, `Act 6 expected 9 pages and no duplicates, got ${state.remote.length}`);
  assert(predictionScene(6).toggles.chaos, "Act 6 asks its question with no failure on");
  if (!process.exitCode) console.log("PASS: Act 6 sends rows again, and the key check catches each one");
}

if (process.exitCode) console.error("one or more checks failed");
