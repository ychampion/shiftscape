import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";

import { HumanSiteApiClient, SiteApiClient } from "./api/site-api-client";
import {
  ProductShell,
  type AuditRecord,
  type ConstraintEditorModel,
  type DecisionRailModel,
  type ExactUndoModel,
  type GuideStripModel,
  type InspectorDrawerModel,
  type MetricComparisonModel,
  type ProductConnectionState,
  type ProductShellProps,
  type SiteHeaderModel,
  type StaleProposalModel,
  type TimelineModel,
  type ToolCallRecord,
  type WebMcpAvailability,
  type WebMcpStatusModel,
} from "./components/product";
import {
  projectSpatialWorkspace,
  scenePointToSiteMm,
  sitePointToScene,
} from "./components/spatial/canonical-site-adapter";
import { SpatialWorkspace } from "./components/spatial/SpatialWorkspace";
import type {
  SiteCoordinate,
  SiteFocusRequest,
  SiteObjectKind,
  SiteObjectSelection,
  SiteViewMode,
} from "./components/spatial/spatial-workspace.types";
import type { SiteWorld, SimulationEvent } from "./spatial/contracts";
import { groupHazardEpisodes } from "./spatial/hazard-episodes";
import {
  exactSitePrompt,
  passesReview,
  rehearsalMetricItems,
  shiftBriefingModel,
  workspaceStatus,
} from "./ui/site-product-models";
import {
  createFreshSiteRoomUrl,
  createAgentCompanionUrl,
  createHumanCapability,
  createSiteOperationId,
  decodeSiteWorkspaceContext,
  formatDuration,
  formatRehearsalTime,
  formatSiteTimestamp,
  persistSiteRoomSession,
  isAgentCompanionLocation,
  resolveAgentCompanionSession,
  resolveSiteRoomSession,
  shortDigest,
  type AgentCompanionSession,
  type SiteRoomSession,
  type SiteWorkspaceContext,
} from "./ui/site-runtime";
import { provisionSiteRoom } from "./ui/site-provisioning";
import {
  getNormalizedSiteTools,
  registerSiteTools,
  SITE_TOOL_NAMES,
  type AskFieldQuestionInput,
  type CreatePourProposalInput,
  type FocusRehearsalEventInput,
  type InspectMovementGraphInput,
  type NormalizedSiteTool,
  type ReadShiftBriefingInput,
  type ReadSiteStateInput,
  type RequestPlanReviewInput,
  type RevisePourProposalInput,
  type RunPourRehearsalInput,
  type RunRobustnessRehearsalInput,
  type SitePageContext,
  type SiteToolApi,
  type SiteToolName,
  type SiteToolRequestOptions,
  type SiteToolResult,
  type SiteToolUiEffect,
  type UndoAgentChangeInput,
} from "./webmcp/site-index";

const fullContextSections = [
  "activity",
  "constraints",
  "plan",
  "proposal",
  "rehearsals",
  "routes",
  "world",
] as const;
const playbackSpeeds = [
  { value: 1, label: "1×" },
  { value: 4, label: "4×" },
  { value: 12, label: "12×" },
  { value: 30, label: "30×" },
] as const;

interface FetchedContext {
  readonly sequence: number;
  readonly value: SiteWorkspaceContext;
}

interface ToolExchange {
  readonly input: unknown;
  readonly result?: SiteToolResult;
}

interface FieldAnswerDraft {
  readonly questionId: string;
  readonly note: string;
  readonly condition:
    "paved" | "compacted" | "firm" | "gravel" | "soft" | "waterlogged" | "unstable";
  readonly vehicleAccess: "open" | "closed";
  readonly gateState: "open" | "closed";
}

function isAbortError(error: unknown): boolean {
  return (
    (error instanceof DOMException && error.name === "AbortError") ||
    (error !== null && typeof error === "object" && Reflect.get(error, "name") === "AbortError")
  );
}

function errorSummary(error: unknown): string {
  if (error instanceof Error) return error.message;
  return "The site room request did not complete.";
}

function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) {
    throw signal.reason ?? new DOMException("The operation was aborted.", "AbortError");
  }
}

function afterBrowserPaint(signal: AbortSignal): Promise<void> {
  throwIfAborted(signal);
  return new Promise((resolve, reject) => {
    const schedule =
      typeof requestAnimationFrame === "function"
        ? requestAnimationFrame
        : (callback: FrameRequestCallback) =>
            window.setTimeout(() => callback(performance.now()), 0);
    let firstFrame = 0;
    let secondFrame = 0;
    const abort = () => {
      if (typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(firstFrame);
        cancelAnimationFrame(secondFrame);
      }
      reject(signal.reason ?? new DOMException("The operation was aborted.", "AbortError"));
    };
    signal.addEventListener("abort", abort, { once: true });
    firstFrame = schedule(() => {
      secondFrame = schedule(() => {
        signal.removeEventListener("abort", abort);
        resolve();
      });
    });
  });
}

function previewJson(value: unknown): string {
  if (value === undefined) return "Not available";
  const text = JSON.stringify(value, null, 2);
  return text.length > 720 ? `${text.slice(0, 717)}…` : text;
}

function toolCallStatus(effect: SiteToolUiEffect): ToolCallRecord["status"] {
  if (effect.phase === "started" || effect.outcome === "running") return "running";
  if (effect.outcome === "success") return "succeeded";
  if (effect.outcome === "error") return "failed";
  return "rejected";
}

function statusLabel(status: ToolCallRecord["status"]): string {
  if (status === "running") return "Running";
  if (status === "succeeded") return "Visible";
  if (status === "rejected") return "Rejected";
  return "Failed";
}

function findObjectLabel(context: SiteWorkspaceContext, objectId: string): string {
  const world = context.world.snapshot;
  return (
    world.gates.find((item) => item.id === objectId)?.name ??
    world.movementGraph.groundRegions.find((item) => item.id === objectId)?.name ??
    world.routes.find((item) => item.id === objectId)?.name ??
    context.plan.snapshot.composedRoutes.find((item) => item.id === objectId)?.name ??
    context.activeProposal?.proposal.plan.composedRoutes.find((item) => item.id === objectId)
      ?.name ??
    world.zones.find((item) => item.id === objectId)?.name ??
    world.barriers.find((item) => item.id === objectId)?.name ??
    world.trucks.find((item) => item.id === objectId)?.label ??
    world.crews.find((item) => item.crewId === objectId || item.path.id === objectId)?.name ??
    world.lockedConstraints.find((item) => item.id === objectId)?.id ??
    objectId
  );
}

function findObjectKind(context: SiteWorkspaceContext, objectId: string): SiteObjectKind {
  const world = context.world.snapshot;
  if (findEvent(context, objectId)) return "conflict";
  if (world.gates.some((item) => item.id === objectId)) return "gate";
  if (world.movementGraph.groundRegions.some((item) => item.id === objectId)) {
    return "ground-region";
  }
  if (
    world.routes.some((item) => item.id === objectId) ||
    context.plan.snapshot.composedRoutes.some((item) => item.id === objectId) ||
    context.activeProposal?.proposal.plan.composedRoutes.some((item) => item.id === objectId)
  ) {
    return "route";
  }
  const zone = world.zones.find((item) => item.id === objectId);
  if (zone) return zone.kind === "existing_structure" ? "structure" : "staging-zone";
  if (world.barriers.some((item) => item.id === objectId)) return "barrier";
  if (world.trucks.some((item) => item.id === objectId)) return "truck";
  if (world.crews.some((item) => item.id === objectId || item.crewId === objectId)) return "crew";
  if (world.lockedConstraints.some((item) => item.id === objectId)) return "constraint";
  if (world.notes.some((item) => item.id === objectId)) return "note";
  if (context.activeProposal?.proposal.uncertainties.some((item) => item.id === objectId)) {
    return "uncertainty";
  }
  if (world.crane.id === objectId) return "crane";
  return "route";
}

function findEvent(context: SiteWorkspaceContext, eventId: string): SimulationEvent | undefined {
  return [context.candidateRehearsal, context.baselineRehearsal, context.latestRehearsal]
    .filter((artifact) => artifact !== undefined)
    .flatMap((artifact) => artifact.report.events)
    .find((event) => event.id === eventId);
}

function createObservedToolApi(
  api: SiteApiClient,
  exchanges: Map<SiteToolName, ToolExchange>,
): SiteToolApi {
  const observe = async <TInput,>(
    toolName: SiteToolName,
    input: TInput,
    execute: () => Promise<SiteToolResult>,
  ): Promise<SiteToolResult> => {
    exchanges.set(toolName, { input });
    const result = await execute();
    exchanges.set(toolName, { input, result });
    return result;
  };

  return {
    readSiteState: (input: ReadSiteStateInput, options: SiteToolRequestOptions) =>
      observe("read_site_state", input, () => api.readSiteState(input, options)),
    inspectMovementGraph: (input: InspectMovementGraphInput, options: SiteToolRequestOptions) =>
      observe("inspect_movement_graph", input, () => api.inspectMovementGraph(input, options)),
    createPourProposal: (input: CreatePourProposalInput, options: SiteToolRequestOptions) =>
      observe("create_pour_proposal", input, () => api.createPourProposal(input, options)),
    revisePourProposal: (input: RevisePourProposalInput, options: SiteToolRequestOptions) =>
      observe("revise_pour_proposal", input, () => api.revisePourProposal(input, options)),
    runPourRehearsal: (input: RunPourRehearsalInput, options: SiteToolRequestOptions) =>
      observe("run_pour_rehearsal", input, () => api.runPourRehearsal(input, options)),
    runRobustnessRehearsal: (input: RunRobustnessRehearsalInput, options: SiteToolRequestOptions) =>
      observe("run_robustness_rehearsal", input, () => api.runRobustnessRehearsal(input, options)),
    focusRehearsalEvent: (input: FocusRehearsalEventInput, options: SiteToolRequestOptions) =>
      observe("focus_rehearsal_event", input, () => api.focusRehearsalEvent(input, options)),
    askFieldQuestion: (input: AskFieldQuestionInput, options: SiteToolRequestOptions) =>
      observe("ask_field_question", input, () => api.askFieldQuestion(input, options)),
    requestPlanReview: (input: RequestPlanReviewInput, options: SiteToolRequestOptions) =>
      observe("request_plan_review", input, () => api.requestPlanReview(input, options)),
    readShiftBriefing: (input: ReadShiftBriefingInput, options: SiteToolRequestOptions) =>
      observe("read_shift_briefing", input, () => api.readShiftBriefing(input, options)),
    undoAgentChange: (input: UndoAgentChangeInput, options: SiteToolRequestOptions) =>
      observe("undo_agent_change", input, () => api.undoAgentChange(input, options)),
  };
}

