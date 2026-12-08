import { describe, expect, it } from "vitest";
import { plainUrl, skipsVerify } from "./tlsTrust";

describe("tls trust", () => {
  it("sees the check turned off under either name, and only when true", () => {
    expect(skipsVerify({})).toBe(false);
    expect(skipsVerify({ tlsSkipVerify: false })).toBe(false);
    expect(skipsVerify({ tlsSkipVerify: "true" })).toBe(false);
    expect(skipsVerify({ tlsSkipVerify: true })).toBe(true);
    expect(skipsVerify({ trustServerCertificate: true })).toBe(true);
  });

  it("finds plain http and ws URLs, in any case", () => {
    expect(plainUrl({ url: "https://a.example" })).toBe(false);
    expect(plainUrl({ url: "wss://a.example" })).toBe(false);
    expect(plainUrl({ url: "http://a.example" })).toBe(true);
    expect(plainUrl({ url: " HTTP://a.example" })).toBe(true);
    expect(plainUrl({ url: "ws://a.example:8182/gremlin" })).toBe(true);
    expect(plainUrl({ restppUrl: "http://tg:9000" })).toBe(true);
    expect(plainUrl({ host: "http://not-a-url-field" })).toBe(false);
  });
});
