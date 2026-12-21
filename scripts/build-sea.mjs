import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { parseArgs } from "node:util";

const { platform, arch } = process;
const win = platform === "win32";
const mac = platform === "darwin";
if (
  !["win32", "linux", "darwin"].includes(platform) ||
  !["x64", "arm64"].includes(arch) ||
  (win && arch !== "x64")
) {
  throw new Error(`Unsupported SEA target ${platform}/${arch}`);
}

const {
  values: { out, "with-rg": withRgPath }
} = parseArgs({
  options: {
    out: { type: "string" },
    "with-rg": { type: "string" }
  }
});

if (out !== undefined && !out.trim()) {
  throw new Error("--out requires a file path");
}

const repoRoot = path.resolve(import.meta.dirname, "..");
process.chdir(repoRoot);

const targetName = win
  ? "slim-qoder-windows-amd64.exe"
  : `slim-qoder-${platform}-${arch === "x64" ? "amd64" : "arm64"}`;
const customOut = out ? path.resolve(out) : null;
const output = customOut || path.resolve("bin", targetName);
const aliasWin = path.resolve("bin", "slim-qoder.exe");
const stage = path.resolve("dist", win ? "slim-qoder.exe" : "slim-qoder");

if ([stage, process.execPath].some((p) => path.relative(output, p) === "")) {
  throw new Error("Invalid output path");
}

fs.mkdirSync("dist", { recursive: true });

// Step 1: Build patched CJS bundle.
execFileSync(process.execPath, ["scripts/patch-bundle.mjs"], {
  stdio: "inherit",
  windowsHide: true
});

// Step 2: Collect upstream bundle assets (builtin skills, qoder skills, pdfium WASM, optional rg).
const upstreamBundle = process.env.SLIM_QODER_UPSTREAM_DIR
  ? path.resolve(process.env.SLIM_QODER_UPSTREAM_DIR)
  : path.resolve(repoRoot, "../../qoder-cli/sample/npm/bundle");
if (!fs.existsSync(path.join(upstreamBundle, "builtin"))) {
  throw new Error(`Missing upstream builtin skills directory in ${upstreamBundle}`);
}
const seaAssets = {};

function addDirAssets(dirPath, keyPrefix) {
  if (!fs.existsSync(dirPath)) return;
  const entries = fs.readdirSync(dirPath, { recursive: true, withFileTypes: true });
  for (const ent of entries) {
    if (!ent.isFile()) continue;
    const parent = ent.parentPath || ent.path;
    const full = path.join(parent, ent.name);
    const rel = path.relative(dirPath, full).replaceAll("\\", "/");
    seaAssets[`${keyPrefix}/${rel}`] = full;
  }
}

addDirAssets(path.join(upstreamBundle, "builtin"), "packages/core/src/skills/builtin");
addDirAssets(path.join(upstreamBundle, "qoder"), "packages/qoder/skills");

const pdfiumWasm = path.join(upstreamBundle, "pdfium", "pdfium.esm.wasm");
if (fs.existsSync(pdfiumWasm)) {
  seaAssets["packages/core/src/utils/pdfium/pdfium.esm.wasm"] = pdfiumWasm;
}

const codemodeWorker = path.join(upstreamBundle, "codemode-worker.mjs");
if (fs.existsSync(codemodeWorker)) {
  seaAssets["packages/core/src/codemode/codemode-worker.mjs"] = codemodeWorker;
}

// Optional bundled ripgrep binary.
const rgCandidate = withRgPath
  ? path.resolve(withRgPath)
  : process.env.SLIM_QODER_RG_PATH
  ? path.resolve(process.env.SLIM_QODER_RG_PATH)
  : path.resolve(".build/assets", win ? "rg.exe" : "rg");
if (fs.existsSync(rgCandidate) && fs.statSync(rgCandidate).isFile()) {
  const rgName = win ? "rg.exe" : "rg";
  seaAssets[`vendor/ripgrep/${arch}-${platform}/${rgName}`] = rgCandidate;
}

const seaConfig = {
  main: "dist/slim-qoder.cjs",
  output: "dist/sea-prep.blob",
  disableExperimentalSEAWarning: true,
  useCodeCache: false,
  assets: seaAssets
};
fs.writeFileSync("dist/sea-config.json", JSON.stringify(seaConfig, null, 2) + "\n");

const run = (file, args) =>
  execFileSync(file, args, { windowsHide: true, encoding: "utf8" });

