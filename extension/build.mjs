import { build, context } from "esbuild";
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const watch = process.argv.includes("--watch");
const isFirefox = process.argv.includes("--firefox") || process.argv.some((a) => a.startsWith("--browser=firefox"));
const outdir = isFirefox ? "dist-firefox" : "dist";

rmSync(outdir, { recursive: true, force: true });
mkdirSync(outdir, { recursive: true });
cpSync("public", outdir, { recursive: true });

// Copy ONNX Runtime Web WASM assets so inference runs 100% locally offline
const ortSrcDir = join("node_modules", "onnxruntime-web", "dist");
const ortDstDir = join(outdir, "ort");
mkdirSync(ortDstDir, { recursive: true });
for (const file of ["ort-wasm-simd-threaded.wasm", "ort-wasm-simd-threaded.mjs"]) {
  cpSync(join(ortSrcDir, file), join(ortDstDir, file));
}

// Adapt manifest for Firefox MV3 target
if (isFirefox) {
  const manifest = JSON.parse(readFileSync(join("public", "manifest.json"), "utf-8"));
  manifest.browser_specific_settings = {
    gecko: {
      id: "aethera-agent@sih26171.local",
      strict_min_version: "115.0",
    },
  };
  delete manifest.side_panel;
  delete manifest.minimum_chrome_version;
  manifest.sidebar_action = {
    default_panel: "sidepanel.html",
    default_title: "Aethera AI",
  };
  manifest.permissions = manifest.permissions.filter((p) => p !== "sidePanel");
  writeFileSync(join(outdir, "manifest.json"), JSON.stringify(manifest, null, 2));
}

const common = {
  bundle: true,
  sourcemap: true,
  target: isFirefox ? "firefox115" : "chrome114",
  logLevel: "info",
  jsx: "automatic",
  minify: !watch,
  outdir,
  define: {
    "process.env.NODE_ENV": JSON.stringify(watch ? "development" : "production"),
  },
};

// Background = ES module (manifest sets "type": "module").
// Content script + side panel = IIFE (content scripts cannot be ES modules).
const targets = [
  { entryPoints: { background: "src/background/index.ts" }, format: "esm" },
  { entryPoints: { content: "src/content/index.ts" }, format: "iife" },
  { entryPoints: { sidepanel: "src/sidepanel/main.tsx" }, format: "iife" },
];

if (watch) {
  for (const t of targets) {
    const ctx = await context({ ...common, ...t });
    await ctx.watch();
  }
  console.log(`Watching for changes in ${outdir}...`);
} else {
  await Promise.all(targets.map((t) => build({ ...common, ...t })));
  console.log(`Build complete -> ${outdir}/ (${isFirefox ? "Firefox" : "Chrome"})`);
}
