#!/usr/bin/env node
/**
 * Sync PEP 561 `.pyi` type stubs from a local `PylotOS/pylotos-sdk` checkout into `stubs/`.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const sdkSrc = process.argv[2]
  ? path.resolve(process.argv[2])
  : path.resolve(root, "..", "pylotos-sdk", "src");
const dstRoot = path.join(root, "stubs");

if (!fs.existsSync(sdkSrc)) {
  console.error(`SDK src directory not found: ${sdkSrc}`);
  process.exit(1);
}

fs.rmSync(dstRoot, { recursive: true, force: true });
fs.mkdirSync(dstRoot, { recursive: true });

let count = 0;
function copyStubs(srcDir, relDir) {
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    const srcPath = path.join(srcDir, entry.name);
    const relPath = path.join(relDir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "pylotos_sim" || entry.name === "__pycache__") continue;
      copyStubs(srcPath, relPath);
    } else if (entry.name.endsWith(".pyi") || entry.name === "py.typed") {
      const dstPath = path.join(dstRoot, relPath);
      fs.mkdirSync(path.dirname(dstPath), { recursive: true });
      fs.copyFileSync(srcPath, dstPath);
      count++;
    }
  }
}

copyStubs(sdkSrc, "");
console.log(`Synced ${count} stub/marker files from ${sdkSrc} -> ${dstRoot}`);
