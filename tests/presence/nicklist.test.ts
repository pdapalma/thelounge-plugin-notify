import { describe, expect, it } from "vitest";
import { nicksOf } from "../../src/presence/nicklist.js";

describe("nicksOf", () => {
  it("reads the nicks off a {nicks: [...]} payload", () => {
    expect(nicksOf({ nicks: ["alice", "bob"] })).toEqual(["alice", "bob"]);
  });

  it("strips a mask from every nick, unconditionally", () => {
    // RPL_MONONLINE (irc-framework) already strips it; RPL_MONOFFLINE and
    // RPL_ISON do not — stripping here regardless covers all three the same
    // way, rather than trusting every server or numeric to be bare already.
    expect(nicksOf({ nicks: ["alice!alice@example.com", "bob"] })).toEqual(["alice", "bob"]);
  });

  it("drops anything that is not a string", () => {
    expect(nicksOf({ nicks: ["alice", 42, null, undefined] })).toEqual(["alice"]);
  });

  it("returns an empty list for a missing or malformed payload", () => {
    expect(nicksOf(undefined)).toEqual([]);
    expect(nicksOf({})).toEqual([]);
    expect(nicksOf({ nicks: "not-an-array" })).toEqual([]);
  });
});
