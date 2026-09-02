import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createStore } from "../../src/notify/store.js";

// Wraps the real fs functions so individual tests can override one call
// (mockImplementationOnce) or assert on calls, while every other call keeps
// its real, on-disk behavior.
vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  return {
    ...actual,
    readFileSync: vi.fn(actual.readFileSync),
    writeFileSync: vi.fn(actual.writeFileSync),
  };
});

describe("watch store", () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "notify-store-"));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
    vi.clearAllMocks();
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

  it("does nothing when removing a nick that is not there", () => {
    const store = createStore(dir);
    store.add("arthur", "net-1", "alice");
    vi.mocked(writeFileSync).mockClear();
    store.remove("arthur", "net-1", "bob");
    expect(store.list("arthur", "net-1")).toEqual(["alice"]);
    expect(writeFileSync).not.toHaveBeenCalled();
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

  it("propagates a non-ENOENT read failure instead of silently losing data", () => {
    const store = createStore(dir);
    store.add("arthur", "net-1", "alice");

    vi.mocked(readFileSync).mockImplementationOnce(() => {
      const error = new Error(
        "EACCES: permission denied",
      ) as NodeJS.ErrnoException;
      error.code = "EACCES";
      throw error;
    });

    expect(() => createStore(dir).list("arthur", "net-1")).toThrow("EACCES");
  });
});
