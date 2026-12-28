import { PROTOCOL_VERSION, type HostStatus, type NativeMessage, type NativeRequest } from "../../src/shared/protocol.js";

/** Installed-extension fixture: replace only the native port, never contact a real Host. */
export function installNativeFixture() {
  const status: HostStatus = {
    protocolVersion: PROTOCOL_VERSION, settingsRevision: "fixture",
    settings: { provider: "custom", customBaseUrl: "http://127.0.0.1/v1", customModel: "fixture", chatgptModel: "", hasApiKey: false },
    auth: { state: "signed_out", profiles: [], planEnabled: false },
  };
  let revision = 0;
  const fixture = {
    status, dictionary: {} as Record<string, string>, cancelled: 0,
    requests: [] as { priority: string; kind?: string; preceding?: string[]; polish?: boolean; layouts?: string[]; texts: string[] }[],
    failuresLeft: 0, failText: "",
    mode: "partial", delay: 30, preflight: "", calls: [] as string[], jobs: [] as string[],
    holdTest: false, testCount: 0, resolveTest: () => {},
    holdPage: false, pendingPage: [] as Array<() => void>,
    holdForecast: false, releaseForecast: () => {},
    disconnect: () => {},
  };
  (globalThis as unknown as { nativeFixture: typeof fixture }).nativeFixture = fixture;
  chrome.runtime.connectNative = () => {
    const listeners: Array<(message: NativeMessage) => void> = [];
    const disconnects: Array<() => void> = [];
    const emit = (message: NativeMessage) => listeners.forEach(listener => listener(message));
    fixture.disconnect = () => disconnects.forEach(listener => listener());
    return {
      onMessage: { addListener: (listener: (message: NativeMessage) => void) => listeners.push(listener) },
      onDisconnect: { addListener: (listener: () => void) => disconnects.push(listener) },
      disconnect() {},
      postMessage({ id, command }: NativeRequest) {
        if (command.type === "connection.test") {
          fixture.testCount++;
          fixture.resolveTest = () => emit({ id, ok: true, result: { text: "测试译文" } });
          if (!fixture.holdTest) queueMicrotask(fixture.resolveTest);
          return;
        }
        if (command.type === "settings.save") {
          const { apiKey, keepConnection, ...settings } = command.settings;
          if (keepConnection) {
            for (const key of ["targetLanguage","glossary","parallelism"] as const) {
              if (settings[key] !== undefined) Object.assign(status.settings,{[key]:settings[key]});
            }
          } else {
            status.settings = { ...status.settings, ...settings };
          }
          if (apiKey !== undefined) status.settings.hasApiKey = !!apiKey;
          status.settingsRevision = "fixture-" + ++revision;
        }
        if (command.type === "settings.language" && !fixture.preflight) {
          status.settings.targetLanguage = command.targetLanguage;
          status.settingsRevision = "fixture-" + ++revision;
        }
        if (command.type === "settings.model" && !fixture.preflight) {
          if (command.revision !== status.settingsRevision || command.provider !== status.settings.provider) {
            queueMicrotask(() => emit({ id, ok:false, error:{code:"SETTINGS_CHANGED", message:"fixture changed"} }));
            return;
          }
          status.settings[command.provider === "custom" ? "customModel" : "chatgptModel"] = command.model;
          status.settingsRevision = "fixture-" + ++revision;
        }
        if (command.type === "status" || command.type === "settings.model" || command.type === "settings.save" || command.type === "settings.language") {
          queueMicrotask(() => emit(fixture.preflight
            ? { id, ok: false, error: { code: fixture.preflight, message: "secret-fixture-canary" } }
            : { id, ok: true, result: status }));
          return;
        }
        if (command.type === "translate.cancel" || command.type === "translate.cancelBatch") fixture.cancelled++;
        if (command.type === "translate") {
          fixture.requests.push({ preceding: command.context?.previous, polish: command.context?.polish, priority: command.priority ?? "background", kind: command.kind, layouts: command.blocks.flatMap(b => b.layout ?? []), texts: command.blocks.map(b => b.text) });
          fixture.calls.push(...command.blocks.map(block => block.text));
          fixture.jobs.push(command.jobId);
          const mode = fixture.mode;
          const transient = fixture.failuresLeft > 0 && command.blocks.some(b => b.text.includes(fixture.failText));
          if (transient) fixture.failuresLeft--;
          const fails = transient || mode === "all" || mode === "partial" && command.blocks.some(block => block.text.includes("Fourth"))
            || mode.startsWith("error:");
          const result = command.blocks.map(block => ({
            id: block.id, text: fixture.dictionary[block.text] ?? "这是一段用于验证阅读体验的模拟译文。" + block.text,
          }));
          if (fixture.holdForecast && command.kind === "subtitle" && command.priority === "prefetch") {
            fixture.releaseForecast = () => emit({ id, ok: true, result });
            emit({ id, event: "translation.progress", translations: result.map(b => ({ ...b, text: b.text.slice(0, 2) })) });
            return;
          }
          if (fixture.holdPage) {
            fixture.pendingPage.push(() => emit({id, ok:true, result}));
            return;
          }
          setTimeout(() => {
            // Ignore cancellation deliberately: content must reject late replies.
            emit(fails ? { id, ok: false, error: {
              code: mode.startsWith("error:") ? mode.slice(6) : mode === "partial" ? "INVALID_RESPONSE" : "NETWORK_ERROR", message: "secret-fixture-canary",
            } } : { id, ok: true, result });
          }, fixture.delay);
          return;
        }
        queueMicrotask(() => emit({ id, ok: true, result: command.type === "connection.prepare" ? { ready: true } : command.type === "diagnostics.get" ? [] : {} }));
      },
    } as unknown as chrome.runtime.Port;
  };
}

declare global {
  var nativeFixture: {
    status: HostStatus; dictionary: Record<string, string>; cancelled: number;
    requests: { priority: string; kind?: string; preceding?: string[]; polish?: boolean; layouts?: string[]; texts: string[] }[];
    holdTest: boolean; testCount: number; resolveTest(): void;
    holdPage: boolean; pendingPage: Array<() => void>;
    holdForecast: boolean; releaseForecast(): void;
    failuresLeft: number; failText: string;
    mode: string; delay: number; preflight: string; calls: string[]; jobs: string[]; disconnect(): void;
  };
}
