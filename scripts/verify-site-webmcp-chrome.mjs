/* global process, crypto, setTimeout, fetch, document, performance, URL */

import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { access, mkdir, writeFile } from "node:fs/promises";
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
  "create_pour_proposal",
  "focus_rehearsal_event",
  "read_shift_briefing",
  "read_site_state",
  "request_plan_review",
  "revise_pour_proposal",
  "run_pour_rehearsal",
  "undo_agent_change",
];

const baseUrl = process.env.SHIFTSCAPE_WEBMCP_URL ?? "http://127.0.0.1:4173";
const expectedChromeMajor = Number(process.env.SHIFTSCAPE_EXPECTED_CHROME_MAJOR ?? "151");
const outputDirectory = resolve(
  process.env.SHIFTSCAPE_WEBMCP_OUTPUT_DIR ?? "test-results/chrome-webmcp-native",
);
const outputLengths = {};
const screenshots = [];
let devServer;
let serverLog = "";

function operationId(label) {
  return `chrome-${label}-${crypto.randomUUID()}`;
}

function gateBMovements() {
  return [1_800, 2_304, 2_808, 3_312, 3_816, 4_320, 4_824, 5_328].map((arrival, index) => ({
    truck_id: `truck-0${index + 1}`,
    route_id: "route-gate-b-north-loop",
    scheduled_arrival_second: arrival,
  }));
}

