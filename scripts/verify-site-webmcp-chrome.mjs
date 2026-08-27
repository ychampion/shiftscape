/* global process, crypto, setTimeout, fetch, document, performance, URL */

import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { access, mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { chromium } from "@playwright/test";

if (process.platform === "linux" && process.env.SHIFTSCAPE_XVFB_ACTIVE !== "1") {
  const launched = spawnSync(
    "xvfb-run",
    [
      "-a",
      "-s",
      "-screen 0 1440x1024x24 -ac +extension GLX +render -noreset",
      process.execPath,
      fileURLToPath(import.meta.url),
      ...process.argv.slice(2),
    ],
    {
      stdio: "inherit",
      env: { ...process.env, SHIFTSCAPE_XVFB_ACTIVE: "1" },
    },
  );
  if (launched.error) throw launched.error;
  process.exit(launched.status ?? 1);
}

const EXPECTED_TOOLS = [
  "ask_field_question",
  "create_pour_proposal",
  "focus_rehearsal_event",
  "inspect_movement_graph",
  "read_shift_briefing",
  "read_site_state",
  "request_plan_review",
  "revise_pour_proposal",
  "run_pour_rehearsal",
  "run_robustness_rehearsal",
  "undo_agent_change",
];

async function availableLoopbackPort() {
  const server = createServer();
  const port = await new Promise((resolvePromise, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (address === null || typeof address === "string") {
        reject(new Error("Could not allocate an isolated native WebMCP port."));
        return;
      }
      resolvePromise(address.port);
    });
  });
  await new Promise((resolvePromise, reject) => {
    server.close((error) => (error ? reject(error) : resolvePromise()));
  });
  return port;
}

const localServerPort = process.env.SHIFTSCAPE_WEBMCP_URL
  ? undefined
  : await availableLoopbackPort();
const baseUrl = process.env.SHIFTSCAPE_WEBMCP_URL ?? `http://127.0.0.1:${String(localServerPort)}`;
const expectedChromeMajor = Number(process.env.SHIFTSCAPE_EXPECTED_CHROME_MAJOR ?? "151");
const maximumGoldenPathInteractionMilliseconds = Number(
  process.env.SHIFTSCAPE_WEBMCP_MAX_INTERACTION_MS ?? "150000",
);
assert(
  Number.isFinite(maximumGoldenPathInteractionMilliseconds) &&
    maximumGoldenPathInteractionMilliseconds > 0,
  "SHIFTSCAPE_WEBMCP_MAX_INTERACTION_MS must be a positive number",
);
const outputDirectory = resolve(
  process.env.SHIFTSCAPE_WEBMCP_OUTPUT_DIR ?? "test-results/chrome-webmcp-native",
);
const defaultNativeScreenshotNames = new Set([
  "native-01-opening-baseline",
  "native-05-agent-companion-synchronized",
  "native-08-operational-robustness",
  "native-10-unsupported-browser",
]);
const captureEveryNativeState = process.env.SHIFTSCAPE_WEBMCP_CAPTURE_ALL === "1";
const outputLengths = {};
const toolDurations = {};
const screenshots = [];
let screenshotCaptureMilliseconds = 0;
let verificationProbeMilliseconds = 0;
let devServer;
let serverLog = "";

function operationId(label) {
  return `chrome-${label}-${crypto.randomUUID()}`;
}

const openingHybridEdges = [
  "edge-a-enter",
  "edge-a-north",
  "edge-a-upper-east",
  "edge-a-drop",
  "edge-a-service-in",
  "edge-b-service-out",
  "edge-b-return-north",
  "edge-b-return-east",
  "edge-b-exit",
];

const recoveredGateAEdges = [
  "edge-a-enter",
  "edge-a-north",
  "edge-a-upper-east",
  "edge-a-drop",
  "edge-a-service-in",
  "edge-a-service-out",
  "edge-a-west",
  "edge-a-return-south",
  "edge-a-exit",
];

function openingHybridMovements() {
  return [1_800, 2_304, 2_808, 3_312, 3_816, 4_320, 4_824, 5_328].map((arrival, index) => ({
    truck_id: `truck-0${index + 1}`,
    edge_ids: openingHybridEdges,
    scheduled_arrival_second: arrival,
  }));
}

