<!-- regenerate: off (set to on to let i-d-template regenerate this file) -->

# emblem.red — DNS-Discoverable Digital Emblems

This repository contains the individual DIEM architecture draft
`draft-steele-diem-architecture-demo` and its executable companion in
`demo/`. The draft follows the architecture outline discussed at
[IETF 127](https://datatracker.ietf.org/meeting/127/session/diem), with a domain
model, components, use cases, and extensions mapped to
[DIEM requirements -05](https://datatracker.ietf.org/doc/html/draft-ietf-diem-requirements-05).

## The Draft

* [Editor's Copy](https://or13.github.io/emblem.red/#go.draft-steele-diem-architecture-demo.html)
* [Datatracker Page](https://datatracker.ietf.org/doc/draft-steele-diem-architecture-demo)
* [Individual Draft](https://datatracker.ietf.org/doc/html/draft-steele-diem-architecture-demo)
* [Compare Editor's Copy to Individual Draft](https://or13.github.io/emblem.red/#go.draft-steele-diem-architecture-demo.diff)

### Building the draft

Formatted text and HTML versions are built with `make`:

```sh
make
```

This requires `kramdown-rfc` (Ruby) and `xml2rfc` (Python 3.10+); see the
[i-d-template setup instructions](https://github.com/martinthomson/i-d-template/blob/main/doc/SETUP.md).
On a machine where `python3` cannot build a venv (e.g. a shimmed interpreter),
point the build at a real interpreter:

```sh
make PY=/opt/homebrew/bin/python3.13
```

CI (`.github/workflows/ghpages.yml`) builds the editor's copy and publishes it
to the `gh-pages` branch on every push to `main`.

## The Demo (`demo/`)

### HTTPS hash-envelope demonstration

On the home page, issue a COSE hash envelope over the example GeoJSON resource,
publish its raw bytes in `key65280` in the asset's HTTPS record, verify it, or
remove the parameter. Newly issued envelopes carry the FQDN as the signed CWT
subject. The verifier reports the signature, FQDN binding, and resource hash
checks separately. Earlier envelopes used the resource URI as the subject and
can still be inspected. DNS publication requires provider credentials.

### ADEM interoperability

Open `/interop` to issue a test emblem or inspect `emblem.felixlinker.de`.
The inspector checks signatures, validity windows, and signed asset names.
It accepts the deployed legacy encoding and the typed CWT from
[ADEM Core -03](https://datatracker.ietf.org/doc/html/draft-linker-diem-adem-core-03).

The issuer generates a typed CWT and a COSE public key for a one-hour test.
It uses a fresh P-256 key and omits the organizational issuer claim. Felix's
validator reports `SIGNED` for this exchange. Organizational authorization,
endorsement-chain validation, and Certificate Transparency checks remain
outside the demo.

In Felix's [CBOR prototype](https://github.com/adem-wg/adem-proto/tree/cbor),
check the downloaded bundle directly. Substitute the domain used at issuance.

```sh
go run ./cmd/emblemcheck -dns-name interop.example.org -tokens /path/to/interop.example.org.cbor
```

For DNS interop, load both exported `TYPE65297` records into the asset's
zone on an IHLE-capable authoritative server, such as the prototype's
`nameserver`. Query the server with the prototype's `probe` command and pass
its output to `emblemcheck`.

```sh
go run ./cmd/probe -server 127.0.0.1:8053 interop.example.org |
  go run ./cmd/emblemcheck -dns-name interop.example.org
```

[ADEM DNS -02](https://datatracker.ietf.org/doc/html/draft-linker-diem-adem-dns-02)
calls for including the IHLE RRset in the Additional section of ordinary
queries. To check Felix's deployed endpoint directly, run:

```sh
dig @ns.felixlinker.de emblem.felixlinker.de A +noall +answer +additional
```

The website looks up records through recursive DNS-over-HTTPS. If the resolver
omits the Additional records, use **Query TYPE65297** to request them
explicitly. This reveals an interest in IHLE to the resolver and authoritative
server.

The demo's issuance API also accepts
`{"format":"adem","fqdn":"interop.example.org","purpose":16}` in a POST to
`/api/issue`. The response contains the base64url CBOR bundle and the zone
records as text. The API accepts a purpose bitmap from 1 to 31.

### Run locally

```sh
cd demo
npm install
npm run dev
```

### Deploy on Vercel

Import the repo and set the project **Root Directory** to `demo`. Optional
environment variables:

| Variable | Purpose |
|----------|---------|
| `EMBLEM_ISSUER_JWK` | Private P-256 JWK (JSON) for the issuer key. If unset, a committed **insecure demo key** is used so issue/verify stay consistent. |
| `EMBLEM_ISSUER_KID` | Key id for the issuer (default `emblem-demo-1`). |
| `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ZONE_ID` | Enable **Mark/Unmark** to write real SVCB records. Without them, the app returns the record to publish manually. |

> The demo performs real cryptography but ships an insecure, public issuer key
> by default. It is a demonstration, not a production service.

## Contributing

See the [guidelines for contributions](https://github.com/OR13/emblem.red/blob/main/CONTRIBUTING.md).

## License

The draft is under the IETF Trust license (see `LICENSE.md`); prior demo code
was Apache-2.0 (see `LICENSE`).
