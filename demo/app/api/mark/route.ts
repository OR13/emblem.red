import { NextResponse } from "next/server";
import { getIssuerKey, getHolderKey } from "@/lib/issuer";
import { issueHashEmblem, fromB64url, verifyEmblem } from "@/lib/emblem";
import { emblemToHttpsRecord } from "@/lib/svcb";
import { cloudflareConfigured, publishEmblem } from "@/lib/cloudflare";
import { RESOURCE_CONTENT_TYPE, RESOURCE_LOCATION, resourceFetchUrl } from "@/lib/resource";
import { canonicalFqdn } from "@/lib/doh";
import { checkAssetBinding } from "@/lib/verify-service";
import { readJson } from "@/lib/http";

export const runtime = "nodejs";

export async function POST(req: Request) {
  const { fqdn: input, emblem } = await readJson<{ fqdn?: string; emblem?: string }>(req);
  const fqdn = typeof input === "string" ? canonicalFqdn(input) : "";
  if (!fqdn) return NextResponse.json({ error: "provide a valid FQDN" }, { status: 400 });

  // Use the supplied emblem, or freshly issue a hash envelope over the resource.
  let bytes: Uint8Array;
  if (emblem) {
    try {
      bytes = fromB64url(emblem.trim());
      const issuer = await getIssuerKey();
      const { sub } = await verifyEmblem(bytes, issuer.publicJwk);
      if (checkAssetBinding(sub, fqdn) === false) {
        return NextResponse.json({ error: "The signed subject identifies a different domain" }, { status: 400 });
      }
    } catch {
      return NextResponse.json({ error: "Could not read the supplied emblem" }, { status: 400 });
    }
  } else {
    const issuer = await getIssuerKey();
    const holder = getHolderKey();
    const r = await fetch(resourceFetchUrl(), { cache: "no-store" });
    if (!r.ok) return NextResponse.json({ error: `could not fetch resource to hash: HTTP ${r.status}` }, { status: 502 });
    const resource = new Uint8Array(await r.arrayBuffer());
    bytes = await issueHashEmblem(
      { resource, contentType: RESOURCE_CONTENT_TYPE, location: RESOURCE_LOCATION, sub: fqdn, holderPublicJwk: holder.publicJwk, holderKid: holder.kid },
      issuer
    );
  }
  const record = emblemToHttpsRecord(fqdn, bytes);

  if (cloudflareConfigured()) {
    const result = await publishEmblem(fqdn, bytes);
    return NextResponse.json({ marked: result.published, via: "cloudflare", result, record });
  }
  return NextResponse.json({
    marked: false,
    via: "manual",
    note: "DNS provider not configured (set CLOUDFLARE_API_TOKEN + CLOUDFLARE_ZONE_ID). Publish this HTTPS record to mark the FQDN:",
    record,
  });
}
