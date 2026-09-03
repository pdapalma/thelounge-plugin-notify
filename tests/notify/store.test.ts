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
    store.add("arthur", "net-1", "alice", "rfc1459");
    expect(store.list("arthur", "net-1")).toEqual(["alice"]);
  });

  it("does not duplicate a nick", () => {
    const store = createStore(dir);
    store.add("arthur", "net-1", "alice", "rfc1459");
    store.add("arthur", "net-1", "alice", "rfc1459");
    expect(store.list("arthur", "net-1")).toEqual(["alice"]);
  });

  it("does not duplicate a nick added again in a different case", () => {
    const store = createStore(dir);
    store.add("arthur", "net-1", "Bob", "rfc1459");
    store.add("arthur", "net-1", "bob", "rfc1459");
    // The first spelling wins; a rebuild reseeding from this list must not
    // burn two slots against the server's limit for one nick.
    expect(store.list("arthur", "net-1")).toEqual(["Bob"]);
  });

  it("removes a nick added in a different case, folded the same way", () => {
    const store = createStore(dir);
    store.add("arthur", "net-1", "Bob", "rfc1459");
    store.remove("arthur", "net-1", "bob", "rfc1459");
    expect(store.list("arthur", "net-1")).toEqual([]);
  });

  it("treats an rfc1459 pair as the same nick by default", () => {
    const store = createStore(dir);
    store.add("arthur", "net-1", "nick[x]", "rfc1459");
    store.add("arthur", "net-1", "nick{x}", "rfc1459");
    expect(store.list("arthur", "net-1")).toEqual(["nick[x]"]);
  });

  it("treats an rfc1459 pair as distinct nicks under ascii casemapping", () => {
    const store = createStore(dir);
    store.add("arthur", "net-1", "nick[x]", "ascii");
    store.add("arthur", "net-1", "nick{x}", "ascii");
    expect(store.list("arthur", "net-1")).toEqual(["nick[x]", "nick{x}"]);
  });

  it("keeps networks apart", () => {
    const store = createStore(dir);
    store.add("arthur", "net-1", "alice", "rfc1459");
    store.add("arthur", "net-2", "bob", "rfc1459");
    expect(store.list("arthur", "net-1")).toEqual(["alice"]);
    expect(store.list("arthur", "net-2")).toEqual(["bob"]);
  });

  it("keeps users apart", () => {
    const store = createStore(dir);
    store.add("arthur", "net-1", "alice", "rfc1459");
    store.add("someone", "net-1", "bob", "rfc1459");
    expect(store.list("arthur", "net-1")).toEqual(["alice"]);
    expect(store.list("someone", "net-1")).toEqual(["bob"]);
  });

  it("removes a nick", () => {
    const store = createStore(dir);
    store.add("arthur", "net-1", "alice", "rfc1459");
    store.remove("arthur", "net-1", "alice", "rfc1459");
    expect(store.list("arthur", "net-1")).toEqual([]);
  });

  it("does nothing when removing a nick that is not there", () => {
    const store = createStore(dir);
    store.add("arthur", "net-1", "alice", "rfc1459");
    vi.mocked(writeFileSync).mockClear();
    store.remove("arthur", "net-1", "bob", "rfc1459");
    expect(store.list("arthur", "net-1")).toEqual(["alice"]);
    expect(writeFileSync).not.toHaveBeenCalled();
  });

  it("survives being reopened", () => {
    createStore(dir).add("arthur", "net-1", "alice", "rfc1459");
    expect(createStore(dir).list("arthur", "net-1")).toEqual(["alice"]);
  });

  it("treats a corrupt file as empty instead of throwing", () => {
    const store = createStore(dir);
    store.add("arthur", "net-1", "alice", "rfc1459");
    require("node:fs").writeFileSync(join(dir, "arthur.json"), "{ not json");
    expect(createStore(dir).list("arthur", "net-1")).toEqual([]);
  });

  it("propagates a non-ENOENT read failure instead of silently losing data", () => {
    const store = createStore(dir);
    store.add("arthur", "net-1", "alice", "rfc1459");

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
