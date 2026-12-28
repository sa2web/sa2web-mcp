import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { chromium } from "playwright";
import { uploadFiles } from "../dist/browser/file-upload.js";
import { startUploadMirror } from "./upload-fixture.mjs";

test("File inputs require their own Engine response and clean up on failure", async t => {
  const dir = await mkdtemp(join(tmpdir(), "sa2-upload-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, "file.bin");
  const data = Buffer.from([0, 1, 128, 255]);
  await writeFile(path, data);
  const mirror = await startUploadMirror();
  t.after(() => mirror.server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto(mirror.origin);
  const frame = page.frameLocator("#rbi-frame");
  const upload = (selector, timeout = 3000, signal = new AbortController().signal) =>
    uploadFiles(frame.locator(selector), [path], timeout, signal);
  const listenerCount = () => ["request", "close", "dialog"].map(event => page.listenerCount(event));
  const initial = listenerCount();

  await assert.rejects(upload("#invalid"), /RBI_UPLOAD_FAILED/);
  await assert.rejects(upload("#failed"), /RBI_UPLOAD_FAILED/);
  await assert.rejects(upload("#silent", 250), /RBI_UPLOAD_TIMEOUT/);
  assert.deepEqual(listenerCount(), initial);

  const controller = new AbortController();
  await frame.locator("#silent").setInputFiles([]);
  const pending = assert.rejects(upload("#silent", 5000, controller.signal), /RBI_UPLOAD_CANCELLED/);
  await page.waitForFunction(() => document.querySelector("#rbi-frame").contentDocument.querySelector("#silent").files.length);
  await assert.rejects(upload("#silent"), /already pending/);
  await upload("#allowed");
  controller.abort();
  await pending;
  assert.deepEqual(mirror.accepted, [{ name: "file.bin", data }]);
  assert.deepEqual(listenerCount(), initial);
});
