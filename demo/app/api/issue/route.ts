import { NextResponse } from "next/server";
import { getIssuerKey, getHolderKey } from "@/lib/issuer";
import { issueHashEmblem, verifyEmblem, toB64url, toHex, EMBLEM_MEDIA_TYPE } from "@/lib/emblem";
import { emblemToHttpsRecord } from "@/lib/svcb";
import { RESOURCE_CONTENT_TYPE, RESOURCE_LOCATION, resourceFetchUrl } from "@/lib/resource";
import { canonicalFqdn } from "@/lib/doh";
import { issueAdemEmblem } from "@/lib/adem";
import { readJson } from "@/lib/http";

export const runtime = "nodejs";

export async function POST(req: Request) {
  const { fqdn, format, purpose } = await readJson<{ fqdn?: string; format?: string; purpose?: number }>(req);
  if (format === "adem") {
    const name = typeof fqdn === "string" ? canonicalFqdn(fqdn) : "";
    if (!name || typeof purpose !== "number" || !Number.isInteger(purpose) || purpose < 1 || purpose > 31) {
      return NextResponse.json({ error: "Provide a valid FQDN and an ADEM purpose bitmap from 1 to 31." }, { status: 400 });
    }
    return NextResponse.json(issueAdemEmblem(name, purpose));
  }
  if (format !== undefined && format !== "hash-envelope") {
    return NextResponse.json({ error: "Unknown emblem format." }, { status: 400 });
  }

  const asset = fqdn === undefined ? new URL(RESOURCE_LOCATION).hostname :
    typeof fqdn === "string" ? canonicalFqdn(fqdn) : "";
  if (!asset) return NextResponse.json({ error: "provide a valid FQDN" }, { status: 400 });

  const issuer = await getIssuerKey();
  const holder = getHolderKey();

  let resource: Uint8Array;
  try {
    const r = await fetch(resourceFetchUrl(), { cache: "no-store" });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    resource = new Uint8Array(await r.arrayBuffer());
  } catch (e) {
    return NextResponse.json({ error: `could not fetch resource to hash: ${(e as Error).message}` }, { status: 502 });
  }

  const emblem = await issueHashEmblem(
    {
      resource,
      contentType: RESOURCE_CONTENT_TYPE,
      location: RESOURCE_LOCATION,
      sub: asset,
      holderPublicJwk: holder.publicJwk,
      holderKid: holder.kid,
    },
    issuer
  );

  const decoded = await verifyEmblem(emblem, issuer.publicJwk);
  const record = fqdn ? emblemToHttpsRecord(asset, emblem) : undefined;

  return NextResponse.json({
    mediaType: EMBLEM_MEDIA_TYPE,
    kid: issuer.kid,
    emblem: { base64url: toB64url(emblem), hex: toHex(emblem), bytes: emblem.length },
    envelope: {
      hashAlg: decoded.hashAlgName,
      preimageContentType: decoded.preimageContentType,
      location: decoded.location,
      payloadHash: decoded.payloadHashHex,
      sub: decoded.sub,
      cnf: decoded.cnf,
    },
    https: record,
  });
}
