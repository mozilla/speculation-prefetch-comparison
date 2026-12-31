# Speculation Rules prefetch comparison

The [dashboard](https://mozilla.github.io/speculation-prefetch-comparison/) compares Chrome and Firefox Nightly on live pages. Select a crawl run and a site to see matching targets side by side, including network outcomes and whether the subsequent navigation reported using a speculation-rules prefetch.

## Inspect network requests

In **Inspect**, open **Network requests** underneath a target. The two tables share a filter and a waterfall scale. Zero is when the driver issued pointer release, so it includes automation latency. Use Timings for click metrics. The trace includes prefetches before release and observed tab traffic after release, which can include background activity. Firefox reports the selected browsing context and Chrome reports the attached target. Subframes and worker coverage can differ. Cache and byte counts are protocol observations and may differ between engines.

The crawl waits until at least 1.5 seconds after release on early reuse, without changing the reuse decision. Open requests have no recorded terminal event. Each browser keeps up to 200 requests. Omitted counts include truncation and publication exclusions. The publisher filters hosts, limits file labels to static asset names and excludes query strings, request headers, cookies and bodies. Keep the gzip-compressed `network-*.bin` batches next to their run's report. The dashboard fetches a batch only when expanded. Older runs and separate timing trials have no network traces.

## Run the crawler

Use Node.js 22 or later, Chrome with DevTools Protocol, and Firefox Nightly with WebDriver BiDi. Use versioned browser installations for repeated measurements. Set `CHROME_BIN` and `FIREFOX_BIN` to override the macOS defaults. The browser processes use temporary profiles. The runner reads build identifiers, effective prefetch preferences, and their default values through Firefox's local browser automation connection. It sets no prefetch preferences.

```sh
npm ci --prefix crawler
mkdir -p .work
curl -fLsS https://tranco-list.eu/download/648JX/2500 -o .work/tranco.csv
node crawler/discover.mjs .work/discovery.json .work/tranco.csv 648JX
node crawler/control.mjs .work/control.json
node crawler/crawl.mjs --discovery .work/discovery.json --output .work/replay --workers 3 --limit 200
mkdir -p .work/publication-categories
for category in nsfw gambling; do
  curl -fLsS "https://raw.githubusercontent.com/hagezi/dns-blocklists/main/wildcard/$category-onlydomains.txt" -o ".work/publication-categories/$category.txt"
done
curl -fLsS https://nsfw.oisd.nl/ -o .work/publication-categories/oisd-nsfw.txt
node crawler/publish-run.mjs RUN_ID 'Display label' .work/replay/run.json .work/discovery.json .work/control.json
node crawler/index-runs.mjs RUN_ID
python3 -m http.server 8765 --bind 127.0.0.1
```

[Tranco list 648JX](https://tranco-list.eu/list/648JX) and [the known seeds](crawler/seeds.txt) define the November 30 screening sample. A bounded HTTP pass looks for inline prefetch rules and the `Speculation-Rules` response header. It can miss dynamically injected rules. Known leads and apparent same-site, cross-origin cases are shortlisted first, followed by successful rule-positive pages in rank order. `--limit` bounds paired replays. The browser stage selects at most one target per entry page. It prefers same-site, cross-origin targets and checks that the URL and link label agree before sending input. Site variation and overlays can prevent equivalent navigation.

Pass `--url https://example.com/` one or more times to replay a hand-picked cohort. Use `-` for the discovery file when exporting a hand-picked run. Use `--capture-raw` under `.work/` to retain protocol event envelopes and Gecko logs for matched targets locally. They can contain cookies, unrelated requests, and query strings. Public reports retain the target-scoped protocol events and Gecko reason events used to verify the verdict. The publisher computes aggregate counts before selecting public evidence. Site-level data includes replayed entries after screening entry, target and embedded evidence hosts against HaGeZi’s NSFW and gambling categories and the OISD NSFW list. Subdomains inherit parent exclusions. The supplemental fingerprints in `crawler/public-evidence.json` cover known misses and keep their names out of the public configuration. The publisher requires the three category files and records their versions in the report. It strips query parameters and withholds blocked evidence references. Public screening rows refer to replayed entries. Keep the full inventory and captures in the local run directory. The configuration also defines the tracked site groups. The old November 26 baseline contains derived observations from the original prototype.

[The optional HTTP Archive query](crawler/http-archive.sql) adapts the [2025 Web Almanac query](https://github.com/HTTPArchive/almanac.httparchive.org/blob/main/sql/2025/performance/speculation_rules_rank.sql) for selecting desktop candidates advertising prefetch, prerender, or both. The archive flags are discovery hints, separate from live measurements. Dry-run it with your BigQuery project and `crawl_date` and `max_rank` parameters before setting a byte limit. Save a JSON result from `bq --format=json query` and pass it to `discover.mjs` in place of the Tranco CSV, with the crawl date in place of the list ID. The dated November 30 run used Tranco and live HTTP screening.

### Daily archive crawl

The **Daily prefetch crawl** workflow runs at 9:23 a.m. Toronto time. It can also be dispatched manually from Actions. It replays the original 4,033 HTTP Archive entries on Linux with one downloaded Nightly build shared by all shards and Chrome for Testing pinned to 158.0.8127.108. Each browser pair processes at most 20 entries before restarting to avoid Firefox browsing-context timeouts on long replays. Each dated report becomes the default dashboard run.

Repository secrets `DAILY_CRAWL_COHORT_1` and `DAILY_CRAWL_COHORT_2` contain consecutive parts of the base64-encoded, gzip-compressed original discovery JSON. The runner verifies its checksum before replay. `DAILY_CRAWL_ARTIFACT_KEY` is a 32-byte hex key for encrypting raw shard artifacts until aggregation. The merge checks that all entries and browser builds match. The publication policy sanitizes the report before it is committed, and the Pages workflow deploys the dashboard from `main`.

## Chrome prerender

Overview counts distinct source hosts. **Sites checked** requires a Chrome entry response with HTTP 200. **Rules declared** counts pages with a prerender declaration in an active, parseable top-level rule set. The crawler opens a fresh Chrome context for these sites and attaches to the tab so DevTools does not disable prerender. **Started** requires a corresponding prerender attempt in Running, Ready or Success state, or confirmed activation. A queued, rejected or prefetch-only request is insufficient. **Activated** requires a new document at the selected target with positive `activationStart`. The displayed value is relative to the document time origin, not click latency.

The probe tests at most one eligible visible link per entry. Other prerenders can start on that page. A different destination, a missing link or rules absent on replay can prevent confirmation. All sites provides cumulative stage filters. Inspect shows the highest observed stage, rule source and replay evidence. Network waterfalls belong to the original paired prefetch pass. Historical runs without a probe remain unmeasured. Run `node crawler/prerender-smoke.mjs` to check both inline and HTTP header fixtures.

The original list stays pinned for repeat comparisons. The optional GitHub Actions secret `DAILY_PRERENDER_CANDIDATES` adds HTTPS archive candidates once per URL. Generate it with `node crawler/prerender-cohort.mjs .work/archive-expanded.json` from the full BigQuery JSON result (use enough `--max_rows` to avoid truncation). Keep the result and the encoded payload private. The workflow checks the original hash, appends the additional entries, checks every shard against the combined list, and applies the existing publication policy. Additional archive entries have no original HTTP screening result.

## Controls

The crawler samples `deliveryType` on the new top-level document. A `navigational-prefetch` marker on the expected destination confirms reuse immediately. Other observations require the load event to finish. If the measurement times out, reuse stays unobserved.

Run `node crawler/control.mjs .work/control.json` to serve equivalent same-origin and same-site cross-origin HTML targets on two localhost ports. The control records server-side `Sec-Purpose`, Firefox's BiDi response lifecycle, ORB diagnostics, and both navigation delivery markers. It checks that Chrome activates both targets and that enabled Firefox activates the same-origin target. No pref changes are needed.

## Measure navigation timings

Use the timing runner to compare the same link with and without speculative preloading in each browser. A case file contains entry and target URLs. A local crawl `run.json` or a published crawl report also works; the runner then takes the targets where Chrome reported a ready prefetch and Firefox sent a prefetch request, whether it completed, failed or stayed in flight. Published reports strip query strings, so prefer the local `run.json`. `--limit` bounds the number of cases.

```json
[{"url":"https://9to5mac.com/","target":"https://9to5mac.com/author/apollozac/"}]
```

```sh
node crawler/measure.mjs --cases .work/replay/run.json --limit 20 --rounds 10 --hover 100,2000 --press 100 --window 5000 --output .work/timing-run.json
node crawler/publish-timings.mjs .work/timing-run.json timing-report.json
```

Each case starts with a discarded warm-up pair, then runs an even number of rounds. Rounds alternate the arm that runs first, and each round measures every hover value, in reverse order on alternate rounds. Every trial uses a fresh browser context and replays one navigation at a time. The pointer rests on the link for the hover time, presses for `--press` milliseconds, then releases. Short hover values measure clicks while a hover-triggered prefetch is still in flight. Rules with immediate eagerness start during the entry page load and are not affected by the hover time. A case takes roughly two browsers × two arms × (1 warm-up + rounds × hover values) trials of 5 to 15 seconds each.

The Chrome control disables page preloading and the Firefox control disables speculation rules. Firefox runs without Gecko logging. Each accepted pair loads the same entry and final page via the same link, receives HTTP 200, and has an observed prefetch attempt in the enabled arm. Pairs with control prefetch or prerender are excluded. The report summarizes all comparable pairs, with separate groups for observed reuse, attempts with no reuse reported, and unknown reuse.

Response start, response end, FCP, LCP, DOMContentLoaded and load are measured relative to navigation start. LCP is the latest observed candidate within the configured window. Click metrics start at the trusted click event on the entry page, which reports `performance.timeOrigin + event.timeStamp` through a CDP binding or a BiDi channel, and end at the new document's `timeOrigin` plus the milestone. Both ends use the browser clock, so the automation's input latency is excluded. As reported by the browser, a reused prefetch can have zero for a navigation response milestone. Measurements outside the observation window or missing from the browser remain unavailable. The published report includes per-pair observations, the median of the paired enabled-minus-disabled deltas, and a sign-test 95% interval for that median once a group has six pairs. Live-site results are headless measurements and reflect the tested builds, pages and network conditions.

### Timings dashboard

The Timings table groups the Mac retest and Linux CI screen by site, ordered by HTTP Archive popularity. Each browser row names its run. The Mac rows include the A/A control, with prefetch off in both arms. Faster-browser labels compare Chrome and Nightly measurements for a common destination within the Linux screen. The CSV includes each row's run and browser build. Run details link to each study's JSON.

Dispatch **Full archive timing sweep** in GitHub Actions to refresh the Linux screen. The workflow runs two paired rounds at 100 ms hover across 48 Ubuntu shards, using a shared Nightly build and Chrome for Testing 158.0.8127.108. Measurements within each shard run serially in fresh browser contexts. The timing cohort is in `ARCHIVE_TIMING_CASES_1` through `ARCHIVE_TIMING_CASES_3`. The workflow verifies every shard and applies the publication policy before updating the dashboard.

The view loads the selected metric and manifest for each run. Expanding a site fetches the corresponding sample batches. To rebuild the dashboard data from the full published Linux run and the local Mac study, load the publication category lists as for the crawl publisher, then run:

```sh
node crawler/build-timing-view.mjs timing-report.json PATH_TO_MAC_RETEST_JSON PATH_TO_MAC_STUDY_SUMMARY_JSON
```

To refresh only the Linux view, pass just `timing-report.json`. The builder applies the publication policy and retains per-pair timing values, observation states and case-scoped destination keys. It saves the Mac run's sanitized report alongside its dashboard files. Keep the underlying local captures in the run directory.

## Output format

- `.work/replay/run.json` records a pinned Chrome revision and Nightly build ID, preference values and defaults, discovery counts, and paired entry pages. `progress.jsonl` has one indexed record per replay for monitoring. Use `node crawler/merge-retries.mjs MERGED_JSON BASE_RUN_JSON RETRY_RUN_JSON` to replace transport failures. It verifies the browser builds, preferences, and measurement settings, and correlates redirect diagnostics when local captures are available.
- `runs/<id>/report.json` contains sanitized `meta`, `inventory`, `sitePages`, and `targets`. Each target carries its initial origin scope and any observed Firefox prefetch response scope after a redirect, plus input, rule signals, Chrome CDP state transitions, Firefox BiDi prefetch lifecycle, attributable Gecko reason events, and the measured delivery type and committed URL in each browser.
- `runs/index.json` lists selectable runs. The build comparison matches older builds to the latest by entry and target with comparable Chrome and Firefox evidence at the same destination. Repeated pairs can be compared by reuse or by a diagnosed failure and completed prefetch response. A reuse-only gap needs comparable navigation evidence on both builds. Comparisons require the same Chrome revision, prefetch dwell time, and effective prefetch switches. Both navigation measurement policies accept the same positive reuse marker and require a complete load for ordinary navigation.

A Firefox reuse gap means Chrome reported `navigational-prefetch` and Firefox reported a different value for a comparable navigation. `cache` is reported separately because the delivery type alone cannot tell whether the prefetched response reached the navigation through the HTTP cache. Different destinations or missing navigation observations are inconclusive for reuse. The Firefox prefetch failure verdict applies when Chrome was ready and a target-attributed ORB failure or eligible redirect rejection was observed in Firefox. Headline gap sites include either gap type and are counted once. Expected cross-site restrictions are counted separately.

## Eligibility telemetry check

The November 30 Gecko source returns from the cross-site rejection before it marks a record eligible. The eligible dry-run branch starts later. `HasMatchingPrefetchCandidate` requires the eligibility flag before the document load sets `SetPrefetchCandidateMatched(true)`. A cross-site rejection in this path therefore cannot be counted as a dry-run match. [Prefetch record initialization](https://searchfox.org/firefox-main/rev/9524b5d509db43918c44aec3edaf5b9e09fc6a04/dom/ipc/PrefetchRecordParent.cpp#97) · [Candidate matching](https://searchfox.org/firefox-main/rev/9524b5d509db43918c44aec3edaf5b9e09fc6a04/dom/ipc/WindowGlobalParent.cpp#2477) · [Document load telemetry](https://searchfox.org/firefox-main/rev/9524b5d509db43918c44aec3edaf5b9e09fc6a04/netwerk/ipc/DocumentLoadListener.cpp#629)
