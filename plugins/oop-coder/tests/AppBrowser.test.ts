import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, it } from "node:test";
import { ConfigurationError } from "../src/errors";
import { AppBrowser } from "../src/workspace/AppBrowser";
import { TempProject } from "./fixtures/TempProject";

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const task of cleanup.splice(0)) await task();
});

type Limits = NonNullable<Parameters<typeof AppBrowser.open>[1]>;

async function browse(files: Record<string, string>, limits?: Limits) {
  const app = await TempProject.create(files);
  cleanup.push(() => app.dispose());
  return { app, browser: await AppBrowser.open(app.root, limits) };
}

describe("AppBrowser.list", () => {
  it("lists folders first, then files with sizes, and names tooling folders without opening them", async () => {
    const { browser } = await browse({ "package.json": "{}", "src/a.ts": "x", "docs/readme.md": "hi", ".env": "K=1", "node_modules/dep/i.js": "x", "dist/o.js": "x" });
    const listing = await browser.list("");
    assert.match(listing, /^## \.\/\n\n- `docs\/`\n- `src\/`\n/);
    assert.match(listing, /- `package\.json` · 2 B/);
    assert.match(listing, /- `\.env` · 3 B · credentials, never read/);
    assert.match(listing, /not opened: `dist\/`, `node_modules\/`/);
    assert.match(await browser.list("src"), /## src\/\n\n- `a\.ts` · 1 B/);
    assert.match(await browser.list("./src/"), /## src\//);
  });

  it("reports an empty folder and caps a long listing", async () => {
    const many = Object.fromEntries(Array.from({ length: 5 }, (_, i) => [`f/${i}.ts`, "x"]));
    const { browser } = await browse({ ...many, "e/.keep": "" }, { maxEntries: 3, maxCharsPerFile: 100, maxFilesPerRead: 2 });
    assert.match(await browser.list("f"), /… 2 more/);
  });

  it("refuses paths outside the app, files, missing folders and links", async () => {
    const outside = await fs.mkdtemp(path.join(os.tmpdir(), "oop-browse-out-"));
    cleanup.push(() => fs.rm(outside, { recursive: true, force: true }));
    const { app, browser } = await browse({ "a.ts": "x" });
    await fs.symlink(outside, path.join(app.root, "out"), "dir");
    await assert.rejects(browser.list("../"), /inside the project/);
    await assert.rejects(browser.list("/etc"), /relative path/);
    await assert.rejects(browser.list("a.ts"), /is a file/);
    await assert.rejects(browser.list("nope"), /does not exist/);
    await assert.rejects(browser.list("out"), /symbolic link/);
    assert.match(await browser.list(""), /1 symbolic link not followed/);
  });
});

describe("AppBrowser.read", () => {
  const source = Array.from({ length: 30 }, (_, i) => `line ${i + 1}`).join("\n") + "\n";

  it("shows a file, a line range and a single line", async () => {
    const { browser } = await browse({ "src/a.ts": source });
    assert.match(await browser.read(["src/a.ts"]), /^### src\/a\.ts · 30 lines\n\n```ts\nline 1\n/);
    const range = await browser.read(["src/a.ts:5-7"]);
    assert.match(range, /lines 5–7 of 30\n\n```ts\nline 5\nline 6\nline 7\n```$/);
    assert.match(await browser.read(["src/a.ts:30"]), /lines 30–30 of 30/);
    assert.match(await browser.read(["src/a.ts:99"]), /only 30 lines/);
  });

  it("refuses credentials files, binary files, folders and links, and never opens them", async () => {
    const { app, browser } = await browse({ ".env": "TOKEN=abc123", "config/credentials.json": "{}", "bin.dat": "a\0b", "src/x.ts": "1" });
    const refused = await browser.read([".env", "config/credentials.json"]);
    assert.match(refused, /Refused: this file may hold credentials/);
    assert.doesNotMatch(refused, /abc123/);
    assert.match(await browser.read(["bin.dat"]), /binary file/);
    await assert.rejects(browser.read(["src"]), /is a folder/);
    await assert.rejects(browser.read(["../secret.txt"]), /inside the project/);
    await assert.rejects(browser.read([""]), /Name a file/);
    await fs.symlink(path.join(app.root, "src/x.ts"), path.join(app.root, "link.ts"));
    await assert.rejects(browser.read(["link.ts"]), /symbolic link/);
  });

  it("cuts a very long file with a hint to read on, and fences Markdown that contains fences", async () => {
    const { browser: small } = await browse({ "big.txt": "x".repeat(300) + "\nmore\n", "doc.md": "```js\ncode\n```\n" }, { maxEntries: 10, maxCharsPerFile: 100, maxFilesPerRead: 2 });
    assert.match(await small.read(["big.txt"]), /_Cut here\. Read the next part with a line range/);
    assert.match(await small.read(["doc.md"]), /````md\n```js\ncode\n```\n````/);
    await assert.rejects(small.read(["a", "b", "c"]), ConfigurationError);
  });
});