function recoveredChanges() {
  return Array.from({ length: 8 }, (_, index) => ({
    kind: "reroute_truck",
    truck_id: `truck-0${index + 1}`,
    edge_ids: recoveredGateAEdges,
  }));
}

async function waitFor(check, message, timeoutMilliseconds = 20_000) {
  const startedAt = Date.now();
  let latestError;
  while (Date.now() - startedAt < timeoutMilliseconds) {
    try {
      const value = await check();
      if (value) return value;
    } catch (error) {
      latestError = error;
    }
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 100));
  }
  throw new Error(`${message}${latestError ? `: ${String(latestError)}` : ""}`);
}

async function waitForServer() {
  await waitFor(
    async () => {
      const response = await fetch(`${baseUrl}/api/health`);
      return response.ok;
    },
    `Shiftscape did not become ready at ${baseUrl}`,
    120_000,
  );
}

async function startServerIfNeeded() {
  if (process.env.SHIFTSCAPE_WEBMCP_URL) {
    await waitForServer();
    return;
  }
  assert(localServerPort !== undefined);

  devServer = spawn(
    process.execPath,
    [
      resolve("node_modules/vite/bin/vite.js"),
      "--host",
      "127.0.0.1",
      "--port",
      String(localServerPort),
      "--strictPort",
    ],
    {
      cwd: process.cwd(),
      env: process.env,
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  const collect = (chunk) => {
    serverLog = `${serverLog}${String(chunk)}`.slice(-20_000);
  };
  devServer.stdout?.on("data", collect);
  devServer.stderr?.on("data", collect);
  await waitForServer();
}

async function stopServer() {
  if (!devServer || devServer.exitCode !== null) return;
  devServer.kill("SIGTERM");
  await Promise.race([
    new Promise((resolvePromise) => devServer.once("exit", resolvePromise)),
    new Promise((resolvePromise) => setTimeout(resolvePromise, 5_000)),
  ]);
}

async function chromeExecutable() {
  const executable = process.env.SHIFTSCAPE_CHROME_EXECUTABLE ?? chromium.executablePath();
  await access(executable);
  return executable;
}

async function closeBrowser(browser) {
  await Promise.allSettled(browser.contexts().map((context) => context.close()));
  await browser.close();
}

function parseJsonResult(raw) {
  let value = raw;
  for (let depth = 0; depth < 2 && typeof value === "string"; depth += 1) {
    value = JSON.parse(value);
  }
  assert(value !== null && typeof value === "object" && !Array.isArray(value));
  return value;
}

async function screenshot(page, name) {
  if (!captureEveryNativeState && !defaultNativeScreenshotNames.has(name)) return;
  const path = resolve(outputDirectory, `${name}.png`);
  const startedAt = performance.now();
  await page.screenshot({ path, fullPage: true, animations: "disabled" });
  screenshotCaptureMilliseconds += performance.now() - startedAt;
  screenshots.push(path);
}

async function selectSiteObject(page, label) {
  const index = page.locator("details.site-object-index");
  if (!(await index.evaluate((element) => element.open))) await index.locator("summary").click();
  await index
    .getByRole("button", { name: new RegExp(label, "i") })
    .first()
    .click();
}

async function getTools(page) {
  return page.evaluate(async () => {
    const modelContext = document.modelContext;
    if (!modelContext || typeof modelContext.getTools !== "function") {
      throw new Error("document.modelContext.getTools is unavailable");
    }
    return (await modelContext.getTools()).map((tool) => ({
      name: tool.name,
      title: tool.title,
      description: tool.description,
      inputSchema: tool.inputSchema,
      origin: tool.origin,
      annotations: tool.annotations,
    }));
  });
}

async function executeTool(page, name, input) {
  const startedAt = performance.now();
  const raw = await page.evaluate(
    async ({ toolName, toolInput }) => {
      const modelContext = document.modelContext;
      if (!modelContext || typeof modelContext.getTools !== "function") {
        throw new Error("document.modelContext.getTools is unavailable");
      }
      if (typeof modelContext.executeTool !== "function") {
        throw new Error("document.modelContext.executeTool is unavailable");
      }
      const tool = (await modelContext.getTools()).find((entry) => entry.name === toolName);
      if (!tool) throw new Error(`${toolName} is not registered`);
      return modelContext.executeTool(tool, JSON.stringify(toolInput));
    },
    { toolName: name, toolInput: input },
  );
  const executedAt = performance.now();

  const result = parseJsonResult(raw);
  const outputLength = JSON.stringify(result).length;
  outputLengths[name] = Math.max(outputLengths[name] ?? 0, outputLength);
  assert(outputLength <= 1_500, `${name} returned ${outputLength} characters`);
  assert.equal(typeof result.summary, "string", `${name} must return a compact summary`);

  await waitFor(
    () =>
      page
        .locator(".ss-visually-hidden[role='status']")
        .textContent()
        .then((text) => text?.includes(result.summary)),
    `${name} did not visibly settle in the product UI`,
  );
  const settledAt = performance.now();
  (toolDurations[name] ??= []).push({
    execution_ms: Math.round(executedAt - startedAt),
    visible_settle_ms: Math.round(settledAt - executedAt),
    total_ms: Math.round(settledAt - startedAt),
  });
  return result;
}

async function fullContext(page, room) {
  const startedAt = performance.now();
  const capability = await page.evaluate(
    (roomId) => globalThis.localStorage.getItem(`shiftscape.human-capability.${roomId}`),
    room,
  );
  assert.match(capability ?? "", /^[a-f0-9]{64}$/);
  const response = await page.request.get(
    `${baseUrl}/api/site-rooms/${encodeURIComponent(room)}/context/full`,
    { headers: { "X-Shiftscape-Human-Capability": capability } },
  );
  assert(response.ok(), `Full context failed: ${response.status()} ${await response.text()}`);
  const payload = await response.json();
  assert.equal(payload.ok, true);
  assert(payload.context);
  verificationProbeMilliseconds += performance.now() - startedAt;
  return payload.context;
}

async function openProvisionedRoom(page) {
  const response = await page.goto(`${baseUrl}/`, { waitUntil: "networkidle" });
  assert(response?.ok(), `Product navigation failed: ${response?.status() ?? "no response"}`);
  await page
    .getByText(/Riverside Medical Center/i)
    .first()
    .waitFor();
  await page.locator(".site-workspace canvas").waitFor();

  const room = new URL(page.url()).searchParams.get("room");
  assert.match(
    room ?? "",
    /^room-[a-f0-9]{32}\.[a-f0-9]{32}\.[a-f0-9]{32}$/,
    "Base navigation did not provision a signed room handle",
  );
  const capability = await page.evaluate(
    (roomId) => globalThis.localStorage.getItem(`shiftscape.human-capability.${roomId}`),
    room,
  );
  assert.match(capability ?? "", /^[a-f0-9]{64}$/, "Provisioning did not persist human authority");

  return { response, room };
}

async function openInspector(page) {
  const summary = page.locator("details.ss-webmcp > summary");
  if (!(await summary.evaluate((element) => element.parentElement.open))) await summary.click();
  await page.getByRole("button", { name: "Inspect tools" }).click();
  await page.getByRole("dialog", { name: "Tool & audit inspector" }).waitFor();
}

async function verifyAgentUndo(browser, pageErrors) {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 1024 },
    reducedMotion: "reduce",
  });
  const page = await context.newPage();
  page.on("pageerror", (error) => pageErrors.push(error.message));
  try {
    const { room } = await openProvisionedRoom(page);
    await waitFor(async () => {
      const candidate = await getTools(page);
      return candidate.length === EXPECTED_TOOLS.length ? candidate : undefined;
    }, "Chrome did not register the undo-room tool surface");

    const created = await executeTool(page, "create_pour_proposal", {
      operation_id: operationId("undo-create"),
      expected_world_revision: 12,
      expected_plan_revision: 4,
      title: "Withdrawable composed planning branch",
      reason: "Verify exact agent compensation before any human field or approval event.",
      movements: openingHybridMovements(),
      rationale: ["Compose a cross-site route from server-owned directed graph edges."],
      uncertainties: [],
    });
    assert.equal(created.ok, true);

    const current = await executeTool(page, "read_site_state", { include: ["activity"] });
    assert.equal(current.latest_reversible_change?.agent_undo_allowed, true);
    const undone = await executeTool(page, "undo_agent_change", {
      operation_id: operationId("undo-agent-change"),
      expected_world_revision: 12,
      expected_plan_revision: 5,
      proposal_id: created.proposal_id,
      target_change_id: current.latest_reversible_change.activity_id,
      reason: "Withdraw the isolated unreviewed ghost proposal.",
    });
    assert.deepEqual(
      {
        ok: undone.ok,
        world_revision: undone.world_revision,
        plan_revision: undone.plan_revision,
        approved: undone.approved,
      },
      { ok: true, world_revision: 12, plan_revision: 6, approved: false },
    );
    assert.equal((await fullContext(page, room)).approved, false);
  } finally {
    await context.close();
  }
}

