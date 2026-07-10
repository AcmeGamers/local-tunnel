// Builds a standalone `simple-tunnel` executable using esbuild (bundle to a single
// CommonJS file) + Node's Single Executable Application (SEA) support. Run after
// `npm run build` has produced dist/cli.js.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";
import { inject } from "postject";

const packageRoot = path.resolve(fileURLToPath(import.meta.url), "..", "..");
const distDir = path.join(packageRoot, "dist");
const bundlePath = path.join(distDir, "bundle.cjs");
const blobPath = path.join(distDir, "sea-prep.blob");
const seaConfigPath = path.join(packageRoot, "sea-config.json");
const exeName = process.platform === "win32" ? "simple-tunnel.exe" : "simple-tunnel";
const exePath = path.join(distDir, exeName);

async function main() {
  console.log("Bundling agent CLI with esbuild...");
  const result = await esbuild.build({
    entryPoints: [path.join(distDir, "cli.js")],
    write: false,
    bundle: true,
    platform: "node",
    format: "cjs",
    target: "node20",
    // Optional native accelerators for `ws`; not installed, and `ws` already
    // falls back to a pure-JS implementation via guarded require() calls.
    external: ["bufferutil", "utf-8-validate"],
    logLevel: "warning",
  });

  // esbuild hoists the entry file's shebang to the top of the bundle, but Node's SEA
  // embedder (unlike normal module loading) doesn't strip it before parsing — strip it
  // ourselves; it's meaningless for an embedded blob anyway.
  const bundleCode = result.outputFiles[0].text.replace(/^#!.*\n/, "");
  fs.writeFileSync(bundlePath, bundleCode);

  console.log("Generating SEA blob...");
  if (fs.existsSync(blobPath)) fs.rmSync(blobPath);
  execFileSync(process.execPath, ["--experimental-sea-config", seaConfigPath], {
    cwd: packageRoot,
    stdio: "inherit",
  });

  console.log(`Copying node binary to ${exePath}...`);
  fs.mkdirSync(distDir, { recursive: true });
  if (fs.existsSync(exePath)) fs.rmSync(exePath);
  fs.copyFileSync(process.execPath, exePath);
  fs.chmodSync(exePath, 0o755);

  if (process.platform === "darwin") {
    console.log("Removing existing code signature (macOS)...");
    execFileSync("codesign", ["--remove-signature", exePath]);
  }

  console.log("Injecting SEA blob into executable...");
  const blob = fs.readFileSync(blobPath);
  await inject(exePath, "NODE_SEA_BLOB", blob, {
    sentinelFuse: "NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2",
    machoSegmentName: process.platform === "darwin" ? "NODE_SEA" : undefined,
    overwrite: true,
  });

  if (process.platform === "darwin") {
    execFileSync("codesign", ["--sign", "-", exePath]);
  }

  console.log(`Done: ${exePath}`);
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
