# Submission record

Version 0.1.1 · submitted 2026-12-12. This file records what each store received; the copy that was sent lives in `dist/submission/<store>/listing.json` and is reproducible with `npm run release`.

| Store | Version | State | Identifier |
| --- | --- | --- | --- |
| Chrome Web Store | 0.1.1 | Pending review | item `mhddiememndedkgjfafpiiodfhidcomc` |
| Microsoft Edge Add-ons | 0.1.1 | In review | product `bb0d37df-3552-465d-853e-1730900ba5c6`, CRX `ecnoepcojiaihpanbmmhldiheondkbgk` |
| Firefox AMO | 0.1.1 | Awaiting review | slug `search-cited-answers`, UUID `search@searchxxt` |

## Chrome Web Store

- Package `chrome.zip` (36 files, version 0.1.1) uploaded to item `mhddiememndedkgjfafpiiodfhidcomc`.
- Store listing: name and summary from the package, description 2,687 characters, category Workflow & Planning, language English (United States), 3 screenshots, 128 px store icon, 440×280 small tile and 1400×560 marquee.
- Privacy practices: single purpose, storage / contextMenus / sidePanel justifications, host-permission justification, remote code = No, Authentication information and Website content declared, all three certifications checked, privacy policy URL `https://github.com/VeigaPunk/searchxxt/blob/main/PRIVACY.md`.
- Test instructions: recorded from `dist/submission/chrome/listing.json` (`fields.testInstructions.additional`); no account exists, any provider key works.
- Distribution: public, all regions. Visibility Public.
- Chrome's only warning was that `http://*/*` and `https://*/*` content-script matches are broad host access, so the item may take an in-depth review. Nothing was rejected.

## Microsoft Edge Add-ons

- The 0.1.0 submission that was already in review was cancelled on 2026-12-12 so the update could publish; 0.1.0 never shipped.
- Package `edge.zip` (36 files, version 0.1.1) uploaded; package status Complete.
- Store listing: name `Search — cited answers`, URL-free description (2,663 characters), category Productivity, language English (United States), one screenshot (`options-light-1280x800.png`), 128 px store logo, 440×280 small tile and 1400×560 marquee.
  - The 300×300 logo from the bundle did not persist in Partner Center; the previously uploaded 128 px icon stayed and is within the documented minimum.
  - Additional screenshots could not be added: Partner Center's uploader ignored scripted file selection. Add them from the dashboard when convenient.
- Privacy: single purpose, per-permission justifications, remote code = No, Authentication information and Website content declared, all three certifications, privacy policy URL.
- Notes for certification: 1,230 characters from `fields.notesForCertification`.

## Firefox AMO

- `firefox.zip` (version 0.1.1) validated by AMO: “Your add-on was validated with no errors or warnings.”
- Compatible with Firefox and Firefox for Android (the manifest marks Android explicitly).
- Listing: name `Search — cited answers`, 185-character summary, 2,691-character description, Search Tools, MIT license, privacy policy URL, reviewer notes (1,376 characters).
- Source code submission is not required: the package ships readable, unbundled ES modules.
- The listing media form did not accept the scripted icon and screenshot upload, so AMO shows the default icon and no screenshots until they are added from the Developer Hub.
