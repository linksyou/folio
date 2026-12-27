/** Install a real, uniquely named native host only in a disposable Chrome profile. */
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { cp, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { chromium } from "playwright";
import { EXTENSION_ID } from "../src/shared/extension-identity.js";
import { HOST_NAME } from "../src/shared/protocol.js";
import { LOCAL_ACCESS } from "../src/extension/loopback.js";
import { installHost } from "./install-host.js";

/** root must be a new private directory. The caller closes the browser and removes root. */
type TestSetup = { skipNative?: boolean; grantLoopback?: boolean; toolbar?: "dark" | "light" };
export async function prepareInstalled(root: string, dist: string, origins: string[], setup: TestSetup) {
  for (const origin of origins) {
    const url = new URL(origin);
    assert(url.protocol === "https:" && url.origin === origin && !origin.includes("*"), "one explicit test origin per grant");
  }
  const home = resolve(root, "home");
  const profile = resolve(root, "profile");
  const extension = resolve(root, "extension");
  const manifests = resolve(profile, "NativeMessagingHosts");
  await cp(resolve(dist, "extension"), extension, { recursive: true });
  // A missing test manifest MUST fail instead of falling back to the regular host.
  const name = "org.folio.test" + randomBytes(8).toString("hex");
  if (!setup.skipNative) {
    await cp(resolve(dist, "host/main.cjs"), resolve(root, "dist/host/main.cjs"));
    const { layout } = await installHost({ projectRoot: root, homeDir: home, manifestDir: manifests, browser: "chrome" });
    const native = JSON.parse(await readFile(layout.manifests[0], "utf8"));
    assert.deepEqual(native.allowed_origins, [`chrome-extension://${EXTENSION_ID}/`]);
    await writeFile(resolve(manifests, name + ".json"), JSON.stringify({ ...native, name }));
  }
  const background = resolve(extension, "background.js");
  const source = await readFile(background, "utf8");
  const isolated = source.replace(JSON.stringify(HOST_NAME), JSON.stringify(name));
  assert(isolated !== source && !isolated.includes(HOST_NAME));
  await writeFile(background, isolated);
  const manifest = resolve(extension, "manifest.json");
  const config = JSON.parse(await readFile(manifest, "utf8"));
  assert(!config.host_permissions);
  // openPopup() alone does not grant the activeTab gesture.
  const grants = origins.map(origin => origin + "/*");
  if (setup.grantLoopback) grants.push(LOCAL_ACCESS);
  await writeFile(manifest, JSON.stringify({ ...config, host_permissions:grants }));
  return { home, profile, extension, background };
}

export async function launchInstalled(root: string, dist: string, origins = ["https://folio.test"], locale?: string,
  setup: TestSetup = {}) {
  const { home, profile, extension } = await prepareInstalled(root, dist, origins, setup);
  return chromium.launchPersistentContext(profile, {
    locale, viewport: { width: 1280, height: 940 }, deviceScaleFactor: 2, colorScheme: setup.toolbar ?? "light",
    headless: true, channel: "chromium", executablePath: process.env.FOLIO_BROWSER_EXECUTABLE,
    env: { HOME: home, CFFIXED_USER_HOME: home, XDG_CONFIG_HOME: resolve(home, ".config"), PATH: process.env.PATH!,
      NO_PROXY: "*", no_proxy: "*", LANG: process.env.LANG ?? "en_US.UTF-8" },
    args: ["--mute-audio",
      ...(setup.toolbar === "dark" ? ["--force-dark-mode"] : []), `--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
  });
}
