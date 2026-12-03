#!/usr/bin/env node
// GitHub Actions 各平台发版归档打包脚本：按目标平台组装 app/ 与 runtime/ 并生成压缩包和 .sha256。
// 用法：node scripts/release/build-gh-archive.mjs <win32-x64|darwin-arm64|darwin-x64> [--out dir]

import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { downloadArtifact } from "@electron/get";
import { buildHelper } from "../../src/cli/native-helper.mjs";
import { archiveName, WINDOWS_ARCHIVE, WINDOWS_SETUP } from "../../src/update/layout.mjs";
import { ELECTRON_MIRROR } from "../build/electron-mirror.mjs";
import { trimWindowsLocales } from "../build/slim.mjs";
import { APP_ENTRIES, stageApp } from "../build/stage-app.mjs";
import { TAR_ANONYMOUS } from "../build/tar.mjs";
import { buildWindowsSetup } from "../build/windows-setup.mjs";
import { sha256 } from "./release-layout.mjs";

const TARGETS = {
  "win32-x64": { platform: "win32", arch: "x64", file: WINDOWS_ARCHIVE, installer: "install.ps1" },
  "darwin-arm64": { platform: "darwin", arch: "arm64", file: archiveName("arm64"), installer: "install.sh" },
  "darwin-x64": { platform: "darwin", arch: "x64", file: archiveName("x64"), installer: "install.sh" },
};

const target = process.argv[2];
if (!target || !TARGETS[target]) {
  console.error(`用法：node scripts/release/build-gh-archive.mjs <${Object.keys(TARGETS).join("|")}> [--out dir]`);
  process.exit(2);
}

const outIdx = process.argv.indexOf("--out");
const packageDir = resolve(import.meta.dirname, "../..");
const outDir = resolve(
  packageDir,
  outIdx !== -1 && process.argv[outIdx + 1] ? process.argv[outIdx + 1] : "dist/gh-release",
);

const { platform, arch, file, installer } = TARGETS[target];
const { version } = JSON.parse(readFileSync(join(packageDir, "package.json"), "utf8"));
const electronDir = join(packageDir, "node_modules", "electron");
const electronVersion = JSON.parse(readFileSync(join(electronDir, "package.json"), "utf8")).version;
const electronChecksums = JSON.parse(readFileSync(join(electronDir, "checksums.json"), "utf8"));

async function extractElectronRuntime(dest) {
  const zip = await downloadArtifact({
    version: electronVersion,
    platform,
    arch,
    artifactName: "electron",
    mirrorOptions: ELECTRON_MIRROR,
  });
  const name = `electron-v${electronVersion}-${platform}-${arch}.zip`;
  const expected = electronChecksums[name];
  const actual = sha256(zip);
  if (!expected || actual !== expected) {
    throw new Error(`${name} 的校验值对不上：应该是 ${expected ?? "（表里没有）"}，实际是 ${actual}`);
  }
  mkdirSync(dest, { recursive: true });
  if (process.platform === "darwin") {
    execFileSync("ditto", ["-x", "-k", zip, dest]);
  } else {
    execFileSync("tar", ["-xf", zip, "-C", dest]);
  }
}

buildHelper(packageDir, platform === "win32" ? { platform: "win32" } : { universal: true });

const staging = mkdtempSync(join(tmpdir(), `speakmax-gh-${target}-`));
try {
  const tree = join(staging, target);
  const appDir = join(tree, "app");
  mkdirSync(appDir, { recursive: true });
  stageApp(packageDir, appDir, ["bin", ...APP_ENTRIES, "LICENSE", installer], arch, platform);
  rmSync(join(appDir, "package-lock.json"), { force: true });

  const runtimeDir = join(tree, "runtime");
  await extractElectronRuntime(runtimeDir);
  if (platform === "win32") trimWindowsLocales(runtimeDir);

  mkdirSync(outDir, { recursive: true });
  const archivePath = join(outDir, file);
  rmSync(archivePath, { force: true });

  if (platform === "win32") {
    execFileSync("tar", ["-a", "-cf", archivePath, ...TAR_ANONYMOUS, "app", "runtime"], {
      cwd: tree,
      stdio: "inherit",
    });
  } else {
    execFileSync(
      "tar",
      [...TAR_ANONYMOUS, "--options", "xz:compression-level=9", "-cJf", archivePath, "-C", tree, "app", "runtime"],
      { env: { ...process.env, COPYFILE_DISABLE: "1" }, stdio: "inherit" },
    );
  }

  const digest = sha256(archivePath);
  writeFileSync(`${archivePath}.sha256`, `${digest}  ${basename(archivePath)}\n`);

  let setup = null;
  if (platform === "win32") {
    const setupPath = join(outDir, WINDOWS_SETUP);
    rmSync(setupPath, { force: true });
    await buildWindowsSetup({ packageDir, version, tree, out: setupPath });
    const setupDigest = sha256(setupPath);
    writeFileSync(`${setupPath}.sha256`, `${setupDigest}  ${basename(setupPath)}\n`);
    setup = { file: basename(setupPath), sha256: setupDigest };
    console.log(`Built ${target} setup: ${setupPath} (${setupDigest})`);
  }

  writeFileSync(
    join(outDir, `${target}.json`),
    `${JSON.stringify(
      {
        target,
        version,
        electron: electronVersion,
        file: basename(archivePath),
        sha256: digest,
        ...(setup ? { setup } : {}),
      },
      null,
      2,
    )}\n`,
  );
  console.log(`Built ${target}: ${archivePath} (${digest})`);
} finally {
  rmSync(staging, { recursive: true, force: true });
}
