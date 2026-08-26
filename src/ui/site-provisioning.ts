const PROVISIONING_ENDPOINT = "/api/provisioning";
const TURNSTILE_SCRIPT_ID = "shiftscape-turnstile-script";
const TURNSTILE_CONTAINER_ID = "shiftscape-provisioning-challenge";
const DEVELOPMENT_TOKEN = "local-development";

interface TurnstileApi {
  render(
    container: HTMLElement,
    options: {
      readonly sitekey: string;
      readonly action: string;
      readonly appearance: "interaction-only";
      readonly theme: "light";
      readonly size: "flexible";
      readonly callback: (token: string) => void;
      readonly "error-callback": () => void;
      readonly "expired-callback": () => void;
    },
  ): string;
  remove(widgetId: string): void;
}

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

type ProvisioningConfiguration =
  | { readonly provider: "development"; readonly action: string }
  | {
      readonly provider: "turnstile";
      readonly action: string;
      readonly siteKey: string;
    };

let turnstileScript: Promise<void> | undefined;

function abortError(reason?: unknown): DOMException {
  return reason instanceof DOMException
    ? reason
    : new DOMException("Workspace provisioning was interrupted.", "AbortError");
}

function readProvisioningConfiguration(value: unknown): ProvisioningConfiguration {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError("Workspace provisioning returned an invalid response.");
  }
  const record = value as Record<string, unknown>;
  if (record.ok !== true || typeof record.action !== "string") {
    const summary = typeof record.summary === "string" ? record.summary : undefined;
    throw new Error(summary ?? "Workspace provisioning is unavailable.");
  }
  if (record.provider === "development") {
    return { provider: "development", action: record.action };
  }
  if (record.provider === "turnstile" && typeof record.site_key === "string") {
    return {
      provider: "turnstile",
      action: record.action,
      siteKey: record.site_key,
    };
  }
  throw new TypeError("Workspace provisioning returned an unsupported provider.");
}

function loadTurnstile(): Promise<void> {
  if (window.turnstile) return Promise.resolve();
  turnstileScript ??= new Promise<void>((resolve, reject) => {
    const existing = document.getElementById(TURNSTILE_SCRIPT_ID) as HTMLScriptElement | null;
    const script = existing ?? document.createElement("script");
    const loaded = () => {
      if (window.turnstile) resolve();
      else reject(new Error("The workspace security check did not initialize."));
    };
    script.addEventListener("load", loaded, { once: true });
    script.addEventListener(
      "error",
      () => reject(new Error("The workspace security check could not be loaded.")),
      { once: true },
    );
    if (!existing) {
      script.id = TURNSTILE_SCRIPT_ID;
      script.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
      script.async = true;
      script.defer = true;
      document.head.append(script);
    }
  }).catch((error: unknown) => {
    turnstileScript = undefined;
    throw error;
  });
  return turnstileScript;
}

async function turnstileToken(
  configuration: Extract<ProvisioningConfiguration, { readonly provider: "turnstile" }>,
  signal: AbortSignal,
): Promise<string> {
  await loadTurnstile();
  if (signal.aborted) throw abortError(signal.reason);
  const container = document.getElementById(TURNSTILE_CONTAINER_ID);
  if (!container || !window.turnstile) {
    throw new Error("The workspace security check is not available on this page.");
  }
  container.replaceChildren();
  return new Promise<string>((resolve, reject) => {
    const widget = { id: undefined as string | undefined };
    const cleanup = () => {
      signal.removeEventListener("abort", aborted);
      if (widget.id && window.turnstile) window.turnstile.remove(widget.id);
    };
    const settle = (token?: string, error?: Error) => {
      cleanup();
      if (token) resolve(token);
      else reject(error ?? new Error("The workspace security check expired. Retry."));
    };
    const aborted = () => settle(undefined, abortError(signal.reason));
    signal.addEventListener("abort", aborted, { once: true });
    widget.id = window.turnstile?.render(container, {
      sitekey: configuration.siteKey,
      action: configuration.action,
      appearance: "interaction-only",
      theme: "light",
      size: "flexible",
      callback: (token) => settle(token),
      "error-callback": () => settle(undefined, new Error("The security check failed. Retry.")),
      "expired-callback": () => settle(undefined, new Error("The security check expired. Retry.")),
    });
  });
}

export async function acquireSiteProvisioningToken(signal: AbortSignal): Promise<string> {
  const response = await fetch(PROVISIONING_ENDPOINT, {
    method: "GET",
    headers: { Accept: "application/json" },
    signal,
  });
  const configuration = readProvisioningConfiguration(await response.json());
  if (!response.ok) throw new Error("Workspace provisioning is unavailable.");
  if (configuration.provider === "development") return DEVELOPMENT_TOKEN;
  return turnstileToken(configuration, signal);
}

export async function provisionSiteRoom(
  humanCapability: string,
  signal: AbortSignal,
): Promise<string> {
  const provisioningToken = await acquireSiteProvisioningToken(signal);
  const response = await fetch(PROVISIONING_ENDPOINT, {
    method: "POST",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/json",
      "X-Shiftscape-Human-Capability": humanCapability,
    },
    body: JSON.stringify({ provisioning_token: provisioningToken }),
    signal,
  });
  const value = (await response.json()) as unknown;
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError("Workspace provisioning returned an invalid room handle.");
  }
  const record = value as Record<string, unknown>;
  if (!response.ok || record.ok !== true || typeof record.room_id !== "string") {
    throw new Error(
      typeof record.summary === "string" ? record.summary : "Workspace provisioning failed.",
    );
  }
  return record.room_id;
}