function displaySiteName(worldName: string): string {
  return worldName.replace(" — East Wing Concrete Pour", " · East Wing");
}

function constrainedWorldPreview(world: SiteWorld, offsetMetres: number): SiteWorld {
  if (offsetMetres === 0) return world;
  return {
    ...world,
    barriers: world.barriers.map((barrier) =>
      barrier.id === "barrier-water-main"
        ? {
            ...barrier,
            path: {
              ...barrier.path,
              points: barrier.path.points.map((point) => ({
                x: point.x + Math.round(offsetMetres * 1_000),
                z: point.z,
              })),
            },
          }
        : barrier,
    ),
  };
}

function noteArea(position: { readonly x: number; readonly z: number }, world: SiteWorld) {
  const xs = world.bounds.points.map((point) => point.x);
  const zs = world.bounds.points.map((point) => point.z);
  const radius = 3_000;
  const centre = {
    x: Math.min(Math.max(position.x, Math.min(...xs) + radius), Math.max(...xs) - radius),
    z: Math.min(Math.max(position.z, Math.min(...zs) + radius), Math.max(...zs) - radius),
  };
  return {
    position: centre,
    points: [
      { x: centre.x - radius, z: centre.z - radius },
      { x: centre.x + radius, z: centre.z - radius },
      { x: centre.x + radius, z: centre.z + radius },
      { x: centre.x - radius, z: centre.z + radius },
    ],
  };
}

function SiteProductShell({
  staleProposal,
  ...props
}: Omit<ProductShellProps, "staleProposal"> & {
  readonly staleProposal: StaleProposalModel | undefined;
}) {
  return staleProposal ? (
    <ProductShell {...props} staleProposal={staleProposal} />
  ) : (
    <ProductShell {...props} />
  );
}

type WorkspaceSession = SiteRoomSession | AgentCompanionSession;

