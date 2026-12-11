// RFC 8484 DNS-over-HTTPS wireformat client.
//
// Why wireformat and not the JSON DoH API: operating systems and browsers
// (Chrome, Firefox, Safari / Apple) speak DoH in the `application/dns-message`
// wireformat of RFC 8484. The JSON API (`application/dns-json`) is a
// provider-specific convenience used by scripts, and is itself a fingerprint.
// Speaking wireformat, with a zero query id (RFC 8484 §4.1), EDNS(0) padding
// (RFC 7830 / 8467), and a mainstream resolver, makes an emblem lookup look
// like ordinary encrypted-DNS connection-setup traffic to an on-path observer.

const SVCB_TYPE = 64;
const HTTPS_TYPE = 65;
export const QTYPE = { A: 1, SVCB: SVCB_TYPE, HTTPS: HTTPS_TYPE, IHLE: 65297 } as const;

const DEFAULT_RESOLVER = "https://cloudflare-dns.com/dns-query";

export function canonicalFqdn(input: string): string {
  const name = input.trim().toLowerCase().replace(/\.$/, "");
  const label = "[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?";
  return name.length <= 253 && new RegExp(`^${label}(?:\\.${label})+$`).test(name) ? name : "";
}

function encodeName(name: string): number[] {
  const out: number[] = [];
  for (const label of name.replace(/\.$/, "").split(".")) {
    const b = new TextEncoder().encode(label);
    if (b.length > 63) throw new Error("label too long");
    out.push(b.length, ...b);
  }
  out.push(0);
  return out;
}

/** Build a DoH query message: RD set, one question, an EDNS(0) OPT with padding to a 128-byte multiple. */
function encodeQuery(name: string, qtype: number): Uint8Array {
  const header = [0, 0, 0x01, 0x00, 0, 1, 0, 0, 0, 0, 0, 1]; // id=0, RD=1, qd=1, ar=1 (OPT)
  const question = [...encodeName(name), (qtype >> 8) & 0xff, qtype & 0xff, 0x00, 0x01]; // QTYPE, QCLASS IN

  // EDNS(0) OPT without RDATA yet, so we can size the padding option.
  const optFixed = [0, 0, 41, 0x04, 0xd0, 0, 0, 0, 0]; // root name, TYPE=41, UDP=1232, ext-rcode/ver/flags=0
  const preLen = header.length + question.length + optFixed.length + 2; // +2 for RDLEN
  const padHeader = 4; // OPTION-CODE(2) + OPTION-LENGTH(2)
  const target = Math.ceil((preLen + padHeader) / 128) * 128;
  const padLen = Math.max(0, target - (preLen + padHeader));
  const rdlen = padHeader + padLen;
  const opt = [
    ...optFixed,
    (rdlen >> 8) & 0xff, rdlen & 0xff,
    0x00, 0x0c, // OPTION-CODE 12 = Padding
    (padLen >> 8) & 0xff, padLen & 0xff,
    ...new Array(padLen).fill(0),
  ];
  const arr = [...header, ...question, ...opt];
  const out = new Uint8Array(new ArrayBuffer(arr.length));
  out.set(arr);
  return out;
}

function readName(bytes: Uint8Array, start: number): { name: string; end: number } {
  const labels: string[] = [];
  let offset = start;
  let end: number | undefined;
  let pointerLimit = bytes.length;
  while (offset < bytes.length) {
    const length = bytes[offset++];
    if (length === 0) return { name: labels.join(".").toLowerCase(), end: end ?? offset };
    if ((length & 0xc0) === 0xc0) {
      const pointer = ((length & 0x3f) << 8) | bytes[offset];
      if (offset >= bytes.length || pointer >= Math.min(pointerLimit, offset - 1)) break;
      end ??= offset + 1;
      pointerLimit = pointer;
      offset = pointer;
    } else {
      if (length > 63 || offset + length > bytes.length) break;
      // A literal dot inside a wire label must never compare equal to a label separator.
      const label = bytes.subarray(offset, offset + length);
      labels.push(Array.from(label, (byte) =>
        byte === 46 || byte === 92 ? `\\${byte}` : String.fromCharCode(byte)
      ).join(""));
      offset += length;
    }
  }
  throw new Error("Invalid DNS name");
}

export function readWireRecords(bytes: Uint8Array, type: number, owner?: string) {
  const header = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length < 12 || !(bytes[2] & 0x80)) throw new Error("Invalid DNS response");
  if (bytes[2] & 2) throw new Error("Truncated DNS response");
  const rcode = bytes[3] & 15;
  const questionCount = header.getUint16(4);
  let offset = 12;
  for (let i = 0; i < questionCount; i++) offset = readName(bytes, offset).end + 4;
  if (offset > bytes.length) throw new Error("Incomplete DNS question");
  const answerCount = header.getUint16(6);
  const additionalStart = answerCount + header.getUint16(8);
  const recordCount = additionalStart + header.getUint16(10);
  const records: Uint8Array[] = [];
  for (let i = 0; i < recordCount; i++) {
    const { name, end } = readName(bytes, offset);
    if (end + 10 > bytes.length) throw new Error("Incomplete DNS record");
    const recordType = header.getUint16(end);
    const recordClass = header.getUint16(end + 2);
    const start = end + 10;
    offset = start + header.getUint16(end + 8);
    if (offset > bytes.length) throw new Error("Incomplete DNS RDATA");
    // For an owner-specific lookup, also check the Additional section for its RRset.
    const matches = owner === undefined ? i < answerCount : name === owner && (i < answerCount || i >= additionalStart);
    if (recordType === type && recordClass === 1 && matches) records.push(bytes.subarray(start, offset));
  }
  return { records, rcode };
}

export interface DohWireResult {
  rdata?: Uint8Array;
  rcode: number;
  error?: string;
}

async function fetchWire(name: string, qtype: number, resolver: string, useGet = false) {
  const query = encodeQuery(name, qtype);
  const url = useGet ? `${resolver}?dns=${Buffer.from(query).toString("base64url")}` : resolver;
  const res = await fetch(url, {
    method: useGet ? "GET" : "POST",
    headers: useGet ? { accept: "application/dns-message" } : {
      "content-type": "application/dns-message", accept: "application/dns-message",
    },
    body: useGet ? undefined : query as unknown as BodyInit,
    cache: "no-store",
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) throw new Error(`DoH HTTP ${res.status}`);
  return new Uint8Array(await res.arrayBuffer());
}

/** Resolve one record type over DoH wireformat; returns the first matching answer. */
export async function resolveWire(name: string, qtype: number, resolver = DEFAULT_RESOLVER): Promise<DohWireResult> {
  try {
    const { records, rcode } = readWireRecords(await fetchWire(name, qtype, resolver), qtype);
    return { rdata: records[0], rcode };
  } catch (error) {
    return { rcode: -1, error: (error as Error).message };
  }
}

export async function resolveIhle(name: string, explicit: boolean) {
  const response = await fetchWire(name, explicit ? QTYPE.IHLE : QTYPE.A, "https://dns.google/dns-query", true);
  return readWireRecords(response, QTYPE.IHLE, name);
}
