import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ProtocolError } from "../src/errors";
import { ReplyParser } from "../src/protocol/ReplyParser";

describe("ReplyParser.json", () => {
  it("reads an object from a fenced reply after the model's reasoning", () => {
    const reply = '<think>I should answer {"no": 1}</think>\nHere you go:\n```json\n{ "a": 1 }\n```';
    assert.deepEqual(ReplyParser.json(reply), { a: 1 });
  });

  it("is not fooled by braces inside strings", () => {
    assert.deepEqual(ReplyParser.json('{ "code": "if (x) { return \\"}\\"; }", "n": 2 } trailing'), { code: 'if (x) { return "}"; }', n: 2 });
  });

  it("explains what is wrong when there is no object or it is cut off", () => {
    assert.throws(() => ReplyParser.json("no json here"), ProtocolError);
    assert.throws(() => ReplyParser.json('{ "a": [1, 2'), /not closed/);
  });
});

describe("ReplyParser.files", () => {
  it("returns each file once, without Markdown fences inside the tag", () => {
    const files = ReplyParser.files('<file path="src/a.ts">\n```ts\nexport const a = 1;\n```\n</file>\ntext\n<file path=\'b.py\'>x = 1</file>');
    assert.deepEqual(files, [
      { path: "src/a.ts", content: "export const a = 1;\n" },
      { path: "b.py", content: "x = 1\n" },
    ]);
  });

  it("rejects replies without files, repeated paths and paths that escape the project", () => {
    assert.throws(() => ReplyParser.files("just prose"), /Return every file/);
    assert.throws(() => ReplyParser.files('<file path="a.ts">1</file><file path="a.ts">2</file>'), /appears twice/);
    for (const path of ["../x.ts", "/etc/passwd", "a/../../b.ts", "node_modules/x.ts", ".git/config", "a\\b.ts", "C:/x.ts"])
      assert.throws(() => ReplyParser.files(`<file path="${path}">x</file>`), ProtocolError, path);
  });
});
