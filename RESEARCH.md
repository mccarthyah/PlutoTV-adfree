# How DwarfBox learned to remove Pluto VOD ads

This note records how the ad-free film support was worked out: what was
observed directly from Pluto, what was measured with automated probes, what
was inferred, and which parts came from public references. It is a research
trail, not a user manual. The implementation lives in
[`packages/core/services/adfree.js`](packages/core/services/adfree.js), the
runtime-duration fix in
[`packages/core/services/vod.js`](packages/core/services/vod.js), and the
regression fixtures in [`tests/adfree.test.mjs`](tests/adfree.test.mjs).

> **Short version:** Pluto serves each film as an HLS playlist whose segment
> list contains both film and adverts. DwarfBox does not download, decrypt,
> remux, or store the media. It reads the playlist, decides which segments
> belong to the film from the structure of their addresses, publishes a new
> playlist containing only those segments, and lets the platform player fetch
> the original segments from Pluto. The hard part was learning Pluto's
> packaging patterns well enough to make that decision reliably — and
> recognising when *not* to guess.

---

## 1. Vocabulary

| Term | Meaning here |
|---|---|
| **Slot** | The catalogue `duration`: film plus expected ad load, rounded up to a 30/45/60-minute grid. It is **not** the film's runtime. |
| **Runtime** | The catalogue `originalContentDuration`: the film/episode itself, without adverts. |
| **Family** | The first two meaningful path components of a segment address, after stripping a numeric prefix, e.g. `paramount_network/clip`. |
| **Asset / clip ID** | The third component for clip-addressed segments, e.g. the long hex ID in `<supplier>/clip/<id>/…`. For non-clip addresses it is the second component. |
| **Part** | A continuous stretch of film between ad breaks (or playlist joins). Parts are the unit the rewritten playlist preserves. |
| **Film time** | A clock counting film only. **Stream time** counts everything Pluto sent, ads included. Displayed positions are converted to film time. |
| **JIT packaging** | Pluto's on-demand repackaging of a segment (`…/p(<source path>)…`). Audio almost always arrives this way; many adverts do too. |
| **Runner probe** | A temporary script executed on a GitHub Actions machine to fetch live Pluto catalogue/playlist data from outside the sandbox. |

---

## 2. The basic idea

```
catalogue entry ──► stitched master playlist ──► media playlists
                                                        │
                                   classify each segment by its address
                                                        │
                          keep film segments, cut ads, record part boundaries
                                                        │
                     publish rewritten master/media playlists ──► player
```

Nothing about the media itself changes. The same segment files are fetched
from Pluto's CDN; only the playlist that references them is different.
Two playback paths consume the result:

- **webOS** can hand the TV a direct playlist, or route segments through the
  local `pluto-streamer` service, which re-times timestamps so the whole
  film runs on one clock (`patchTable` in `adfree.js`). If re-timing is not
  possible for a given package, playback falls back to the direct playlist,
  and finally to Pluto's original stream with ads.
- **iOS** hosts the rewritten playlists in-process (`asset://film/…` via
  `FilmPlaylists.swift`) and lets AVPlayer fetch the original segments.

Live channels are untouched. Everything in this note concerns VOD films and
episodes.

---

## 3. What Pluto actually sends

### 3.1 Session and catalogue

A session starts at `boot.pluto.tv/v4/start`, which returns the stitcher
host, stitcher parameters, and a session token (the signed token carries
`serverSideAds: true`, valid for 24 hours). Catalogue data comes from
`api.pluto.tv/v3/vod/categories?includeItems=true&deviceType=web`, and
episode lists from
`api.pluto.tv/v3/vod/series/<series_id>/seasons?includeItems=true&deviceType=web`.

Each catalogue item carries, among other fields:

- `_id`, `name`/`title`, artwork;
- `stitched.urls[0].url` — the master playlist URL;
- `duration` — the **slot** (see §1);
- `originalContentDuration` — the **runtime**.

The distinction matters and caused the first real bug (§6.1). Two fields
that look interchangeable in the JSON are not: a 22-minute episode can sit
in a 30-minute slot, a 42-minute episode in a 60-minute slot.

### 3.2 Master and media playlists

The stitched master is HLS v5 with separate video, audio, and subtitle
media playlists. Variants start at 576p; Pluto reports height in the
variant URL (`h(576)`) rather than `RESOLUTION`, which `parseMaster`
handles. There is typically one English AAC audio track and one English
subtitle track.

