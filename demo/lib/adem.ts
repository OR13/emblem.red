import {
  createHash, createPublicKey, generateKeyPairSync, sign, verify, type KeyObject,
} from "node:crypto";
import { decode, encode, Tag } from "cbor2";
import { canonicalFqdn, QTYPE } from "./doh";

const CBOR_OPTIONS = { preferMap: true, rejectDuplicateKeys: true, maxDepth: 24 };
const EMBLEM_TYPE = "application/adem+cwt; emblem=1";
const EC_ALGORITHMS = new Map([
  [1, { name: "P-256", size: 32, alg: -7, hash: "sha256" }],
  [2, { name: "P-384", size: 48, alg: -35, hash: "sha384" }],
  [3, { name: "P-521", size: 66, alg: -36, hash: "sha512" }],
]);

function ec2Parameters(curve: number, x: Uint8Array, y: Uint8Array) {
  return new Map<number, unknown>([[1, 2], [-1, curve], [-2, x], [-3, y]]);
}

function keyThumbprint(curve: number, x: Uint8Array, y: Uint8Array) {
  // RFC 9679 hashes just the required EC2 parameters in deterministic CBOR key order.
  return createHash("sha256").update(encode(ec2Parameters(curve, x, y))).digest();
}

function generateInteropKey() {
  for (;;) {
    const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
    const jwk = publicKey.export({ format: "jwk" });
    const x = Uint8Array.from(Buffer.from(jwk.x!, "base64url"));
    const y = Uint8Array.from(Buffer.from(jwk.y!, "base64url"));
    // RFC 9679 uses fixed-width coordinates. Felix's prototype strips leading zeros
    // when computing the identifier. Select a key for which the two IDs agree.
    if (x[0] !== 0 && y[0] !== 0) return { privateKey, x, y };
  }
}

export function issueAdemEmblem(input: string, purpose: number, now = Math.floor(Date.now() / 1000)) {
  const fqdn = canonicalFqdn(input);
  if (!fqdn || !Number.isInteger(purpose) || purpose < 1 || purpose > 31) {
    throw new RangeError("ADEM issuance requires a valid FQDN and purpose bitmap");
  }

  const { privateKey, x, y } = generateInteropKey();
  const kid = keyThumbprint(1, x, y);
  const expiresAt = now + 3600;
  const header = encode(new Map<number, unknown>([
    [1, -7], [4, Uint8Array.from(kid)], [16, EMBLEM_TYPE],
  ]));
  // Omit iss for a signed-only emblem. Organizational validation requires a committed root.
  const payload = encode(new Map<number | string, unknown>([
    [4, expiresAt], [5, now], [6, now], ["ver", 1], ["prp", purpose], ["assets", [fqdn]],
  ]));
  const signature = sign("sha256", encode(["Signature1", header, new Uint8Array(), payload]), {
    key: privateKey, dsaEncoding: "ieee-p1363",
  });
  const emblem = encode(new Tag(18, [header, new Map(), payload, Uint8Array.from(signature)]));

  // The reference validator uses COSE_Key.alg when importing published verification keys.
  const publicKey = ec2Parameters(1, x, y);
  publicKey.set(3, -7);
  const records = [emblem, encode(publicKey)];
  const zone = records.map((rdata) =>
    `${fqdn}. 300 IN TYPE${QTYPE.IHLE} \\# ${rdata.length} ${Buffer.from(rdata).toString("hex")}`
  ).join("\n") + "\n";
  return {
    format: "adem" as const,
    fqdn,
    purpose,
    mediaType: EMBLEM_TYPE,
    expiresAt,
    kid: kid.toString("hex"),
    zone,
    // Felix's emblemcheck reads a CBOR array of byte strings from a file or stdin.
    bundle: Buffer.from(encode(records)).toString("base64url"),
  };
}

interface VerificationKey {
  key: KeyObject;
  alg: number;
  hash: string;
  size: number;
}

function readKey(value: Map<unknown, unknown>, keys: Map<string, VerificationKey>) {
  const curve = EC_ALGORITHMS.get(value.get(-1) as number);
  const x = value.get(-2);
  const y = value.get(-3);
  if (value.get(1) !== 2 || !curve || value.has(-4) ||
      !(x instanceof Uint8Array) || x.length !== curve.size ||
      !(y instanceof Uint8Array) || y.length !== curve.size) return;

  const curveId = value.get(-1) as number;
  const kid = keyThumbprint(curveId, x, y).toString("hex");
  const key = createPublicKey({
    format: "jwk",
    key: { kty: "EC", crv: curve.name, x: Buffer.from(x).toString("base64url"), y: Buffer.from(y).toString("base64url") },
  });
  const entry = { key, ...curve };
  keys.set(kid, entry);
  // The deployed Go prototype derives its kid from minimally encoded coordinates.
  // Accept that compatibility identifier only for tokens without a typed header.
  const minimal = (coordinate: Uint8Array) => {
    const firstNonzero = coordinate.findIndex((byte) => byte !== 0);
    return coordinate.subarray(firstNonzero < 0 ? coordinate.length : firstNonzero);
  };
  keys.set(`legacy:${keyThumbprint(curveId, minimal(x), minimal(y)).toString("hex")}`, entry);
  return kid;
}

