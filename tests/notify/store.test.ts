import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createStore } from "../../src/notify/store.js";

describe("watch store", () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "notify-store-"));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("starts empty", () => {
    expect(createStore(dir).list("arthur", "net-1")).toEqual([]);
  });

  it("keeps what was added", () => {
    const store = createStore(dir);
    store.add("arthur", "net-1", "alice");
    expect(store.list("arthur", "net-1")).toEqual(["alice"]);
  });

  it("does not duplicate a nick", () => {
    const store = createStore(dir);
    store.add("arthur", "net-1", "alice");
    store.add("arthur", "net-1", "alice");
    expect(store.list("arthur", "net-1")).toEqual(["alice"]);
  });

  it("keeps networks apart", () => {
    const store = createStore(dir);
    store.add("arthur", "net-1", "alice");
    store.add("arthur", "net-2", "bob");
    expect(store.list("arthur", "net-1")).toEqual(["alice"]);
    expect(store.list("arthur", "net-2")).toEqual(["bob"]);
  });

  it("keeps users apart", () => {
    const store = createStore(dir);
    store.add("arthur", "net-1", "alice");
    store.add("someone", "net-1", "bob");
    expect(store.list("arthur", "net-1")).toEqual(["alice"]);
    expect(store.list("someone", "net-1")).toEqual(["bob"]);
  });

  it("removes a nick", () => {
    const store = createStore(dir);
    store.add("arthur", "net-1", "alice");
    store.remove("arthur", "net-1", "alice");
    expect(store.list("arthur", "net-1")).toEqual([]);
  });

  it("survives being reopened", () => {
    createStore(dir).add("arthur", "net-1", "alice");
    expect(createStore(dir).list("arthur", "net-1")).toEqual(["alice"]);
  });

  it("treats a corrupt file as empty instead of throwing", () => {
    const store = createStore(dir);
    store.add("arthur", "net-1", "alice");
    require("node:fs").writeFileSync(join(dir, "arthur.json"), "{ not json");
    expect(createStore(dir).list("arthur", "net-1")).toEqual([]);
  });
});