One operational quirk showed up repeatedly: **media playlists must be
fetched after the master, in the same session, and not too aggressively in
parallel.** Fetching media first, or racing several media requests on one
session, can return an empty playlist. Sequential fetching with one retry
(§5.3) made this reliable in practice.

### 3.3 How film segments are packaged

Film segments live under a library path and arrive in *parts* — stretches
between act joins. Typical shapes:

```
<host>/193_pluto/clip/<clip-id>_<title>/1080pDRM/<date>/hls/<start>-<end>/hls_600-NNNNN.ts
<host>/891_paramount_network/clip/<clip-id>/1080pDRM/<date>/hls/.../seg_NNNNN.ts
```

Part boundaries appear in the part's range component (`314763-833362` is
the segment range of one part). Film segments are AES-128 encrypted;
`EXT-X-KEY` lines appear per segment, sometimes with an explicit IV and
sometimes without. When no IV is given, the IV is derived from the
segment's **original** sequence number — which changes when ads are cut,
so the rewritten playlist must recompute it from the segment's old
position, not its new one. (This is implemented in `parseMedia`.)

Audio is packaged on demand (JIT): the real source path is carried,
URL-encoded, inside a `p(...)` component of the segment address:

```
<host>/…/sign/v1/<sig>/…/p(891_paramount_network%2Fclip%2F<clip-id>…audio.mp4)/…
```

Decoding that inner path is what lets audio be classified with the same
rules as video (§5.1).

### 3.4 How adverts are packaged

Adverts are spliced in at act joins: a `#EXT-X-DISCONTINUITY`, the ad
segments (usually unencrypted, `METHOD=NONE`, often MP4), then the film
resumes in a new part. Three shapes were observed:

1. **Explicit library ads**
   `<n>_ad/creative/<id>_ad/…` — the easy case; the address says `_ad`.
2. **Opaque JIT assets**
   `<hex>/<resolution>/<timestamp>/video_600.mp4` — an asset ID, a
   resolution, and a timestamp. No `_ad` marker anywhere. Several such
   assets make up one pod, each typically ~30 s.
3. **Supplier-library clips**
   `<supplier>/clip/<id>/…` where the advert is a clip from the *same*
   supplier library as the film. Its clip ID usually ends in `_ad_int`,
   but the family is identical to the film's.

Two consequences follow immediately:

- `#EXT-X-DISCONTINUITY` does **not** mean "ad here". Film parts also
  start with discontinuities, and one pod can contain several assets.
- Searching segment URLs for `_ad` is **necessary but not sufficient**:
  shape (2) has no marker at all, and shape (3) hides in the film's own
  family.

---

## 4. The evidence trail

### 4.1 Captured real ad breaks (residential fetches)

The sandbox could not reach Pluto directly (`curl` returned HTTP 000), so
real breaks were captured through residential fetches of live playlists.
Three captures anchored the work:

- **A 135.3 s pod (2026-12-23), now the test fixture.** One break mixed
  all the shapes: unmarked JIT MP4 assets, an explicit `_ad/creative`
  run, and more JIT assets. Film before and after came from one
  `193_pluto/clip/…` programme in two parts (528.267 s + 568.7 s). This
  fixture is reproduced, address for address, in `tests/adfree.test.mjs`.
- **A *Star Trek: TNG* S1E3 break.** Film part ends, `METHOD=NONE` JIT MP4
  pods follow (one ~120 s asset, one ~30 s), then the film resumes in a
  different clip part. Again, no `_ad` marker in either ad URL.
- **The *Ink Master* S12E1 break that prompted §6.2.** The first break
  (after segment 103 in the media playlist, at 833.343 s of film) is JIT
  assets `6aeb31839d3acb8ab6afcdf1`, `6ae804bd38567de3a2c54090`, and — in
  audio — `6b2ca6d19d4bc481456c41c3`, each `METHOD=NONE`, with matching
  audio/video asset IDs and programme-date-times. The film's own parts
  (from the runner probe, §4.2) start at 314.743, 833.343, 1318.143,
  1628.043, 1952.910, and 2504.077 seconds of film, which line up with the
  act joins reported from playback.

### 4.2 Runner probes (GitHub Actions)

Because the sandbox could not reach Pluto, temporary probe workflows ran
on GitHub Actions machines against the live catalogue and playlists. The
probes were deleted once their questions were answered (they remain in git
history); the findings were distilled into tests.

What they established:

- The US catalogue response contained **6,413 items**. (A `country=CA`
  parameter was ignored, so this evidence is US-catalogue evidence —
  Canada was never surveyed directly.)