function inspectToken(token: Tag, keys: Map<string, VerificationKey>, fqdn: string, now: number) {
  if (!Array.isArray(token.contents) || token.contents.length !== 4) throw new Error("Invalid COSE_Sign1");
  const [protectedHeader, unprotected, payload, signature] = token.contents as unknown[];
  if (!(protectedHeader instanceof Uint8Array) || !(unprotected instanceof Map) || unprotected.size !== 0 ||
      !(payload instanceof Uint8Array) || !(signature instanceof Uint8Array)) throw new Error("Invalid COSE_Sign1 fields");
  const header = decode(protectedHeader, CBOR_OPTIONS);
  const claims = decode(payload, CBOR_OPTIONS);
  if (!(header instanceof Map) || !(claims instanceof Map) || header.has(2)) throw new Error("Invalid ADEM headers or claims");

  const type = header.get(16);
  const assets: unknown = claims.get("assets");
  const legacy = type === undefined;
  if (type !== EMBLEM_TYPE && !(legacy && Array.isArray(assets))) {
    if ((typeof type === "string" && /^application\/adem\+cwt; emblem=0(?:; trust-anchor=1)?$/.test(type)) ||
        (legacy && claims.has("key"))) return { kind: "endorsement" as const };
    throw new Error("Unrecognized ADEM token type");
  }

  const kid = header.get(4);
  const kidHex = kid instanceof Uint8Array ? Buffer.from(kid).toString("hex") : "";
  const key = keys.get(kidHex) ?? (legacy ? keys.get(`legacy:${kidHex}`) : undefined);
  const signatureOk = Boolean(key && header.get(1) === key.alg && signature.length === key.size * 2 &&
    verify(key.hash, encode(["Signature1", protectedHeader, new Uint8Array(), payload]),
      { key: key.key, dsaEncoding: "ieee-p1363" }, signature));
  const nbf: unknown = claims.get(5);
  const exp: unknown = claims.get(4);
  const issuer: unknown = claims.get(1);
  const purpose: unknown = claims.get("prp");
  const names = Array.isArray(assets) ? assets.map((name: unknown) => typeof name === "string" ? canonicalFqdn(name) : "") : [];
  const timeOk = typeof nbf === "number" && typeof exp === "number" &&
    Number.isFinite(nbf) && Number.isFinite(exp) && nbf <= now && now < exp;
  return {
    kind: "emblem" as const,
    legacy,
    issuer: typeof issuer === "string" ? issuer : undefined,
    assets: names.filter(Boolean),
    signatureOk,
    timeOk,
    assetOk: names.length > 0 && names.every(Boolean) && names.includes(fqdn),
    claimsOk: claims.get("ver") === 1 && typeof purpose === "number" &&
      Number.isInteger(purpose) && purpose >= 1 && purpose <= 31,
  };
}

/** Inspect delivered ADEM bytes. A DNS-delivered key provides no issuer authorization. */
export function inspectAdem(records: Uint8Array[], fqdn: string, now = Date.now() / 1000) {
  const keys = new Map<string, VerificationKey>();
  const publicKeys = new Set<string>();
  const tokens: Tag[] = [];
  let unreadable = 0;
  for (const record of records) {
    try {
      const value = decode(new Uint8Array(record.buffer, record.byteOffset, record.byteLength), CBOR_OPTIONS);
      if (value instanceof Tag && value.tag === 18) tokens.push(value);
      else if (value instanceof Map) {
        const kid = readKey(value, keys);
        if (kid) publicKeys.add(kid);
        else unreadable++;
      } else unreadable++;
    } catch {
      unreadable++;
    }
  }

  const emblems = [];
  let endorsements = 0;
  for (const token of tokens) {
    try {
      const result = inspectToken(token, keys, fqdn, now);
      if (result.kind === "emblem") emblems.push(result);
      else endorsements++;
    } catch {
      unreadable++;
    }
  }
  return { emblems, endorsements, keys: publicKeys.size, unreadable };
}
