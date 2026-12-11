import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { decode, encode, Tag } from "cbor2";
import { inspectAdem, issueAdemEmblem } from "./adem";
import { QTYPE, readWireRecords } from "./doh";

test("Felix's authoritative A response contains a valid legacy signature bound to its owner", () => {
  const fqdn = "emblem.felixlinker.de";
  // Captured 2026-12-11 from ns.felixlinker.de for an A query with EDNS(0).
  const response = Buffer.from(readFileSync(new URL("fixtures/felix-a.b64", import.meta.url), "utf8"), "base64");
  const { records, rcode } = readWireRecords(response, QTYPE.IHLE, fqdn);
  assert.equal(rcode, 0);
  assert.equal(records.length, 4);
  assert.deepEqual(readWireRecords(response, QTYPE.IHLE, "other.example").records, []);
  assert.throws(() => readWireRecords(response.subarray(0, 130), QTYPE.IHLE, fqdn), /Incomplete DNS RDATA/);

  const now = Date.parse("2026-12-11T19:30:00Z") / 1000;
  const result = inspectAdem(records, fqdn, now);
  assert.equal(result.keys, 2);
  assert.equal(result.endorsements, 1);
  assert.equal(result.unreadable, 0);
  assert.equal(result.emblems.length, 1);
  assert.deepEqual(result.emblems[0], {
    kind: "emblem",
    legacy: true,
    issuer: "https://emblem.felixlinker.de",
    assets: [fqdn],
    signatureOk: true,
    timeOk: true,
    assetOk: true,
    claimsOk: true,
  });
  assert.equal(inspectAdem(records, "other.example", now).emblems[0].assetOk, false);
});

test("a typed ADEM CWT uses the RFC 9679 key ID and original protected header bytes", () => {
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const { x, y } = publicKey.export({ format: "jwk" });
  const key = encode(new Map<number, unknown>([
    [1, 2], [-1, 1], [-2, Uint8Array.from(Buffer.from(x!, "base64url"))], [-3, Uint8Array.from(Buffer.from(y!, "base64url"))],
  ]));
  const kid = Uint8Array.from(createHash("sha256").update(key).digest());
  const header = encode(new Map<number, unknown>([
    [16, "application/adem+cwt; emblem=1"], [1, -7], [4, kid],
  ]));
  const payload = encode(new Map<number | string, unknown>([
    ["ver", 1], ["prp", 1], ["assets", ["ASSET.example."]], [5, 100], [4, 200],
  ]));
  const signature = sign("sha256", encode(["Signature1", header, new Uint8Array(), payload]), {
    key: privateKey, dsaEncoding: "ieee-p1363",
  });

  const token = encode(new Tag(18, [header, new Map(), payload, Uint8Array.from(signature)]));
  const inspect = (records: Uint8Array[], now: number) => inspectAdem(records, "asset.example", now).emblems[0];
  const emblem = inspect([token, key], 150);
  assert.equal(emblem.legacy, false);
  assert.equal(emblem.signatureOk, true);
  assert.equal(emblem.assetOk, true);
  assert.equal(emblem.timeOk, true);
  assert.equal(inspect([token, key], 200).timeOk, false);
  assert.equal(inspect([token], 150).signatureOk, false);
  token[token.length - 1] ^= 1;
  assert.equal(inspect([token, key], 150).signatureOk, false);
});


test("ADEM issuance exports the same typed CWT and public key in the bundle and the zone", () => {
  const issued = issueAdemEmblem("Interop.Example.Org.", 16, 100);
  assert.equal(issued.fqdn, "interop.example.org");
  assert.equal(issued.expiresAt, 3700);
  const records = decode(Uint8Array.from(Buffer.from(issued.bundle, "base64url"))) as Uint8Array[];
  assert.equal(records.length, 2);
  const lines = issued.zone.trim().split("\n");
  assert.deepEqual(lines, records.map((bytes) =>
    `interop.example.org. 300 IN TYPE65297 \\# ${bytes.length} ${Buffer.from(bytes).toString("hex")}`
  ));
  const key = decode(records[1]) as Map<number, unknown>;
  assert.equal(key.get(3), -7);
  assert.equal(key.has(-4), false);
  const [result] = inspectAdem(records, issued.fqdn, 101).emblems;
  assert.equal(result.legacy, false);
  assert.equal(result.issuer, undefined);
  assert.equal(result.signatureOk, true);
  assert.equal(result.assetOk, true);
  assert.equal(result.timeOk, true);
  assert.equal(inspectAdem(records, "copied.example.org", 101).emblems[0].assetOk, false);
  assert.equal(inspectAdem(records, issued.fqdn, issued.expiresAt).emblems[0].timeOk, false);
  assert.throws(() => issueAdemEmblem(issued.fqdn, 32), RangeError);
  assert.throws(() => issueAdemEmblem("bad domain", 1), RangeError);
});
