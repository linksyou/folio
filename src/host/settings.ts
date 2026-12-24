import { readFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import lockfile from "proper-lockfile";
import { validParallelism } from "../shared/capacity.js";
import { AppError } from "../shared/errors.js";
import { normalizeReasoningChoice } from "../shared/reasoning.js";
import { isDisplayMode, isTargetLanguage } from "../shared/languages.js";
import { writePrivateJson } from "./files.js";
import { normalizeGlossary } from "../shared/glossary.js";

import { advanceRevision, ConnectionSettings, type Settings } from "./connection-settings.js";
export { normalizeBaseUrl, publicSettings, sameGenerationSettings, type Settings } from "./connection-settings.js";

export class SettingsStore extends ConnectionSettings {
  private readonly file: string;
  constructor(private readonly directory: string) {
    super();
    this.file = join(directory, "settings.json");
  }

  async read(): Promise<Settings> {
    try {
      const settings = JSON.parse(await readFile(this.file, "utf8")) as Settings;
      if (!["chatgpt", "custom"].includes(settings.provider) ||
          !["revision", "chatgptModel", "customBaseUrl", "customModel", "apiKey"]
            .every((key) => typeof settings[key as keyof Settings] === "string")) {
        throw new Error("Invalid settings");
      }
      return {
        ...settings,
        parallelism: validParallelism(settings.parallelism) ? settings.parallelism : undefined,
        glossary: normalizeGlossary(settings.glossary ?? ""),
        targetLanguage: isTargetLanguage(settings.targetLanguage) ? settings.targetLanguage : "zh-CN",
        displayMode: isDisplayMode(settings.displayMode) ? settings.displayMode : "bilingual",
        chatgptReasoningEffort: normalizeReasoningChoice(settings.chatgptReasoningEffort),
        customReasoningEffort: normalizeReasoningChoice(settings.customReasoningEffort),
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        throw new AppError("STORAGE_ERROR", "本地配置无法读取，请检查配置文件；原文件已保留。");
      }
      return {
        provider: "chatgpt", chatgptModel: "", customBaseUrl: "https://api.openai.com/v1",
        customModel: "", chatgptReasoningEffort: "auto", customReasoningEffort: "auto",
        targetLanguage: "zh-CN", displayMode: "bilingual",
        apiKey: "", revision: "initial",
      };
    }
  }

  /** Derive narrow changes inside the same lock as full saves, even across browsers. */
  protected async update(edit: (previous: Settings) => Settings): Promise<Settings> {
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    const release = await lockfile.lock(this.file, {
      realpath: false, // The first save creates the target after acquiring its lock.
      lockfilePath: join(this.directory, ".settings.lock"),
      retries: { retries: 20, minTimeout: 50, maxTimeout: 200 },
    });
    try {
      const previous = await this.read();
      const settings = edit(previous);
      advanceRevision(previous, settings, randomUUID);
      await writePrivateJson(this.file, settings);
      return settings;
    } finally {
      await release();
    }
  }
}
