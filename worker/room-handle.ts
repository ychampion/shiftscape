import { SiteHumanCapabilitySchema } from "./site-room-schemas.js";

const DEVELOPMENT_ROOM_HANDLE_SECRET =
  "shiftscape-local-room-handles-are-never-valid-in-production";
const ROOM_HANDLE_PATTERN = /^room-([a-f0-9]{32})\.([a-f0-9]{32})\.([a-f0-9]{32})$/;
const MINIMUM_ROOM_HANDLE_SECRET_LENGTH = 32;

export interface RoomHandleEnvironment {
  readonly ROOM_HANDLE_SECRET?: string;
  readonly SHIFTSCAPE_PROVISIONING_MODE?: "development";
}

export type RoomHandleVerification = "valid" | "invalid" | "unavailable";

function roomHandleSecret(env: RoomHandleEnvironment): string | undefined {
  const configured = env.ROOM_HANDLE_SECRET?.trim();
  if (configured && configured.length >= MINIMUM_ROOM_HANDLE_SECRET_LENGTH) return configured;
  return env.SHIFTSCAPE_PROVISIONING_MODE === "development"
    ? DEVELOPMENT_ROOM_HANDLE_SECRET
    : undefined;
}

function hex(bytes: Uint8Array): string {
  return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function constantTimeEqual(left: string, right: string): boolean {
  if (left.length !== right.length) return false;
  let difference = 0;
  for (let index = 0; index < left.length; index += 1) {
    difference |= left.charCodeAt(index) ^ right.charCodeAt(index);
  }
  return difference === 0;
}

async function sha256(value: string): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)));
}

async function capabilityFingerprint(capability: string): Promise<string> {
  return hex((await sha256(capability)).slice(0, 16));
}

async function signature(secret: string, seed: string, capabilityHash: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signed = new Uint8Array(
    await crypto.subtle.sign(
      "HMAC",
      key,
      new TextEncoder().encode(`shiftscape-room-v1:${seed}:${capabilityHash}`),
    ),
  );
  return hex(signed.slice(0, 16));
}

export function roomHandleProvisioningReady(env: RoomHandleEnvironment): boolean {
  return roomHandleSecret(env) !== undefined;
}

export async function createSiteRoomHandle(
  env: RoomHandleEnvironment,
  humanCapability: string,
): Promise<string | undefined> {
  const secret = roomHandleSecret(env);
  const capability = SiteHumanCapabilitySchema.safeParse(humanCapability);
  if (!secret || !capability.success) return undefined;
  const seed = hex(crypto.getRandomValues(new Uint8Array(16)));
  const capabilityHash = await capabilityFingerprint(capability.data);
  const mac = await signature(secret, seed, capabilityHash);
  return `room-${seed}.${capabilityHash}.${mac}`;
}

export async function verifySiteRoomHandle(
  env: RoomHandleEnvironment,
  roomId: string,
): Promise<RoomHandleVerification> {
  const secret = roomHandleSecret(env);
  if (!secret) return "unavailable";
  const match = ROOM_HANDLE_PATTERN.exec(roomId);
  if (!match) {
    return env.SHIFTSCAPE_PROVISIONING_MODE === "development" ? "valid" : "invalid";
  }
  const [, seed = "", capabilityHash = "", presentedMac = ""] = match;
  const expectedMac = await signature(secret, seed, capabilityHash);
  return constantTimeEqual(expectedMac, presentedMac) ? "valid" : "invalid";
}

export async function verifySiteRoomClaimBinding(
  env: RoomHandleEnvironment,
  roomId: string,
  humanCapability: string,
): Promise<boolean> {
  const match = ROOM_HANDLE_PATTERN.exec(roomId);
  if (!match) return env.SHIFTSCAPE_PROVISIONING_MODE === "development";
  const capability = SiteHumanCapabilitySchema.safeParse(humanCapability);
  if (!capability.success) return false;
  const expected = await capabilityFingerprint(capability.data);
  return constantTimeEqual(expected, match[2] ?? "");
}
