import type { HostStatus, PageSchedule, PublicSettings } from "./protocol.js";

/** A hard ceiling bounds sockets even when a setting or a wire field is corrupt. */
export const MAX_PARALLEL = 8;
export function validParallelism(value: unknown): value is number {
  return Number.isInteger(value) && Number(value) >= 1 && Number(value) <= MAX_PARALLEL;
}

function loopback(host: string) {
  return /^(?:localhost\.?|\[::1\]|127(?:\.\d{1,3}){3})$/i.test(host);
}

export function localEndpoint(url: string) {
  try {
    const hostname = new URL(url).hostname;
    return loopback(hostname) || /^(?:10\.\d{1,3}|192\.168|172\.(?:1[6-9]|2\d|3[01]))(?:\.\d{1,3}){2}$/u.test(hostname)
      || /\.(?:local|localhost)$/i.test(hostname);
  } catch { return true; }
}

type Endpoint = Pick<PublicSettings, "provider" | "customBaseUrl" | "parallelism">;

export function capacity(settings: Endpoint) {
  if (validParallelism(settings.parallelism)) return settings.parallelism;
  return settings.provider === "custom" && localEndpoint(settings.customBaseUrl) ? 2 : 6;
}

/** Local workers can queue ahead. Only the host opens additional connections,
 * after it sees genuinely interleaved output from the current endpoint. */
export function workerCeiling(settings: Endpoint) {
  return autoLoopback(settings) ? MAX_PARALLEL : capacity(settings);
}

export function loopbackEndpoint(settings: Omit<Endpoint, "parallelism">) {
  if (settings.provider !== "custom") return false;
  try {
    const url = new URL(settings.customBaseUrl);
    return (url.protocol === "https:" || url.protocol === "http:") && loopback(url.hostname);
  } catch { return false; }
}

function autoLoopback(settings: Endpoint) {
  return settings.parallelism === undefined && loopbackEndpoint(settings);
}

/** Legacy hosts manage their own smaller limit. Never expose endpoints to page scripts. */
export function workers(status: HostStatus) {
  if (!status.capabilities?.includes("adaptive-queue")) return 2;
  return status.capabilities.includes("stream-window") ? workerCeiling(status.settings) : capacity(status.settings);
}

/** Match a model family, never a hostname, user text or a benchmark case. */
export function dedicatedModel(settings: Pick<PublicSettings, "provider" | "customModel">) {
  return settings.provider === "custom" && /(?:^|\/)hy-mt2(?:$|[-:_.])/i.test(settings.customModel.trim());
}

/** Small local models emit text cheaply but may lose a whole group while
 * generating JSON. Prefer independent, unframed streams for these endpoints. */
export function preferIndividual(status: HostStatus) {
  return status.capabilities?.includes("adaptive-queue") && status.settings.provider === "custom"
    && (dedicatedModel(status.settings) || localEndpoint(status.settings.customBaseUrl));
}

/** The content script only needs a scheduling policy. Keep model names,
 * connection details and the user's parallelism setting in the extension. */
export function pageSchedule(status: HostStatus): PageSchedule {
  const { settings, capabilities } = status;
  const count = workers(status);
  const individual = !!preferIndividual(status);
  // A dedicated translator has a much shorter prompt and did not exhibit
  // the long mid-sentence pauses seen on local instruction models.
  const staged = individual && count > 2 && autoLoopback(settings) && !dedicatedModel(settings);
  return { workers: count, individual, useContext: !!capabilities?.includes("context"), staged };
}