- One screening pass covered **302 Pluto titles** (movies and episodes).
  Every screened title was single-family at the top level — one segment
  family accounted for essentially the whole film — and the lowest
  kept-to-total ratio was **0.983**. Probe sessions from a datacenter
  receive almost no ad fill, however: they removed only 5–10 s Pluto
  bumpers per title. So the survey validates *packaging and duration*
  assumptions, not full ad pods. Full pods come from §4.1.
- Families observed include `pluto/clip`, `paramount_network/clip`,
  `warner_bros/clip`, `mgm_studios/clip`, `nbcu__lf/clip`,
  `miramax/clip`, `gravitas/clip`, `rifftrax/clip`, and others — always
  `<supplier>/clip/<id>` for supplier libraries.
- Burst concurrency on one stitcher session produced large numbers of
  empty media playlists (208 in one run). Sequential fetching fixed it.
- A dedicated *Ink Master* S12 probe confirmed: slot 3600 s, runtime
  2520 s, kept film 2505.877 s, 7 parts, only a 10 s bumper removed on the
  runner. The datacenter session simply never received the residential
  ad pods — which is why the bug in §6.2 first had to be reproduced by
  simulation.

### 4.3 The duration-field audit

A later probe checked the two duration fields across the catalogue:

- `originalContentDuration` was present on **4,080/4,080 movies** and
  **200/200 sampled episodes**, and never exceeded the slot `duration`.
- 37 titles that failed the old slot-based check passed against the
  runtime; two (below) still failed against the slot.

### 4.4 Simulations

Captured breaks were replayed through the real `loadFilm` with synthetic
variations — same durations and part boundaries, different ad packaging:

- **JIT-shaped ads** (distinct opaque assets, as captured for
  *Ink Master*): already filtered correctly before the §6.2 fix.
- **Supplier-clip ads** (same pod timings, but adverts packaged as clips
  from the film's own `paramount_network/clip` library): before the fix,
  **0 s removed, 2,867.5 s kept, 19 parts** — ads kept wholesale. After
  the fix: **361.6 s removed, 2,505.9 s kept, 7 parts**.

That pair of results isolated the remaining bug to asset identity, not to
duration checking: with supplier-clip ads the kept total was well above
the runtime guardrail, so the app happily played everything and reported
success.

---

## 5. The algorithm today

### 5.1 `assetOf` — naming each segment

`assetOf(uri)` reduces a segment address to
`{programme, family, id, advert}`:

1. If the address is JIT-packaged audio, decode the path inside `p(...)`
   (up to twice) and classify that instead.
2. Strip scheme/host and query; split the path.
3. Drop a leading numeric prefix (`193_pluto` → `pluto`).
4. `family` = `<first>/<second>` (e.g. `paramount_network/clip`).
5. `id` = **third component whenever the second is `clip`** (or for
   `pluto/clip` programme segments and `ad/creative` segments); otherwise
   the second component.
6. `advert` = true only for explicit markers: host `dai.google.com`, a
   `filler` path, or an `_ad` / `_ad_bumper` marker — and never for Pluto
   programme clips.

Step 5's "whenever the second component is `clip`" is the §6.2 fix. Before
it, every supplier clip got the id `"clip"`.

### 5.2 `filmSegments` — the dominant family, minus anything nested

- Total the durations per family, ignoring explicitly-marked adverts.
  The **largest family is the film's**. (In every observed title the film
  is one family spanning ~the whole runtime; ad assets are short and from
  other families.)
- Within that family, track each clip ID's total seconds and first/last
  segment index.
- Keep a segment if it is in the film family **and** is not a shorter clip
  completely enclosed inside a longer clip's span. Enclosure is the tell
  for a promotion/advert sitting between two stretches of the same film
  clip. Sequential film clips (a film made of several clips back to back)
  are *not* enclosed by anything longer, so they are all kept.

This is also how unmarked JIT pods fall out: each JIT asset is its own
short family, never the dominant one.

### 5.3 `loadFilm` — fetching, checking, retrying

1. Fetch the master; parse variants/audio/subtitles.
2. Fetch each media playlist. If one comes back empty or without
   `#EXT-X-ENDLIST`, **re-request the master, wait 1 s, and retry once**
   (§6.3). Videos load in small batches; the first good variant anchors
   the cut.
3. Refuse to guess, with a reason fit to show the viewer, when:
   - kept film is under half the stream total
     (`Could not tell the film from the ads`);
   - kept film is under 60% of the expected runtime
     (`Only X of Y min recognised as film`); or
   - no audio track lines up with the picture cuts
     (`Sound does not line up with the picture`).
