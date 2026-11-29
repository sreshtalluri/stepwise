# Legal

Research and action items on rights, privacy and platform terms. None of it is legal advice; the
open lawyer questions are listed in each doc. New legal research goes in this folder.

- [`rights-and-privacy.md`](rights-and-privacy.md): what an uploaded dance clip creates (copyright,
  publicity, biometric statutes, GDPR) and the mitigations, ranked.
- [`legal-public-learning.md`](legal-public-learning.md): what changes when lessons become public
  learning from links (DMCA, platform terms, minors), and what to do at beta, public launch and
  library stages.
- [`system-review-2026-09.md`](system-review-2026-09.md): the code on `main` (2026-09-25) checked
  against the law and the two docs above, one moving part at a time, including where `/privacy`
  no longer matches the code.
- [`body-shape-decision.md`](body-shape-decision.md): keep, drop or coarsen the estimated body
  shape in the lesson GLB (tracker item 28), with measurements on public lessons.
- [`audio-rights-paths.md`](audio-rights-paths.md): every legitimate way for a lesson to keep the
  original song (embed-first, "your copy stays on your phone", §512 uploads, creator and label
  licences, TikTok partnership), compared, with a recommendation per stage.
- [`abuse-report-runbook.md`](abuse-report-runbook.md): what the owner does when a lesson is
  reported as child sexual abuse material or intimate images shared without consent (preserve,
  report to NCMEC, 48-hour removal), and how to use `quarantine.py`.
- Related, in `docs/research/`: [`link-ingestion.md`](../research/link-ingestion.md), the platform
  terms analysis for fetching TikTok and YouTube links.

## Tracker

Every action item from the docs. **R&P** = `rights-and-privacy.md`, **LPL** =
`legal-public-learning.md`, **SR** = `system-review-2026-09.md` (§3 row numbers), **ARP** =
`audio-rights-paths.md`. Status is one of done, partial, todo, or needs owner decision.

