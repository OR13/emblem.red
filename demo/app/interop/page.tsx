import type { Metadata } from "next";
import Link from "next/link";
import { AdemIssueForm } from "@/components/adem-issue-form";
import { SiteHeader } from "@/components/site-header";
import { SiteFooter } from "@/components/site-footer";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { inspectAdem } from "@/lib/adem";
import { canonicalFqdn, resolveIhle } from "@/lib/doh";

export const metadata: Metadata = {
  title: "ADEM interoperability — emblem.red",
  description: "Issue and inspect digital emblems compatible with Felix Linker’s ADEM prototype.",
};

const EXAMPLE = "emblem.felixlinker.de";

async function scan(fqdn: string, explicit: boolean) {
  try {
    const { records, rcode } = await resolveIhle(fqdn, explicit);
    if (rcode !== 0 && rcode !== 3) throw new Error(`DNS response code ${rcode}`);
    return { count: records.length, ...inspectAdem(records, fqdn) };
  } catch (error) {
    return { error: (error as Error).message };
  }
}

export default async function InteropPage({
  searchParams,
}: {
  searchParams: Promise<{ name?: string | string[]; query?: string }>;
}) {
  const { name, query } = await searchParams;
  const input = typeof name === "string" ? name : "";
  const fqdn = canonicalFqdn(input);
  const explicit = query === "ihle";
  const result = fqdn ? await scan(fqdn, explicit) : undefined;

  return (
    <>
      <SiteHeader />
      <main className="mx-auto w-full max-w-2xl flex-1 px-5 py-16">
        <h1 className="font-heading text-3xl font-extrabold tracking-tight">ADEM interoperability</h1>
        <p className="mt-3 text-sm leading-relaxed text-muted-foreground">
          Inspect Felix Linker&apos;s ADEM prototype using the experimental IHLE DNS record type.
          The inspector checks the emblem signature against keys returned in DNS, its validity
          window, and whether its signed assets list contains the queried name.
        </p>
        <form action="/interop" className="mt-6 space-y-3">
          <label htmlFor="asset-name" className="text-sm font-medium">Asset domain</label>
          <div className="flex flex-col gap-2 sm:flex-row">
            <Input id="asset-name" name="name" defaultValue={input || EXAMPLE} required maxLength={254} className="font-mono" />
            <Button type="submit">Query A record</Button>
            <Button type="submit" name="query" value="ihle" variant="outline">Query TYPE65297</Button>
          </div>
        </form>
        <p className="mt-3 text-xs leading-relaxed text-muted-foreground">
          Both queries go through Google Public DNS over HTTPS. Recursive resolvers can omit
          IHLE records from ordinary A responses. A TYPE65297 query explicitly reveals interest in the emblem.
        </p>

        {name !== undefined && !fqdn && <p className="mt-6 text-sm" role="alert">Enter a valid fully qualified domain name.</p>}
        {result?.error && <p className="mt-6 text-sm" role="alert">DNS lookup failed. {result.error}</p>}
        {result && "count" in result && result.count !== undefined && (
          <section className="mt-8 space-y-4 border-t border-border pt-6">
            <h2 className="font-heading text-xl font-bold">{result.count} IHLE records returned</h2>
            <p className="break-all font-mono text-sm text-muted-foreground">
              {fqdn} · {explicit ? "TYPE65297" : "A"}
            </p>
            {result.count === 0 && !explicit && (
              <Link href={`/interop?name=${encodeURIComponent(fqdn)}&query=ihle`} prefetch={false} className={buttonVariants({ variant: "outline" })}>
                Try an explicit IHLE lookup
              </Link>
            )}
            {result.count > 0 && (
              <p className="text-sm text-muted-foreground">
                {result.keys} supported public keys · {result.endorsements} endorsement tokens · {result.unreadable} unreadable records
              </p>
            )}
            {result.emblems.map((emblem, index) => (
              <div key={index} className="space-y-2 rounded-lg border border-border p-4 text-sm">
                <h3 className="font-semibold">{emblem.legacy ? "Legacy prototype emblem" : "ADEM emblem with a typed CWT"}</h3>
                {emblem.issuer && <p className="break-all text-muted-foreground">Claimed issuer · {emblem.issuer}</p>}
                {emblem.assets.length > 0 && <p className="break-all text-muted-foreground">Claimed assets · {emblem.assets.join(", ")}</p>}
                <ul className="list-disc space-y-1 pl-5">
                  <li>{emblem.signatureOk ? "Signature matches a supplied key" : "Signature check failed or key unavailable"}</li>
                  <li>{emblem.timeOk ? "Within the signed validity window" : "Outside or missing the signed validity window"}</li>
                  <li>{emblem.assetOk ? "Signed assets include the queried domain" : "Signed assets do not bind the queried domain"}</li>
                  <li>{emblem.claimsOk ? "Recognized version and purpose fields" : "Invalid version or purpose fields"}</li>
                </ul>
              </div>
            ))}
            {result.emblems.length > 0 && (
              <p className="text-sm font-medium">Issuer authorization and protection status were not assessed.</p>
            )}
          </section>
        )}

        <AdemIssueForm />

        <nav aria-label="ADEM references" className="mt-8 flex flex-wrap gap-x-4 gap-y-2 text-sm text-primary underline underline-offset-4">
          <a href="https://datatracker.ietf.org/doc/html/draft-linker-diem-adem-core-03">ADEM core draft</a>
          <a href="https://datatracker.ietf.org/doc/html/draft-linker-diem-adem-dns-02">ADEM DNS draft</a>
          <a href="https://github.com/adem-wg/adem-proto/tree/cbor">CBOR reference implementation</a>
        </nav>
      </main>
      <SiteFooter />
    </>
  );
}