async function verifyUnsupportedBrowser(executable) {
  const browser = await chromium.launch({
    executablePath: executable,
    headless: false,
    args: ["--enable-unsafe-swiftshader", "--use-angle=swiftshader-webgl"],
  });
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1024 } });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await openProvisionedRoom(page);
    const nativeSupport = await page.evaluate(
      () => typeof document.modelContext?.registerTool === "function",
    );
    assert.equal(nativeSupport, false, "WebMCP unexpectedly enabled without the testing flag");
    const webMcpSummary = page.locator("details.ss-webmcp > summary");
    await webMcpSummary.waitFor();
    assert.match(
      (await webMcpSummary.textContent()) ?? "",
      /Unavailable|Unsupported|Browser support/i,
    );
    await webMcpSummary.click();
    await page.getByText("Browser support required").waitFor();
    await screenshot(page, "native-10-unsupported-browser");
  } finally {
    await closeBrowser(browser);
  }
}

async function verifyNativeWebMcp() {
  await mkdir(outputDirectory, { recursive: true });
  await startServerIfNeeded();
  const executable = await chromeExecutable();
  const executableVersion = spawnSync(executable, ["--version"], {
    encoding: "utf8",
  }).stdout.trim();
  const browser = await chromium.launch({
    executablePath: executable,
    headless: false,
    args: [
      "--enable-features=WebMCPTesting",
      "--enable-unsafe-swiftshader",
      "--use-angle=swiftshader-webgl",
    ],
  });
  const pageErrors = [];

  try {
    const version = browser.version();
    assert.equal(
      Number(version.split(".")[0]),
      expectedChromeMajor,
      `Expected Chrome ${expectedChromeMajor}, received ${version}`,
    );

    const context = await browser.newContext({
      viewport: { width: 1440, height: 1024 },
      reducedMotion: "reduce",
    });
    const page = await context.newPage();
    page.on("pageerror", (error) => pageErrors.push(error.message));
    const { response, room } = await openProvisionedRoom(page);
    assert.match(response.headers()["permissions-policy"] ?? "", /tools=\(self\)/);

    const tools = await waitFor(async () => {
      const candidate = await getTools(page);
      return candidate.length === EXPECTED_TOOLS.length ? candidate : undefined;
    }, "Chrome did not discover all site tools");
    assert.deepEqual(tools.map((tool) => tool.name).sort(), EXPECTED_TOOLS);
    for (const tool of tools) {
      assert.equal(tool.origin, baseUrl);
      assert(tool.description.length > 40, `${tool.name} description is too weak`);
      const schema =
        typeof tool.inputSchema === "string" ? JSON.parse(tool.inputSchema) : tool.inputSchema;
      assert.equal(schema.$schema, "https://json-schema.org/draft/2020-12/schema");
      assert.equal(schema.type, "object");
      assert.equal(schema.additionalProperties, false);
      assert(!JSON.stringify(schema).includes("service_dwell_seconds"));
      assert(!JSON.stringify(schema).includes("set_service_dwell"));
    }
    assert(!tools.some((tool) => /approve|world_event|dispatch/i.test(tool.name)));
    assert(!JSON.stringify(tools.map((tool) => tool.inputSchema)).includes('"route_id"'));
    assert(!JSON.stringify(tools.map((tool) => tool.inputSchema)).includes('"coordinates"'));

    const companionSetupStartedAt = performance.now();
    const companionContext = await browser.newContext({
      viewport: { width: 1440, height: 1024 },
      reducedMotion: "reduce",
    });
    const companion = await companionContext.newPage();
    companion.on("pageerror", (error) => pageErrors.push(error.message));
    const companionResponse = await companion.goto(
      `${baseUrl}/companion?room=${encodeURIComponent(room)}`,
      { waitUntil: "networkidle" },
    );
    assert(companionResponse?.ok(), "Agent companion navigation failed");
    await companion.getByText("Agent companion").first().waitFor();
    await companion.locator(".site-workspace canvas").waitFor();
    await waitFor(async () => {
      const candidate = await getTools(companion);
      return candidate.length === EXPECTED_TOOLS.length ? candidate : undefined;
    }, "Chrome did not register the companion WebMCP surface");
    const companionSetupMilliseconds = Math.round(performance.now() - companionSetupStartedAt);
    assert.equal(
      await companion.evaluate(
        (roomId) => globalThis.localStorage.getItem(`shiftscape.human-capability.${roomId}`),
        room,
      ),
      null,
    );
    assert.equal(await companion.getByRole("button", { name: "Approval", exact: true }).count(), 0);
    assert.equal(await companion.getByRole("button", { name: "Site reality" }).count(), 0);

    const pathStartedAt = performance.now();
    const pathScreenshotStartedAt = screenshotCaptureMilliseconds;
    const pathVerificationProbeStartedAt = verificationProbeMilliseconds;
    const initial = await fullContext(page, room);
    assert.equal(initial.world_revision, 12);
    assert.equal(initial.plan_revision, 4);
    assert.equal(
      initial.world.snapshot.pour_requirement.planned_pump_rate_cubic_yards_per_hour,
      75,
    );
    assert(initial.baseline_rehearsal?.report?.events?.length > 0);
    assert.equal(initial.baseline_rehearsal.report.metrics.conflict_count, 264);
    assert.equal(initial.baseline_rehearsal.report.metrics.critical_conflict_count, 235);
    assert.equal(initial.baseline_rehearsal.report.metrics.blocking_conflict_count, 235);
    assert.equal(initial.baseline_rehearsal.report.metrics.blockage_duration_seconds, 583);
    assert.equal(initial.baseline_rehearsal.report.metrics.total_service_queue_seconds, 5_712);
    assert.equal(initial.baseline_rehearsal.report.metrics.vehicle_overlap_events, 16);
    await screenshot(page, "native-01-opening-baseline");

    const read = await executeTool(companion, "read_site_state", {
      include: ["world", "routes", "constraints", "rehearsals"],
    });
    assert.equal(read.world_revision, 12);

    const focusEvent =
      initial.baseline_rehearsal.report.events.find((event) => event.start_second > 0) ??
      initial.baseline_rehearsal.report.events[0];
    const focusProbeStartedAt = performance.now();
    const focus = await executeTool(companion, "focus_rehearsal_event", {
      expected_world_revision: 12,
      expected_plan_revision: 4,
      rehearsal_id: initial.baseline_rehearsal.id,
      event_id: focusEvent.id,
    });
    verificationProbeMilliseconds += performance.now() - focusProbeStartedAt;
    assert.equal(focus.event_id, focusEvent.id);
    await screenshot(page, "native-02-focused-conflict");

    const graph = await executeTool(companion, "inspect_movement_graph", {
      expected_world_revision: 12,
      expected_plan_revision: 4,
      anchor: "entry_gates",
      max_hops: 3,
    });
    assert.equal(graph.ok, true);
    assert(JSON.stringify(graph).includes("edge-a-enter"));

    const created = await executeTool(companion, "create_pour_proposal", {
      operation_id: operationId("create-composed-circulation"),
      expected_world_revision: 12,
      expected_plan_revision: 4,
      title: "Gate A entry to Gate B exit circulation",
      reason: "Compose a forward-only route from the live movement graph.",
      movements: openingHybridMovements(),
      rationale: [
        "Enter through Gate A and leave through Gate B without selecting a whole route.",
        "Separate arrivals at the server-owned headway.",
        "Keep mixers outside the emergency access lane and reversing segments.",
      ],
      uncertainties: [
        {
          target_id: "gate-b",
          summary: "Frontage access still needs superintendent confirmation.",
          confidence: "medium",
        },
      ],
    });
    assert.equal(created.plan_revision, 5);
    const proposalId = created.proposal_id;
    const proposalRevision = created.proposal_revision;

    const firstRehearsal = await executeTool(companion, "run_pour_rehearsal", {
      operation_id: operationId("run-composed-circulation"),
      expected_world_revision: 12,
      expected_plan_revision: 5,
      target: "candidate",
      proposal_id: proposalId,
      expected_proposal_revision: proposalRevision,
    });
    assert.equal(firstRehearsal.ok, true);
    const gateBContext = await fullContext(page, room);
    const composedRoute = gateBContext.active_proposal.proposal.plan.composed_routes[0];
    assert.deepEqual(composedRoute.edge_ids, openingHybridEdges);
    assert(
      !gateBContext.world.snapshot.routes.some((route) => route.id === composedRoute.id),
      "The composed candidate route must remain plan-owned, not a pre-authored world answer",
    );
    assert.deepEqual(
      gateBContext.active_proposal.proposal.plan.movements.map(
        (movement) => movement.scheduled_arrival_second,
      ),
      [1_800, 2_304, 2_808, 3_312, 3_816, 4_320, 4_824, 5_328],
    );
    assert(
      gateBContext.active_proposal.proposal.plan.movements.every(
        (movement) => movement.service_dwell_seconds === 480,
      ),
      "Server did not derive every 10 yd³ unload as 480 seconds at 75 yd³/h",
    );
    assert.equal(gateBContext.candidate_rehearsal.report.metrics.reversing_count, 0);
    assert.equal(gateBContext.candidate_rehearsal.report.metrics.completed_truck_count, 8);
    assert.equal(
      gateBContext.candidate_rehearsal.report.metrics.delivered_concrete_volume_cubic_yards,
      80,
    );
    await page.getByRole("button", { name: "Compare" }).click();
    await page.getByText("P5", { exact: true }).waitFor();
    await screenshot(page, "native-03-composed-proposal");

    await selectSiteObject(companion, "Gate B");
    const question = await executeTool(companion, "ask_field_question", {
      operation_id: operationId("ask-gate-b-availability"),
      expected_world_revision: 12,
      expected_plan_revision: 5,
      question_kind: "gate_availability",
      target_ref: "current_selection",
      question: "Is Gate B physically available for mixer egress during tomorrow's pour?",
    });
    assert.equal(question.ok, true);
    assert.equal(question.field_question.target_id, "gate-b");
    await page.getByText("Agent needs field truth").waitFor();
    await screenshot(page, "native-04-field-question-focused");

    await page.getByRole("button", { name: "Gate closed" }).click();
    await page
      .getByRole("textbox", { name: "Field observation" })
      .fill("Frontage permit is not active; keep Gate B closed for the full pour window.");
    await page.getByRole("button", { name: "Lock answer into site" }).click();
    await page.getByText("The site changed. This plan cannot run.").waitFor();
    const constrained = await fullContext(page, room);
    assert.equal(constrained.world_revision, 13);
    assert.equal(constrained.plan_revision, 5);
    assert.equal(constrained.proposal_fresh, false);
    assert.equal(constrained.field_questions.at(-1).status, "answered");
    await companion
      .getByLabel("Authoritative room revisions")
      .getByText("W13", { exact: true })
      .waitFor();
    await screenshot(companion, "native-05-agent-companion-synchronized");
    await screenshot(page, "native-05-human-field-truth-stale");

    const beforeStale = await fullContext(page, room);
    const staleProbeStartedAt = performance.now();
    const staleRun = await executeTool(companion, "run_pour_rehearsal", {
      operation_id: operationId("stale-run"),
      expected_world_revision: 12,
      expected_plan_revision: 5,
      target: "candidate",
      proposal_id: proposalId,
      expected_proposal_revision: proposalRevision,
    });
    verificationProbeMilliseconds += performance.now() - staleProbeStartedAt;
    assert.equal(staleRun.ok, false);
    assert.equal(staleRun.status, "stale");
    const afterStale = await fullContext(page, room);
    assert.equal(afterStale.world_revision, beforeStale.world_revision);
    assert.equal(afterStale.plan_revision, beforeStale.plan_revision);
    assert.equal(afterStale.activity.length, beforeStale.activity.length);
    await screenshot(page, "native-06-stale-plan-rejected");

    const reread = await executeTool(companion, "read_site_state", {
      known_world_revision: 12,
      known_plan_revision: 5,
      include: ["world", "constraints", "routes", "proposal"],
    });
    assert.equal(reread.world_revision, 13);

    const revised = await executeTool(companion, "revise_pour_proposal", {
      operation_id: operationId("recover-gate-a"),
      expected_world_revision: 13,
      expected_plan_revision: 5,
      proposal_id: proposalId,
      expected_proposal_revision: proposalRevision,
      reason: "Honor the locked Gate B constraint through Gate A.",
      changes: recoveredChanges(),
    });
    assert.equal(revised.plan_revision, 6);
    const recoveredProposalId = revised.proposal_id;
    assert.notEqual(recoveredProposalId, proposalId);

    const recovered = await executeTool(companion, "run_pour_rehearsal", {
      operation_id: operationId("run-recovery"),
      expected_world_revision: 13,
      expected_plan_revision: 6,
      target: "candidate",
      proposal_id: recoveredProposalId,
      expected_proposal_revision: revised.proposal_revision,
    });
    assert.equal(recovered.ok, true);
    const recoveredContext = await fullContext(page, room);
    const metrics = recoveredContext.candidate_rehearsal.report.metrics;
    assert.equal(metrics.conflict_count, 0);
    assert.equal(metrics.critical_conflict_count, 0);
    assert.equal(metrics.blocking_conflict_count, 0);
    assert.equal(metrics.public_sidewalk_blockage_seconds, 0);
    assert.equal(metrics.reversing_count, 0);
    assert.equal(metrics.total_queue_seconds, 0);
    assert.equal(metrics.total_service_queue_seconds, 0);
    assert.equal(metrics.worker_vehicle_proximity_events, 0);
    assert.equal(metrics.crane_zone_violations, 0);
    assert.equal(metrics.vehicle_overlap_events, 0);
    assert.equal(metrics.completed_truck_count, 8);
    assert.equal(metrics.delivered_concrete_volume_cubic_yards, 80);
    await screenshot(page, "native-07-recovered-plan");

    const robustness = await executeTool(companion, "run_robustness_rehearsal", {
      operation_id: operationId("robustness-recovery"),
      expected_world_revision: 13,
      expected_plan_revision: 6,
      proposal_id: recoveredProposalId,
      expected_proposal_revision: revised.proposal_revision,
      profile: "operational-v1",
    });
    assert.equal(robustness.ok, true);
    assert.equal(robustness.robustness.robust, true);
    assert.equal(robustness.robustness.passed_scenario_count, 10);
    assert.equal(robustness.robustness.scenario_count, 10);
    const robustnessContext = await fullContext(page, room);
    assert.equal(robustnessContext.current_robustness.report.robust, true);
    assert.equal(
      robustnessContext.current_robustness.report.passed_scenario_count,
      robustnessContext.current_robustness.report.scenario_count,
    );
    await screenshot(page, "native-08-operational-robustness");

    const review = await executeTool(companion, "request_plan_review", {
      operation_id: operationId("review"),
      expected_world_revision: 13,
      expected_plan_revision: 6,
      proposal_id: recoveredProposalId,
      expected_proposal_revision: revised.proposal_revision,
      rehearsal_id: recovered.rehearsal_id,
      note: "Gate A recovery is ready for superintendent review.",
    });
    assert.equal(review.ok, true);
    assert.equal((await fullContext(page, room)).approved, false);
    await page.getByRole("button", { name: "Approve rehearsed plan" }).click();
    await page.getByRole("button", { name: "Open shift briefing" }).waitFor();
    assert.equal((await fullContext(page, room)).approved, true);
    await screenshot(page, "native-09-human-approval");

    const briefingDialog = page.locator("dialog.ss-briefing-drawer");
    await page.getByRole("button", { name: "Open shift briefing" }).click();
    await briefingDialog.waitFor();
    await screenshot(page, "native-10-approved-briefing");
    const goldenPathWallClockMilliseconds = Math.round(performance.now() - pathStartedAt);
    const goldenPathEvidenceCaptureMilliseconds = Math.round(
      screenshotCaptureMilliseconds - pathScreenshotStartedAt,
    );
    const goldenPathVerificationProbeMilliseconds = Math.round(
      verificationProbeMilliseconds - pathVerificationProbeStartedAt,
    );
    const goldenPathDurationMilliseconds =
      goldenPathWallClockMilliseconds -
      goldenPathEvidenceCaptureMilliseconds -
      goldenPathVerificationProbeMilliseconds;
    await writeFile(
      resolve(outputDirectory, "timing-checkpoint.json"),
      `${JSON.stringify(
        {
          interaction_ms: goldenPathDurationMilliseconds,
          maximum_interaction_ms: maximumGoldenPathInteractionMilliseconds,
          evidence_capture_ms: goldenPathEvidenceCaptureMilliseconds,
          verification_probe_ms: goldenPathVerificationProbeMilliseconds,
          wall_clock_ms: goldenPathWallClockMilliseconds,
          companion_setup_ms: companionSetupMilliseconds,
          tool_durations: toolDurations,
        },
        null,
        2,
      )}\n`,
    );
    assert(
      goldenPathDurationMilliseconds < maximumGoldenPathInteractionMilliseconds,
      `Golden path interactions took ${goldenPathDurationMilliseconds}ms ` +
        `(${goldenPathEvidenceCaptureMilliseconds}ms evidence capture; ` +
        `${goldenPathVerificationProbeMilliseconds}ms verification probes; ` +
        `${goldenPathWallClockMilliseconds}ms wall clock)`,
    );

    const briefing = await executeTool(companion, "read_shift_briefing", {
      expected_world_revision: 13,
      expected_plan_revision: 6,
      format: "structured",
    });
    assert.equal(briefing.ok, true);

    await briefingDialog.getByRole("button", { name: /^Close / }).click();
    await page.getByRole("button", { name: "Exact undo" }).click();
    await page.getByText("P7", { exact: true }).waitFor();
    assert.equal((await fullContext(page, room)).approved, false);
    await screenshot(page, "native-11-exact-undo-restored");

    await openInspector(page);
    const inspector = page.getByRole("dialog", { name: "Tool & audit inspector" });
    for (const name of EXPECTED_TOOLS) {
      await inspector.getByText(name, { exact: true }).first().waitFor();
    }
    await companionContext.close();
    await verifyAgentUndo(browser, pageErrors);
    assert.deepEqual(Object.keys(outputLengths).sort(), EXPECTED_TOOLS);
    assert.equal(pageErrors.length, 0, `Page errors: ${pageErrors.join(" | ")}`);

    await verifyUnsupportedBrowser(executable);
    const report = {
      verified_at: new Date().toISOString(),
      base_url: baseUrl,
      chrome_executable: executable,
      chrome_executable_version: executableVersion,
      chrome_runtime_version: version,
      launch_feature: "WebMCPTesting",
      tools: tools.map(({ name, origin, annotations }) => ({ name, origin, annotations })),
      executed_tools: Object.keys(outputLengths).sort(),
      output_lengths: outputLengths,
      tool_durations: toolDurations,
      metrics,
      golden_path_duration_ms: goldenPathDurationMilliseconds,
      golden_path_interaction_ms: goldenPathDurationMilliseconds,
      golden_path_maximum_interaction_ms: maximumGoldenPathInteractionMilliseconds,
      golden_path_evidence_capture_ms: goldenPathEvidenceCaptureMilliseconds,
      golden_path_verification_probe_ms: goldenPathVerificationProbeMilliseconds,
      golden_path_wall_clock_ms: goldenPathWallClockMilliseconds,
      screenshots,
      unsupported_browser_verified: true,
      page_errors: pageErrors,
    };
    await writeFile(
      resolve(outputDirectory, "report.json"),
      `${JSON.stringify(report, null, 2)}\n`,
    );
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } finally {
    await closeBrowser(browser);
    await stopServer();
  }
}

try {
  await verifyNativeWebMcp();
} catch (error) {
  await stopServer();
  if (serverLog) process.stderr.write(`\nShiftscape dev server output:\n${serverLog}\n`);
  throw error;
}