const pkgVersion = JSON.parse(fs.readFileSync("package.json", "utf8")).version;
const expectedVersionOutput = `slim-qoder ${pkgVersion}`;
if (run(process.execPath, [seaConfig.main, "--version"]).trim() !== expectedVersionOutput) {
  throw new Error("Bundle --version smoke check failed");
}

execFileSync(process.execPath, ["--experimental-sea-config", "dist/sea-config.json"], {
  stdio: "inherit",
  windowsHide: true
});

const fuse = "NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2";
const blob = path.resolve(seaConfig.output);
const invoke = (file, args) =>
  execFileSync(file, args, { stdio: "inherit", windowsHide: true });

function injectWindows() {
  const pe = fs.readFileSync(stage);
  const header = pe.readUInt32LE(0x3c);
  if (pe.toString("ascii", 0, 2) !== "MZ" || pe.readUInt32LE(header) !== 0x4550) {
    throw new Error("Invalid PE image");
  }
  const optional = header + 24;
  const magic = pe.readUInt16LE(optional);
  if (![0x10b, 0x20b].includes(magic)) {
    throw new Error("Unsupported PE optional header");
  }
  const security = optional + (magic === 0x20b ? 112 : 96) + 4 * 8;
  const cert = pe.readUInt32LE(security);
  const length = pe.readUInt32LE(security + 4);
  pe.fill(0, security, security + 8);
  fs.writeFileSync(
    stage,
    cert > 0 && cert + length === pe.length ? pe.subarray(0, cert) : pe
  );

  const pythonExe = process.env.PYTHON || "python.exe";
  invoke(pythonExe, ["-I", "-B", "-S", "scripts/sea-resource.py", stage, blob]);

  const image = fs.readFileSync(stage);
  const marker = fuse + ":0";
  const offset = image.indexOf(marker);
  if (offset < 0 || offset !== image.lastIndexOf(marker)) {
    throw new Error("Expected exactly one Node SEA fuse");
  }
  if (image.readBigUInt64LE(security) !== 0n) {
    throw new Error("Invalid PE security directory");
  }
  image[offset + marker.length - 1] = 49;
  fs.writeFileSync(stage, image);
}

function injectUnix() {
  fs.chmodSync(stage, 0o755);
  if (mac) invoke("codesign", ["--remove-signature", stage]);
  const args = [stage, "NODE_SEA_BLOB", blob, "--sentinel-fuse", fuse];
  if (mac) args.push("--macho-segment-name", "NODE_SEA");
  try {
    invoke("postject", args);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    invoke("npx", ["--yes", "postject@1.0.0-alpha.6", ...args]);
  }
  if (mac) {
    invoke("codesign", ["--sign", "-", stage]);
    invoke("codesign", ["--verify", stage]);
  }
  fs.chmodSync(stage, 0o755);
}

function publish(file) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${randomUUID()}.tmp`;
  try {
    fs.copyFileSync(stage, temp, fs.constants.COPYFILE_EXCL);
    if (!win) fs.chmodSync(temp, 0o755);
    fs.renameSync(temp, file);
  } finally {
    fs.rmSync(temp, { force: true });
  }
}

fs.rmSync(stage, { force: true });
fs.copyFileSync(process.execPath, stage, fs.constants.COPYFILE_EXCL);
try {
  if (win) injectWindows();
  else injectUnix();

  const image = fs.readFileSync(stage);
  if (!image.includes(fuse + ":1")) {
    throw new Error("SEA fuse activation failed");
  }
  if (run(stage, ["--version"]).trim() !== expectedVersionOutput) {
    throw new Error("SEA --version smoke check failed");
  }

  publish(output);
  if (win && !customOut) {
    publish(aliasWin);
  }

  const sha256 = createHash("sha256").update(image).digest("hex");
  if (!customOut) {
    const sumLines = [`${sha256}  ${path.basename(output)}`];
    if (win) {
      sumLines.push(`${sha256}  ${path.basename(aliasWin)}`);
    }
    fs.writeFileSync(path.join(path.dirname(output), "SHA256SUMS.txt"), sumLines.join("\n") + "\n");
  }

  console.log(
    JSON.stringify(
      {
        output,
        alias: win && !customOut ? aliasWin : undefined,
        platform,
        arch,
        assets: Object.keys(seaAssets).length,
        bytes: image.length,
        sha256
      },
      null,
      2
    )
  );
} finally {
  fs.rmSync(stage, { force: true });
  fs.rmSync(blob, { force: true });
  fs.rmSync("dist/sea-config.json", { force: true });
}
