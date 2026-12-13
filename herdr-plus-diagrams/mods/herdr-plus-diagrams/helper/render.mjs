// Local Mermaid -> PNG rendering in headless Chrome with network access blocked.
import fs from "node:fs";
import puppeteer from "puppeteer";
import { renderMermaid } from "@mermaid-js/mermaid-cli";
import { pngSize } from "./lib.mjs";

const BROWSERS = [
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
];

export function findBrowser() {
  const found = [process.env.AGENT_DIAGRAMS_BROWSER, ...BROWSERS].find((p) => p && fs.existsSync(p));
  if (!found) throw new Error("Install Google Chrome, Edge or Chromium to render diagrams locally.");
  return found;
}

export async function withBrowser(fn) {
  const browser = await puppeteer.launch({
    executablePath: findBrowser(),
    headless: true,
    args: [
      // No network: Mermaid and its assets load from local files only.
      "--proxy-server=127.0.0.1:9",
      "--proxy-bypass-list=<-loopback>",
      "--host-resolver-rules=MAP * ~NOTFOUND",
      "--disable-background-networking",
      "--no-first-run",
      "--disable-sync",
    ],
  });
  try {
    return await fn(browser);
  } finally {
    await browser.close().catch(() => {});
  }
}

export async function renderPng(browser, mermaid, theme = "dark", timeoutMs = 20000) {
  const job = renderMermaid(browser, mermaid, "png", {
    backgroundColor: "transparent",
    viewport: { width: 1200, height: 900, deviceScaleFactor: 2 },
    mermaidConfig: {
      theme: theme === "light" ? "default" : "dark",
      securityLevel: "strict",
      fontFamily: "Helvetica, Arial, sans-serif",
      flowchart: { htmlLabels: true, wrappingWidth: 220 },
      sequence: { wrap: true, width: 180 },
    },
  });
  let timer;
  const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("Rendering timed out.")), timeoutMs); });
  try {
    const { data } = await Promise.race([job, timeout]);
    const buf = Buffer.from(data);
    return { png: buf, ...pngSize(buf) };
  } finally {
    clearTimeout(timer);
  }
}
