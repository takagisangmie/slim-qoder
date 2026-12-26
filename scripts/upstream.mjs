import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const cache = path.join(root, ".build", "upstream");
const localArchive = path.join(cache, "qoder-ai-qodercli-1.2.6.tgz");
const archive = fs.existsSync(localArchive) ? localArchive : path.resolve(root, "../../qoder-cli/sample/qodercli-1.2.6.tgz");
const expectedArchive = "a15e2eed00703a0faf7d646ad17f5e97af8f657cf1b78284c3a6afeb2589c74b";
// Keep pre-existing extractions from older releases out of this build.
const versioned = path.join(cache, "1.2.6");
const staging = fs.existsSync(archive) || fs.existsSync(versioned) ? versioned : cache;
const configuredFile = process.env.QODER_SOURCE_JS && path.resolve(process.env.QODER_SOURCE_JS);
const configuredDir = process.env.SLIM_QODER_UPSTREAM_DIR && path.resolve(process.env.SLIM_QODER_UPSTREAM_DIR);
export const upstreamBundle = configuredDir || (configuredFile
  ? path.dirname(configuredFile)
  : path.join(staging, "package", "bundle"));
export const sourcePath = configuredFile || path.join(upstreamBundle, "qodercli.js");

if (path.dirname(sourcePath) !== upstreamBundle) {
  throw new Error("QODER_SOURCE_JS and SLIM_QODER_UPSTREAM_DIR must select the same bundle");
}
if (!configuredFile && !configuredDir && !fs.existsSync(sourcePath)) {
  if (!fs.existsSync(archive)) {
    throw new Error("Extract @qoder-ai/qodercli@1.2.6 under .build/upstream or set SLIM_QODER_UPSTREAM_DIR");
  }
  const digest = createHash("sha256").update(fs.readFileSync(archive)).digest("hex");
  if (digest !== expectedArchive) throw new Error("Unexpected Qoder 1.2.6 tarball SHA-256: " + digest);
  fs.mkdirSync(staging, { recursive: true });
  execFileSync("tar", ["-xzf", archive, "-C", staging], { windowsHide: true });
}

const info = JSON.parse(fs.readFileSync(path.resolve(upstreamBundle, "../package.json"), "utf8"));
if (info.name !== "@qoder-ai/qodercli" || info.version !== "1.2.6") {
  throw new Error("Expected @qoder-ai/qodercli@1.2.6, got " + info.name + "@" + info.version);
}
