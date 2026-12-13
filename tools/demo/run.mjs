#!/usr/bin/env node
// Builds the isolated demo world and takes the screenshots.
//   node tools/demo/run.mjs [--only folder,folder] [--keep] [--focus]   (--stop: stop a scratch app left running by --keep)
// --focus brings the demo window to the front (panels that watch live sessions pause while their window is not
// active), maximises it, and gives the focus back to the previous application at the end.
import fs from "node:fs";
import { args, setup, launch, installHerdrPlus, stop, doCmd, sleep, out, frontApp, bringToFront, restoreFront } from "./capture.mjs";
import { runShots } from "./shots.mjs";

if (args.includes("--stop")) { await stop(); process.exit(0); }
const previous = args.includes("--focus") ? frontApp() : null;
try {
  setup(); await launch(); installHerdrPlus();
  doCmd("layout.switch", { name: "herdr-plus" }); await sleep(2500);
  fs.mkdirSync(out, { recursive: true });
  if (args.includes("--focus")) { bringToFront(); await sleep(800); doCmd("window.maximize"); await sleep(2500); for (let i = 0; i < 3; i++) { doCmd("overlay.close"); await sleep(600); } }
  await runShots();
} finally {
  if (!args.includes("--keep")) await stop();
  restoreFront(previous);
}