4. Audio is cut by the same address rules; if its part boundaries differ,
   it is cut by *time* against the video parts instead. Subtitles are cut
   by time, because subtitle segments carry placeholders both in ads and
   in dialogue-free stretches, so their addresses say nothing.
5. Variants whose part layout disagrees with the anchor variant are
   dropped rather than allowed to desync.

`expectedSeconds` comes from `vod.js`: the minimum of the positive values
among `originalContentDuration` and `duration`, in seconds (§6.1).

### 5.4 Writing the film-only playlists

`cut` records parts (film-time start, stream-time start, seconds) and
segment offsets. `mediaPlaylist` then re-emits each track with:

- a `#EXT-X-DISCONTINUITY` at each join where a break (or original
  discontinuity) was removed;
- encryption keys carried over, with `METHOD=NONE` inserted where an
  unencrypted run begins;
- implicit-IV keys given the IV of the segment's **original** number;
- byte ranges re-based: a range with no explicit offset continues from
  the previous segment *of the same URI*, recomputed after cutting.

Subtitle cue times are retimed per part (`retimeSubtitles`), because
Pluto restarts the subtitle clock in every part; without this, captions
after the first break drift.

For webOS, `patchTable` additionally emits the table the local streamer
needs (key URIs, part starts, offsets, IVs) and **throws** if a package
cannot be re-timed (e.g. byte-ranged or multi-key segments) — playback
then falls back to the direct playlist rather than guessing. Positions
are saved in film time; `toFilmTime`/`toStreamTime` convert both ways.

---

## 6. Bugs found, hypotheses tested, fixes shipped

| # | Symptom | Root cause (evidence) | Fix | Shipped |
|---|---|---|---|---|
| 6.1 | Some titles played **with ads** despite a successful-looking filter | `expectedSeconds` used the catalogue **slot** duration. Kept film legitimately under 60% of the slot tripped the guardrail and the app fell back to Pluto's stream. Reproduced live: *Mr. Bean* 1599 s kept of a 2700 s slot (59.2%), *Comedy Club Network* 904 s of 1800 s (50.2%). The §4.3 audit showed `originalContentDuration` is the true runtime and is universally present. | `expectedSeconds = min(positive originalContentDuration, duration)/1000` in `vod.js`. Regression test: *"a short film is measured against its own runtime, not its broadcast slot"*. | webOS 0.9.21 / iOS 0.1.6 (`b042074`) |
| 6.2 | *Ink Master*‑type titles played ads while reporting ad-free | `assetOf` assigned **every** supplier clip (`<supplier>/clip/<id>/…`) the id `"clip"`. A supplier-library advert therefore had the same family *and* id as the film, the "nested shorter clip" rule could not see it, and it was kept. Proven by simulation (§4.4): supplier-clip pods went from 0 s removed/19 parts to 361.6 s removed/7 parts. | Use the **third** path component as the ID whenever the second is literally `clip`. Regression test: *"ads packaged as clips from the film supplier library are still ads"*. | webOS 0.9.22 / iOS 0.1.7 (`0b4c765`) |
| 6.3 | Intermittent "not a complete film" failures | The stitcher sometimes answers an empty media playlist until its master is re-asked for (observed under parallel fetches and wrong fetch order, §3.2/§4.2). | `loadFilm` re-requests the master, waits 1 s, retries once per playlist. Regression test: *"a playlist that comes back empty first is asked for again"*. | webOS 0.9.22 / iOS 0.1.7 (`0b4c765`) |

Hypotheses that were tested and **rejected** along the way:

- *"The duration guardrail alone explains the Ink Master reports."*
  Kept film was 2505.877 s of a 3600 s slot (69.6%) — above the 60%
  tripwire (§4.2). Rejected; §6.2 was the cause.
- *"The captured Ink Master JIT pod leaks through the family rule."*
  Faithful simulation of the captured pod filtered correctly (§4.4).
  Rejected; the leak required the supplier-clip packaging.
- *"Discontinuities alone delimit the ads."* Discontinuities also delimit
  film parts, and one pod spans several assets (§3.4). Rejected.

---

## 7. References — what came from elsewhere

Most of this was derived from direct observation (§4), but two published
projects described the same problem first. Their rules were corroborated
against our own captures; no third-party code was copied.