| # | Item | Source | Stage | Status | Where |
|---|---|---|---|---|---|
| 1 | Removal path on every lesson: deletes at once, for everyone, and takes more than copyright claims | R&P §6.1 | beta | done | `services/motion-api/api.py` `remove_lesson`; `apps/web/components/RemoveLessonDialog.tsx`; `/privacy` (`RemoveByLink`) |
| 2 | "Under 18" removal reason | LPL §5, §6(a)4 | beta | done | `api.py` `RemovalRequest.relationship` (`under_18`); `apps/web/lib/copy.ts` `removal.relationships`; `test_retention.py::test_removal_boxes_match_the_dialog` |
| 3 | `noindex` on `/lesson/*` and `/job/*`, plus `robots.txt` | LPL §5, §6(a)1 | beta | done | `apps/web/app/lesson/layout.tsx`, `apps/web/app/job/layout.tsx` (meta); `apps/web/next.config.mjs` `headers()` (`X-Robots-Tag`); `apps/web/app/robots.ts` |
| 4 | "Original by @creator on TikTok/YouTube", linked, on every link lesson | LPL §6(a)2 | beta | done | `services/motion-api/ingest.py` `credit`, stored in job-meta, served by `GET /jobs/{job_id}/source`; `apps/web/components/lesson/pieces.tsx` `CreditLine` (Desktop bar, phone stage) |
| 5 | Contact email on `/privacy` and in the footer | LPL §6(a)3; R&P §6.1 ("a monitored address") | beta | done (2026-09-24) | `stepwisedance.help@gmail.com`, forwards to the owner; `apps/web/lib/copy.ts` `privacy.contact` + removal section, footer in `apps/web/app/layout.tsx`. Move to a domain address once one exists |
| 6 | Stop persisting `expr_params` and `pred_vertices`; stop serving `shape_params.vector` | R&P §6.2; SR row 7 | beta | done (2026-09-25: the vector is out of the JSON, and since item 28 it is no longer baked into the GLB, written to the export manifest or kept in the npz) | `vendor/fast-sam-3d-body/tools/process_clip.py` `UNREAD_PER_FRAME_KEYS` (now also `shape_params`); `motion-result.schema.json` (`vector` optional, not sent) |
| 7 | Delete the clip and reconstruction with the lesson, plus a retention ceiling | R&P §6.3 | beta | done | `services/motion-api/retention.py` (`delete_clip`, `TTL_DAYS = 180` since last opened) |
| 8 | Upload copy with no blocking checkbox | R&P §7 | beta | done | `apps/web/lib/copy.ts` (upload `rights` line) |
| 9 | Stay invite-only through the pilot | R&P §6.6 | beta | partial | Links are behind the invite gate (`ingest.invite_code_ok`); file upload is open |
| 10 | Register the DMCA agent ($6), post it, calendar the 3-year renewal | R&P §6.4; LPL §6(b)1; SR rows 3, 5 | **beta** (moved 2026-09-25: file upload is open to anyone today) | todo (placeholder ready) | Register, then fill `apps/web/lib/copy.ts` `dmcaAgent` (name, address, email, phone): `/privacy` "Copyright notices (DMCA)" then shows the agent instead of the contact email |
| 11 | Lawyer-reviewed Terms: user representation (fetch and host), licence to us, repeat-infringer policy, counter-notice | R&P §6.4, §6.5, §8.1; LPL §6(b)2 | before public launch | todo | |
| 12 | Privacy notice | R&P §6.5 | before public launch | partial | `/privacy` exists (`apps/web/app/privacy/page.tsx`); not lawyer-reviewed |
| 13 | Creator tokens; link-lesson deletion requires one (or randomise link-lesson IDs) | LPL §5, §6(b)3 | before public launch | done (2026-11-28: random ids) | New link lessons get a random `uuid4` clip_id (`api.py` `ingest_clip_link`); dedupe still goes through the index's `source_key` (`_find_by_source`), and a paste that races another for the same link adopts it under the index lock (`_store_and_dispatch` `claim`). Removal needs the lesson link, now unguessable, which LPL §6(b)3 accepts in place of creator tokens. Lessons made before keep their derived ids. Creator tokens are still not built |
| 14 | Embed-first for links: delete the fetched MP4 after processing | LPL §6(b)4 | before public launch | todo | |
| 15 | Per-host fetch rate limits | LPL §6(b)5 | before public launch | done (2026-11-28) | `ratelimit.charge_fetch`: `STEPWISE_LIMIT_FETCH_HOST_HOUR` (default 30) downloads per platform per rolling hour, for everyone; charged before the download in `api.ingest_clip_link`; a 429 whose message offers the file door |
| 16 | DSA point of contact, decide on an EU representative, one-page Ofcom risk assessment | LPL §6(b)6; R&P §8.2 | before public launch | todo | |
| 17 | Lessons unlisted by default | LPL §6(b)7 | before public launch | done | No public index; item 3 keeps them out of search |
| 18 | Lawyer questions: SAM licence compliance clause, DPIA / Art. 30 / Art. 27 | R&P §8.2–8.3; LPL §7 | before public launch | todo | |
| 19 | Keep ads off lesson pages; no child-directed creative | LPL §6 (Revenue) | before public launch | done | No ads anywhere |
| 20 | Never build a feature that finds or matches a person; no automated age estimation | LPL §5; R&P §6.7 | always | done | Nothing like it exists |
| 21 | Permissioned inventory only: creator opt-in and verification, "Made with permission" badge, written licence for registered choreography | LPL §6(c)1 | before library | todo | |
| 22 | Publication gate: "everyone in this is 18+ and agreed"; under-18-flagged lessons never listed | LPL §5, §6(c)2; R&P §7a | before library | todo | |
| 23 | List only embedded originals, never hosted copies | LPL §6(c)3 | before library | todo | |
| 24 | Revenue share, or at least traffic back to the creator | LPL §6(c)4 | before library | needs owner decision | Item 4 sends traffic back today |
| 25 | Right of publicity review before any paid tier or marketing use | R&P §8.4; LPL §5 | before library | todo | |
| 26 | `/privacy` says the rate-limit IP hash key "changes every day"; `ratelimit._ip_hash` used a fixed key; now uses the daily random analytics salt | SR row 19 | beta | done (2026-09-25) | `services/motion-api/ratelimit.py` `_ip_hash`; `apps/web/lib/copy.ts` `privacy` |
| 27 | `/privacy`: say that usage notes and removal rows about a removed lesson stay until they expire (Neon 13 months, PostHog its own period); mention backend performance traces (10%) or turn them off; name Neon | SR rows 18, 20, 24 | beta | done (2026-09-25) | `apps/web/lib/copy.ts` `privacy`; `observability.py` `traces_sample_rate` |
| 28 | Body shape baked into every GLB: say so on `/privacy`, update R&P §2, then decide whether to keep it or coarsen it | SR row 7; R&P §6.7; [`body-shape-decision.md`](body-shape-decision.md) | beta (copy) / before public launch (decision) | done (2026-09-25: owner chose option (b). Every GLB now has the standard MHR surface on the dancer-sized skeleton; no shape vector is applied, written to the manifest or kept in the npz; `shape_params.source` is `default_assumed`; every stored lesson re-exported; `/privacy` says "sized to their estimated limb lengths (the body's surface is a standard shape, not theirs)"; R&P §2 finding 2 corrected. Still open for launch: the counsel question in `body-shape-decision.md` §6, via item 18) | `modal_app.py` `_export_clip_gltf`; `motion_result.py` `shape_params`; `process_clip.py` `UNREAD_PER_FRAME_KEYS`; `apps/web/lib/copy.ts` `privacy`; re-export: `services/motion-api/restandardize_bodies.py` |
| 29 | Remove live lesson `job_id`s from the public repo's eval labels (use opaque ids) | SR row 22 | beta | done (2026-09-25) | `evaluation/labels/count_one.json` |
| 30 | CSAM / intimate-image runbook: preserve and report to NCMEC (18 U.S.C. §2258A, 1-year preservation) instead of instant deletion; 48-hour NCII removal (TAKE IT DOWN Act) | SR row 6 | beta | partial | [`abuse-report-runbook.md`](abuse-report-runbook.md). Removal dialog box `illegal_sexual_content` and `/owner` Remove > Quarantine take the lesson down and move its bytes to the `stepwise-quarantine` Volume (`retention.quarantine_clip`, manifest + sha256, blocklist, Sentry fatal alert); every other reason still deletes at once. `services/motion-api/quarantine.py` lists, exports and purges. Open: lawyer review (covered-platform status, runbook), NCMEC ESP registration |
| 31 | Processor register: DPA, region and transfer mechanism for Modal, Cloudflare, Neon, PostHog and Sentry; confirm PostHog "Discard client IP data", the Sentry region and IP storage,  | SR rows 18, 20, 24 | beta | todo | |
| 32 | Self-host fonts (Google Fonts and Fontshare get the visitor's IP today) | SR row 24 | before public launch | done (2026-11-28) | `apps/web/app/fonts.ts`: Bricolage Grotesque via `next/font/google` (self-hosted at build), Switzer via `next/font/local` from `scripts/fetch-fonts.mjs` (run by `npm run assets`; gitignored, because the ITF Free Font License allows self-hosting but forbids redistributing the file through a public repository). `/privacy` updated |
| 33 | YouTube links and §1201 (*Yout v. RIAA* pending): ask counsel; consider TikTok-only links or YouTube via download-then-upload | SR row 1 | before public launch | needs owner decision | `ingest.ALLOWED_HOSTS` |
| 34 | A DMCA-shaped option in the removal flow (§512(c)(3) fields go to email); cap the tombstone free text's retention and say so | SR row 16 | before public launch | done (2026-11-28) | `api.py` `CopyrightNotice` on `RemovalRequest.notice` (with `i_own_the_rights` only; still deletes at once); `RemoveLessonDialog.tsx` notice fields. No email channel exists, so the notice is kept on the tombstone and the owner's Sentry alert carries `copyright_notice: yes`. Typed text (reason and notice) is erased from tombstones after 3 years (`retention.TOMBSTONE_TEXT_DAYS`, `erase_tombstone_text`, run by `modal_app.sweep_expired`); `/privacy` says so and has a "Copyright notices (DMCA)" section with the counter-notice process (not lawyer-reviewed, item 11) |
| 35 | Retention rule for the `stepwise-eval` Volume (TikToks marked `rights: untested`, kept indefinitely) | SR row 23 | before public launch | partial (2026-11-28) | `evaluation/README.md` "Retention": a video stays only while its entry is in `clips.yaml` (`fetch.py --prune [--yes]`); `untested` clips reviewed every six months (owner calendar). No automatic age-based delete: every eval clip is `untested`, so it would delete the whole set (needs owner decision) |
| 36 | Share clip: silent export only, with sound added inside TikTok; marketing uses only `permission-granted` clips and Commercial Music Library or royalty-free audio | SR rows 12, 13 | before library | todo | DESIGN §7g (not built) |
| 37 | Spike: TikTok embed time-sync (`onCurrentTime` cadence, drift on iPhone Safari and Android Chrome) before committing to embed-first | ARP §2.4, §8(a) | beta | todo | |
| 38 | Spike: on-device lesson playback from the learner's own file (IndexedDB/OPFS, iOS eviction) | ARP §3, §8(a) | beta | todo | |
| 39 | "Your copy stays on your phone": lessons play audio/video from the learner's own saved file at 0.25–1.25×; server keeps only derived data; embed fallback for everyone else | ARP §3, §8(b) | before public launch | needs owner decision | |
| 40 | Embed-first rules: 3D beside the player, never overlaid; no audio-only or background YouTube; TikTok slow practice = 3D + click, song at 1× | ARP §2 | before public launch | todo | Extends item 14 |
| 41 | Copy and marketing sell the 3D and counts, never "the song" or "upload any TikTok dance" (*Capitol v. Vimeo* inducement risk) | ARP §5 | beta | done (2026-11-28) | Audit found no "the song" or "free music" pitch; the headline "Learn any dance" (beside a TikTok link box) became "Learn a dance" (copy, page title, share image). `apps/web/test/copy.test.ts` "copy sells the 3D and the counts" bans the phrases |
| 42 | "Made with permission" wording: licenses video and choreography only, never a label's music | ARP §5, §8(c) | before library | todo | Refines item 21 |
| 43 | Label promo licence pilot (one track, slow-down and loop named in the grant, publishers too) | ARP §7, §8(c) | scale | todo | After first retention numbers |
| 44 | TikTok for Developers: Login Kit, Display API, Share Kit / Green Screen Kit ("post your practice back to TikTok") | ARP §6 | public launch → scale | todo | Also answers item 36 |
| 45 | Lawyer questions in ARP §9 (own-file playback, transient processing copy, inducement, embed sync, promo-licence language) | ARP §9 | before public launch | todo | Bundle with item 11 |

**A note on item 3.** `robots.txt` disallows only `/api/`. Lesson and job pages are
left crawlable so crawlers can see their `noindex`; blocking them in `robots.txt` would hide the
`noindex` and still let a linked URL appear in search as a bare link.
