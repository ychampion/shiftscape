/// <reference types="webmcp-types" />

import { SITE_TOOL_NAMES, type SiteToolName } from "./site-register-tools";

export type SiteToolSchemaSource = "invalid_json" | "json_string" | "missing" | "object";

export interface NormalizedSiteTool {
  readonly name: SiteToolName;
  readonly title: string;
  readonly description: string;
  readonly input_schema?: Readonly<Record<string, unknown>>;
  readonly schema_source: SiteToolSchemaSource;
  readonly annotations?: WebMCP.ToolAnnotations;
}

const SITE_TOOL_NAME_SET = new Set<string>(SITE_TOOL_NAMES);

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function normalizeSiteToolSchema(inputSchema: unknown): {
  readonly input_schema?: Readonly<Record<string, unknown>>;
  readonly schema_source: SiteToolSchemaSource;
} {
  if (inputSchema === undefined || inputSchema === null) return { schema_source: "missing" };
  if (isRecord(inputSchema)) return { input_schema: inputSchema, schema_source: "object" };
  if (typeof inputSchema !== "string") return { schema_source: "invalid_json" };

  try {
    const parsed: unknown = JSON.parse(inputSchema);
    return isRecord(parsed)
      ? { input_schema: parsed, schema_source: "json_string" }
      : { schema_source: "invalid_json" };
  } catch {
    return { schema_source: "invalid_json" };
  }
}

export function normalizeRegisteredSiteTool(tool: {
  readonly name: string;
  readonly title?: string;
  readonly description?: string;
  readonly inputSchema?: unknown;
  readonly annotations?: WebMCP.ToolAnnotations;
}): NormalizedSiteTool | undefined {
  if (!SITE_TOOL_NAME_SET.has(tool.name)) return undefined;
  const normalizedSchema = normalizeSiteToolSchema(tool.inputSchema);
  return {
    name: tool.name as SiteToolName,
    title: tool.title ?? tool.name,
    description: tool.description ?? "",
    ...normalizedSchema,
    ...(tool.annotations ? { annotations: tool.annotations } : {}),
  };
}

/** Read and normalise the active site tools for the product's inspector panel. */
export async function getNormalizedSiteTools(
  modelContext: Pick<WebMCP.ModelContext, "getTools">,
  options?: WebMCP.ModelContextGetToolOptions,
): Promise<readonly NormalizedSiteTool[]> {
  const tools = (await modelContext.getTools(options)) as unknown as readonly {
    readonly name: string;
    readonly title?: string;
    readonly description?: string;
    readonly inputSchema?: unknown;
    readonly annotations?: WebMCP.ToolAnnotations;
  }[];

  return tools
    .map(normalizeRegisteredSiteTool)
    .filter((tool): tool is NormalizedSiteTool => tool !== undefined)
    .sort(
      (left, right) => SITE_TOOL_NAMES.indexOf(left.name) - SITE_TOOL_NAMES.indexOf(right.name),
    );
}