function SiteWorkspaceApp({ roomSession }: { readonly roomSession: WorkspaceSession }) {
  const { roomId } = roomSession;
  const isAgentCompanion = "role" in roomSession && roomSession.role === "agent";
  const api = useMemo(() => new SiteApiClient({ roomId }), [roomId]);
  const humanApi = useMemo(
    () =>
      isAgentCompanion
        ? undefined
        : new HumanSiteApiClient({
            roomId,
            humanCapability: "humanCapability" in roomSession ? roomSession.humanCapability : "",
          }),
    [isAgentCompanion, roomId, roomSession],
  );
  const streamApi = humanApi ?? api;
  const [context, setContext] = useState<SiteWorkspaceContext | null>(null);
  const roomReady = context !== null;
  const contextRef = useRef<SiteWorkspaceContext | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [pendingAction, setPendingAction] = useState<string | null>(null);
  const [connection, setConnection] = useState<ProductConnectionState>(
    navigator.onLine ? "connecting" : "offline",
  );
  const [lastSyncedAt, setLastSyncedAt] = useState(() => new Date().toISOString());
  const [webMcpAvailability, setWebMcpAvailability] = useState<WebMcpAvailability>(() =>
    document.modelContext && typeof document.modelContext.registerTool === "function"
      ? "registering"
      : "unsupported",
  );
  const [webMcpDetail, setWebMcpDetail] = useState(() =>
    document.modelContext
      ? "Checking browser tool registration."
      : "This browser does not expose document.modelContext.",
  );
  const [registeredTools, setRegisteredTools] = useState<readonly NormalizedSiteTool[]>([]);
  const [toolCalls, setToolCalls] = useState<readonly ToolCallRecord[]>([]);
  const [activeToolEffect, setActiveToolEffect] = useState<SiteToolUiEffect | null>(null);
  const [staleToolRejection, setStaleToolRejection] = useState<SiteToolUiEffect | null>(null);
  const [viewMode, setViewMode] = useState<SiteViewMode>("baseline");
  const [currentSecond, setCurrentSecond] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [playbackSpeed, setPlaybackSpeed] = useState(4);
  const [hasPlayedBaseline, setHasPlayedBaseline] = useState(false);
  const [selection, setSelection] = useState<SiteObjectSelection | null>(null);
  const [focusRequest, setFocusRequest] = useState<SiteFocusRequest | null>(null);
  const focusSequence = useRef(0);
  const [barrierOffsetMetres, setBarrierOffsetMetres] = useState(0);
  const [noteText, setNoteText] = useState("");
  const [notePlacementEnabled, setNotePlacementEnabled] = useState(false);
  const [fieldAnswerDraft, setFieldAnswerDraft] = useState<FieldAnswerDraft | undefined>();
  const [briefingOpen, setBriefingOpen] = useState(false);
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [guideVisible, setGuideVisible] = useState(true);
  const [liveMessage, setLiveMessage] = useState("Loading the authoritative Riverside site room.");
  const contextRequestSequence = useRef(0);
  const appliedContextSequence = useRef(0);
  const humanAccessReady = useRef(false);
  const humanAccessClaim = useRef<Promise<void> | null>(null);
  const humanController = useRef<AbortController | null>(null);
  const activeToolActivities = useRef(new Set<string>());
  const pendingRealtimeRefresh = useRef(false);
  const realtimeRefreshRequest = useRef<(() => void) | null>(null);
  const [toolExchanges] = useState(() => new Map<SiteToolName, ToolExchange>());
  const pageContextRef = useRef<SitePageContext>({
    timeline_second: 0,
    visible_layer: "baseline",
  });
  useEffect(() => {
    pageContextRef.current = {
      ...(selection ? { selection: { id: selection.id, kind: selection.kind } } : {}),
      ...(selection?.kind === "ground-region" ? { selected_ground_region_id: selection.id } : {}),
      ...(selection?.kind === "conflict" ? { focused_conflict_id: selection.id } : {}),
      timeline_second: Math.max(0, Math.round(currentSecond)),
      visible_layer: viewMode,
    };
  }, [currentSecond, selection, viewMode]);

  const ensureHumanAccess = useCallback(
    async (signal: AbortSignal): Promise<void> => {
      if (!humanApi) throw new Error("Agent companions cannot claim human room authority.");
      if (humanAccessReady.current) return;
      humanAccessClaim.current ??= (async () => {
        const claimed = await humanApi.claimAccess({}, { signal });
        if (!claimed.ok) throw new Error(claimed.summary);
        humanAccessReady.current = true;
      })().catch((error: unknown) => {
        humanAccessClaim.current = null;
        throw error;
      });
      await humanAccessClaim.current;
    },
    [humanApi],
  );

  const requireHumanApi = useCallback((): HumanSiteApiClient => {
    if (!humanApi) throw new Error("Human controls are unavailable in the agent companion.");
    return humanApi;
  }, [humanApi]);

  const fetchContext = useCallback(
    async (signal: AbortSignal): Promise<FetchedContext> => {
      const sequence = ++contextRequestSequence.current;
      if (isAgentCompanion) {
        const response = await api.readVisualContext({}, { signal });
        if (!response.ok) throw new Error(response.summary);
        return { sequence, value: decodeSiteWorkspaceContext(response.context) };
      }
      if (!humanApi) throw new Error("Human site authority is unavailable.");
      let response = await humanApi.readFullContext({ include: fullContextSections }, { signal });
      if (!response.ok && response.error_code === "room_not_provisioned") {
        await ensureHumanAccess(signal);
        response = await humanApi.readFullContext({ include: fullContextSections }, { signal });
      }
      if (!response.ok) throw new Error(response.summary);
      humanAccessReady.current = true;
      return { sequence, value: decodeSiteWorkspaceContext(response.context) };
    },
    [api, ensureHumanAccess, humanApi, isAgentCompanion],
  );

  const installFetchedContext = useCallback((fetched: FetchedContext): boolean => {
    if (fetched.sequence < appliedContextSequence.current) return false;
    const previous = contextRef.current;
    const sharedHeadChanged =
      previous !== null &&
      (previous.worldRevision !== fetched.value.worldRevision ||
        previous.planRevision !== fetched.value.planRevision);
    appliedContextSequence.current = fetched.sequence;
    contextRef.current = fetched.value;
    setContext(fetched.value);
    setCurrentSecond((second) =>
      Math.min(second, fetched.value.world.snapshot.settings.horizonSeconds),
    );
    if (
      fetched.value.world.snapshot.lockedConstraints.some(
        (constraint) =>
          constraint.kind === "barrier_position" && constraint.barrierId === "barrier-water-main",
      )
    ) {
      setBarrierOffsetMetres(0);
    }
    setLastSyncedAt(new Date().toISOString());
    setLoadError(null);
    if (sharedHeadChanged) setActiveToolEffect(null);
    if (!fetched.value.currentApproval || !fetched.value.latestBriefing) setBriefingOpen(false);
    if (fetched.value.proposalFresh) setStaleToolRejection(null);
    return true;
  }, []);

  const commitVisible = useCallback(
    async (change: () => void, signal: AbortSignal): Promise<void> => {
      throwIfAborted(signal);
      flushSync(change);
      await afterBrowserPaint(signal);
    },
    [],
  );

  const focusSiteTarget = useCallback(
    (
      targetId: string,
      activeContext: SiteWorkspaceContext,
      pointMm?: { readonly x: number; readonly z: number },
    ) => {
      focusSequence.current += 1;
      const lookAt = pointMm ? sitePointToScene(pointMm, activeContext.world.snapshot) : undefined;
      setFocusRequest({
        id: `product-focus-${focusSequence.current}`,
        targetId,
        ...(lookAt ? { lookAt } : {}),
        zoom: targetId === "site" ? 47 : 69,
      });
    },
    [],
  );

  useEffect(() => {
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void fetchContext(controller.signal).then(
        (fetched) => {
          installFetchedContext(fetched);
          setLoading(false);
          setLiveMessage("Authoritative Riverside site context loaded.");
        },
        (error: unknown) => {
          if (isAbortError(error)) return;
          setLoading(false);
          setLoadError(errorSummary(error));
        },
      );
    }, 0);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [fetchContext, installFetchedContext]);

  useEffect(() => {
    if (!isPlaying || !context) return;
    const timer = window.setInterval(() => {
      setCurrentSecond((second) => {
        const next = Math.min(
          context.world.snapshot.settings.horizonSeconds,
          second + playbackSpeed / 4,
        );
        if (next >= context.world.snapshot.settings.horizonSeconds) setIsPlaying(false);
        return next;
      });
    }, 250);
    return () => window.clearInterval(timer);
  }, [context, isPlaying, playbackSpeed]);

  useEffect(() => {
    if (!roomReady) return;
    let socket: WebSocket | undefined;
    let retryTimer: number | undefined;
    let stopped = false;
    let connectedOnce = false;
    let reconnectAttempt = 0;
    let connectionGeneration = 0;
    let refreshController: AbortController | undefined;
    const lifecycle = new AbortController();

    const clearRetry = () => {
      if (retryTimer === undefined) return;
      window.clearTimeout(retryTimer);
      retryTimer = undefined;
    };

    const closeCurrentSocket = (reason: string) => {
      const current = socket;
      socket = undefined;
      if (current === undefined || current.readyState >= 2) return;
      try {
        current.close(1000, reason);
      } catch {
        // A transport can cross into CLOSED between the readyState check and close().
      }
    };

    const refresh = () => {
      if (
        activeToolActivities.current.size > 0 ||
        humanController.current !== null ||
        refreshController !== undefined
      ) {
        pendingRealtimeRefresh.current = true;
        return;
      }
      pendingRealtimeRefresh.current = false;
      const controller = new AbortController();
      refreshController = controller;
      const abort = () => controller.abort(lifecycle.signal.reason);
      lifecycle.signal.addEventListener("abort", abort, { once: true });
      const complete = () => {
        lifecycle.signal.removeEventListener("abort", abort);
        if (refreshController === controller) refreshController = undefined;
        if (pendingRealtimeRefresh.current && !stopped && !lifecycle.signal.aborted) {
          window.queueMicrotask(refresh);
        }
      };
      void fetchContext(controller.signal).then(
        (fetched) => {
          installFetchedContext(fetched);
          complete();
        },
        (error: unknown) => {
          complete();
          if (!isAbortError(error))
            setLiveMessage(`Realtime refresh failed: ${errorSummary(error)}`);
        },
      );
    };
    realtimeRefreshRequest.current = refresh;

    const scheduleReconnect = (generation: number) => {
      if (
        generation !== connectionGeneration ||
        stopped ||
        lifecycle.signal.aborted ||
        !navigator.onLine
      )
        return;
      clearRetry();
      const baseDelay = Math.min(30_000, 1_000 * 2 ** Math.min(reconnectAttempt, 5));
      const jitteredDelay = Math.round(baseDelay * (0.8 + Math.random() * 0.4));
      reconnectAttempt += 1;
      retryTimer = window.setTimeout(() => {
        retryTimer = undefined;
        if (generation === connectionGeneration) connect();
      }, jitteredDelay);
    };

    const connect = () => {
      if (stopped || lifecycle.signal.aborted || !navigator.onLine) {
        setConnection("offline");
        return;
      }
      clearRetry();
      const generation = ++connectionGeneration;
      closeCurrentSocket("Replacing stale site-room subscription.");
      setConnection(connectedOnce ? "reconnecting" : "connecting");
      let candidate: WebSocket;
      try {
        candidate = streamApi.connect(
          () => {
            if (generation === connectionGeneration) refresh();
          },
          {
            signal: lifecycle.signal,
            onError: (failure) => {
              if (generation === connectionGeneration) setLiveMessage(failure.summary);
            },
          },
        );
      } catch (error) {
        if (!isAbortError(error) && generation === connectionGeneration) {
          setConnection(connectedOnce ? "reconnecting" : "offline");
          scheduleReconnect(generation);
        }
        return;
      }
      if (generation !== connectionGeneration || stopped || lifecycle.signal.aborted) {
        if (candidate.readyState < 2) candidate.close(1000, "Stale site-room subscription.");
        return;
      }
      socket = candidate;
      candidate.addEventListener("open", () => {
        if (generation !== connectionGeneration) return;
        connectedOnce = true;
        reconnectAttempt = 0;
        setConnection("live");
        refresh();
      });
      candidate.addEventListener("close", () => {
        if (generation !== connectionGeneration) return;
        if (socket === candidate) socket = undefined;
        if (stopped || lifecycle.signal.aborted || !navigator.onLine) return;
        setConnection("reconnecting");
        scheduleReconnect(generation);
      });
    };

    const online = () => {
      reconnectAttempt = 0;
      connect();
    };
    const offline = () => {
      connectionGeneration += 1;
      clearRetry();
      closeCurrentSocket("Browser went offline.");
      setConnection("offline");
    };
    window.addEventListener("online", online);
    window.addEventListener("offline", offline);
    connect();
    return () => {
      stopped = true;
      connectionGeneration += 1;
      lifecycle.abort();
      if (realtimeRefreshRequest.current === refresh) realtimeRefreshRequest.current = null;
      clearRetry();
      closeCurrentSocket("Workspace closed.");
      window.removeEventListener("online", online);
      window.removeEventListener("offline", offline);
    };
  }, [fetchContext, installFetchedContext, roomReady, streamApi]);

  const observedToolApi = useMemo(
    () => createObservedToolApi(api, toolExchanges),
    [api, toolExchanges],
  );

  const presentToolActivity = useCallback(
    async (effect: SiteToolUiEffect, options: SiteToolRequestOptions): Promise<void> => {
      if (effect.phase === "started") activeToolActivities.current.add(effect.activity_id);
      const settled = effect.phase === "settled";
      try {
        let fetched: FetchedContext | undefined;
        if (settled) fetched = await fetchContext(options.signal);
        const exchange = toolExchanges.get(effect.tool_name as SiteToolName);
        await commitVisible(() => {
          if (fetched) installFetchedContext(fetched);
          const visibleContext = fetched?.value ?? contextRef.current;
          setActiveToolEffect(effect);
          setLiveMessage(effect.summary);
          setActionError(
            effect.outcome === "error" ||
              effect.outcome === "rejected" ||
              effect.outcome === "stale"
              ? effect.summary
              : null,
          );
          if (effect.outcome === "stale") setStaleToolRejection(effect);
          if (visibleContext?.proposalFresh) setStaleToolRejection(null);
          setToolCalls((current) => {
            const status = toolCallStatus(effect);
            const previous = current.find((item) => item.id === effect.activity_id);
            const targetId = effect.focus.target_id;
            const record: ToolCallRecord = {
              id: effect.activity_id,
              toolName: effect.tool_name,
              status,
              statusLabel: statusLabel(status),
              summary: effect.summary,
              timestampLabel:
                previous?.timestampLabel ?? formatSiteTimestamp(new Date().toISOString()),
              revisionLabel: visibleContext
                ? `W${visibleContext.worldRevision} · P${visibleContext.planRevision}`
                : "Revision pending",
              affectedObjectLabels:
                visibleContext && targetId ? [findObjectLabel(visibleContext, targetId)] : [],
              inputPreview: exchange
                ? previewJson(exchange.input)
                : "Awaiting browser execution input",
              outputPreview: exchange?.result ? previewJson(exchange.result) : effect.summary,
            };
            return [record, ...current.filter((item) => item.id !== effect.activity_id)].slice(
              0,
              16,
            );
          });

          if (!visibleContext) return;
          const targetId = effect.focus.target_id;
          if (effect.outcome === "success") {
            if (targetId) {
              focusSiteTarget(targetId, visibleContext, effect.focus.point_mm);
              const event = findEvent(visibleContext, targetId);
              setSelection({
                id: targetId,
                kind: event ? "conflict" : findObjectKind(visibleContext, targetId),
                label: findObjectLabel(visibleContext, targetId),
              });
            }
            if (effect.focus.surface === "proposal") setViewMode("compare");
            if (effect.focus.surface === "rehearsal") {
              const isRobustnessRun = effect.tool_name === "run_robustness_rehearsal";
              const candidateId = visibleContext.candidateRehearsal?.id;
              setViewMode(isRobustnessRun || targetId === candidateId ? "compare" : "baseline");
              setCurrentSecond(0);
              setIsPlaying(!isRobustnessRun);
              setHasPlayedBaseline(true);
            }
            if (effect.focus.surface === "conflicts") {
              const event = targetId ? findEvent(visibleContext, targetId) : undefined;
              if (event) setCurrentSecond(event.startSecond);
            }
            if (effect.focus.surface === "briefing") setBriefingOpen(true);
            if (effect.focus.surface === "review") setViewMode("compare");
            if (effect.focus.surface === "history") {
              setViewMode(visibleContext.activeProposal ? "compare" : "baseline");
            }
          }
        }, options.signal);

        if (settled && effect.outcome === "success") {
          const control =
            effect.focus.surface === "review"
              ? document.getElementById("ss-approval-title")
              : effect.focus.surface === "briefing"
                ? document.querySelector(".ss-briefing-drawer")
                : null;
          control?.scrollIntoView({ block: "nearest", behavior: "smooth" });
        }
      } finally {
        if (settled) {
          activeToolActivities.current.delete(effect.activity_id);
          if (pendingRealtimeRefresh.current) realtimeRefreshRequest.current?.();
        }
      }
    },
    [commitVisible, fetchContext, focusSiteTarget, installFetchedContext, toolExchanges],
  );

  useEffect(() => {
    const registration = registerSiteTools(observedToolApi, {
      readPageContext: () => pageContextRef.current,
      presentToolActivity,
    });
    const modelContext = document.modelContext;
    if (!registration.supported || !modelContext) {
      return () => registration.dispose();
    }

    let stopped = false;
    const readTools = async () => {
      try {
        const tools = await getNormalizedSiteTools(modelContext);
        if (stopped) return;
        setRegisteredTools(tools);
        if (tools.length === SITE_TOOL_NAMES.length) {
          setWebMcpAvailability("ready");
          setWebMcpDetail("The live Riverside site tools are registered in this page.");
        } else {
          setWebMcpAvailability("error");
          setWebMcpDetail(
            `The browser reports ${tools.length} of ${SITE_TOOL_NAMES.length} expected site tools.`,
          );
        }
      } catch (error) {
        if (stopped) return;
        setWebMcpAvailability("error");
        setWebMcpDetail(`Tool inspection failed: ${errorSummary(error)}`);
      }
    };
    const toolChange = () => void readTools();
    modelContext.addEventListener("toolchange", toolChange);
    void registration.ready.then(
      () => readTools(),
      (error: unknown) => {
        if (stopped) return;
        setWebMcpAvailability("error");
        setWebMcpDetail(`Tool registration failed: ${errorSummary(error)}`);
      },
    );
    return () => {
      stopped = true;
      modelContext.removeEventListener("toolchange", toolChange);
      registration.dispose();
    };
  }, [observedToolApi, presentToolActivity]);

  const copyText = useCallback(async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setLiveMessage(`${label} copied.`);
    } catch {
      setLiveMessage(`${label} is visible and ready to copy manually.`);
    }
  }, []);

  const openAgentCompanion = useCallback(() => {
    const url = createAgentCompanionUrl(window.location, roomId);
    const companion = window.open(url, "_blank", "noopener,noreferrer");
    setLiveMessage(
      companion
        ? "Agent companion opened with bounded room authority."
        : "The browser blocked the companion tab; copy the room link from the address bar and open /companion.",
    );
  }, [roomId]);

  const inspectLatestWorldChange = useCallback(() => {
    const activeContext = contextRef.current;
    if (!activeContext) return;
    const target = activeContext.world.snapshot.lockedConstraints.at(-1);
    const targetId =
      target?.kind === "gate_state"
        ? target.gateId
        : target?.kind === "zone_access"
          ? target.zoneId
          : target?.kind === "barrier_position"
            ? target.barrierId
            : (target?.id ?? "site");
    focusSiteTarget(targetId, activeContext);
  }, [focusSiteTarget]);

  const runHumanMutation = useCallback(
    async (
      action: string,
      execute: (
        activeContext: SiteWorkspaceContext,
        options: SiteToolRequestOptions,
      ) => Promise<SiteToolResult>,
      afterSuccess?: (next: SiteWorkspaceContext) => void,
    ) => {
      if (humanController.current !== null) return;
      const activeContext = contextRef.current;
      if (!activeContext) return;
      const controller = new AbortController();
      humanController.current = controller;
      setPendingAction(action);
      setActionError(null);
      try {
        const result = await execute(activeContext, { signal: controller.signal });
        if (!result.ok) {
          setActionError(result.summary);
          setLiveMessage(result.summary);
          if (result.status === "stale") {
            const fetched = await fetchContext(controller.signal);
            installFetchedContext(fetched);
          }
          return;
        }
        const fetched = await fetchContext(controller.signal);
        await commitVisible(() => {
          installFetchedContext(fetched);
          setActiveToolEffect(null);
          afterSuccess?.(fetched.value);
          setLiveMessage(result.summary);
        }, controller.signal);
      } catch (error) {
        if (!isAbortError(error)) {
          setActionError(errorSummary(error));
          setLiveMessage(errorSummary(error));
        }
      } finally {
        if (humanController.current === controller) {
          humanController.current = null;
          setPendingAction(null);
          if (pendingRealtimeRefresh.current) realtimeRefreshRequest.current?.();
        }
      }
    },
    [commitVisible, fetchContext, installFetchedContext],
  );

  useEffect(
    () => () => {
      humanController.current?.abort(
        new DOMException("The site workspace was closed.", "AbortError"),
      );
    },
    [],
  );

  const setGateState = useCallback(
    (state: "open" | "closed") => {
      void runHumanMutation("gate-b", (activeContext, options) =>
        requireHumanApi().applyLockedWorldEvent(
          {
            operation_id: createSiteOperationId(`gate-b-${state}`),
            expected_world_revision: activeContext.worldRevision,
            expected_plan_revision: activeContext.planRevision,
            edit: {
              kind: "set_gate_state",
              gate_id: "gate-b",
              state,
              reason:
                state === "closed"
                  ? "Keep Gate B closed for the east-wing pour."
                  : "Keep Gate B open for the east-wing pour.",
            },
          },
          options,
        ),
      );
    },
    [requireHumanApi, runHumanMutation],
  );

  const setSidewalkAccess = useCallback(
    (access: "open" | "closed") => {
      if (access === "closed") {
        setActionError(
          "Shiftscape only records the verified keep-open public-sidewalk constraint in this operation.",
        );
        setLiveMessage("No sidewalk closure was recorded.");
        return;
      }
      void runHumanMutation("sidewalk-open", (activeContext, options) =>
        requireHumanApi().applyLockedWorldEvent(
          {
            operation_id: createSiteOperationId("sidewalk-open"),
            expected_world_revision: activeContext.worldRevision,
            expected_plan_revision: activeContext.planRevision,
            edit: {
              kind: "keep_sidewalk_open",
              zone_id: "zone-public-sidewalk",
              reason: "Keep the Riverside Avenue public sidewalk open throughout the pour.",
            },
          },
          options,
        ),
      );
    },
    [requireHumanApi, runHumanMutation],
  );

  const commitBarrier = useCallback(() => {
    if (barrierOffsetMetres === 0) {
      setLiveMessage("Move the barrier preview before committing its surveyed position.");
      return;
    }
    void runHumanMutation(
      "barrier-position",
      (activeContext, options) => {
        const barrier = activeContext.world.snapshot.barriers.find(
          (item) => item.id === "barrier-water-main",
        );
        if (!barrier) throw new Error("The water-main protection barrier is unavailable.");
        return requireHumanApi().applyLockedWorldEvent(
          {
            operation_id: createSiteOperationId("barrier-position"),
            expected_world_revision: activeContext.worldRevision,
            expected_plan_revision: activeContext.planRevision,
            edit: {
              kind: "move_barrier",
              barrier_id: barrier.id,
              path: {
                points: barrier.path.points.map((point) => ({
                  x: point.x + Math.round(barrierOffsetMetres * 1_000),
                  z: point.z,
                })),
              },
              reason: `Move and lock the water-main barrier ${Math.abs(barrierOffsetMetres).toFixed(1)} m ${barrierOffsetMetres > 0 ? "east" : "west"}.`,
            },
          },
          options,
        );
      },
      () => setBarrierOffsetMetres(0),
    );
  }, [barrierOffsetMetres, requireHumanApi, runHumanMutation]);

  const placeSiteNote = useCallback(
    (scenePosition: SiteCoordinate) => {
      const activeContext = contextRef.current;
      const text = noteText.trim();
      if (!activeContext || text.length === 0) return;
      const sitePosition = scenePointToSiteMm(scenePosition, activeContext.world.snapshot);
      const area = noteArea(sitePosition, activeContext.world.snapshot);
      void runHumanMutation(
        "site-note",
        (freshContext, options) =>
          requireHumanApi().applyLockedWorldEvent(
            {
              operation_id: createSiteOperationId("site-note"),
              expected_world_revision: freshContext.worldRevision,
              expected_plan_revision: freshContext.planRevision,
              edit: {
                kind: "add_no_truck_note",
                text,
                position_mm: area.position,
                area: { points: area.points },
                reason: `Place field note and lock a no-truck area: ${text}`,
              },
            },
            options,
          ),
        () => {
          setNotePlacementEnabled(false);
          setNoteText("");
        },
      );
    },
    [noteText, requireHumanApi, runHumanMutation],
  );

  const approvePlan = useCallback(() => {
    void runHumanMutation("approval", (activeContext, options) => {
      const request = activeContext.currentReviewRequest;
      if (!request) throw new Error("No current agent review request is ready for approval.");
      return requireHumanApi().approvePlan(
        {
          operation_id: createSiteOperationId("approve-plan"),
          expected_world_revision: activeContext.worldRevision,
          expected_plan_revision: activeContext.planRevision,
          request_id: request.id,
          note: "Reviewed against the live Riverside site and rehearsal result.",
        },
        options,
      );
    });
  }, [requireHumanApi, runHumanMutation]);

  const exactUndo = useCallback(() => {
    void runHumanMutation("exact-undo", (activeContext, options) => {
      const change = activeContext.latestReversibleChange;
      if (!change) throw new Error("There is no reversible room change at the current head.");
      return requireHumanApi().undo(
        {
          operation_id: createSiteOperationId("exact-undo"),
          expected_world_revision: activeContext.worldRevision,
          expected_plan_revision: activeContext.planRevision,
          target_activity_id: change.activityId,
          reason: `Restore the exact source snapshot for ${change.label}.`,
        },
        options,
      );
    });
  }, [requireHumanApi, runHumanMutation]);

  const answerFieldQuestion = useCallback(() => {
    const activeContext = contextRef.current;
    const question = activeContext?.pendingFieldQuestion;
    if (!activeContext || !question) return;
    const region = activeContext.world.snapshot.movementGraph.groundRegions.find(
      (candidate) => candidate.id === question.targetId,
    );
    const gate = activeContext.world.snapshot.gates.find(
      (candidate) => candidate.id === question.targetId,
    );
    const draft: FieldAnswerDraft =
      fieldAnswerDraft?.questionId === question.id
        ? fieldAnswerDraft
        : {
            questionId: question.id,
            note: "",
            condition: region?.condition ?? "firm",
            vehicleAccess: region?.vehicleAccess ?? "open",
            gateState: gate?.state ?? "open",
          };
    if (draft.note.trim().length === 0) {
      setActionError("Record the field observation before locking it into the site.");
      return;
    }
    void runHumanMutation(
      "field-question-answer",
      (freshContext, options) =>
        requireHumanApi().answerFieldQuestion(
          {
            operation_id: createSiteOperationId("field-question-answer"),
            expected_world_revision: freshContext.worldRevision,
            expected_plan_revision: freshContext.planRevision,
            question_id: question.id,
            answer:
              question.kind === "ground_condition"
                ? {
                    kind: "ground_condition",
                    condition: draft.condition,
                    vehicle_access: draft.vehicleAccess,
                    note: draft.note.trim(),
                  }
                : {
                    kind: "gate_availability",
                    state: draft.gateState,
                    note: draft.note.trim(),
                  },
          },
          options,
        ),
      (nextContext) => {
        setFieldAnswerDraft(undefined);
        setSelection({
          id: question.targetId,
          kind: question.kind === "ground_condition" ? "ground-region" : "gate",
          label: question.targetName,
        });
        focusSiteTarget(question.targetId, nextContext, question.position);
      },
    );
  }, [fieldAnswerDraft, focusSiteTarget, requireHumanApi, runHumanMutation]);

  const resetWorkspace = useCallback(() => {
    window.location.assign(createFreshSiteRoomUrl(window.location, window.localStorage));
  }, []);

  const retryLoad = useCallback(() => {
    const controller = new AbortController();
    setLoading(true);
    setLoadError(null);
    void fetchContext(controller.signal).then(
      (fetched) => {
        installFetchedContext(fetched);
        setLoading(false);
      },
      (error: unknown) => {
        setLoading(false);
        if (!isAbortError(error)) setLoadError(errorSummary(error));
      },
    );
  }, [fetchContext, installFetchedContext]);

  if (loading || !context) {
    return (
      <div className="app-shell">
        <main className={loadError ? "error-state" : "loading-state"}>
          {loadError ? null : <span className="loading-mark" aria-hidden="true" />}
          <p className="eyebrow">Shiftscape · Riverside Medical Center</p>
          <h1>
            {loadError ? "The live site room is unavailable" : "Reading the live construction site"}
          </h1>
          <p>
            {loadError ??
              "Loading exact site geometry, current revisions, the opening rehearsal, and human-locked constraints."}
          </p>
          <div
            id="shiftscape-provisioning-challenge"
            className="provisioning-challenge"
            aria-label="Workspace security check"
          />
          {loadError ? (
            <button type="button" className="button button--primary" onClick={retryLoad}>
              Retry site room
            </button>
          ) : null}
        </main>
      </div>
    );
  }

  const world = context.world.snapshot;
  const baselinePlan = context.baselinePlan?.snapshot ?? context.plan.snapshot;
  const baselineReport = context.baselineRehearsal?.report;
  const candidateReport = context.candidateRehearsal?.report;
  const status = workspaceStatus(context);
  const previewWorld = constrainedWorldPreview(world, barrierOffsetMetres);
  const issuedPlan = context.currentApproval ? context.plan.snapshot : baselinePlan;
  const issuedReport = context.currentApproval
    ? (candidateReport ?? baselineReport)
    : baselineReport;
  const activeReport =
    viewMode === "live"
      ? issuedReport
      : viewMode === "baseline"
        ? baselineReport
        : (candidateReport ?? baselineReport);
  const projection = projectSpatialWorkspace({
    world: previewWorld,
    baselinePlan,
    currentSecond,
    livePlan: issuedPlan,
    ...(context.activeProposal ? { proposal: context.activeProposal.proposal } : {}),
    ...(baselineReport ? { baselineReport } : {}),
    ...(candidateReport ? { proposalReport: candidateReport } : {}),
    ...(issuedReport ? { liveReport: issuedReport } : {}),
    ...(activeReport ? { activeReport } : {}),
    statusLabel: status.label,
  });
  const exactPrompt = exactSitePrompt(context);
  const baselineMetrics = baselineReport?.metrics;
  const proposalMetrics = candidateReport?.metrics;
  const robustnessReport = context.currentRobustness?.report;
  const baselineEpisodes = baselineReport ? groupHazardEpisodes(baselineReport.events) : [];
  const candidateEpisodes = candidateReport ? groupHazardEpisodes(candidateReport.events) : [];
  const baselineCriticalEpisodes = baselineEpisodes.filter(
    (episode) => episode.severity === "critical",
  ).length;
  const candidateCriticalEpisodes = candidateEpisodes.filter(
    (episode) => episode.severity === "critical",
  ).length;
  const firstCriticalEvent = baselineReport?.events
    .filter((event) => event.severity === "critical")
    .toSorted((left, right) => left.startSecond - right.startSecond)[0];
  const stale =
    context.planWorldRevision !== context.worldRevision ||
    Boolean(context.activeProposal && (!context.proposalFresh || staleToolRejection !== null));
  const toolRunning = activeToolEffect?.phase === "started";
  const busy = pendingAction !== null || toolRunning;
  const latestWorldChange = [...context.activity]
    .reverse()
    .find((activity) => activity.type === "world_changed");
  const latestWorldChangeLabel = latestWorldChange?.summary.replace(
    /\s+W\d+→W\d+; P\d+ is now stale\.$/,
    ` Live site is W${context.worldRevision}.`,
  );

  const header: SiteHeaderModel = {
    siteName: displaySiteName(world.name),
    operationLabel: "East-wing concrete pour",
    shiftWindowLabel: `Tomorrow · ${formatDuration(world.settings.horizonSeconds)} movement rehearsal`,
    connectionState: connection,
    connectionLabel:
      connection === "live"
        ? "Live room"
        : connection === "reconnecting"
          ? "Reconnecting"
          : connection === "connecting"
            ? "Connecting"
            : "Offline",
    revisions: {
      worldRevision: context.worldRevision,
      planRevision: context.planRevision,
      statusLabel: status.label,
      statusTone: status.tone,
      updatedLabel: formatSiteTimestamp(lastSyncedAt),
    },
  };

  const webMcp: WebMcpStatusModel = {
    availability: webMcpAvailability,
    label:
      webMcpAvailability === "ready"
        ? "Ready"
        : webMcpAvailability === "registering"
          ? "Registering"
          : webMcpAvailability === "error"
            ? "Failed"
            : "Unavailable",
    detail: webMcpDetail,
    exactPrompt,
    registeredToolCount: registeredTools.length,
    browserHint:
      webMcpAvailability === "unsupported"
        ? "Human site controls remain available. Agent collaboration requires a supported Chrome WebMCP runtime or ChatGPT in-app browser."
        : "Tools operate on this exact room; site edits and approval remain human-only.",
  };

  let outcomeLabel = "Opening rehearsal exposes the movement risk";
  let outcomeSummary = baselineMetrics
    ? `${baselineCriticalEpisodes} critical of ${baselineEpisodes.length} calculated hazard episodes across truck, pump, crew, crane, and protected-access movement.`
    : "The opening rehearsal has not been recorded by the site room.";
  let outcomeTone: DecisionRailModel["outcomeTone"] = "warning";
  if (context.currentApproval) {
    outcomeLabel = "The rehearsed shift plan is approved";
    outcomeSummary = `Maya Chen approved P${context.planRevision} against W${context.worldRevision}. The briefing and exact compensating undo remain available.`;
    outcomeTone = "positive";
  } else if (stale) {
    outcomeLabel = "The ghost proposal is no longer runnable";
    outcomeSummary = `P${context.activeProposal?.proposal.plan.revision ?? context.planRevision} was based on W${context.activeProposal?.proposal.baseWorldRevision ?? context.planWorldRevision}; the live site is W${context.worldRevision}. No decision was recorded.`;
    outcomeTone = "critical";
  } else if (context.currentReviewRequest) {
    outcomeLabel = "The improved plan is ready for human review";
    outcomeSummary = `The agent requested review of P${context.planRevision} and rehearsal ${context.currentReviewRequest.rehearsalArtifactId}. Only the superintendent can approve it.`;
    outcomeTone = "info";
  } else if (proposalMetrics) {
    const nominalPasses = passesReview(proposalMetrics);
    if (!nominalPasses) {
      outcomeLabel = "The ghost plan still carries calculated hazards";
      outcomeSummary = `${candidateCriticalEpisodes} critical of ${candidateEpisodes.length} hazard episodes, ${proposalMetrics.vehicleOverlapEvents} vehicle overlaps, ${proposalMetrics.totalServiceQueueSeconds}s pump queue, and ${proposalMetrics.deliveredConcreteVolumeCubicYards}/${proposalMetrics.requiredConcreteVolumeCubicYards} yd³ delivered.`;
      outcomeTone = "warning";
    } else if (robustnessReport === undefined) {
      outcomeLabel = "The nominal rehearsal is clear; operational variation remains";
      outcomeSummary =
        "Run the server-owned delay and gate-closure matrix before this proposal can enter human review.";
      outcomeTone = "info";
    } else if (!robustnessReport.robust) {
      outcomeLabel = "The plan fails realistic operational variation";
      outcomeSummary = `${robustnessReport.passedScenarioCount}/${robustnessReport.scenarioCount} bounded delay and closure conditions passed. Worst case: ${robustnessReport.worstScenario.label}.`;
      outcomeTone = "critical";
    } else {
      outcomeLabel = "The plan survives the bounded operational rehearsal";
      outcomeSummary = `Nominal plus ${robustnessReport.passedScenarioCount}/${robustnessReport.scenarioCount} delay and gate-closure conditions pass against the exact W${context.worldRevision}/P${context.planRevision} fingerprint. The worst condition, ${robustnessReport.worstScenario.label}, holds trucks for ${formatDuration(robustnessReport.worstScenario.metrics.totalGateQueueSeconds)} at the controlled gate with ${formatDuration(robustnessReport.worstScenario.metrics.totalServiceQueueSeconds)} live-route queue and no safety episodes.`;
      outcomeTone = "positive";
    }
  } else if (context.activeProposal) {
    outcomeLabel = "The agent proposal is a non-destructive ghost";
    outcomeSummary = `${context.activeProposal.proposal.title}. It cannot be reviewed until the exact current candidate is rehearsed.`;
    outcomeTone = "info";
  }
  if (actionError) outcomeSummary = `${actionError} ${outcomeSummary}`;

  let nextAction: DecisionRailModel["nextAction"];
  if (context.currentApproval) {
    nextAction = {
      label: "Open shift briefing",
      detail:
        "Read the approved arrival sequence, locked controls, stop-work triggers, and fingerprint.",
      pending: false,
      disabled: false,
      onAction: () => setBriefingOpen(true),
    };
  } else if (context.currentReviewRequest) {
    nextAction = {
      label: "Review rehearsed plan",
      detail: "Inspect the calculated result below, then make the human-only decision.",
      controlId: "site-review-action",
      pending: pendingAction === "approval",
      disabled: busy,
      onAction: () =>
        document.getElementById("ss-approval-title")?.scrollIntoView({ behavior: "smooth" }),
    };
  } else if (stale) {
    nextAction = {
      label: "Copy recovery prompt",
      detail: "The agent must read W again and revise without weakening the locked site reality.",
      controlId: "site-recovery-action",
      pending: toolRunning,
      disabled: pendingAction !== null,
      onAction: () => void copyText(exactPrompt, "Recovery prompt"),
    };
  } else if (context.activeProposal) {
    nextAction = {
      label: "Copy rehearsal prompt",
      detail:
        "Ask the connected agent to calculate the current ghost plan and request review only if it passes.",
      controlId: "site-rehearsal-action",
      pending: toolRunning,
      disabled: pendingAction !== null,
      onAction: () => void copyText(exactPrompt, "Rehearsal prompt"),
    };
  } else if (!hasPlayedBaseline) {
    nextAction = {
      label: "Play baseline rehearsal",
      detail:
        "Watch the issued mixer sequence collide with workers, access routes, and the crane envelope.",
      controlId: "site-baseline-action",
      pending: false,
      disabled: baselineReport === undefined,
      onAction: () => {
        setViewMode("baseline");
        setCurrentSecond(Math.max(0, (firstCriticalEvent?.startSecond ?? 5) - 5));
        if (firstCriticalEvent) {
          setSelection({
            id: firstCriticalEvent.id,
            kind: "conflict",
            label: firstCriticalEvent.message,
          });
          focusSiteTarget(firstCriticalEvent.id, context, firstCriticalEvent.focus);
        }
        setIsPlaying(true);
        setHasPlayedBaseline(true);
        setLiveMessage(
          firstCriticalEvent
            ? `Opening baseline rehearsal approaching the first critical event at ${formatRehearsalTime(firstCriticalEvent.startSecond)}.`
            : "Opening baseline rehearsal playing from the operation start.",
        );
      },
    };
  } else {
    nextAction = {
      label: "Copy agent proposal prompt",
      detail:
        "Let the agent read exact site state and create a ghost plan; no physical site change or approval is permitted.",
      controlId: "site-agent-action",
      pending: toolRunning,
      disabled: pendingAction !== null,
      onAction: () => void copyText(exactPrompt, "Agent prompt"),
    };
  }

  const decision: DecisionRailModel = {
    eyebrow: "Tomorrow's pour decision",
    outcomeLabel,
    outcomeSummary,
    outcomeTone,
    signals: [
      {
        id: "conflicts",
        label: candidateReport ? "Candidate critical / episodes" : "Baseline critical / episodes",
        value: candidateReport
          ? `${candidateCriticalEpisodes} / ${candidateEpisodes.length}`
          : `${baselineCriticalEpisodes} / ${baselineEpisodes.length}`,
        tone:
          (candidateReport ? candidateCriticalEpisodes : baselineCriticalEpisodes) > 0
            ? "critical"
            : "positive",
      },
      {
        id: "constraints",
        label: "Locked reality",
        value: `${context.lockedConstraintCount} constraint${context.lockedConstraintCount === 1 ? "" : "s"}`,
        tone: context.lockedConstraintCount > 0 ? "warning" : "neutral",
      },
      {
        id: "robustness",
        label: "Operational variation",
        value:
          robustnessReport === undefined
            ? "Not rehearsed"
            : `${robustnessReport.passedScenarioCount} / ${robustnessReport.scenarioCount} pass`,
        tone:
          robustnessReport === undefined
            ? "neutral"
            : robustnessReport.robust
              ? "positive"
              : "critical",
      },
      {
        id: "agent-activity",
        label: "Current WebMCP effect",
        value: activeToolEffect?.summary ?? "No current tool effect",
        tone:
          activeToolEffect?.outcome === "error" || activeToolEffect?.outcome === "stale"
            ? "critical"
            : activeToolEffect?.outcome === "success"
              ? "positive"
              : "info",
      },
    ],
    nextAction,
  };

  const metricModel: MetricComparisonModel = {
    baselineLabel: `Opening baseline P${context.baselinePlan?.revision ?? context.planRevision}`,
    proposalLabel: context.activeProposal
      ? `${stale ? "Stale " : ""}proposal P${context.activeProposal.proposal.plan.revision}`
      : "No proposal yet",
    proposalAvailable: proposalMetrics !== undefined,
    items: baselineMetrics
      ? rehearsalMetricItems(baselineMetrics, proposalMetrics, {
          baseline: {
            total: baselineEpisodes.length,
            critical: baselineCriticalEpisodes,
            rawEvents: baselineReport?.events.length ?? 0,
          },
          ...(proposalMetrics
            ? {
                proposal: {
                  total: candidateEpisodes.length,
                  critical: candidateCriticalEpisodes,
                  rawEvents: candidateReport?.events.length ?? 0,
                },
              }
            : {}),
        })
      : [],
  };

  const timeline: TimelineModel = {
    minimum: 0,
    maximum: world.settings.horizonSeconds,
    current: Math.round(currentSecond),
    step: 1,
    startLabel: formatRehearsalTime(0),
    currentLabel: formatRehearsalTime(currentSecond),
    endLabel: formatRehearsalTime(world.settings.horizonSeconds),
    ariaValueText: `${formatRehearsalTime(currentSecond)}, ${viewMode} rehearsal`,
    isPlaying,
    speed: playbackSpeed,
    speedOptions: playbackSpeeds,
    onSeek: (value) => {
      setCurrentSecond(value);
      setIsPlaying(false);
    },
    onPlayPause: () => {
      setHasPlayedBaseline(true);
      setIsPlaying((playing) => !playing);
    },
    onStepBackward: () => {
      setIsPlaying(false);
      setCurrentSecond((second) => Math.max(0, second - 15));
    },
    onStepForward: () => {
      setIsPlaying(false);
      setCurrentSecond((second) => Math.min(world.settings.horizonSeconds, second + 15));
    },
    onSpeedChange: setPlaybackSpeed,
  };

  const gateB = world.gates.find((gate) => gate.id === "gate-b");
  const gateBLocked = world.lockedConstraints.some(
    (constraint) => constraint.kind === "gate_state" && constraint.gateId === "gate-b",
  );
  const sidewalk = world.zones.find((zone) => zone.id === "zone-public-sidewalk");
  const sidewalkLocked = world.lockedConstraints.some(
    (constraint) =>
      constraint.kind === "zone_access" && constraint.zoneId === "zone-public-sidewalk",
  );
  const barrierLocked = world.lockedConstraints.some(
    (constraint) =>
      constraint.kind === "barrier_position" && constraint.barrierId === "barrier-water-main",
  );
  const pendingFieldQuestion = context.pendingFieldQuestion;
  const fieldRegion = pendingFieldQuestion
    ? world.movementGraph.groundRegions.find(
        (region) => region.id === pendingFieldQuestion.targetId,
      )
    : undefined;
  const fieldGate = pendingFieldQuestion
    ? world.gates.find((gate) => gate.id === pendingFieldQuestion.targetId)
    : undefined;
  const activeFieldDraft: FieldAnswerDraft | undefined = pendingFieldQuestion
    ? fieldAnswerDraft?.questionId === pendingFieldQuestion.id
      ? fieldAnswerDraft
      : {
          questionId: pendingFieldQuestion.id,
          note: "",
          condition: fieldRegion?.condition ?? "firm",
          vehicleAccess: fieldRegion?.vehicleAccess ?? "open",
          gateState: fieldGate?.state ?? "open",
        }
    : undefined;
  const fieldQuestionControl: ConstraintEditorModel["fieldQuestion"] =
    pendingFieldQuestion && activeFieldDraft
      ? pendingFieldQuestion.kind === "ground_condition"
        ? {
            id: pendingFieldQuestion.id,
            kind: "ground_condition",
            question: pendingFieldQuestion.question,
            targetLabel: pendingFieldQuestion.targetName,
            condition: activeFieldDraft.condition,
            vehicleAccess: activeFieldDraft.vehicleAccess,
            note: activeFieldDraft.note,
            maximumNoteLength: 240,
            pending: pendingAction === "field-question-answer",
            onConditionChange: (condition) =>
              setFieldAnswerDraft({ ...activeFieldDraft, condition }),
            onVehicleAccessChange: (vehicleAccess) =>
              setFieldAnswerDraft({ ...activeFieldDraft, vehicleAccess }),
            onNoteChange: (note) => setFieldAnswerDraft({ ...activeFieldDraft, note }),
            onFocus: () => {
              setSelection({
                id: pendingFieldQuestion.targetId,
                kind: "ground-region",
                label: pendingFieldQuestion.targetName,
              });
              focusSiteTarget(
                pendingFieldQuestion.targetId,
                context,
                pendingFieldQuestion.position,
              );
            },
            onSubmit: answerFieldQuestion,
          }
        : {
            id: pendingFieldQuestion.id,
            kind: "gate_availability",
            question: pendingFieldQuestion.question,
            targetLabel: pendingFieldQuestion.targetName,
            state: activeFieldDraft.gateState,
            note: activeFieldDraft.note,
            maximumNoteLength: 240,
            pending: pendingAction === "field-question-answer",
            onStateChange: (gateState) => setFieldAnswerDraft({ ...activeFieldDraft, gateState }),
            onNoteChange: (note) => setFieldAnswerDraft({ ...activeFieldDraft, note }),
            onFocus: () => {
              setSelection({
                id: pendingFieldQuestion.targetId,
                kind: "gate",
                label: pendingFieldQuestion.targetName,
              });
              focusSiteTarget(
                pendingFieldQuestion.targetId,
                context,
                pendingFieldQuestion.position,
              );
            },
            onSubmit: answerFieldQuestion,
          }
      : undefined;
  const constraints: ConstraintEditorModel = {
    fieldQuestion: fieldQuestionControl,
    gateB: {
      id: "site-control-gate-b",
      label: gateB?.name ?? "Gate B",
      state: gateB?.state ?? "closed",
      locked: gateBLocked,
      detail: "Commit the superintendent's access decision into the live world revision.",
      pending: pendingAction === "gate-b",
      onSetState: setGateState,
    },
    publicSidewalk: {
      id: "site-control-sidewalk",
      label: sidewalk?.name ?? "Riverside Avenue public sidewalk",
      access: sidewalk?.access ?? "open",
      locked: sidewalkLocked,
      detail:
        "The verified operation keeps this public route open; Shiftscape will not invent a closure.",
      pending: pendingAction === "sidewalk-open",
      onSetAccess: setSidewalkAccess,
    },
    barrier: {
      id: "site-control-barrier",
      label: "Water-main protection barrier",
      value: barrierOffsetMetres,
      minimum: -4,
      maximum: 4,
      step: 0.5,
      positionLabel:
        barrierOffsetMetres === 0
          ? "Current surveyed line"
          : `${Math.abs(barrierOffsetMetres).toFixed(1)} m ${barrierOffsetMetres > 0 ? "east" : "west"} preview`,
      locked: barrierLocked,
      detail:
        "Preview the geometry in the site, then commit the surveyed line as a locked constraint.",
      pending: pendingAction === "barrier-position",
      onPositionChange: (value) => {
        setBarrierOffsetMetres(value);
        focusSiteTarget("barrier-water-main", context);
      },
      onCommitPosition: commitBarrier,
    },
    spatialNote: {
      id: "site-control-note",
      label: "No-truck field note",
      value: noteText,
      maximumLength: 240,
      placementLabel: "Select the affected ground in the shared site",
      isPlacing: notePlacementEnabled,
      detail: "A placed note becomes a structured 6 m × 6 m no-truck area, not free-floating text.",
      pending: pendingAction === "site-note",
      onValueChange: setNoteText,
      onBeginPlacement: () => {
        setNotePlacementEnabled(true);
        setLiveMessage("Select the affected ground in the spatial workspace.");
      },
      onCancelPlacement: () => setNotePlacementEnabled(false),
    },
  };

  const candidatePasses = Boolean(
    proposalMetrics && passesReview(proposalMetrics) && robustnessReport?.robust,
  );
  const reviewReady = Boolean(context.currentReviewRequest && candidatePasses && !stale);
  const approval = {
    state: context.currentApproval
      ? ("approved" as const)
      : pendingAction === "approval"
        ? ("approving" as const)
        : reviewReady
          ? ("ready" as const)
          : ("blocked" as const),
    planLabel: `W${context.worldRevision} · P${context.planRevision}`,
    statusLabel: context.currentApproval
      ? "Human approval recorded"
      : reviewReady
        ? "Exact candidate ready"
        : stale
          ? "Stale proposal blocked"
          : "Agent review request required",
    summary: context.currentApproval
      ? `Approved by ${context.currentApproval.approvedBy.name} against rehearsal ${context.currentApproval.rehearsalArtifactId}.`
      : reviewReady
        ? "The current fingerprint passes the server's spatial review gates. Approval remains a superintendent decision."
        : "Approval stays disabled until a fresh proposal, current rehearsal, and agent review request agree on the same W/P fingerprint.",
    checklist:
      proposalMetrics && (candidatePasses || context.currentApproval)
        ? [
            `${proposalMetrics.criticalConflictCount} critical conflicts`,
            `${proposalMetrics.blockageDurationSeconds}s protected-access blockage`,
            `${proposalMetrics.workerVehicleProximityEvents} worker–vehicle proximity events`,
            `${proposalMetrics.craneZoneViolations} crane-zone violations`,
            `${proposalMetrics.vehicleOverlapEvents} physical vehicle overlaps`,
            `${proposalMetrics.totalServiceQueueSeconds}s pump queue · max ${proposalMetrics.maximumServiceQueueLength} waiting`,
            `${proposalMetrics.deliveredConcreteVolumeCubicYards}/${proposalMetrics.requiredConcreteVolumeCubicYards} yd³ delivered`,
            `Nominal + ${robustnessReport?.passedScenarioCount ?? 0}/${robustnessReport?.scenarioCount ?? 0} bounded operational conditions passed`,
          ]
        : [],
    disabledReason: stale
      ? "The proposal was created against an older world revision. No decision can be recorded."
      : robustnessReport === undefined
        ? "A current passing nominal and operational robustness rehearsal are required."
        : !robustnessReport.robust
          ? "One or more bounded delay or gate-closure conditions failed. Replan before review."
          : "A current passing rehearsal and agent review request are required.",
    approvedByLabel: context.currentApproval
      ? `${context.currentApproval.approvedBy.name} · ${formatSiteTimestamp(context.currentApproval.occurredAt)}`
      : "",
    onApprove: approvePlan,
    onOpenBriefing: () => setBriefingOpen(true),
  };

  const reversibleChange = context.latestReversibleChange;
  const undoModel: ExactUndoModel = {
    available: reversibleChange !== undefined,
    label: reversibleChange ? `Undo ${reversibleChange.label}` : "No eligible change",
    detail: reversibleChange
      ? `Restore revision ${reversibleChange.fromRevision} as a new compensating ${reversibleChange.kind} revision. Audit history remains intact.`
      : "Shiftscape only offers undo when the exact current head is eligible.",
    pending: pendingAction === "exact-undo",
    onUndo: exactUndo,
  };

  const briefing = shiftBriefingModel(context);
  const briefingText = [
    briefing.title,
    briefing.shiftWindowLabel,
    briefing.objective,
    "",
    ...briefing.arrivalSequence,
    "",
    ...briefing.siteControls,
    "",
    ...briefing.stopWorkTriggers,
    "",
    briefing.approvalLabel,
    briefing.revisionLabel,
  ].join("\n");

  const auditRecords: readonly AuditRecord[] = [...context.activity]
    .reverse()
    .slice(0, 24)
    .map((activity) => ({
      id: activity.id,
      actorLabel: activity.actor.name,
      actionLabel: activity.summary,
      timestampLabel: formatSiteTimestamp(activity.occurredAt),
      revisionLabel: `W${activity.worldRevision} · P${activity.planRevision}`,
    }));
  const selectedHazard =
    selection?.kind === "conflict"
      ? projection.scene.conflicts.find((conflict) => conflict.id === selection.id)
      : undefined;
  const allRawEvents = [candidateReport, baselineReport]
    .filter((report) => report !== undefined)
    .flatMap((report) => report.events);
  const selectedRawEvents = selectedHazard
    ? selectedHazard.rawEventIds.flatMap((eventId) => {
        const event = allRawEvents.find((candidate) => candidate.id === eventId);
        return event ? [event] : [];
      })
    : [];
  const inspector: InspectorDrawerModel = {
    open: inspectorOpen,
    registeredToolNames: registeredTools.map((tool) => tool.name),
    toolCalls,
    ...(selectedHazard
      ? {
          hazardEvidence: {
            episodeId: selectedHazard.id,
            label: selectedHazard.label,
            summary: `${selectedHazard.eventCount} raw event interval${selectedHazard.eventCount === 1 ? "" : "s"} grouped into ${Math.round(selectedHazard.exposureSeconds)}s exposure across a ${Math.round(selectedHazard.spanSeconds)}s span.`,
            rawEvents: selectedRawEvents.map((event) => ({
              id: event.id,
              kindLabel: event.kind.replaceAll("_", " "),
              severity: event.severity,
              timeLabel: `${formatRehearsalTime(event.startSecond)}–${formatRehearsalTime(event.endSecond)}`,
              durationLabel: `${event.durationSeconds}s exposure`,
              message: event.message,
              ...(event.minimumClearanceMm === undefined
                ? {}
                : {
                    clearanceLabel: `${(event.minimumClearanceMm / 1_000).toFixed(2)}m minimum clearance`,
                  }),
            })),
          },
        }
      : {}),
    auditRecords,
    fingerprintFields: [
      { label: "Site", value: shortDigest(context.siteDigest) },
      {
        label: `World W${context.worldRevision}`,
        value: shortDigest(context.world.snapshotDigest),
      },
      { label: `Plan P${context.planRevision}`, value: shortDigest(context.plan.snapshotDigest) },
      ...(context.candidateRehearsal
        ? [
            {
              label: "Candidate rehearsal",
              value: shortDigest(context.candidateRehearsal.resultDigest),
            },
          ]
        : []),
      ...(context.currentApproval
        ? [{ label: "Human approval", value: shortDigest(context.currentApproval.fingerprint) }]
        : []),
    ],
    onClose: () => setInspectorOpen(false),
  };

  const guide: GuideStripModel = {
    visible: guideVisible,
    steps: [
      {
        id: "baseline",
        controlId: "site-baseline-action",
        label: "See the opening risk",
        detail: "Play the calculated baseline in the shared site.",
        state: hasPlayedBaseline || context.activeProposal ? "complete" : "current",
      },
      {
        id: "proposal",
        controlId: "ss-webmcp-prompt",
        label: "Let the agent stage a ghost plan",
        detail: "Use the exact live prompt through WebMCP.",
        state: context.activeProposal ? "complete" : hasPlayedBaseline ? "current" : "upcoming",
      },
      {
        id: "reality",
        controlId: "site-control-gate-b",
        label: "Lock field reality",
        detail: "Keep Gate B closed or record another physical constraint.",
        state:
          context.lockedConstraintCount > 0
            ? "complete"
            : context.activeProposal
              ? "current"
              : "upcoming",
      },
      {
        id: "recover",
        controlId: "site-recovery-action",
        label: "Reject stale work and recover",
        detail: "The agent must re-read before it can replan.",
        state:
          context.lockedConstraintCount > 0 && context.proposalFresh
            ? "complete"
            : stale
              ? "current"
              : "upcoming",
      },
      {
        id: "approve",
        controlId: "ss-approval-title",
        label: "Make the human decision",
        detail: "Review, approve, brief, and retain exact undo.",
        state: context.currentApproval
          ? "complete"
          : context.currentReviewRequest
            ? "current"
            : "upcoming",
      },
    ],
    onDismiss: () => setGuideVisible(false),
  };

  const staleModel: StaleProposalModel | undefined = stale
    ? {
        proposalLabel: `Proposal P${context.activeProposal?.proposal.plan.revision ?? context.planRevision}`,
        proposalWorldRevision:
          context.activeProposal?.proposal.baseWorldRevision ?? context.planWorldRevision,
        currentWorldRevision: context.worldRevision,
        rejectionSummary: `${staleToolRejection?.summary ?? "The proposal fingerprint no longer matches the live site."} No decision was recorded.`,
        changedRealityLabel:
          latestWorldChangeLabel ??
          `${context.lockedConstraintCount} human-locked site constraint${context.lockedConstraintCount === 1 ? "" : "s"} now define W${context.worldRevision}.`,
        replanLabel: "Copy recovery prompt",
        pending: toolRunning,
        onReadWorldAndReplan: () => void copyText(exactPrompt, "Recovery prompt"),
        onInspectWorldChange: inspectLatestWorldChange,
      }
    : undefined;

  const canvas = (
    <SpatialWorkspace
      embedded
      scene={projection.scene}
      timeline={projection.timeline}
      viewMode={viewMode}
      candidateRehearsalPresent={context.candidateRehearsal !== undefined}
      isPlaying={isPlaying}
      notePlacementEnabled={notePlacementEnabled}
      {...(selection ? { selectedObjectId: selection.id } : {})}
      {...(focusRequest ? { focusRequest } : {})}
      onTimelineChange={(minute) => {
        setCurrentSecond(Math.max(0, Math.min(world.settings.horizonSeconds, (minute - 330) * 60)));
        setIsPlaying(false);
      }}
      onPlaybackToggle={() => {
        setHasPlayedBaseline(true);
        setIsPlaying((playing) => !playing);
      }}
      onViewModeChange={setViewMode}
      onSelectObject={(nextSelection) => {
        setSelection(nextSelection);
        focusSiteTarget(nextSelection.id, context);
      }}
      onPlaceNote={placeSiteNote}
    />
  );

  return (
    <SiteProductShell
      workspaceRole={isAgentCompanion ? "agent" : "human"}
      header={header}
      webMcp={webMcp}
      webMcpActions={{
        onCopyPrompt: (prompt) => copyText(prompt, "Exact WebMCP prompt"),
        onOpenInspector: () => setInspectorOpen(true),
        ...(isAgentCompanion ? {} : { onOpenCompanion: openAgentCompanion }),
      }}
      decision={decision}
      metrics={metricModel}
      timeline={timeline}
      constraints={constraints}
      approval={approval}
      exactUndo={undoModel}
      briefingDrawer={{
        open: briefingOpen,
        briefing,
        onClose: () => setBriefingOpen(false),
        onCopyBriefing: () => copyText(briefingText, "Shift briefing"),
      }}
      inspectorDrawer={inspector}
      guide={guide}
      liveMessage={liveMessage}
      canvas={canvas}
      staleProposal={staleModel}
      {...(isAgentCompanion ? {} : { onResetWorkspace: resetWorkspace })}
    />
  );
}