- **Streamlink's Pluto plugin** —
  <https://github.com/streamlink/streamlink/blob/master/src/streamlink/plugins/pluto.py>
  Its ad heuristics (`dai.google.com` host; `_ad`, `_bumper`, `filler`
  markers) are the same explicit-marker rules implemented in `assetOf`.
  Our captures independently confirmed each marker — and showed they are
  not sufficient on their own (§3.4).
- **yt-dlp PR #11944, "[ie/plutotv] Fix extractor" (DTrombett)** —
  <https://github.com/yt-dlp/yt-dlp/pull/11944>
  Discusses keeping the longest segment group by address family and
  distrusting `DISCONTINUITY` markers. Our dominant-family filter follows
  the same approach, arrived at from the §4.1 captures.

Consulted but **not used**:

- **plauto-demandtv-adblock** —
  <https://github.com/piijt/plauto-demandtv-adblock> reads Pluto's
  `adBreaks` list from the stitcher's `session.json` and seeks past it.
  Playlist classification was already working, so we did not take the
  extra per-title dependency on that undocumented endpoint.
- **uAssets #9764** — <https://github.com/uBlockOrigin/uAssets/issues/9764>
  uBlock filters pruning the same `adBreaks`.

The app skeleton derives from a supplied Tubi 0.5.0 baseline (see the
README). The playlist parsing, classification, local streamer, and iOS
segment hosting are original to this repository.

---

## 8. Validation

- `npm test` — **14/14 passing**. Includes the real 135.3 s captured pod
  (all 1096.967 s of film kept, output playlists carry a single join
  discontinuity and correct IVs), film/stream time conversion, the
  local-service patch table, promotions vs. multi-clip programmes,
  slot-vs-runtime, supplier-clip ads, empty-playlist retry, and subtitle
  retiming.
- iOS Jest suite — **5/5 passing**, including subtitle-in-master handling
  for the hosted-playlist path.
- Simulations (§4.4) cover both ad packagings against the real
  `loadFilm`.
- Builds: the fixes shipped as webOS 0.9.21/0.9.22 and iOS 0.1.6/0.1.7;
  the 0.9.23/0.1.8 rebuild (new icon) reused the verified 0.9.22
  bytecode/assets and unchanged native binaries. Since 0.9.21, the
  TV-specific player, native streamer, and tuning paths were not changed —
  the edits were confined to the shared filter plus packaging.
- What automation cannot prove: on-device playback. Physical TV/iOS
  playback remains the final check, and user reports from devices are how
  packaging shapes like §3.4(3) surfaced in the first place.

---

## 9. Confidence and limits

- **Heuristic, not protocol.** Classification rests on observed URL
  conventions. If Pluto changes its packaging, the guardrails (§5.3) are
  designed to fall back to the original stream with a visible reason
  rather than play a wrong cut.
- **Datacenter evidence is thin on ads.** Runner sessions receive little
  or no ad fill (§4.2); full pods were verified from residential captures
  and simulations, not from the 302-title screen.
- **Canada was not surveyed.** The catalogue probe returned US data
  regardless of the country parameter. Canadian packaging is assumed, not
  measured, to match.
- **Indistinguishable pods would leak.** If an advert ever shares the
  film's family *and* clip ID, no address-based rule can separate it; the
  runtime guardrail is the backstop.
- **One open diagnostic thread:** if a title still shows ads on webOS
  specifically, check whether playback fell back from the re-timed
  *Ad-free* path to *Ad-free Direct* / *Direct (with ads)* for that
  package. The on-screen mode line distinguishes a playback-path fallback
  from a classification miss.
- **Empty-playlist behaviour** is empirical stitcher behaviour, not a
  documented contract; the retry is bounded (one retry) to avoid masking
  genuinely broken streams.

---

## 10. Reproducing the automated checks

```sh
npm test                  # shared filter tests (tests/adfree.test.mjs)
cd apps/ios && npx jest   # iOS-side tests
```

The live probes used during the investigation were temporary and were
removed once their questions were answered; their scripts and results
remain in git history (probe commits `0afa713`…`7a589d7`, removed by
`b042074` and `0b4c765`). Key implementation points to read alongside this
note:

- `packages/core/services/adfree.js` — parsing, `assetOf`,
  `filmSegments`, `loadFilm` (retry + guardrails), playlist writing,
  `patchTable`.
- `packages/core/services/vod.js` — `expectedSeconds` from
  `originalContentDuration`.
- `packages/core/services/film.js` — `openFilm(uri, expectedSeconds)`.
- `src/services/film.js` — webOS wiring (`patchTable`, subtitle fetch).
- `tests/adfree.test.mjs` — the captured break and regression tests.
