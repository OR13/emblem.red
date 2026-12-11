"use client";

import { useState, type FormEvent } from "react";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import type { issueAdemEmblem } from "@/lib/adem";

type IssuedEmblem = ReturnType<typeof issueAdemEmblem>;

const PURPOSES = [
  [1, "Protective Red Cross, Red Crescent, or Red Crystal"],
  [2, "Indicative Red Cross, Red Crescent, or Red Crystal"],
  [4, "Works and installations containing dangerous forces"],
  [8, "Civil defence"],
  [16, "Cultural property"],
] as const;

export function AdemIssueForm() {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [issued, setIssued] = useState<IssuedEmblem>();

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setPending(true);
    setError("");
    setIssued(undefined);
    try {
      const response = await fetch("/api/issue", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          format: "adem",
          fqdn: form.get("fqdn"),
          purpose: Number(form.get("purpose")),
        }),
      });
      if (!response.ok) {
        const body = await response.json().catch(() => ({}));
        throw new Error(body.error ?? "ADEM issuance failed.");
      }
      setIssued(await response.json() as IssuedEmblem);
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setPending(false);
    }
  }

  return (
    <section aria-labelledby="adem-issue" className="mt-10 space-y-4 border-t border-border pt-6">
      <h2 id="adem-issue" className="font-heading text-xl font-bold">Issue an ADEM test emblem</h2>
      <p className="text-sm leading-relaxed text-muted-foreground">
        Generate a one-hour emblem and public key for Felix&apos;s validator. Each test uses a fresh
        signing key and carries no organizational authorization.
      </p>
      <form onSubmit={submit} className="space-y-4">
        <div className="space-y-2">
          <label htmlFor="issue-fqdn" className="text-sm font-medium">Asset domain</label>
          <Input id="issue-fqdn" name="fqdn" placeholder="adem-interop.emblem.red" required maxLength={254} className="font-mono" />
        </div>
        <div className="space-y-2">
          <label htmlFor="issue-purpose" className="text-sm font-medium">Emblem purpose</label>
          <select id="issue-purpose" name="purpose" defaultValue="" required className="block w-full rounded-md border border-input bg-background px-3 py-2 text-sm">
            <option value="" disabled>Choose a purpose</option>
            {PURPOSES.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </div>
        <Button type="submit" disabled={pending}>{pending ? "Issuing…" : "Issue test emblem"}</Button>
      </form>
      {error && <p className="text-sm text-destructive" role="alert">{error}</p>}
      {issued && (
        <div className="space-y-3 rounded-lg border border-border p-4">
          <p className="break-all text-sm" role="status">
            Issued for <span className="font-mono">{issued.fqdn}</span>. Expires at{" "}
            <time dateTime={new Date(issued.expiresAt * 1000).toISOString()}>
              {new Date(issued.expiresAt * 1000).toISOString()}
            </time>.
          </p>
          <div className="flex flex-wrap gap-2">
            <a download={`${issued.fqdn}.cbor`} href={`data:application/cbor;base64,${issued.bundle.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(issued.bundle.length / 4) * 4, "=")}`}
              className={buttonVariants({ variant: "outline" })}>Download CBOR bundle</a>
            <a download={`${issued.fqdn}.zone`} href={`data:text/plain;charset=utf-8,${encodeURIComponent(issued.zone)}`}
              className={buttonVariants({ variant: "outline" })}>Download DNS records</a>
          </div>
          <label htmlFor="issued-ihle" className="text-sm font-medium">IHLE zone records</label>
          <Textarea id="issued-ihle" value={issued.zone} readOnly rows={4} className="font-mono text-xs" />
          <p className="text-sm text-muted-foreground">
            Load both records into an IHLE-capable authoritative DNS server, or pass the CBOR bundle directly
            to Felix&apos;s <code>emblemcheck</code> command.
          </p>
        </div>
      )}
    </section>
  );
}
