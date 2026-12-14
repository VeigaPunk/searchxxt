# Submission record

Version 0.2.0 · submitted 2026-12-13 (the Edge and AMO dashboards, which use UTC, date it 2026-12-14). This file records what each store received; the copy that was sent lives in `dist/submission/<store>/listing.json` and is reproducible with `npm run release`.

| Store | Version | State | Identifier |
| --- | --- | --- | --- |
| Chrome Web Store | 0.2.0 | Pending review | item `mhddiememndedkgjfafpiiodfhidcomc` |
| Microsoft Edge Add-ons | 0.2.0 | In review | product `bb0d37df-3552-465d-853e-1730900ba5c6`, Store ID `0RDCKDG1CX0Q`, CRX `ecnoepcojiaihpanbmmhldiheondkbgk` |
| Firefox AMO | 0.2.0 | Awaiting review | slug `search-cited-answers`, UUID `search@searchxxt`, version id `6855312` |

No version has been published on any store yet: 0.1.0 and 0.1.1 were each replaced while still in review.

On 2026-12-14 the same 0.2.0 packages were uploaded a second time at the owner's request. Edge took the upload, and its review started again from that date. AMO refused it, because the version number already exists there. The Chrome Web Store was not touched: its dashboard cannot be driven by the browser bridge used for this pass, and the 0.2.0 submission of 2026-12-13 stands.

Packages sent (from `main` at `ddb05ca`):

| Package | Bytes | SHA-256 |
| --- | --- | --- |
| `chrome.zip` and `edge.zip` (identical) | 284,881 | `f838fba1e99cf64ba8ce774610ce80726eb7d6d75e172519fecd49e4337f697b` |
| `firefox.zip` | 285,016 | `e342a1d47669562bd946747f452224b4c065cb24db4f6c87f2c0ea1dca072f04` |

## Chrome Web Store

- The 0.1.1 review was cancelled from the item menu ("Cancel review"), because the dashboard does not accept a new package while a review is pending; the item went back to Draft.
- Package `chrome.zip` (version 0.2.0) uploaded to item `mhddiememndedkgjfafpiiodfhidcomc`; permissions unchanged (`storage`, `contextMenus`, `sidePanel`, host permission).
- Store listing: description replaced (2,822 characters); all six images replaced (128 px store icon, three screenshots in the order options light, side panel, options dark, 440×280 small tile, 1400×560 marquee). Category Workflow & Planning and language English (United States) unchanged; name and summary come from the package.
- Privacy practices: every field already matched `listing.json` (single purpose, the storage / contextMenus / sidePanel justifications, the host-permission justification, Authentication information and Website content declared, all three certifications, privacy policy URL `https://github.com/VeigaPunk/searchxxt/blob/main/PRIVACY.md`). The tab no longer shows a remote-code question.
- Test instructions replaced with the 0.2.0 text (the key button now reads "Check and save"); no account exists, any provider key works.
- Distribution not changed (all regions).
- Submitted with "Publish automatically after it has passed review" ticked, as it already was. The dashboard repeated its only warning, that broad host permissions (`http://*/*` and `https://*/*` content-script matches) may require an in-depth review. Nothing was rejected.

## Microsoft Edge Add-ons

- Partner Center refused to publish the update while 0.1.1 was in review ("Your extension is in-review. Update cannot be published right now"), so the 0.1.1 submission was cancelled ("Cancel submission"); 0.1.0 and 0.1.1 never shipped.
- Package `edge.zip` (version 0.2.0) replaced the draft's package; package status Complete. The package check carries one warning, as 0.1.1 did: "Avoid referencing other browsers in the extension description such as brave." It refers to the Brave Search provider.
- Store listing (English, United States): URL-free description (2,798 characters); logo, small tile, large tile and all three screenshots deleted and replaced, with captions; search terms `search, citations, answers, exa, parallel, brave, side panel`. The listing now shows the 300×300 logo, not the package's 128 px icon.
- Properties unchanged (category Productivity, website and support URLs).
- Privacy: sidePanel justification updated; the single host-permission field holds the three host justifications joined; single purpose, the other justifications, remote code = No, Authentication information and Website content declared, all three certifications and the privacy policy URL unchanged.
- Notes for certification: 1,548 characters, opening with the 0.2.0 redesign (permissions and API hosts unchanged; the key button now reads "Check and save").
- Published for certification. Partner Center: "Microsoft is reviewing your submission currently. Expect to hear back from us in 7 business days."
- Second upload, 2026-12-14: the in-review 0.2.0 submission was cancelled, the same `edge.zip` replaced the draft's package (status Complete, same warning), the listing, properties and privacy answers were left as they were, and the submission was published again with the same notes for certification. Partner Center shows Version 0.2.0 "In review" again; the review period counts from this date.

## Firefox AMO

- `firefox.zip` (version 0.2.0) uploaded to the listed channel and validated by AMO: "Your add-on was validated with no errors or warnings."
- AMO then marked 0.1.1, which was still awaiting review, "Disabled by Mozilla"; 0.2.0 is the listed version, "Awaiting Review".
- Compatible with Firefox 140 or later and Firefox for Android 142 or later.
- Release notes (982 characters) written from the changelog; reviewer notes (2,088 characters) updated for 0.2.0: the bundled fonts under `src/fonts/` with their OFL license, no remote code or fonts, no build step, the "Check and save" wording, and that the only manifest change is the content security policy for extension pages.
- Source code submission answered No: the package ships readable, unbundled ES modules.
- Listing: summary (185 characters) and description (2,826 characters) replaced; icon replaced; the three old screenshots deleted and three new ones uploaded with captions (`480694` options light, `480695` side panel, `480696` options dark). Search Tools, MIT license, privacy policy URL, homepage and support URLs unchanged.
- Tags: AMO accepts only tags from its own list, and of the listing's tags only `search` is on it; the tags are now `search`.
- Second upload, 2026-12-14: AMO validated the same `firefox.zip` and then refused it with "Version 0.2.0 already exists." Nothing was submitted, and the 0.2.0 version of 2026-12-13 is still "Awaiting Review". A further upload needs a higher version number.
