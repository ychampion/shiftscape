import type { JsonValue } from "../src/webmcp/contracts.js";

export type JsonObject = { readonly [key: string]: JsonValue };

function isJsonObject(value: JsonValue): value is JsonObject {
  return value !== null && !Array.isArray(value) && typeof value === "object";
}

function snakeKey(key: string): string {
  return key.replace(/([A-Z])/g, "_$1").toLowerCase();
}

export function toJsonValue(value: unknown): JsonValue {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  ) {
    return value;
  }

  if (Array.isArray(value)) {
    return value.map((item) => toJsonValue(item));
  }

  if (typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value)
        .filter((entry) => entry[1] !== undefined)
        .map(([key, child]) => [snakeKey(key), toJsonValue(child)]),
    );
  }

  throw new TypeError(`Value of type ${typeof value} is not JSON serializable.`);
}

export function toJsonObject(value: object): JsonObject {
  const converted = toJsonValue(value);
  if (isJsonObject(converted)) return converted;
  throw new TypeError("Expected a JSON object.");
}