function ProvisioningWorkspace({
  error,
  onRetry,
}: {
  readonly error: string | null;
  readonly onRetry: () => void;
}) {
  return (
    <div className="app-shell">
      <main className={error ? "error-state" : "loading-state"}>
        {error ? null : <span className="loading-mark" aria-hidden="true" />}
        <p className="eyebrow">Shiftscape · Riverside Medical Center</p>
        <h1>
          {error ? "A secure workspace could not be created" : "Preparing the live site room"}
        </h1>
        <p>
          {error ??
            "Verifying this browser before creating a private, revision-safe workspace for the east-wing pour."}
        </p>
        <div
          id="shiftscape-provisioning-challenge"
          className="provisioning-challenge"
          aria-label="Workspace security check"
        />
        {error ? (
          <button type="button" className="button button--primary" onClick={onRetry}>
            Retry workspace creation
          </button>
        ) : null}
      </main>
    </div>
  );
}

export function App() {
  const companionRequested = isAgentCompanionLocation(window.location);
  const [roomSession, setRoomSession] = useState<WorkspaceSession | undefined>(() =>
    companionRequested
      ? resolveAgentCompanionSession(window.location)
      : resolveSiteRoomSession(window.location, window.localStorage),
  );
  const [provisioningError, setProvisioningError] = useState<string | null>(null);
  const [provisioningAttempt, setProvisioningAttempt] = useState(0);
  const inFlightProvisioning = useRef<Promise<SiteRoomSession> | null>(null);

  useEffect(() => {
    if (roomSession || companionRequested) return;
    let active = true;
    const controller = new AbortController();
    inFlightProvisioning.current ??= (async () => {
      const humanCapability = createHumanCapability();
      const roomId = await provisionSiteRoom(humanCapability, controller.signal);
      return persistSiteRoomSession(window.location, window.localStorage, roomId, humanCapability);
    })();
    void inFlightProvisioning.current.then(
      (session) => {
        if (!active) return;
        setProvisioningError(null);
        setRoomSession(session);
      },
      (error: unknown) => {
        if (!active || isAbortError(error)) return;
        inFlightProvisioning.current = null;
        setProvisioningError(errorSummary(error));
      },
    );
    return () => {
      active = false;
    };
  }, [companionRequested, provisioningAttempt, roomSession]);

  const retryProvisioning = useCallback(() => {
    inFlightProvisioning.current = null;
    setProvisioningError(null);
    setProvisioningAttempt((attempt) => attempt + 1);
  }, []);

  if (!roomSession) {
    if (companionRequested) {
      return (
        <ProvisioningWorkspace
          error="This agent companion link is invalid or incomplete. Ask the superintendent to open a fresh companion link from the live workspace."
          onRetry={() => window.location.assign("/")}
        />
      );
    }
    return <ProvisioningWorkspace error={provisioningError} onRetry={retryProvisioning} />;
  }
  return <SiteWorkspaceApp roomSession={roomSession} />;
}