function recoveredChanges() {
  return Array.from({ length: 8 }, (_, index) => ({
    kind: "reroute_truck",
    truck_id: `truck-0${index + 1}`,
    route_id: "route-gate-a-recovered-loop",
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

  devServer = spawn(
    process.execPath,
    [
      resolve("node_modules/vite/bin/vite.js"),
      "--host",
      "127.0.0.1",
      "--port",
      "4173",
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

function parseJsonResult(raw) {
  let value = raw;
  for (let depth = 0; depth < 2 && typeof value === "string"; depth += 1) {
    value = JSON.parse(value);
  }
  assert(value !== null && typeof value === "object" && !Array.isArray(value));
  return value;
}

async function screenshot(page, name) {
  const path = resolve(outputDirectory, `${name}.png`);
  await page.screenshot({ path, fullPage: true, animations: "disabled" });
  screenshots.push(path);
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
  return result;
}

async function fullContext(page, room) {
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
  return payload.context;
}

async function openInspector(page) {
  const summary = page.locator("details.ss-webmcp > summary");
  if (!(await summary.evaluate((element) => element.parentElement.open))) await summary.click();
  await page.getByRole("button", { name: "Inspect tools" }).click();
  await page.getByRole("dialog", { name: "Tool & audit inspector" }).waitFor();
}

async function verifyAgentUndo(context, pageErrors) {
  const page = await context.newPage();
  page.on("pageerror", (error) => pageErrors.push(error.message));
  try {
    const room = `chrome-undo-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const response = await page.goto(`${baseUrl}/?room=${room}`, { waitUntil: "networkidle" });
    assert(response?.ok(), `Undo-room navigation failed: ${response?.status() ?? "no response"}`);
    await page.locator(".site-workspace canvas").waitFor();
    await waitFor(async () => {
      const candidate = await getTools(page);
      return candidate.length === EXPECTED_TOOLS.length ? candidate : undefined;
    }, "Chrome did not register the undo-room tool surface");

    const created = await executeTool(page, "create_pour_proposal", {
      operation_id: operationId("undo-create"),
      expected_world_revision: 12,
      expected_plan_revision: 4,
      title: "Withdrawable Gate B planning branch",
      reason: "Verify exact agent compensation before any human field or approval event.",
      movements: gateBMovements(),
      rationale: ["Use the server-owned Gate B route for isolated undo verification."],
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
    await page.close();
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
    await page.goto(`${baseUrl}/?room=chrome-unsupported-${Date.now()}`, {
      waitUntil: "networkidle",
    });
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
    await browser.close();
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
    const response = await page.goto(`${baseUrl}/`, { waitUntil: "networkidle" });
    assert(response?.ok(), `Product navigation failed: ${response?.status() ?? "no response"}`);
    assert.match(response.headers()["permissions-policy"] ?? "", /tools=\(self\)/);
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

    const pathStartedAt = performance.now();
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

    const read = await executeTool(page, "read_site_state", {
      include: ["world", "routes", "constraints", "rehearsals"],
    });
    assert.equal(read.world_revision, 12);

    const focusEvent =
      initial.baseline_rehearsal.report.events.find((event) => event.start_second > 0) ??
      initial.baseline_rehearsal.report.events[0];
    const focus = await executeTool(page, "focus_rehearsal_event", {
      expected_world_revision: 12,
      expected_plan_revision: 4,
      rehearsal_id: initial.baseline_rehearsal.id,
      event_id: focusEvent.id,
    });
    assert.equal(focus.event_id, focusEvent.id);
    await screenshot(page, "native-02-focused-conflict");

    const created = await executeTool(page, "create_pour_proposal", {
      operation_id: operationId("create-gate-b"),
      expected_world_revision: 12,
      expected_plan_revision: 4,
      title: "Gate B north-perimeter sequence",
      reason: "Separate arrivals and remove reversing from the issued sequence.",
      movements: gateBMovements(),
      rationale: [
        "Use the server-owned north loop.",
        "Separate arrivals by Gate B headway.",
        "Keep mixers outside the emergency access lane.",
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

    const firstRehearsal = await executeTool(page, "run_pour_rehearsal", {
      operation_id: operationId("run-gate-b"),
      expected_world_revision: 12,
      expected_plan_revision: 5,
      target: "candidate",
      proposal_id: proposalId,
      expected_proposal_revision: proposalRevision,
    });
    assert.equal(firstRehearsal.ok, true);
    const gateBContext = await fullContext(page, room);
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
    assert.equal(gateBContext.candidate_rehearsal.report.metrics.conflict_count, 7);
    assert.equal(gateBContext.candidate_rehearsal.report.metrics.critical_conflict_count, 0);
    assert.equal(gateBContext.candidate_rehearsal.report.metrics.blocking_conflict_count, 0);
    assert.equal(gateBContext.candidate_rehearsal.report.metrics.total_queue_seconds, 0);
    assert.equal(gateBContext.candidate_rehearsal.report.metrics.total_service_queue_seconds, 0);
    assert.equal(gateBContext.candidate_rehearsal.report.metrics.vehicle_overlap_events, 0);
    await page.getByRole("button", { name: "Compare" }).click();
    await page.getByText("P5", { exact: true }).waitFor();
    await screenshot(page, "native-03-gate-b-proposal");

    await page.getByRole("button", { name: "Site reality" }).click();
    await page.getByRole("button", { name: "Keep closed" }).click();
    await page.getByText("The site changed. This plan cannot run.").waitFor();
    const constrained = await fullContext(page, room);
    assert.equal(constrained.world_revision, 13);
    assert.equal(constrained.plan_revision, 5);
    assert.equal(constrained.proposal_fresh, false);
    await screenshot(page, "native-04-human-constraint-stale");

    const beforeStale = await fullContext(page, room);
    const staleRun = await executeTool(page, "run_pour_rehearsal", {
      operation_id: operationId("stale-run"),
      expected_world_revision: 12,
      expected_plan_revision: 5,
      target: "candidate",
      proposal_id: proposalId,
      expected_proposal_revision: proposalRevision,
    });
    assert.equal(staleRun.ok, false);
    assert.equal(staleRun.status, "stale");
    const afterStale = await fullContext(page, room);
    assert.equal(afterStale.world_revision, beforeStale.world_revision);
    assert.equal(afterStale.plan_revision, beforeStale.plan_revision);
    assert.equal(afterStale.activity.length, beforeStale.activity.length);
    await screenshot(page, "native-05-stale-plan-rejected");

    const reread = await executeTool(page, "read_site_state", {
      known_world_revision: 12,
      known_plan_revision: 5,
      include: ["world", "constraints", "routes", "proposal"],
    });
    assert.equal(reread.world_revision, 13);

    const revised = await executeTool(page, "revise_pour_proposal", {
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

    const recovered = await executeTool(page, "run_pour_rehearsal", {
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
    await screenshot(page, "native-06-recovered-plan");

    const review = await executeTool(page, "request_plan_review", {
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
    await screenshot(page, "native-07-human-approval");

    const briefing = await executeTool(page, "read_shift_briefing", {
      expected_world_revision: 13,
      expected_plan_revision: 6,
      format: "structured",
    });
    assert.equal(briefing.ok, true);
    const briefingDialog = page.locator("dialog.ss-briefing-drawer");
    if (!(await briefingDialog.isVisible())) {
      await page.getByRole("button", { name: "Open shift briefing" }).click();
    }
    await briefingDialog.waitFor();
    await screenshot(page, "native-08-approved-briefing");
    const goldenPathDurationMilliseconds = Math.round(performance.now() - pathStartedAt);
    assert(
      goldenPathDurationMilliseconds < 150_000,
      `Golden path took ${goldenPathDurationMilliseconds}ms`,
    );

    await briefingDialog.getByRole("button", { name: /^Close / }).click();
    await page.getByRole("button", { name: "Exact undo" }).click();
    await page.getByText("P7", { exact: true }).waitFor();
    assert.equal((await fullContext(page, room)).approved, false);
    await screenshot(page, "native-09-exact-undo-restored");

    await openInspector(page);
    const inspector = page.getByRole("dialog", { name: "Tool & audit inspector" });
    for (const name of EXPECTED_TOOLS) {
      await inspector.getByText(name, { exact: true }).first().waitFor();
    }
    await verifyAgentUndo(context, pageErrors);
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
      metrics,
      golden_path_duration_ms: goldenPathDurationMilliseconds,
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
    await browser.close();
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
