import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { test } from "node:test";

const repoDir = resolve(import.meta.dirname, "../../..");
const READMES = ["README.md", "README.en.md"];

for (const name of READMES) {
  test(`${name} 指向 SpeakMax 仓库与当前版本号`, () => {
    const { version } = JSON.parse(readFileSync(join(repoDir, "package.json"), "utf8"));
    const readme = readFileSync(join(repoDir, name), "utf8");
    assert.ok(readme.includes("https://github.com/cclyliuyi/speakmax"), `${name} 缺少 SpeakMax 仓库链接`);
    assert.ok(readme.includes(`v${version}`), `${name} 缺少当前版本号 v${version}`);
  });
}

test("两份 README 顶上能互相切换", () => {
  const chinese = readFileSync(join(repoDir, "README.md"), "utf8");
  const english = readFileSync(join(repoDir, "README.en.md"), "utf8");
  assert.ok(
    chinese.includes('href="README.en.md"') || chinese.includes("(README.en.md)"),
    "README.md 缺少切到英文的链接",
  );
  assert.ok(english.includes('href="README.md"') || english.includes("(README.md)"), "README.en.md 缺少切回中文的链接");
});

for (const name of READMES) {
  test(`${name} 引用的本地图标与截图文件都存在且数量充足`, () => {
    const readme = readFileSync(join(repoDir, name), "utf8");
    const images = [
      ...[...readme.matchAll(/(?:src|srcset)="([^"]+)"/g)].map((m) => m[1]),
      ...[...readme.matchAll(/!\[[^\]]*\]\(([^)]+)\)/g)].map((m) => m[1]),
    ].filter((src) => !src.startsWith("https://img.shields.io/") && !src.startsWith("http"));
    const shots = images.filter((src) => src.startsWith("docs/screenshots/"));
    assert.ok(shots.length >= 5, `${name} 只引用了 ${shots.length} 张截图`);
    for (const src of images) {
      assert.ok(existsSync(join(repoDir, src)), `${name} 引用的 ${src} 不存在`);
    }
  });
}
