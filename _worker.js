// Cloudflare Worker entry point — runs on Cloudflare's edge, source never sent to visitors.
// wrangler.toml's `run_worker_first` makes THIS script run for the admin panel paths AND the new
// /api/activate endpoint before Cloudflare's normal static-file serving kicks in; every other page
// on the site bypasses this file entirely and is served exactly as before, unchanged.
//
// v2 (27 Aug 2026) — replaced HTTP Basic Auth with a proper session-cookie login.
// v3 (27 Aug 2026) — SESSION_MAX_AGE_SECONDS cap + admin.html pagehide logout beacon.
// v4 (27 Aug 2026) — added the automated free-trial activation system (/api/activate):
// v33 (28 Sep 2026) — Three SEO fixes from comprehensive audit:
//   (a) og:type corrected to "article" on all blog post pages — was "website" (inherited
//       from static post.html template). injectPostMeta() now explicitly sets
//       og:type=article, fixing social previews and Google article eligibility.
//   (b) Homepage meta description shortened from 208 → 133 chars (was over 155-char limit).
//       Added override in HTML_PAGES caching block (same pattern as /services fix in v25).
//   (c) /blog title shortened from 73 → 54 chars and desc from 164 → 141 chars.
//       Both were over search-engine display limits. Overrides injected at cache time.
// v14 (11 Sep 2026) — Extended edge caching to ALL static HTML pages (/blog, /download,
//   /services, /niches, /contact) — not just /. Fixes "Slow page" and "Slow server
//   response for AI crawlers" Ahrefs warnings on /blog and other static pages.
// v13 (11 Sep 2026) — Added IndexNow key file endpoint (/1257f0fc794749fa896e8d3c4e1af272.txt)
//   so search engines can verify ownership and accept IndexNow URL submissions for this site.
// v12 (11 Sep 2026) — Added edge caching for homepage (/) to fix "Slow page" Ahrefs
//   warning. Homepage previously passed straight through to env.ASSETS with no edge
//   caching, causing ~2.3s TTFB on Worker cold starts. Now uses the same caches.default
//   pattern already in use for blog posts (s-maxage=86400, max-age=3600).
// v11 (11 Sep 2026) — Added "image" field to BlogPosting JSON-LD schema (was missing,
//   causing Google Rich Results "non-critical issue"). Uses the same OG_IMAGE constant
//   already used for og:image and twitter:image tags — no per-post change needed.
// v10 (11 Sep 2026) — Fixed BlogPosting JSON-LD: removed escHtml() from JSON values (was
//   producing &amp; instead of & for titles like "PLC & SCADA", causing structured data
//   validation errors). Added XSS protection via unicode escapes on JSON output instead.
//   Added noindex meta tag to admin login page and activate page.
//   Problem this solves: the free trial previously required Mariyam to manually generate and
//   send a license key by hand (up to 24hr wait) — this was identified as a major reason people
//   who download the trial never actually activate it and try the product.
//   Design constraints (explicit, from the business owner):
//     1. A key must NEVER be issued without a real, verified Gumroad purchase first — this
//        endpoint calls Gumroad's own License Verification API (server-side, using the secret-free
//        public verify endpoint) and refuses to generate anything unless Gumroad confirms the
//        submitted license key is real, unused for a DIFFERENT machine, and not refunded/disputed/
//        chargebacked.
//     2. Must be resistant to abuse/hacking:
//        - Per-IP rate limiting (Workers KV) — throttles automated key-farming attempts.
//        - Strict input validation (regex) on both license_key and hwid before they touch any
//          logic — rejects malformed/injection-shaped input immediately.
//        - One Gumroad license key can only ever be bound to ONE machine (HWID) — enforced via a
//          KV lookup; a second machine trying to reuse someone else's purchased key is rejected.
//        - The generated activation key format/signature is byte-identical to the existing
//          Windows app's own offline `_verify_key()` logic (same HMAC-SHA256 secret + Base32
//          encoding) — nothing about the app itself changes, and the underlying
//          `_LICENSE_SECRET` exposure inside the distributed .exe (a pre-existing condition, not
//          introduced by this change) is unchanged and was intentionally left out of this task's
//          scope (a separate, bigger future project would be required to fix that at the source).
//        - ONE FREE TRIAL PER PC, EVER — not just "one trial per license key". Without this, someone
//          could claim a fresh $0 Gumroad checkout (a new email each time) and keep re-activating
//          unlimited free trials on the same machine by uninstalling/reinstalling. A KV record
//          (`trial_used:<HWID>`) remembers which license_key first claimed the trial on each PC;
//          a second, different license_key trying to claim another trial on that same PC is
//          rejected and pointed to the paid plans (Monthly/Half-Yearly/Annual, still handled
//          manually via WhatsApp payment-proof, unchanged) instead of getting a free key. The
//          SAME license_key reinstalling on the SAME PC still works exactly as before (idempotent).
// v5 (Sep 2026) — server-side per-post meta injection for /post?p=SLUG:
// v6 (Sep 2026) — shortened 9 too-long post titles (under 60 chars total);
//   server-side per-post meta injection already fixed duplicate-title/description errors.
// v7 (Sep 2026) — removed server-side hidden <h1> injection (was causing Ahrefs
//   "Multiple H1 tags" error on all 22 post pages). The injection was added under the
//   mistaken assumption that post.html has no static H1 — it does: line 77 has
//   <h1 id="aTitle"></h1> which JavaScript fills with the post title. The hidden
//   off-screen H1 was therefore a second duplicate H1, counted by Ahrefs even though
//   invisible to users. Removing it leaves exactly one H1 per post page.
// v10 (Sep 2026) — IndexNow ping on publish: after every successful admin-panel post,
//   the new post URL is submitted to api.indexnow.org (fire-and-forget, never blocks
//   the publish response). Bing, Yandex, and any IndexNow-compatible engine receive
//   the URL within seconds instead of waiting for their next crawl cycle.
// v9 (Sep 2026) — fixed 3 POSTS_META titles still >60 chars and 3 descs still >155 chars
//   (longi vs canadian solar title, string inverter title, niche relevance title,
//    guest post vs pbn desc, da/dr/traffic desc, b2b lead list desc)
// v8 (Sep 2026) — three Ahrefs errors fixed in one pass:
//   (a) Added 5 slugs that were in sitemap.xml but missing from POSTS_META
//       (solar-guest-post-cost-2026, signs-guest-post-site-hurt-rankings,
//        electrical-contractor-seo-backlinks, vet-electronics-repair-guest-post-site,
//        guest-posting-vs-pbn-links-difference). Without entries here the worker
//       served the unmodified template whose canonical is /post, causing
//       "Non-canonical page in sitemap (5 pages)" in Ahrefs.
//   (b) injectPostMeta() now injects/replaces JSON-LD with a BlogPosting schema —
//       fixes "Structured data validation error" (post pages had Organization schema).
//   (c) Unknown-slug branch now adds noindex to the response, so the generic /post
//       URL is not counted as an indexable page — fixes "Indexable page not in sitemap".

const ADMIN_USER = "mariyam";
// ⚠️  ADMIN_PASS and SESSION_SECRET are loaded from Cloudflare Secrets at request
// time (see fetch() below). Set them in the Cloudflare dashboard:
//   Settings → Environment variables → Add secret
//   Names: ADMIN_PASS, SESSION_SECRET
let ADMIN_PASS;
let RECOVERY_CODE;
let RESEND_API_KEY;
let RECOVERY_EMAIL;
let SESSION_SECRET;
const SESSION_MAX_AGE_SECONDS = 2 * 60 * 60; // 2-hour absolute cap, enforced server-side regardless of browser cookie behavior
const COOKIE_NAME = "on_admin_session";

// ── Activation system config ────────────────────────────────────────────────
const GUMROAD_PRODUCT_ID = "BZVGpilp2DHoSlq47Zlcjg=="; // "OutreachNest Finder — Multi-Engine Lead Finder" product's API product_id (NOT the URL permalink)
// ⚠️  LICENSE_SECRET is loaded from Cloudflare Secrets at request time.
// Set it in the Cloudflare dashboard → Settings → Environment variables → Add secret
// Name: LICENSE_SECRET   Value: must match _LICENSE_SECRET in vendor_finder_windows_app.py exactly
let LICENSE_SECRET;

// ── Ed25519 hardening (added 28 Aug 2026) ───────────────────────────────────
// Every key generated from here on also carries an Ed25519 signature, made
// with the PRIVATE key below. Only the updated .exe (which ships the matching
// PUBLIC key, never this private one) can verify it — older, already-installed
// customer copies simply never look past byte 14 and keep validating via the
// unchanged HMAC-only path, so nothing breaks for anyone already using the app.
// This PRIVATE key must NEVER go anywhere except here and Mariyam's private
// keygen tool on her own PC — never into the app, never anywhere public.
// ⚠️  ED25519_PRIVATE_KEY_HEX is loaded from Cloudflare Secrets at request time.
// Set it in the Cloudflare dashboard → Settings → Environment variables → Add secret
// Name: ED25519_PRIVATE_KEY_HEX
let ED25519_PRIVATE_KEY_HEX;

// ── GitHub publishing secret (v27) ──────────────────────────────────────────
// A fine-grained GitHub PAT with "Contents: Read and write" permission on
// OutreachNest/outreachnest-website. Stored as a Cloudflare Secret — never
// in admin.html or localStorage. handlePublish() reads it from here.
// Add in Cloudflare dashboard → Settings → Environment variables → Add secret
// Name: GITHUB_TOKEN
let GITHUB_TOKEN;
// Ed25519 private keys import into Web Crypto only via PKCS8 (raw format is
// public-key-only for this algorithm) — this is a fixed 16-byte DER prefix
// (RFC 8410) in front of the 32 raw private-key bytes.
const ED25519_PKCS8_PREFIX_HEX = "302e020100300506032b657004220420";

const PLAN_IDS = { annual: 1, trial7: 3, halfyear: 4, monthly: 5 };
const TRIAL_DAYS_FALLBACK = 3; // used only if the live admin_settings.json fetch fails
const ADMIN_SETTINGS_URL = "https://raw.githubusercontent.com/OutreachNest/outreachnest-settings/main/admin_settings.json"; const ADMIN_SETTINGS_API_URL = "https://api.github.com/repos/OutreachNest/outreachnest-settings/contents/admin_settings.json?ref=main";
const RATE_LIMIT_MAX_PER_HOUR = 15;
const LICENSE_KEY_RE = /^[0-9A-F]{8}-[0-9A-F]{8}-[0-9A-F]{8}-[0-9A-F]{8}$/i;
const HWID_RE = /^[0-9A-F]{16}$/i;
const B32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

// ── Per-post metadata for server-side injection ──────────────────────────────
// Keyed by the slug that appears after /post?p= in the URL.
// title: the post's unique page title (the " — OutreachNest" suffix is appended automatically).
// desc:  the meta description (keep under 160 chars for Ahrefs/Google).
const POSTS_META = {
  // v19: All 27 titles & descriptions rewritten to match real search queries.
  // Primary keyword placed early in title; secondary keywords in description.
  "the-awkward-truth-about-cold-outreach-nobody-tells": {
    title: "Why Cold Outreach Fails: Hidden Mistakes",
    desc: "Cold outreach fails for the same reasons again and again — and most guides miss them. Learn the real reasons your cold emails and DMs don't get replies.",
  },
  "finding-electronics-appliance-repair-businesses": {
    title: "Find Electronics & Appliance Repair Shops",
    desc: "Build targeted lists of TV, laptop, mobile, UPS, and CCTV repair shops across cities at scale. Ideal for link building, lead gen, and local outreach.",
  },
  "industrial-automation-leads": {
    title: "Find Industrial Automation Leads: PLC & SCADA",
    desc: "Build B2B lead lists of PLC integrators, SCADA vendors, and instrumentation firms for outreach and link building in the industrial automation niche.",
  },
  "electrical-contractors-panel-builders": {
    title: "Find Electrical Contractors & Panel Builders",
    desc: "Find residential, commercial, and industrial electricians, panel builders, and switchgear companies in bulk for link building and B2B outreach campaigns.",
  },
  "solar-guest-post-sites": {
    title: "How to Find Solar Guest Post Sites Fast",
    desc: "Find solar energy blogs, installer sites, and inverter or battery companies for guest posting and link building — in minutes, not days of manual searching.",
  },
  "how-agencies-manage-10-niches-without-losing-track": {
    title: "How SEO Agencies Manage 10+ Niches",
    desc: "Running outreach across many industries creates chaos. Here's how SEO agencies use niche profiles to stay organized and scale without confusion.",
  },
  "lead-list-google-sheet": {
    title: "Export Lead Lists to Google Sheets",
    desc: "Stop copying leads manually into spreadsheets. Learn how OutreachNest auto-exports your lead list to a live Google Sheet, updated in real time.",
  },
  "whatsapp-outreach-response-rates": {
    title: "WhatsApp Outreach: Opt-In Rules & Tips",
    desc: "WhatsApp requires opt-in before a business messages someone. Learn how to get permission, what to send and how to follow up without spamming.",
  },
  "outreachnest-finder-features": {
    title: "OutreachNest Finder: Features Guide",
    desc: "Full walkthrough of every OutreachNest Finder feature: 4-engine business search, bulk email extraction, DA/PA/DR metrics, Chrome Bridge, and Sheets export.",
  },
  "how-to-find-seo-clients-fast-in-2026": {
    title: "How to Find SEO Clients Fast in 2026",
    desc: "A repeatable, no-ads system for finding and closing SEO clients in 2026. Build a prospect list, send targeted outreach, and land your next client fast.",
  },
  "link-building-prospects": {
    title: "Build 1,000 Link Building Prospects Fast",
    desc: "Most SEO freelancers waste days building prospect lists by hand. Here's a faster method to find 1,000+ real link building opportunities quickly.",
  },
  "how-to-check-da-pa-dr-without-paying-for-tools": {
    title: "Check DA, PA & DR Without Paid Tools",
    desc: "Check Domain Authority, Page Authority, and Domain Rating for free using OutreachNest's Chrome Bridge — no Moz or Ahrefs subscription required.",
  },
  "spot-real-guest-post-site": {
    title: "How to Spot Real Guest Post Sites vs PBNs",
    desc: "Not every 'write for us' site is safe. Learn how to identify real guest post opportunities versus link farms and private blog networks before you publish.",
  },
  "b2b-lead-list-worth-buying": {
    title: "What Makes a B2B Lead List Worth Buying",
    desc: "Most B2B lead lists are stale and full of bounced emails. Here's what separates a lead list worth paying for from one that wastes your outreach budget.",
  },
  "solar-niche-goldmine": {
    title: "Solar Niche: A Goldmine for Link Building",
    desc: "Solar is competitive, high-budget, and packed with companies actively investing in SEO. Here's why it's one of the best niches for link builders in 2026.",
  },
  "cold-email-that-gets-replies": {
    title: "Cold Email That Gets Replies (Framework)",
    desc: "Long, salesy cold emails get ignored. Short, specific, human ones get replies. Here's the cold email framework that consistently gets responses.",
  },
  "warm-up-new-email-domain": {
    title: "How to Warm Up a New Email Domain",
    desc: "Sending cold emails from a brand-new domain without warming it up sends you straight to spam. Here's the right way to warm up an email domain.",
  },
  "choosing-solar-installer-guide": {
    title: "How Homeowners Choose a Solar Installer",
    desc: "Understanding the buyer journey for solar installations reveals what content and trust signals help marketers, installers, and SEOs win more business.",
  },
  "electrical-contractors-online-growth": {
    title: "Electrical Contractors: Underrated Niche",
    desc: "Electrical contractors are a massive, stable B2B sector that most marketers ignore. Here's why that creates real opportunity — and how to reach them.",
  },
  "industrial-automation-high-value-niche": {
    title: "Industrial Automation: High-Value Niche",
    desc: "Fewer companies, higher deal value. Here's why industrial automation is worth targeting for B2B outreach and link building — and how to find these firms.",
  },
  "electronics-repair-steady-demand": {
    title: "Electronics Repair Shops as an SEO Client Niche",
    desc: "Why electronics and appliance repair businesses are a low-competition client niche for SEO and outreach work, and how to approach them.",
  },
  "quality-over-quantity-backlinks": {
    title: "Quality Link Building: Why Fewer Links Win",
    desc: "100 weak links won't beat 5 relevant links from trusted real sites. Here's why quality link building beats volume every time — and how to do it right.",
  },
  // v8: added 5 slugs that were in sitemap.xml but missing from POSTS_META —
  // without entries here the worker serves the unmodified template whose canonical
  // is /post (not /post?p=SLUG), causing "Non-canonical page in sitemap" in Ahrefs.
  "solar-guest-post-cost-2026": {
    title: "Solar Guest Post Cost in 2026",
    desc: "Solar guest post prices range from $25 to $500+. Here's what drives the price difference and how to find quality placements at fair market rates.",
  },
  "signs-guest-post-site-hurt-rankings": {
    title: "5 Signs a Guest Post Site Is Harmful",
    desc: "Some guest post sites do more harm than good. Learn how to spot thin content, PBN patterns, and unnatural link profiles before you publish and pay.",
  },
  "electrical-contractor-seo-backlinks": {
    title: "Electrical Contractors: SEO Backlinks Guide",
    desc: "Electrical contractors rarely do link building — which creates a real opportunity for SEOs. Here's how to earn and build backlinks in this niche.",
  },
  "vet-electronics-repair-guest-post-site": {
    title: "Electronics Repair Guest Post Site Checklist",
    desc: "Electronics repair blogs can be link farms in disguise. Here's a fast vetting checklist to find sites actually worth publishing on vs ones to skip.",
  },
  "guest-posting-vs-pbn-links-difference": {
    title: "Guest Posting vs PBN Links: Key Differences",
    desc: "Both place links on external sites, but risks and long-term results differ completely. Here's what actually separates a real guest post from a PBN link.",
  },
  // v28: 8 missing September 2026 slugs added — these were in posts.js but absent
  // from POSTS_META so the Worker was serving noindex for all of them.
  "longi-vs-canadian-solar-vs-jinko-panel-brand-comparison": {
    title: "Jinko vs Canadian Solar vs Longi: Warranty & Specs",
    desc: "Compare Jinko, Canadian Solar, Longi and Risen panels on product and power warranty, degradation and temperature coefficient, with a Pakistan buyer checklist.",
  },
  "string-inverter-vs-hybrid-vs-microinverter-comparison": {
    title: "String vs Hybrid vs Microinverter: Which Solar Inverter Do You Need?",
    desc: "Choose a solar inverter by shading, backup needs and budget, including what net billing means for buyers in Pakistan.",
  },
  "topcon-vs-perc-vs-hjt-solar-panel-technology": {
    title: "TOPCon vs PERC vs HJT Solar Panels: Which to Buy in 2026",
    desc: "How PERC, TOPCon and HJT differ in efficiency, heat behaviour and availability, with a worked hot-day example and sources.",
  },
  "high-da-zero-traffic-explained": {
    title: "High DA Zero Traffic: What's Happening?",
    desc: "A site with DA 45 and barely 30 monthly visitors — strong metric, no rankings. Here's why this happens and what it means before you pay for a link.",
  },
  "da-dr-traffic-which-matters-guest-posting": {
    title: "DA vs DR vs Traffic for Guest Posting",
    desc: "Three metrics every link builder watches — but they measure different things. Here's which to prioritize when DA, DR, and traffic conflict.",
  },
  "build-b2b-lead-list-from-scratch-2026": {
    title: "Build a B2B Lead List From Scratch 2026",
    desc: "Buying a generic database gets you bad emails and wasted outreach. Here's how to build your own verified B2B lead list in the right niches from scratch.",
  },
  "industrial-automation-seo-untapped-potential": {
    title: "Industrial Automation SEO: Link Building",
    desc: "PLC integrators and SCADA vendors rank on Google but almost none do link building. Here's why the gap exists and how SEOs are capitalizing on it in 2026.",
  },
  "niche-relevance-guest-posts-explained": {
    title: "Guest Post Niche Relevance Explained",
    desc: "A solar company placing a link on a home improvement blog — high DA, but not solar. Here's what actually matters for niche relevance and when it doesn't.",
  },
  "guest-post-outreach-email-templates-2026": { title: "Guest Post Outreach Email Templates 2026", desc: "Most guest post outreach emails get ignored because they're generic. Here are the exact templates and principles behind emails that actually get replies." },
  "how-to-price-guest-posts-2026": { title: "How to Price Guest Posts in 2026", desc: "Guest post pricing varies wildly — from $30 to $3,000. Here's what actually drives the price and how to evaluate whether you're getting real value." },
  "outreachnest-finder-vs-manual-prospecting": { title: "OutreachNest Finder vs Manual Prospecting", desc: "Manual prospecting works. So does OutreachNest Finder. Here's an honest look at where each approach makes sense and what each costs in time and money." },
  "b2b-lead-generation-electrical-contractors": { title: "B2B Leads for Electrical Contractors", desc: "Electrical contractors are one of the most reliable B2B markets for lead generation — but finding the right contacts requires a different approach." },
  "electrical-contractor-lead-generation": { title: "Electrical Contractor Lead Generation Guide", desc: "Electrical contractor lead generation is different from most B2B outreach. Here's what works, what doesn't, and how to build a consistent pipeline." },
  "link-building-solar-companies-guide": { title: "Link Building for Solar Companies (2026)", desc: "Solar is one of the most competitive niches for SEO — but most solar companies are doing link building wrong. Here's what actually works in 2026." },
  "how-to-choose-solar-panel-guide": { title: "How to Choose a Solar Panel in Pakistan: A 2026 Buyer’s Checklist", desc: "Check your roof, temperature coefficient, both warranties, serial numbers and net billing rules before you buy solar panels in Pakistan." },
};

// v27 (21 Sep 2026) — 301 redirect for /?ref=* → / to resolve Ahrefs "Orphan page"
//   warning. External platforms (LaunchNest, ProductHunt, etc.) link to the homepage
//   with a ?ref= tracking parameter. Ahrefs crawls these as separate pages and flags
//   them as orphans (no internal links point to /?ref=launchnest etc.). Since the
//   homepage canonical already covers these variants, redirecting to the clean URL
//   consolidates them and removes the Ahrefs warning without breaking any functionality.
// v26 (15 Sep 2026) — Fix JSON-LD injection for main pages: add CACHE_VERSION to the
//   Workers caches.default key. "Purge Everything" in the Cloudflare dashboard clears the
//   CDN cache but NOT the Workers Cache API (caches.default). v25 was deployed but its
//   injection code never ran because caches.default still held v24's unmodified HTML
//   cached under the plain URL key. Adding ?_cv=v26 to the cache key causes a miss on
//   first request, the injection runs, and the fresh v26 HTML is stored. Next version:
//   just bump CACHE_VERSION → automatic cache bust with no manual purge needed.
// v25 (15 Sep 2026) — JSON-LD structured data for all 6 main static pages.
//   Previously the Worker served /, /blog, /download, /services, /niches, /contact
//   as-is from env.ASSETS with only a caching header added — no HTML modification.
//   This left all 6 pages with zero structured data, which Ahrefs flags as
//   "Missing structured data". v25 reads the HTML as text, injects a page-specific
//   JSON-LD <script> before </head>, then caches and returns the modified HTML.
//   Schemas added:
//     /               → WebSite + Organization (enables sitelinks searchbox, knowledge graph)
//     /download       → SoftwareApplication (enables "Free" badge + OS in Google results)
//     /services       → WebPage + ItemList of service offerings
//     /blog           → Blog schema
//     /niches         → WebPage
//     /contact        → ContactPage
//   Also fixes Services page title ("Services — OutreachNest" → "Guest Posts, B2B Lead
//   Lists & Content Writing — OutreachNest") and meta description (was too short/generic).
//   The PAGE_SCHEMAS constant (module-level) holds all 6 serialized JSON-LD strings with
//   XSS-safe unicode escapes on < and > — same approach as BlogPosting schema.
// v24 (15 Sep 2026) — Dynamic sitemap.xml + internal-link "Read Next" section.
//   (a) /sitemap.xml now generated by the Worker from POSTS_META instead of being
//       a static file. Static file was missing/stale → GSC showed "invalid sitemap".
//       Generated on-the-fly so every new slug in POSTS_META appears automatically.
//       Served with a 24-hour edge cache.
//   (b) "Read Next" section injected before </body> on every post page — adds 2-3
//       dofollow internal links per post. Fixes Ahrefs "Page has only one dofollow
//       incoming internal link" warning on all 27 blog post pages.
//   Note: /robots.txt is NOT overridden here. The static robots.txt already correctly
//   allows AI search bots (GPTBot, ClaudeBot, PerplexityBot, etc.) and blocks only
//   training scrapers (CCBot, Bytespider, Amazonbot). Ahrefs warns about training
//   scrapers being blocked — that is intentional and correct, not a bug.
// v23 (15 Sep 2026) — Non-blocking cache writes via ctx.waitUntil() to cut TTFB.
//   Both handlePostPage and the HTML_PAGES block were doing `await cache.put()`
//   BEFORE returning the response — forcing every cold-cache request to wait for
//   the edge-cache write to finish before the first byte was sent. Switching to
//   ctx.waitUntil(cache.put()) fires the write in the background and returns the
//   response immediately. This shaves 200-400ms off TTFB on first-hit requests
//   (the ones Ahrefs flags as slow). Cache hits are unchanged (fast as before).
// v22 (15 Sep 2026) — Added datePublished & dateModified to BlogPosting JSON-LD schema.
//   Google Rich Results requires datePublished for Article/BlogPosting rich results.
//   All 27 posts now include schema dates (fallback: SITE_PUB_DATE = 2026-09-01).
//   Fixes "Structured data has Google rich results validation error" in Ahrefs.
// v19 (Sep 2026) — Keyword-optimized titles & descriptions for all 27 posts.
// Every title now targets a real search query (keyword-first); descriptions
// include secondary keywords. No structural changes — only POSTS_META strings updated.

// v15: 301 redirects for 8 truncated slugs that Google already indexed.
// Old URLs (cut off at 50 chars by a previous tooling bug) permanently redirect
// to clean canonical slugs. POSTS_META keys updated to use the clean slugs.
const SLUG_REDIRECTS = {
  "finding-electronics-and-appliance-repair-businesse": "finding-electronics-appliance-repair-businesses",
  "sourcing-leads-in-industrial-automation-plc-scada-": "industrial-automation-leads",
  "finding-electrical-contractors-and-panel-builders-": "electrical-contractors-panel-builders",
  "how-to-find-solar-guest-post-sites-and-leads-in-mi": "solar-guest-post-sites",
  "how-to-turn-your-lead-list-into-a-live-google-shee": "lead-list-google-sheet",
  "why-whatsapp-outreach-gets-higher-response-rates-t": "whatsapp-outreach-response-rates",
  "outreachnest-finder-features-guide-everything-the-": "outreachnest-finder-features",
  "how-to-build-1-000-link-building-prospects-in-minu": "link-building-prospects",
};

const OG_IMAGE = "https://public-files.gumroad.com/k51jvr84ph0hpd9lr2lghnpl7pl6";
const SITE_PUB_DATE = "2026-09-01";


// v28: Convert "Month YYYY" post dates to ISO YYYY-MM-01 for per-post schema dates.
// Falls back to SITE_PUB_DATE if the date string is missing or unrecognised.
function postDateToISO(dateStr) {
  var MONTHS = {
    january:"01", february:"02", march:"03", april:"04",
    may:"05", june:"06", july:"07", august:"08",
    september:"09", october:"10", november:"11", december:"12"
  };
  var m = String(dateStr || "").trim().toLowerCase().match(/^([a-z]+)\s+(\d{4})$/);
  if (!m || !MONTHS[m[1]]) return SITE_PUB_DATE;
  return m[2] + "-" + MONTHS[m[1]] + "-01";
} // Publication date used in BlogPosting schema
const CACHE_VERSION = "v174"; // article dateModified

// v24: Related posts map — 2-3 relevant slugs per post, grouped by topic.
// Injected as a "Read Next" section before </body> to fix Ahrefs warning
// "Page has only one dofollow incoming internal link" on 27 blog post pages.
// Each entry distributes link equity across the cluster, not just from /blog.
const RELATED_POSTS = {
  // Cold outreach / email cluster
  "the-awkward-truth-about-cold-outreach-nobody-tells": ["cold-email-that-gets-replies", "warm-up-new-email-domain", "whatsapp-outreach-response-rates"],
  "cold-email-that-gets-replies":    ["warm-up-new-email-domain", "the-awkward-truth-about-cold-outreach-nobody-tells", "whatsapp-outreach-response-rates"],
  "warm-up-new-email-domain":        ["cold-email-that-gets-replies", "the-awkward-truth-about-cold-outreach-nobody-tells", "whatsapp-outreach-response-rates"],
  "whatsapp-outreach-response-rates":["cold-email-that-gets-replies", "warm-up-new-email-domain", "how-to-find-seo-clients-fast-in-2026"],

  // SEO clients / agency cluster
  "how-to-find-seo-clients-fast-in-2026":          ["link-building-prospects", "how-agencies-manage-10-niches-without-losing-track", "outreachnest-finder-features"],
  "how-agencies-manage-10-niches-without-losing-track": ["how-to-find-seo-clients-fast-in-2026", "link-building-prospects", "outreachnest-finder-features"],

  // Link building cluster
  "link-building-prospects":              ["quality-over-quantity-backlinks", "spot-real-guest-post-site", "b2b-lead-list-worth-buying"],
  "quality-over-quantity-backlinks":      ["spot-real-guest-post-site", "guest-posting-vs-pbn-links-difference", "link-building-prospects"],
  "spot-real-guest-post-site":            ["guest-posting-vs-pbn-links-difference", "signs-guest-post-site-hurt-rankings", "quality-over-quantity-backlinks"],
  "guest-posting-vs-pbn-links-difference":["spot-real-guest-post-site", "signs-guest-post-site-hurt-rankings", "quality-over-quantity-backlinks"],
  "signs-guest-post-site-hurt-rankings":  ["spot-real-guest-post-site", "guest-posting-vs-pbn-links-difference", "vet-electronics-repair-guest-post-site"],
  "b2b-lead-list-worth-buying":           ["link-building-prospects", "outreachnest-finder-features", "quality-over-quantity-backlinks"],

  // Solar cluster
  "solar-guest-post-sites":       ["solar-niche-goldmine", "solar-guest-post-cost-2026", "spot-real-guest-post-site"],
  "solar-niche-goldmine":         ["solar-guest-post-sites", "solar-guest-post-cost-2026", "link-building-prospects"],
  "solar-guest-post-cost-2026":   ["solar-guest-post-sites", "solar-niche-goldmine", "signs-guest-post-site-hurt-rankings"],
  "choosing-solar-installer-guide":["solar-niche-goldmine", "solar-guest-post-sites", "electrical-contractors-online-growth"],

  // Electronics / repair cluster
  "finding-electronics-appliance-repair-businesses": ["electronics-repair-steady-demand", "vet-electronics-repair-guest-post-site", "outreachnest-finder-features"],
  "electronics-repair-steady-demand":                ["finding-electronics-appliance-repair-businesses", "vet-electronics-repair-guest-post-site", "how-to-find-seo-clients-fast-in-2026"],
  "vet-electronics-repair-guest-post-site":          ["electronics-repair-steady-demand", "signs-guest-post-site-hurt-rankings", "guest-posting-vs-pbn-links-difference"],

  // Electrical contractors cluster
  "electrical-contractors-panel-builders":  ["electrical-contractors-online-growth", "electrical-contractor-seo-backlinks", "finding-electronics-appliance-repair-businesses"],
  "electrical-contractors-online-growth":   ["electrical-contractors-panel-builders", "electrical-contractor-seo-backlinks", "how-to-find-seo-clients-fast-in-2026"],
  "electrical-contractor-seo-backlinks":    ["electrical-contractors-panel-builders", "electrical-contractors-online-growth", "link-building-prospects"],

  // Industrial automation cluster
  "industrial-automation-leads":           ["industrial-automation-high-value-niche", "how-agencies-manage-10-niches-without-losing-track", "link-building-prospects"],
  "industrial-automation-high-value-niche":["industrial-automation-leads", "how-agencies-manage-10-niches-without-losing-track", "b2b-lead-list-worth-buying"],


  // Solar tech comparison cluster (new Sep 2026)
  "longi-vs-canadian-solar-vs-jinko-panel-brand-comparison": ["topcon-vs-perc-vs-hjt-solar-panel-technology", "string-inverter-vs-hybrid-vs-microinverter-comparison", "solar-niche-goldmine", "how-to-choose-solar-panel-guide"],
  "string-inverter-vs-hybrid-vs-microinverter-comparison":   ["longi-vs-canadian-solar-vs-jinko-panel-brand-comparison", "topcon-vs-perc-vs-hjt-solar-panel-technology", "choosing-solar-installer-guide", "how-to-choose-solar-panel-guide"],
  "topcon-vs-perc-vs-hjt-solar-panel-technology":            ["longi-vs-canadian-solar-vs-jinko-panel-brand-comparison", "string-inverter-vs-hybrid-vs-microinverter-comparison", "solar-niche-goldmine", "how-to-choose-solar-panel-guide"],

  // DA/DR/traffic + niche relevance cluster (new Sep 2026)
  "high-da-zero-traffic-explained":           ["da-dr-traffic-which-matters-guest-posting", "niche-relevance-guest-posts-explained", "spot-real-guest-post-site"],
  "da-dr-traffic-which-matters-guest-posting":["high-da-zero-traffic-explained", "niche-relevance-guest-posts-explained", "quality-over-quantity-backlinks"],
  "niche-relevance-guest-posts-explained":    ["da-dr-traffic-which-matters-guest-posting", "high-da-zero-traffic-explained", "guest-posting-vs-pbn-links-difference"],

  // B2B lead list (new Sep 2026)
  "build-b2b-lead-list-from-scratch-2026": ["b2b-lead-list-worth-buying", "link-building-prospects", "outreachnest-finder-features"],

  // Industrial automation SEO (new Sep 2026)
  "industrial-automation-seo-untapped-potential": ["industrial-automation-leads", "industrial-automation-high-value-niche", "link-building-prospects"],
  // OutreachNest tool cluster
  "outreachnest-finder-features":                ["how-to-check-da-pa-dr-without-paying-for-tools", "lead-list-google-sheet", "how-to-find-seo-clients-fast-in-2026"],
  "how-to-check-da-pa-dr-without-paying-for-tools":["outreachnest-finder-features", "lead-list-google-sheet", "link-building-prospects"],
  "lead-list-google-sheet":                       ["outreachnest-finder-features", "how-to-check-da-pa-dr-without-paying-for-tools", "b2b-lead-list-worth-buying"],
  "guest-post-outreach-email-templates-2026": ["the-awkward-truth-about-cold-outreach-nobody-tells", "whatsapp-outreach-response-rates", "cold-email-that-gets-replies"],
  "how-to-price-guest-posts-2026": ["spot-real-guest-post-site", "solar-guest-post-cost-2026", "signs-guest-post-site-hurt-rankings"],
  "outreachnest-finder-vs-manual-prospecting": ["industrial-automation-leads", "how-agencies-manage-10-niches-without-losing-track", "lead-list-google-sheet"],
  "b2b-lead-generation-electrical-contractors": ["electrical-contractors-panel-builders", "electrical-contractors-online-growth", "electrical-contractor-seo-backlinks"],
  "electrical-contractor-lead-generation": ["b2b-lead-generation-electrical-contractors", "electrical-contractors-online-growth", "electrical-contractor-seo-backlinks"],
  "link-building-solar-companies-guide": ["solar-niche-goldmine", "guest-post-outreach-email-templates-2026", "how-to-price-guest-posts-2026"],
};

// v25: JSON-LD schemas for each of the 6 main static pages.
// Injected server-side before </head> — same XSS-safe unicode-escape approach
// as BlogPosting schema. Fixes Ahrefs "Missing structured data" on all main pages.
const PAGE_SCHEMAS = {
  "/": JSON.stringify([
    {
      "@context": "https://schema.org",
      "@type": "WebSite",
      "url": "https://getoutreachnest.com",
      "name": "OutreachNest",
      "description": "SEO lead generation and link building tools for freelancers and agencies.",
    },
    {
      "@context": "https://schema.org",
      "@type": "Organization",
      "name": "OutreachNest",
      "url": "https://getoutreachnest.com",
      "logo": {
        "@type": "ImageObject",
        "url": "https://getoutreachnest.com/favicon.png"
      },
      "description": "OutreachNest builds SEO prospecting and link building tools for freelancers and agencies.",
      "email": "support@getoutreachnest.com",
      "sameAs": [
        "https://gumroad.com/l/outreachnest"
      ],
      "contactPoint": {
        "@type": "ContactPoint",
        "contactType": "customer support",
        "url": "https://getoutreachnest.com/contact"
      }
    },
  ]).replace(/</g, "\\u003c").replace(/>/g, "\\u003e"),

  "/download": JSON.stringify({
    "@context": "https://schema.org",
    "@type": "WebPage",
    "name": "Download OutreachNest Finder — Free 7-Day Trial",
    "url": "https://getoutreachnest.com/download",
    "description": "Download OutreachNest Finder for Windows and start the 7-day free trial automatically — no sign-up needed. Find SEO prospects, check DA, PA and DR, extract emails and export prospect data.",
    "about": {
      "@type": "Thing",
      "name": "OutreachNest Finder"
    },
    "publisher": {
      "@type": "Organization",
      "name": "OutreachNest",
      "url": "https://getoutreachnest.com",
      "logo": "https://getoutreachnest.com/favicon.png"
    }
  }).replace(/</g, "\\u003c").replace(/>/g, "\\u003e"),

  "/services": JSON.stringify({
    "@context": "https://schema.org",
    "@type": "WebPage",
    "name": "Guest Posts, B2B Lead Lists & Content Writing — OutreachNest",
    "url": "https://getoutreachnest.com/services",
    "description": "Guest posts on real niche sites ($70–$250), verified B2B lead lists ($75/100 contacts), SEO content writing ($45/1,000 words). Solar, electrical & automation niches.",
    "mainEntity": {
      "@type": "ItemList",
      "name": "OutreachNest SEO Services",
      "itemListElement": [
        { "@type": "ListItem", "position": 1, "name": "Niche Guest Posts", "description": "Real placements on solar, electrical, automation, and electronics sites. $70–$250 per post." },
        { "@type": "ListItem", "position": 2, "name": "Verified B2B Lead Lists", "description": "100 verified business contacts with emails. $75 per 100 leads." },
        { "@type": "ListItem", "position": 3, "name": "SEO Content Writing", "description": "1,000 words of niche-specific, SEO-optimized content. $45 per 1,000 words." },
      ],
    },
  }).replace(/</g, "\\u003c").replace(/>/g, "\\u003e"),

  "/market": JSON.stringify([
    {
      "@context": "https://schema.org",
      "@type": "WebPage",
      "name": "Pakistan Market Rates",
      "url": "https://getoutreachnest.com/market",
      "description": "Pakistan fuel prices, gold and silver rates, exchange rates, the PSX KSE-100 index and solar irradiation data.",
    },
    {
      "@context": "https://schema.org",
      "@type": "BreadcrumbList",
      "itemListElement": [
        { "@type": "ListItem", "position": 1, "name": "Home", "item": "https://getoutreachnest.com/" },
        { "@type": "ListItem", "position": 2, "name": "Market", "item": "https://getoutreachnest.com/market" },
      ],
    },
  ]).replace(/</g, "\\u003c").replace(/>/g, "\\u003e"),

  "/marketplace": JSON.stringify([
    {
      "@context": "https://schema.org",
      "@type": "WebPage",
      "name": "Guest Post Marketplace",
      "url": "https://getoutreachnest.com/marketplace",
      "description": "Guest post placements on electrical, automation, electronics and general websites, with DA, DR, traffic and price for each.",
    },
    {
      "@context": "https://schema.org",
      "@type": "BreadcrumbList",
      "itemListElement": [
        { "@type": "ListItem", "position": 1, "name": "Home", "item": "https://getoutreachnest.com/" },
        { "@type": "ListItem", "position": 2, "name": "Marketplace", "item": "https://getoutreachnest.com/marketplace" },
      ],
    },
  ]).replace(/</g, "\\u003c").replace(/>/g, "\\u003e"),

  "/blog": JSON.stringify({
    "@context": "https://schema.org",
    "@type": "Blog",
    "name": "OutreachNest Blog — Link Building, Outreach & SEO Tips",
    "url": "https://getoutreachnest.com/blog",
    "description": "Practical insights on link building, guest posting, cold outreach, and SEO lead generation for freelancers and agencies.",
    "publisher": {
      "@type": "Organization",
      "name": "OutreachNest",
      "url": "https://getoutreachnest.com",
    },
  }).replace(/</g, "\\u003c").replace(/>/g, "\\u003e"),

  "/niches": JSON.stringify([
    {
      "@context": "https://schema.org",
      "@type": "WebPage",
      "name": "Niches — OutreachNest | Solar · Electrical · Automation · Electronics",
      "url": "https://getoutreachnest.com/niches",
      "description": "OutreachNest specializes in four high-value B2B niches: solar energy, electrical contractors, industrial automation, and electronics repair.",
      "isPartOf": { "@type": "WebSite", "url": "https://getoutreachnest.com" },
    },
    {
      "@context": "https://schema.org",
      "@type": "Article",
      "headline": "OutreachNest Niches: Solar, Electrical, Automation & Electronics",
      "description": "OutreachNest specializes in four high-value B2B niches: solar energy, electrical contractors, industrial automation, and electronics repair.",
      "url": "https://getoutreachnest.com/niches",
      "publisher": {
        "@type": "Organization",
        "name": "OutreachNest",
        "url": "https://getoutreachnest.com",
        "logo": { "@type": "ImageObject", "url": "https://getoutreachnest.com/favicon.png" }
      },
      "mainEntityOfPage": { "@type": "WebPage", "@id": "https://getoutreachnest.com/niches" }
    }
  ]).replace(/</g, "\\u003c").replace(/>/g, "\\u003e"),

  "/contact": JSON.stringify({
    "@context": "https://schema.org",
    "@type": "ContactPage",
    "name": "Get in Touch — OutreachNest",
    "url": "https://getoutreachnest.com/contact",
    "description": "Contact OutreachNest for guest posting services, B2B lead lists, or SEO content writing. We reply fast.",
    "isPartOf": { "@type": "WebSite", "url": "https://getoutreachnest.com" },
  }).replace(/</g, "\\u003c").replace(/>/g, "\\u003e"),
};

// Build the "Read Next" HTML block for a given slug — injected before </body>.
// Uses dofollow links (no rel="nofollow") so Google distributes link equity.
function buildRelatedSection(currentSlug) {
  const related = RELATED_POSTS[currentSlug];
  if (!related || related.length === 0) return "";
  const cards = related.map(slug => {
    const meta = POSTS_META[slug];
    if (!meta) return "";
    return `<a href="/blog/${slug}" style="display:block;padding:14px 16px;background:#f8f9fa;border:1px solid #e2e8f0;border-radius:8px;text-decoration:none;color:#1e293b;font-size:14px;font-weight:500;line-height:1.4;transition:background 0.15s">${escHtml(meta.title)}</a>`;
  }).filter(Boolean).join("\n");
  if (!cards) return "";
  return `\n<section style="max-width:720px;margin:40px auto 0;padding:0 20px 48px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif">\n  <h2 style="font-size:16px;font-weight:700;color:#64748b;text-transform:uppercase;letter-spacing:.05em;margin:0 0 14px">Read Next</h2>\n  <div style="display:flex;flex-direction:column;gap:10px">\n${cards}\n  </div>\n</section>`;
}

// Escape special HTML characters for safe use inside attribute values and text.
function escHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

// Inject per-post metadata into the raw post.html template string.
// Replaces generic title, canonical, description, and all OG/Twitter tags.
// Also fills the existing <h1 id="aTitle"> element with the post title so that
// static crawlers (Ahrefs raw-HTML pass, Googlebot without JS) see a non-empty H1.
// JavaScript later overwrites it with the same value — no visual difference.
// If a tag is missing from the template (should not happen, but safe), injects
// a minimal set before </head> so the response always has correct values.
//
// title     — full page title including " — OutreachNest" suffix (used for <title> and OG)
// desc      — meta description
// canonical — canonical URL for this post
// h1Text    — raw article title WITHOUT " — OutreachNest" (fills the visible <h1>)
// slug      — post slug, used to build the "Read Next" related-posts section (v24)
function injectPostMeta(html, title, desc, canonical, h1Text, slug, postDate, modDate) {
  const safeTitle = escHtml(title);
  const safeDesc = escHtml(desc);
  const safeH1 = escHtml(h1Text || title);

  let out = html
    // <title>
    .replace(/<title>[^<]*<\/title>/i, `<title>${safeTitle}</title>`)
    // canonical
    .replace(/<link\s+rel="canonical"[^>]*>/i, `<link rel="canonical" href="${canonical}" />`)
    // meta description
    .replace(/<meta\s+name="description"[^>]*>/i, `<meta name="description" content="${safeDesc}">`)
    // OG tags
    .replace(/<meta\s+property="og:title"[^>]*>/i, `<meta property="og:title" content="${safeTitle}">`)
    .replace(/<meta\s+property="og:description"[^>]*>/i, `<meta property="og:description" content="${safeDesc}">`)
    .replace(/<meta\s+property="og:url"[^>]*>/i, `<meta property="og:url" content="${canonical}">`)
    .replace(/<meta\s+property="og:image"[^>]*>/i, `<meta property="og:image" content="${OG_IMAGE}">`)
    // Twitter tags
    .replace(/<meta\s+name="twitter:title"[^>]*>/i, `<meta name="twitter:title" content="${safeTitle}">`)
    .replace(/<meta\s+name="twitter:description"[^>]*>/i, `<meta name="twitter:description" content="${safeDesc}">`)
    .replace(/<meta\s+name="twitter:image"[^>]*>/i, `<meta name="twitter:image" content="${OG_IMAGE}">`)
    // og:type — static template has "website"; blog posts must use "article" for
    // correct social previews and Google's article rich result eligibility.
    .replace(/<meta\s+property="og:type"[^>]*>/i, '<meta property="og:type" content="article">');

  // Fix robots meta tag for known slugs — static template has "noindex, follow"
  // which causes Google to skip all blog post pages. Change it to "index, follow"
  // so crawlers can index this post. (Unknown slugs stay noindex — see handlePostPage.)
  out = out.replace(/<meta\s+name="robots"[^>]*>/i, '<meta name="robots" content="index, follow">');

  // Fill the existing <h1 id="aTitle"> in the template with the post title.
  // post.html has <h1 id="aTitle"></h1> (empty — JS fills it after render).
  // Static crawlers that skip JS would see an empty H1; this fills it server-side
  // so every raw-HTML response already has a correct, non-empty H1.
  // JS runs afterward and sets the same text via textContent — no conflict.
  out = out.replace(/<h1\s+id="aTitle"[^>]*><\/h1>/i, `<h1 id="aTitle">${safeH1}</h1>`);

  // Inject/replace BlogPosting structured data (fixes Ahrefs "Structured data
  // validation error"). The generic post.html template has an Organization schema
  // which is wrong for article pages — replace it with a BlogPosting schema so
  // Google and Ahrefs see correct structured data for each individual post.
  // JSON-LD values must NOT be HTML-escaped: JSON.stringify() handles proper JSON
  // string escaping (quotes, backslashes, control chars). Using escHtml() here would
  // turn "PLC & SCADA" into "PLC &amp; SCADA" inside the JSON, which is a literal
  // string value and causes structured data validation errors. Instead, we apply
  // unicode escapes to < and > on the final JSON string for XSS safety only.
  const blogPostingSchema = JSON.stringify({
    "@context": "https://schema.org",
    "@type": "Article",
    "headline": h1Text || title,
    "description": desc,
    "image": OG_IMAGE,
    "url": canonical,
    "datePublished": postDate || SITE_PUB_DATE,
    "dateModified": modDate || postDate || SITE_PUB_DATE,
    "author": { "@type": "Organization", "name": "OutreachNest", "url": "https://getoutreachnest.com" },
    "publisher": { "@type": "Organization", "name": "OutreachNest", "url": "https://getoutreachnest.com" },
    "mainEntityOfPage": { "@type": "WebPage", "@id": canonical },
  }).replace(/</g, "\\u003c").replace(/>/g, "\\u003e");
  const schemaTag = `<script type="application/ld+json">${blogPostingSchema}</script>`;
  // Replace existing JSON-LD block; if none exists, inject before </head>
  const withSchema = out.replace(/<script\s+type="application\/ld\+json">[\s\S]*?<\/script>/i, schemaTag);
  out = (withSchema !== out) ? withSchema : out.replace(/<\/head>/i, schemaTag + '\n</head>');

  // Safety net: if canonical tag was missing in template, inject full tag block before </head>
  if (!out.includes(`href="${canonical}"`)) {
    const inject = [
      `<link rel="canonical" href="${canonical}" />`,
      `<meta name="description" content="${safeDesc}">`,
      `<meta property="og:type" content="article">`,
      `<meta property="og:title" content="${safeTitle}">`,
      `<meta property="og:description" content="${safeDesc}">`,
      `<meta property="og:url" content="${canonical}">`,
      `<meta property="og:image" content="${OG_IMAGE}">`,
      `<meta name="twitter:card" content="summary_large_image">`,
      `<meta name="twitter:title" content="${safeTitle}">`,
      `<meta name="twitter:description" content="${safeDesc}">`,
      `<meta name="twitter:image" content="${OG_IMAGE}">`,
    ].join("\n");
    out = out.replace(/<\/head>/i, inject + "\n</head>");
  }

  // v24: inject "Read Next" related-posts section before </body>.
  // Adds 2-3 dofollow internal links per post — fixes Ahrefs "Page has only one
  // dofollow incoming internal link" warning on all 27 blog post pages.
  if (slug) {
    const relatedHtml = buildRelatedSection(slug);
    if (relatedHtml) {
      out = out.replace(/<\/body>/i, relatedHtml + "\n</body>");
    }
  }

  return out;
}

// Date of the last substantive text change ("modified" in posts-data.json).
// Ignored unless it is a YYYY-MM-DD date that is not before publication.
function modifiedDateISO(post, published) {
  const m = post && post.modified;
  return /^\d{4}-\d{2}-\d{2}$/.test(m || "") && m >= published ? m : published;
}

// Handle /post?p=SLUG — fetch the post.html template from ASSETS and inject
// per-post metadata before returning it to the visitor (or crawler).
async function handlePostPage(request, env, ctx, slug) {
  // Check Cloudflare's edge cache first — avoids Worker invocation entirely on a
  // cache hit, eliminating cold-start latency for AI crawlers and repeat visitors.
  const cache = caches.default;
  // The version must be a query parameter: the Cache API ignores "#fragment".
  const versionedUrl = new URL(request.url);
  versionedUrl.searchParams.set("_cv", CACHE_VERSION);
  const cacheKey = new Request(versionedUrl.href, { method: "GET" });
  const cachedResp = await cache.match(cacheKey);
  if (cachedResp) return cachedResp;

  // Fetch template + posts-data.json in PARALLEL to minimize cold-start latency
  const templateUrl = new URL(request.url);
  templateUrl.pathname = "/post";
  templateUrl.search = "";
  const dataUrl = new URL("/posts-data.json", request.url).href;

  const [assetResp, dataResp] = await Promise.all([
    env.ASSETS.fetch(new Request(templateUrl.toString(), { method: "GET" })),
    env.ASSETS.fetch(new Request(dataUrl, { method: "GET" })).catch(() => null),
  ]);

  if (!assetResp.ok) {
    // Template fetch failed — pass through the error response unchanged.
    return assetResp;
  }

  let html = await assetResp.text();
  // v41: base href so CSS/JS loads correctly from /blog/slug path
  if (!html.includes('<base ')) {
    html = html.replace('<head>', '<head>\n<base href="/">');
  }

  // ── v28 permanent fix: posts-data.json is the single source of truth ──────
  let postData = null;
  let postsLoaded = false;
  try {
    if (dataResp && dataResp.ok) {
      const allPosts = await dataResp.json();
      postsLoaded = true;
      postData = allPosts.find(p => p.slug === slug) || null;
    }
  } catch (e) {
    // posts-data.json unavailable — fall back to static POSTS_META below
  }

  // Resolve metadata: live posts-data.json → static POSTS_META → noindex
  const staticMeta = POSTS_META[slug];
  const meta = postData
    ? { title: postData.title, desc: postData.excerpt || (staticMeta && staticMeta.desc) || "" }
    : staticMeta;

  if (!meta) {
    // Unknown slug — not in posts-data.json AND not in POSTS_META → noindex
    const noindexHtml = html.replace(
      /<meta\s+name="robots"[^>]*>/i,
      '<meta name="robots" content="noindex, follow">'
    );
    // A real 404, not a "soft 404". 503 if the post list could not be read, so a
    // valid new post is not reported as missing during a temporary fault.
    return new Response(noindexHtml, {
      status: postsLoaded ? 404 : 503,
      headers: {
        "Content-Type": "text/html; charset=UTF-8",
        "Cache-Control": postsLoaded ? "public, max-age=60" : "no-store",
      },
    });
  }

  const postDate = postDateToISO(postData ? postData.date : "");
  // Keep titles short enough for search results: drop the brand suffix on long ones.
  const branded = meta.title + " — OutreachNest";
  const fullTitle = branded.length <= 60 ? branded : meta.title;
  const canonical = "https://getoutreachnest.com/blog/" + slug;
  let modified = injectPostMeta(html, fullTitle, meta.desc, canonical, meta.title, slug, postDate, modifiedDateISO(postData, postDate));

  // Inject full article body + cover/category from postData (already fetched above)
  if (postData) {
    try {
      // Inject article body
      const bodyMarker = 'id="aBody">';
      const bodyStart = modified.indexOf(bodyMarker);
      if (bodyStart !== -1) {
        const insertAt = bodyStart + bodyMarker.length;
        const endDiv = modified.indexOf('</div>', insertAt);
        if (endDiv !== -1) {
          modified = modified.slice(0, insertAt) + postData.content + modified.slice(endDiv);
        }
      }
      // Inject cover class and icon
      modified = modified.replace(
        /<div([^>]*)\bid="aCover"\b([^>]*)>[^<]*<\/div>/i,
        `<div class="art-cover ${escHtml(postData.cover)}" id="aCover">${escHtml(postData.icon)}</div>`
      );
      // Inject category name
      modified = modified.replace(
        /(<div[^>]*\bid="aCat"\b[^>]*>)[^<]*(<\/div>)/i,
        `$1${escHtml(postData.cat)}$2`
      );
    } catch (e) {
      // SSR content injection failed — metadata-only response still served
    }
  }

  const response = new Response(modified, {
    status: 200,
    headers: {
      "Content-Type": "text/html; charset=UTF-8",
      // 1-hour browser cache, 24-hour CDN edge cache — long enough to serve AI
      // crawlers from cache instantly, short enough to pick up post additions.
      "Cache-Control": "public, max-age=3600, s-maxage=86400",
    },
  });

  // Store processed HTML in Cloudflare's edge cache so subsequent requests skip
  // the Worker entirely — eliminates TTFB spikes from cold starts.
  // ctx.waitUntil() fires the cache write in the background so the response is
  // returned immediately (v23 change — was `await cache.put(...)` which blocked).
  ctx.waitUntil(cache.put(cacheKey, response.clone()));
  return response;
}

async function hmacSign(message, secret) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(message));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function makeSessionToken() {
  const expiry = Date.now() + SESSION_MAX_AGE_SECONDS * 1000;
  const sig = await hmacSign(String(expiry), SESSION_SECRET);
  return `${expiry}.${sig}`;
}

async function verifySessionToken(token) {
  if (!token) return false;
  const parts = token.split(".");
  if (parts.length !== 2) return false;
  const [expiryStr, sig] = parts;
  if (!/^[0-9]+$/.test(expiryStr)) return false;
  const expected = await hmacSign(expiryStr, SESSION_SECRET);
  if (sig !== expected) return false;
  return Date.now() < parseInt(expiryStr, 10);
}

function getCookie(request, name) {
  const cookieHeader = request.headers.get("Cookie") || "";
  const match = cookieHeader.match(new RegExp("(?:^|;\\s*)" + name + "=([^;]*)"));
  return match ? decodeURIComponent(match[1]) : null;
}

// ── Admin login rate-limiting (5 failures / 15 min per IP) ─────────────────
// KV key: `login_fail:{ip}` with 900 s TTL. Cleared on successful login.
// Shares the LICENSE_KV namespace — no extra binding needed.
async function getLoginFailCount(ip, env) {
  if (!ip) return 0;
  try {
    const val = await env.LICENSE_KV.get(`login_fail:${ip}`);
    return val ? parseInt(val, 10) : 0;
  } catch(e) { return 0; }
}
async function incrementLoginFail(ip, env) {
  if (!ip) return;
  try {
    const key = `login_fail:${ip}`;
    const val = await env.LICENSE_KV.get(key);
    const count = (val ? parseInt(val, 10) : 0) + 1;
    await env.LICENSE_KV.put(key, String(count), { expirationTtl: 900 }); // 15 min
  } catch(e) { /* best-effort */ }
}
async function clearLoginFail(ip, env) {
  if (!ip) return;
  try { await env.LICENSE_KV.delete(`login_fail:${ip}`); } catch(e) {}
}

// ── Recovery (v32) ──────────────────────────────────────────────────────────
async function generateRecoveryToken(){const e=Date.now()+900000;const r=[...crypto.getRandomValues(new Uint8Array(16))].map(b=>b.toString(16).padStart(2,'0')).join('');const p=r+'.'+e;return p+'.'+(await hmacSign(p,SESSION_SECRET));}
async function verifyRecoveryToken(t){const[r,e,s]=t.split('.');if(!r||!e||!s)return false;if(Date.now()>+e)return false;return s===(await hmacSign(r+'.'+e,SESSION_SECRET));}
async function sendRecoveryEmail(token,req){if(!RESEND_API_KEY||!RECOVERY_EMAIL)return false;const link=new URL(req.url).origin+'/admin/recover?token='+encodeURIComponent(token);try{const r=await fetch('https://api.resend.com/emails',{method:'POST',headers:{'Authorization':'Bearer '+RESEND_API_KEY,'Content-Type':'application/json'},body:JSON.stringify({from:'OutreachNest <noreply@getoutreachnest.com>',to:[RECOVERY_EMAIL],subject:'Admin Recovery Link',html:'<p>Your recovery link (expires in 15 min):</p><p><a href="'+link+'">'+link+'</a></p>'})});return r.ok;}catch(e){return false;}}
function forgotPageHtml(){return `<!DOCTYPE html><html><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Recovery</title><style>*{box-sizing:border-box}body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#faf8f3;font-family:system-ui;padding:20px}.b{background:#fff;border:1px solid #e4ddd0;border-radius:14px;padding:36px 32px;max-width:340px;width:100%;text-align:center}h1{font-size:20px;margin:0 0 8px;color:#16261f}p{color:#6b6459;font-size:13.5px;margin:0 0 20px}input{width:100%;padding:12px 14px;margin-bottom:12px;border:1px solid #d8d0c0;border-radius:8px;font-size:14px}button{width:100%;padding:12px;border:none;border-radius:8px;background:#1f4d3a;color:#fff;font-weight:600;cursor:pointer}a{display:block;margin-top:12px;font-size:13px;color:#888;text-decoration:none}</style></head><body><div class="b"><div style="font-size:36px;margin-bottom:12px">📧</div><h1>Account Recovery</h1><p>We'll send a recovery link to your registered email.</p><form method="POST"><input type="email" name="email" placeholder="Your email address" required autofocus><button>Send Recovery Link</button></form><a href="/admin">← Back to login</a></div></body></html>`;}
function recoveryConfirmHtml(sent){const m=sent?'Recovery link sent! Check your inbox — expires in 15 minutes.':'Request received. If that email is registered, a link has been sent.';return `<!DOCTYPE html><html><head><meta charset="UTF-8"><title>Recovery Sent</title><style>*{box-sizing:border-box}body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#faf8f3;font-family:system-ui;padding:20px}.b{background:#fff;border:1px solid #e4ddd0;border-radius:14px;padding:36px 32px;max-width:340px;width:100%;text-align:center}p{color:#3a6b55;font-size:14px;margin:0 0 20px}a{font-size:13px;color:#888;text-decoration:none}</style></head><body><div class="b"><div style="font-size:40px;margin-bottom:12px">✅</div><p>${m}</p><a href="/admin">← Back to login</a></div></body></html>`;}
function invalidTokenHtml(){return `<!DOCTYPE html><html><head><meta charset="UTF-8"><title>Invalid Link</title><style>*{box-sizing:border-box}body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#faf8f3;font-family:system-ui;padding:20px}.b{background:#fff;border:1px solid #e4ddd0;border-radius:14px;padding:36px 32px;max-width:340px;width:100%;text-align:center}p{color:#a33;font-size:14px;margin:0 0 20px}a{font-size:13px;color:#888;text-decoration:none}</style></head><body><div class="b"><div style="font-size:40px;margin-bottom:12px">❌</div><p>This recovery link is invalid or expired.</p><a href="/admin/forgot">Request new link</a></div></body></html>`;}

function resetPasswordHtml(token,err=''){return `<!DOCTYPE html><html><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Reset Password</title><meta name="robots" content="noindex"><style>*{box-sizing:border-box}body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#faf8f3;font-family:system-ui;padding:20px}.b{background:#fff;border:1px solid #e4ddd0;border-radius:14px;padding:36px 32px;max-width:340px;width:100%;text-align:center}h1{font-size:20px;margin:0 0 8px;color:#16261f}p{color:#6b6459;font-size:13.5px;margin:0 0 20px}input{width:100%;padding:12px 14px;margin-bottom:12px;border:1px solid #d8d0c0;border-radius:8px;font-size:14px}button{width:100%;padding:12px;border:none;border-radius:8px;background:#1f4d3a;color:#fff;font-weight:600;cursor:pointer}.err{color:#a33;font-size:13px;margin-bottom:12px}</style></head><body><div class="b"><div style="font-size:36px;margin-bottom:12px">🔑</div><h1>Set New Password</h1><p>Enter and confirm your new admin password.</p>${err?`<p class="err">${err}</p>`:''}<form method="POST"><input type="hidden" name="token" value="${token}"><input type="password" name="newpass" placeholder="New password" required autofocus minlength="8"><input type="password" name="confirm" placeholder="Confirm password" required minlength="8"><button>Save New Password</button></form></div></body></html>`;}
function resetSuccessHtml(){return `<!DOCTYPE html><html><head><meta charset="UTF-8"><title>Password Updated</title><meta name="robots" content="noindex"><style>*{box-sizing:border-box}body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#faf8f3;font-family:system-ui;padding:20px}.b{background:#fff;border:1px solid #e4ddd0;border-radius:14px;padding:36px 32px;max-width:340px;width:100%;text-align:center}p{color:#3a6b55;font-size:14px;margin:0 0 20px}a{display:inline-block;padding:12px 24px;background:#1f4d3a;color:#fff;border-radius:8px;text-decoration:none;font-weight:600;font-size:14px}</style></head><body><div class="b"><div style="font-size:40px;margin-bottom:12px">✅</div><p>Password updated! You can now log in with your new password.</p><a href="/admin">Go to Login</a></div></body></html>`;}

function loginPageHtml(showError, rateLimited = false) {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<meta name="robots" content="noindex, nofollow">
<title>Admin Login — OutreachNest</title>
<style>
*{box-sizing:border-box}
body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#faf8f3;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;padding:20px}
.box{background:#fff;border:1px solid #e4ddd0;border-radius:14px;padding:36px 32px;max-width:340px;width:100%;box-shadow:0 8px 30px rgba(0,0,0,.06);text-align:center}
.lock{font-size:38px;margin-bottom:10px}
h1{font-size:22px;margin:0 0 6px;color:#16261f}
p{color:#6b6459;font-size:13.5px;margin:0 0 20px}
input{width:100%;padding:12px 14px;margin-bottom:12px;border:1px solid #d8d0c0;border-radius:8px;font-size:14px}
button{width:100%;padding:12px;border:none;border-radius:8px;background:#1f4d3a;color:#fff;font-weight:600;font-size:14.5px;cursor:pointer}
button:hover{background:#173c2d}
.err{background:#fbe9e9;color:#a33;border-radius:8px;padding:9px 12px;font-size:13px;margin-bottom:14px}
.pw-wrap{position:relative;display:flex;align-items:center;margin-bottom:12px}
.pw-wrap input{width:100%;padding-right:2.6rem;margin-bottom:0}
.eye-btn{position:absolute;right:.55rem;background:none;border:none;cursor:pointer;color:#aaa;padding:0;display:flex;align-items:center;width:auto}
.eye-btn:hover{color:#555}.eye-btn svg{width:1.15rem;height:1.15rem}
.forgot{display:block;text-align:center;margin-top:6px;font-size:12.5px;color:#aaa;text-decoration:none}
.forgot:hover{color:#555}
</style>
</head>
<body>
<div class="box">
<div class="lock">🔐</div>
<h1>Admin Access</h1>
<p>OutreachNest Blog Editor</p>
${rateLimited ? '<div class="err">🔒 Too many failed attempts. Please wait 15 minutes before trying again.</div>' : showError ? '<div class="err">❌ Incorrect username or password.</div>' : ""}
<form method="POST">
<input type="text" name="username" placeholder="Username" autocomplete="username" required autofocus>
<div class="pw-wrap"><input type="password" name="password" id="adminPw" placeholder="Password" autocomplete="current-password" required><button type="button" class="eye-btn" id="eyeBtn" aria-label="Toggle"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg></button></div>
<button type="submit">Unlock →</button>
</form>
<a href="/admin/forgot" class="forgot">Forgot password?</a>
<script>document.getElementById('eyeBtn').onclick=function(){var f=document.getElementById('adminPw');f.type=f.type==='password'?'text':'password';this.innerHTML=f.type==='password'?'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>':'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24"/><line x1="1" y1="1" x2="23" y2="23"/></svg>'};</script>
</div>
</body>
</html>`;
}

// ── Server-side GitHub publishing (v27) ────────────────────────────────────
// POST /api/publish  (session-authenticated)
//
// Why it lives here:
//   The GitHub PAT that gives write access to the repo must never be exposed
//   to JavaScript running in the browser — localStorage is readable by any XSS
//   payload that ever runs on the same origin. Moving publishing to the Worker
//   lets us store the credential as a Cloudflare Secret (env.GITHUB_TOKEN),
//   completely out of reach of client-side code.
//
// What it does:
//   Receives the new post's structured data from admin.html, then makes one
//   atomic commit (via GitHub's Git Data API) that updates all four files:
//     posts.js        — JavaScript data array the frontend reads
//     blog.html       — static grid card so non-JS crawlers see the new post
//     sitemap.xml     — URL entry so Google can discover the post
//     posts-data.json — pure JSON for Worker SSR (robots:index, full body)
//
//   Using the Git Data API (ref → commit → tree → blob × 4 → new tree →
//   new commit → update ref) means it's all-or-nothing: either all four files
//   update together or none do, so the site can never end up in a partial state
//   where, say, posts.js is updated but posts-data.json is still stale.

// ── Fuel admin gate: valid admin session cookie + same-origin (CSRF) — fail closed ──
async function requireFuelAdmin(request, url) {
  const json = (status, msg) => new Response(JSON.stringify({ ok:false, error:msg }),
    { status, headers:{ 'Content-Type':'application/json', 'Cache-Control':'no-store' } });
  const origin = request.headers.get('Origin');
  if (origin && origin !== url.origin) return json(403, 'forbidden');
  const ref = request.headers.get('Referer') || '';
  if (!ref.startsWith(url.origin + '/') && ref !== url.origin) return json(403, 'forbidden');
  if (!SESSION_SECRET) return json(503, 'Admin session not configured.');
  if (!await verifySessionToken(getCookie(request, COOKIE_NAME)))
    return json(401, 'Admin login required — sign in at /admin first, then retry.');
  return null;
}

async function handlePublish(request, env) {
  // 1) Session check — must be logged-in admin
  const sessionTok = getCookie(request, COOKIE_NAME);
  if (!await verifySessionToken(sessionTok)) {
    return jsonResponse({ error: "Unauthorized — please log in to /admin first." }, 401);
  }

  // 2) Check the GITHUB_TOKEN secret is configured
  const ghToken = env.GITHUB_TOKEN ?? "";
  if (!ghToken) {
    return jsonResponse({ error: "GITHUB_TOKEN secret is not set on this Worker. Add it in Cloudflare Dashboard → Workers → your worker → Settings → Environment variables → Secrets." }, 500);
  }

  // 3) Parse and validate the request body
  let post;
  try {
    const body = await request.json();
    post = body.post;
  } catch(e) {
    return jsonResponse({ error: "Invalid JSON body" }, 400);
  }
  const required = ["slug","cat","cover","icon","title","author","date","read","excerpt","content"];
  for (const f of required) {
    if (!post || typeof post[f] === "undefined" || post[f] === "") {
      return jsonResponse({ error: `Missing or empty field: ${f}` }, 400);
    }
  }
  const { slug, cat, cover, icon, title, author, date, read, excerpt, content } = post;

  const REPO   = "OutreachNest/outreachnest-website";
  const BRANCH = "main";
  const ghH = {
    "Authorization"         : `Bearer ${ghToken}`,
    "Accept"                : "application/vnd.github+json",
    "Content-Type"          : "application/json",
    "X-GitHub-Api-Version"  : "2022-11-28",
    "User-Agent"            : "OutreachNest-Worker/1.0",
  };
  const ghFetch = (url, opts = {}) =>
    fetch(url, { ...opts, headers: { ...ghH, ...(opts.headers || {}) } });

  // Decode GitHub's base64-encoded file content to a UTF-8 string
  const b64dec = b64 => new TextDecoder().decode(
    Uint8Array.from(atob(b64.replace(/\n/g, "")), c => c.charCodeAt(0))
  );
  // HTML-escape helper for blog card injection
  const esc = s => String(s).replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;");

  try {
    // ── Step A: get the current HEAD commit and its tree ──────────────────
    const refResp = await ghFetch(`https://api.github.com/repos/${REPO}/git/ref/heads/${BRANCH}`);
    if (!refResp.ok) throw new Error(`GitHub: could not read branch ref (HTTP ${refResp.status})`);
    const { object: { sha: headSha } } = await refResp.json();

    const headCommitResp = await ghFetch(`https://api.github.com/repos/${REPO}/git/commits/${headSha}`);
    if (!headCommitResp.ok) throw new Error(`GitHub: could not read HEAD commit (HTTP ${headCommitResp.status})`);
    const { tree: { sha: treeSha } } = await headCommitResp.json();

    // ── Step B: fetch the four current files in parallel ──────────────────
    const [postsJsResp, blogHtmlResp, sitemapResp, postsDataResp] = await Promise.all([
      ghFetch(`https://api.github.com/repos/${REPO}/contents/posts.js?ref=${BRANCH}`),
      ghFetch(`https://api.github.com/repos/${REPO}/contents/blog.html?ref=${BRANCH}`),
      ghFetch(`https://api.github.com/repos/${REPO}/contents/sitemap.xml?ref=${BRANCH}`),
      ghFetch(`https://api.github.com/repos/${REPO}/contents/posts-data.json?ref=${BRANCH}`),
    ]);
    if (!postsJsResp.ok)   throw new Error(`GitHub: could not read posts.js (HTTP ${postsJsResp.status})`);
    if (!blogHtmlResp.ok)  throw new Error(`GitHub: could not read blog.html (HTTP ${blogHtmlResp.status})`);
    if (!sitemapResp.ok)   throw new Error(`GitHub: could not read sitemap.xml (HTTP ${sitemapResp.status})`);
    if (!postsDataResp.ok) throw new Error(`GitHub: could not read posts-data.json (HTTP ${postsDataResp.status})`);

    const [postsJsData, blogHtmlData, sitemapData, postsDataData] = await Promise.all([
      postsJsResp.json(), blogHtmlResp.json(), sitemapResp.json(), postsDataResp.json(),
    ]);

    const postsJsContent  = b64dec(postsJsData.content);
    const blogHtmlContent = b64dec(blogHtmlData.content);
    const sitemapContent  = b64dec(sitemapData.content);
    const postsDataArr    = JSON.parse(b64dec(postsDataData.content));

    // ── Step C: build patched file contents ───────────────────────────────

    // posts.js — insert new post as a JS object literal using JSON.stringify
    // (safe: handles quotes, backticks, ${...}, backslashes, and all Unicode)
    const jsLiteral = `  {\n  slug:${JSON.stringify(slug)},\n  cat:${JSON.stringify(cat)}, cover:${JSON.stringify(cover)}, icon:${JSON.stringify(icon)},\n  title:${JSON.stringify(title)},\n  author:${JSON.stringify(author)}, date:${JSON.stringify(date)}, read:${JSON.stringify(read)},\n  excerpt:${JSON.stringify(excerpt)},\n  content:${JSON.stringify(content)}\n  },`;
    const postsMarker = "window.POSTS = [";
    const postsIdx = postsJsContent.indexOf(postsMarker);
    if (postsIdx === -1) throw new Error('Could not find "window.POSTS = [" in posts.js — file format may have changed');
    const newPostsJs = postsJsContent.slice(0, postsIdx + postsMarker.length)
      + "\n" + jsLiteral
      + postsJsContent.slice(postsIdx + postsMarker.length);

    // blog.html — insert card at the top of the grid
    const gridMarker = '<div class="blog-grid" id="blogGrid">';
    const gridIdx = blogHtmlContent.indexOf(gridMarker);
    if (gridIdx === -1) throw new Error('Could not find blog grid in blog.html — file format may have changed');
    const blogCard = `<a class="post reveal" href="/blog/${slug}"><div class="cover ${cover}">${esc(icon)}</div><div class="body"><div class="cat">${esc(cat)}</div><h3>${esc(title)}</h3><div class="excerpt">${esc(excerpt)}</div><div class="meta"><span>${esc(author)}</span><span class="dot"></span><span>${esc(read)}</span></div></div></a>`;
    const newBlogHtml = blogHtmlContent.slice(0, gridIdx + gridMarker.length)
      + blogCard
      + blogHtmlContent.slice(gridIdx + gridMarker.length);

    // sitemap.xml — insert new <url> entry
    const urlsetMarker = '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">';
    const urlsetIdx = sitemapContent.indexOf(urlsetMarker);
    if (urlsetIdx === -1) throw new Error('Could not find <urlset> in sitemap.xml — file format may have changed');
    const urlEntry = `<url><loc>https://getoutreachnest.com/blog/${slug}</loc><priority>0.6</priority></url>`;
    const newSitemap = sitemapContent.slice(0, urlsetIdx + urlsetMarker.length)
      + "\n" + urlEntry
      + sitemapContent.slice(urlsetIdx + urlsetMarker.length);

    // posts-data.json — prepend new post to JSON array
    const newPostObj = { slug, cat, cover, icon, title, author, date, read, excerpt, content };
    const newPostsData = JSON.stringify([newPostObj, ...postsDataArr], null, 2);

    // ── Step D: create git blobs for all four files in parallel ───────────
    const filesToCommit = [
      { path: "posts.js",        body: newPostsJs   },
      { path: "blog.html",       body: newBlogHtml  },
      { path: "sitemap.xml",     body: newSitemap   },
      { path: "posts-data.json", body: newPostsData },
    ];
    const blobs = await Promise.all(filesToCommit.map(async ({ path, body: fileBody }) => {
      const blobResp = await ghFetch(`https://api.github.com/repos/${REPO}/git/blobs`, {
        method: "POST",
        body: JSON.stringify({ content: fileBody, encoding: "utf-8" }),
      });
      if (!blobResp.ok) {
        const e = await blobResp.json().catch(() => ({}));
        throw new Error(`Blob creation failed for ${path}: ${e.message || blobResp.status}`);
      }
      const { sha: blobSha } = await blobResp.json();
      return { path, sha: blobSha, mode: "100644", type: "blob" };
    }));

    // ── Step E: create new tree, new commit, advance branch pointer ────────
    const newTreeResp = await ghFetch(`https://api.github.com/repos/${REPO}/git/trees`, {
      method: "POST",
      body: JSON.stringify({ base_tree: treeSha, tree: blobs }),
    });
    if (!newTreeResp.ok) throw new Error(`Tree creation failed (HTTP ${newTreeResp.status})`);
    const { sha: newTreeSha } = await newTreeResp.json();

    const newCommitResp = await ghFetch(`https://api.github.com/repos/${REPO}/git/commits`, {
      method: "POST",
      body: JSON.stringify({
        message: `publish: add "${title}" (${slug})`,
        tree: newTreeSha,
        parents: [headSha],
      }),
    });
    if (!newCommitResp.ok) throw new Error(`Commit creation failed (HTTP ${newCommitResp.status})`);
    const { sha: newCommitSha } = await newCommitResp.json();

    const updateRefResp = await ghFetch(`https://api.github.com/repos/${REPO}/git/refs/heads/${BRANCH}`, {
      method: "PATCH",
      body: JSON.stringify({ sha: newCommitSha, force: false }),
    });
    if (!updateRefResp.ok) throw new Error(`Branch update failed (HTTP ${updateRefResp.status})`);

    // ── v10: IndexNow ping (fire-and-forget — never blocks the publish response) ──
    // Notifies Bing, Yandex, and any IndexNow-compatible engine about the new URL
    // immediately, instead of waiting for their next scheduled crawl.
    const newPostUrl = `https://getoutreachnest.com/blog/${slug}`;
    fetch("https://api.indexnow.org/indexnow", {
      method: "POST",
      headers: { "Content-Type": "application/json; charset=utf-8" },
      body: JSON.stringify({
        host: "getoutreachnest.com",
        key: "1257f0fc794749fa896e8d3c4e1af272",
        keyLocation: "https://getoutreachnest.com/1257f0fc794749fa896e8d3c4e1af272.txt",
        urlList: [newPostUrl],
      }),
    }).catch(() => {}); // silent — a ping failure never rolls back a successful publish

    return jsonResponse({ success: true, commit: newCommitSha.slice(0, 7) });

  } catch(err) {
    return jsonResponse({ error: err.message }, 500);
  }
}

// ── Activation key generation (byte-identical port of the app's algorithm) ──
function base32Encode(bytes) {
  let bits = "";
  for (const b of bytes) bits += b.toString(2).padStart(8, "0");
  let out = "";
  for (let i = 0; i < bits.length; i += 5) {
    let chunk = bits.slice(i, i + 5);
    if (chunk.length < 5) chunk = chunk.padEnd(5, "0");
    out += B32_ALPHABET[parseInt(chunk, 2)];
  }
  return out;
}

async function sha256Bytes(strOrBytes) {
  const data = typeof strOrBytes === "string" ? new TextEncoder().encode(strOrBytes) : strOrBytes;
  const digest = await crypto.subtle.digest("SHA-256", data);
  return new Uint8Array(digest);
}

function hexToBytes(hex) {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.substr(i * 2, 2), 16);
  return out;
}

let _ed25519PrivateKeyCache = null;
async function getEd25519PrivateKey() {
  if (_ed25519PrivateKeyCache) return _ed25519PrivateKeyCache;
  const prefix = hexToBytes(ED25519_PKCS8_PREFIX_HEX);
  const rawPriv = hexToBytes(ED25519_PRIVATE_KEY_HEX);
  const pkcs8 = new Uint8Array(prefix.length + rawPriv.length);
  pkcs8.set(prefix, 0);
  pkcs8.set(rawPriv, prefix.length);
  _ed25519PrivateKeyCache = await crypto.subtle.importKey("pkcs8", pkcs8, { name: "Ed25519" }, false, ["sign"]);
  return _ed25519PrivateKeyCache;
}

async function generateActivationKey(plan, days, uidInt, hwidStr) {
  const planId = PLAN_IDS[plan];
  if (planId === undefined) throw new Error("unknown plan: " + plan);

  const hwidHashFull = await sha256Bytes(hwidStr);
  const hwidHash = hwidHashFull.slice(0, 4);

  const uidBytes = new Uint8Array(3);
  uidBytes[0] = (uidInt >> 16) & 0xff;
  uidBytes[1] = (uidInt >> 8) & 0xff;
  uidBytes[2] = uidInt & 0xff;

  const daysBytes = new Uint8Array(2);
  daysBytes[0] = (days >> 8) & 0xff;
  daysBytes[1] = days & 0xff;

  const payload = new Uint8Array(10);
  payload[0] = planId;
  payload.set(daysBytes, 1);
  payload.set(uidBytes, 3);
  payload.set(hwidHash, 6);

  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(LICENSE_SECRET),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sigFull = new Uint8Array(await crypto.subtle.sign("HMAC", key, payload));
  const sig = sigFull.slice(0, 4);

  // Ed25519 signature over the same 10-byte payload (see "Ed25519 hardening"
  // note above) — appended after the legacy 14 bytes. Old app copies never
  // read past byte 14, so this is fully backward compatible; updated app
  // copies verify this too for real forgery resistance.
  const edPrivKey = await getEd25519PrivateKey();
  const edSig = new Uint8Array(await crypto.subtle.sign({ name: "Ed25519" }, edPrivKey, payload));

  const raw = new Uint8Array(10 + 4 + 64);
  raw.set(payload, 0);
  raw.set(sig, 10);
  raw.set(edSig, 14);

  const b32 = base32Encode(raw);
  const groups = [];
  for (let i = 0; i < b32.length; i += 5) groups.push(b32.slice(i, i + 5));
  return groups.join("-");
}

// Deterministic small "uid" (0..0xFFFFFF) derived from the license key itself, so re-submitting
// the same already-bound license_key + hwid always regenerates the exact same activation key
// (idempotent — supports the customer reinstalling the app without contacting support again).
async function uidFromLicenseKey(licenseKey) {
  const h = await sha256Bytes(licenseKey.toUpperCase());
  return (h[0] << 16) | (h[1] << 8) | h[2];
}

async function getTrialDays(env) {
  try {
    const cached = await env.LICENSE_KV.get("cache:trial_days");
    if (cached) {
      const n = parseInt(cached, 10);
      if (n > 0) return n;
    }
  } catch (e) {
    // KV unavailable — fall through to live fetch / fallback
  }
  try {
    const resp = env.SETTINGS_GITHUB_TOKEN ? await fetch(ADMIN_SETTINGS_API_URL, { headers: { "Authorization": `Bearer ${env.SETTINGS_GITHUB_TOKEN}`, "Accept": "application/vnd.github.raw+json", "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "OutreachNest-Worker/1.0" } }) : await fetch(ADMIN_SETTINGS_URL, { cf: { cacheTtl: 300, cacheEverything: true } });
    if (resp.ok) {
      const data = await resp.json();
      const days = parseInt(data?.plans?.trial7?.days, 10);
      if (days > 0) {
        try {
          await env.LICENSE_KV.put("cache:trial_days", String(days), { expirationTtl: 3600 });
        } catch (e) {
          // best-effort cache only
        }
        return days;
      }
    }
  } catch (e) {
    // network/parse failure — use fallback below
  }
  return TRIAL_DAYS_FALLBACK;
}

function jsonResponse(obj, status) {
  return new Response(JSON.stringify(obj), {
    status: status || 200,
    headers: { "Content-Type": "application/json; charset=UTF-8" },
  });
}

async function handleActivate(request, env) {
  if (request.method !== "POST") {
    return jsonResponse({ success: false, error: "Method not allowed." }, 405);
  }

  // ── Rate limit (per IP, per hour) — defense-in-depth against key-farming ──
  const ip = request.headers.get("CF-Connecting-IP") || "unknown";
  try {
    const bucket = Math.floor(Date.now() / 3600000); // changes once per hour
    const rlKey = `rl:${ip}:${bucket}`;
    const current = parseInt((await env.LICENSE_KV.get(rlKey)) || "0", 10);
    if (current >= RATE_LIMIT_MAX_PER_HOUR) {
      return jsonResponse(
        { success: false, error: "Too many attempts. Please try again later or contact queries@getoutreachnest.com." },
        429
      );
    }
    await env.LICENSE_KV.put(rlKey, String(current + 1), { expirationTtl: 3600 });
  } catch (e) {
    // If KV itself is unreachable, fail OPEN on rate limiting but the Gumroad-verify step below
    // still gates everything on a real purchase, so this is not a bypass of the core protection.
  }

  // ── Parse + validate input ──
  let body;
  try {
    body = await request.json();
  } catch (e) {
    return jsonResponse({ success: false, error: "Invalid request body." }, 400);
  }

  const licenseKeyRaw = String(body?.license_key || "").trim();
  const hwidRaw = String(body?.hwid || "").trim().toUpperCase();

  if (!LICENSE_KEY_RE.test(licenseKeyRaw)) {
    return jsonResponse(
      { success: false, error: "That doesn't look like a valid Gumroad license key. Check your confirmation email and try again." },
      400
    );
  }
  if (!HWID_RE.test(hwidRaw)) {
    return jsonResponse(
      { success: false, error: "That doesn't look like a valid PC ID (HWID). Copy it exactly as shown in the app." },
      400
    );
  }
  const licenseKey = licenseKeyRaw.toUpperCase();

  // ── Verify the purchase with Gumroad BEFORE generating anything ──
  let gumroadData;
  try {
    const params = new URLSearchParams({
      product_id: GUMROAD_PRODUCT_ID,
      license_key: licenseKey,
      increment_uses_count: "false",
    });
    const gr = await fetch("https://api.gumroad.com/v2/licenses/verify", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: params.toString(),
    });
    gumroadData = await gr.json();
  } catch (e) {
    return jsonResponse(
      { success: false, error: "Could not verify your license key right now. Please try again in a minute." },
      502
    );
  }

  if (!gumroadData || gumroadData.success !== true) {
    return jsonResponse(
      { success: false, error: "That license key was not found. Please double-check the key from your Gumroad confirmation email." },
      400
    );
  }

  const purchase = gumroadData.purchase || {};
  if (purchase.refunded || purchase.disputed || purchase.chargebacked) {
    return jsonResponse(
      { success: false, error: "This purchase is no longer valid (refunded or disputed). Contact queries@getoutreachnest.com if this is a mistake." },
      400
    );
  }

  // ── One license key = one machine (HWID binding via KV) ──
  const bindKey = `bind:${licenseKey}`;
  let boundHwid = null;
  try {
    boundHwid = await env.LICENSE_KV.get(bindKey);
  } catch (e) {
    return jsonResponse({ success: false, error: "Activation system temporarily unavailable. Please try again shortly." }, 503);
  }

  if (boundHwid && boundHwid !== hwidRaw) {
    return jsonResponse(
      {
        success: false,
        error: "This license key is already activated on a different PC. Each free trial license works on one PC only. Contact queries@getoutreachnest.com if you need help.",
      },
      409
    );
  }

  // ── One free trial per PC, ever (independent of how many license keys get thrown at it) ──
  // Without this, someone could claim a fresh $0 Gumroad "purchase" (a new email each time) and
  // keep re-activating unlimited free trials on the SAME machine by uninstalling/reinstalling.
  // boundHwid is only set once bindKey below has been written for THIS exact license_key, so
  // reaching this point with boundHwid falsy means: this specific license_key has never
  // activated anything yet — check whether this PC has already used its one lifetime trial
  // under a DIFFERENT license_key before allowing it.
  if (!boundHwid) {
    const trialKey = `trial_used:${hwidRaw}`;
    let usedByLicense = null;
    try {
      usedByLicense = await env.LICENSE_KV.get(trialKey);
    } catch (e) {
      return jsonResponse({ success: false, error: "Activation system temporarily unavailable. Please try again shortly." }, 503);
    }

    if (usedByLicense && usedByLicense !== licenseKey) {
      return jsonResponse(
        {
          success: false,
          error:
            "The free trial has already been used on this PC. To keep using OutreachNest Finder, please choose a Monthly, Half-Yearly, or Annual plan and send payment proof on WhatsApp (+923006321406) to get your key.",
        },
        403
      );
    }

    try {
      await env.LICENSE_KV.put(bindKey, hwidRaw);
      if (!usedByLicense) {
        await env.LICENSE_KV.put(trialKey, licenseKey);
      }
    } catch (e) {
      return jsonResponse({ success: false, error: "Activation system temporarily unavailable. Please try again shortly." }, 503);
    }
  }

  // ── Generate the activation key (same algorithm the app verifies offline) ──
  const days = await getTrialDays(env);
  const uid = await uidFromLicenseKey(licenseKey);
  const activationKey = await generateActivationKey("trial7", days, uid, hwidRaw);

  return jsonResponse({ success: true, key: activationKey, plan: "trial7", days });
}

// ── Fuel stale-metadata + LPG-provenance helpers (shared by /api/fuel, /api/fuel-history, cron) ──
// LPG policy: only the OGRA producer price is ever stored/served. A record proves that with
// lpgSource === 'ogra-producer'; any other LPG value (PSO retail, aggregator, legacy/unverified) is dropped.
const FUEL_OGRA_LPG_SOURCE = 'ogra-producer';
// Apps Script fuel write/verify can legitimately take several seconds; a 15s abort made successful writes look failed
// and re-queued them forever. Workers have no wall-clock cap on awaiting a subrequest, so 30s is safe for both
// the admin request and the scheduled handler.
const FUEL_APPS_SCRIPT_TIMEOUT_MS = 55000;
function kvLpgVerified(rec) { return !!rec && rec.lpgSource === FUEL_OGRA_LPG_SOURCE; }
// Forward the Sheet's explicit stale flags (booleans) for prices that are actually present.
function applySheetStaleFlags(target, row) {
  for (const f of ['ldo', 'kerosene', 'lpg']) {
    if (row && typeof row[f + 'Stale'] === 'boolean' && target[f] > 0) target[f + 'Stale'] = row[f + 'Stale'];
  }
  // V33: documented OGRA provenance recorded in the Sheet travels with the LPG value.
  if (row && target.lpg > 0 && row.lpgEffective) target.lpgEffective = row.lpgEffective;
  if (row && target.lpg > 0 && row.lpgRef) target.lpgRef = row.lpgRef;
}
// Attach <field>Effective / <field>FirstSeen to Sheet-flagged stale values ONLY when the KV record holds the
// very same value (LPG additionally needs OGRA provenance). Otherwise Effective is null; dates are never invented.
function attachMatchingKvMeta(target, kv) {
  for (const f of ['ldo', 'kerosene', 'lpg']) {
    if (target[f + 'Stale'] !== true || target[f + 'Effective'] !== undefined) continue;
    const match = !!(kv && kv[f] > 0 && Math.abs(parseFloat(kv[f]) - target[f]) < 0.005 && (f !== 'lpg' || kvLpgVerified(kv)));
    target[f + 'Effective'] = match ? (kv[f + 'Effective'] || null) : null;
    if (match && kv[f + 'FirstSeen']) target[f + 'FirstSeen'] = kv[f + 'FirstSeen'];
  }
}

// v36: per-fuel provenance helpers (module level; shared by cron, admin and API paths).
function buildSheetMeta(result, sv) {
  const iso = /^\d{4}-\d{2}-\d{2}$/;
  const pick = (src, eff) => ({ source: src ? String(src).slice(0, 60) : '', effective: iso.test(eff || '') ? eff : '' });
  const m = {
    petrol: pick(result.petrolSource || result.source, result.petrolEffective || (result.effectiveInferred ? '' : result.effective)),
    diesel: pick(result.dieselSource || result.source, result.dieselEffective || (result.effectiveInferred ? '' : result.effective)),
  };
  if (sv && sv.ldo) m.ldo = pick(result.ldoSource, result.ldoEffective);                    // PSO only; unknown stays blank
  if (sv && sv.kerosene) m.kerosene = pick(result.keroseneSource || result.source, result.keroseneEffective || result.effective);
  return m;
}
// Public per-fuel provenance object for API consumers. Each fuel carries ONLY its own source/date; a fuel
// whose provenance was never recorded reports nulls (never another fuel's source, never "OGRA" by association).
function finalizeFuelMeta(t) {
  const sm = t._sheetMeta || {};
  delete t._sheetMeta;
  const meta = {};
  for (const f of ['petrol', 'diesel', 'ldo', 'kerosene', 'lpg']) {
    if (!(t[f] > 0)) continue;
    const rm = sm[f] || {};
    meta[f] = {
      source: f === 'lpg' ? FUEL_OGRA_LPG_SOURCE : (rm.source || t[f + 'Source'] || null),
      effective: fuelNormEffective(f === 'lpg' ? (t.lpgEffective || rm.effective) : (rm.effective || t[f + 'Effective'])) || null,
      fetchedAt: rm.fetchedAt || null,
      stale: t[f + 'Stale'] === true,
      ...(f === 'lpg' ? { reference: rm.reference || t.lpgRef || null } : {}),
    };
    if ((f === 'petrol' || f === 'diesel') && meta[f].source === FUEL_OGRA_SOURCE) {
      const n = FUEL_OGRA_NOTICES.concat(FUEL_DYNAMIC_NOTICES).find((x) => x.effective === meta[f].effective && x[f] === t[f]);
      if (n) { meta[f].reference = n.ref; meta[f].sourceUrl = n.url; }
    }
  }
  t.meta = meta;
  return t;
}
// Stale carry-forward shared by the cron, the retry queue and the admin publish path.
async function carryForwardStale(result, env) {
  try {
    const existingRaw = await env.LICENSE_KV.get('fuel_rates');
    if (!existingRaw) return;
    const ex = JSON.parse(existingRaw);
    for (const field of ['kerosene', 'lpg', 'ldo']) {
      if (field === 'lpg' && !kvLpgVerified(ex)) continue;   // unverified LPG is never carried forward
      const incomingVal = result[field];
      const existingVal = ex[field];
      const incomingMissing = (incomingVal === null || incomingVal === undefined || incomingVal === 0);
      const existingValid = (existingVal !== null && existingVal !== undefined && existingVal > 0);
      if (incomingMissing && existingValid) {
        result[field] = existingVal;
        result[`${field}Stale`] = true;
        result[`${field}Effective`] = ex[`${field}Effective`] || null;
        let fs = ex[`${field}FirstSeen`];
        if (!fs) {
          // Record was rewritten without metadata (older admin save): recover FirstSeen from
          // history entries that carried it for the very same value. Never invented.
          try {
            const hRaw = await env.LICENSE_KV.get('fuel_history');
            const hist = hRaw ? JSON.parse(hRaw) : [];
            const hit = hist.filter(h => h && h[`${field}FirstSeen`] && Math.abs(parseFloat(h[field]) - existingVal) < 0.005)
                            .map(h => h[`${field}FirstSeen`]).sort()[0];
            if (hit) fs = hit;
          } catch(_) {}
        }
        if (fs) result[`${field}FirstSeen`] = fs;
        if (ex[`${field}Source`]) result[`${field}Source`] = ex[`${field}Source`];
        if (field === 'lpg') result.lpgSource = ex.lpgSource;
        if (field === 'ldo' && ex.ldoPricingBasis && !result.ldoPricingBasis) {
          result.ldoPricingBasis = ex.ldoPricingBasis;
        }
      }
    }
  } catch(e) {
    console.error('[fuel] stale-preservation KV read failed:', e && e.message);
  }
}

// ==== SOLAR_VERIFIER BEGIN ====
// Phase A: named-verifier authentication, strict validation, idempotency and audit for the two solar
// write routes (/api/solar-update, /api/solar-delete) plus /api/verifier-login, -logout, -session.
// Independent of the /admin login, requireFuelAdmin and makeSessionToken/verifySessionToken (all unchanged).
// Accounts come from the SOLAR_VERIFIERS secret (JSON array). No account-creation code lives here.
// Nothing in this block logs, stores or returns a password, cookie, token, HMAC input or the Apps Script secret.
const SV_COOKIE = '__Host-on_vsess';
const SV_SESSION_MS = 2 * 60 * 60 * 1000;               // 2 h absolute, no sliding renewal
const SV_ROLES = { solar_admin: ['solar:update', 'solar:delete'], solar_editor: ['solar:update'] };
const SV_CATEGORIES = ['Panels', 'Inverters', 'Batteries'];
const SV_UNITS = ['per panel', 'per unit'];
// Phase 1B: full evidence-record mode (optional extension of solar-upsert; legacy 4-field mode unchanged)
const SV_GST = ['inclusive', 'exclusive', 'unknown'];
const SV_REC_FIELDS = ['brand', 'model', 'specs', 'source', 'sourceCount', 'lastVerified', 'status', 'gstTreatment'];
const SV_MAX_AGE_DAYS = 14;                              // a record entered as verified must be re-verified within the board's 14-day window
const SV_PBKDF2_MIN = 10000, SV_PBKDF2_MAX = 100000;     // 100,000 = Workers PBKDF2 ceiling (Not yet verified live)
const SV_LOGIN_LIMIT_ID = 5, SV_LOGIN_LIMIT_IP = 10, SV_LOGIN_TTL = 900;   // login attempts per 15 min, reserved BEFORE the password is checked
const SV_WRITE_LIMIT_ID = 30, SV_WRITE_LIMIT_IP = 60, SV_WRITE_TTL = 60;   // write requests per fixed 60 s window
const SV_LIMITER_NAME = 'solar-limiter-v1', SV_LIMITER_TIMEOUT_MS = 3000;
const SV_REQUEST_WINDOW_MS = 5 * 60 * 1000;
const SV_UPSTREAM_TIMEOUT_MS = 15000;                    // mitigation, not a guarantee (Apps Script may finish later)
const SV_LOCK_TTL_MS = 120000;                           // longer than every upstream timeout of one write added together
const SV_LOOKUP_TIMEOUT_MS = 5000;
const SV_RESERVE_STALE_MS = 60 * 1000;
const svEnc = new TextEncoder();

function svJson(status, obj, extraHeaders) {
  return new Response(JSON.stringify(obj), { status, headers: Object.assign({ 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }, extraHeaders || {}) });
}
function svErr(status, code, extra) { return svJson(status, Object.assign({ ok: false, error: code }, extra || {})); }
function svBytesToHex(b) { return [...b].map((x) => x.toString(16).padStart(2, '0')).join(''); }
function svHexToBytes(h) {
  if (typeof h !== 'string' || h.length === 0 || h.length % 2 || !/^[0-9a-fA-F]+$/.test(h)) return null;
  const out = new Uint8Array(h.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(h.substr(i * 2, 2), 16);
  return out;
}
function svEqBytes(a, b) {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a[i] ^ b[i];
  return d === 0;
}
async function svSha256Hex(str) { return svBytesToHex(new Uint8Array(await crypto.subtle.digest('SHA-256', svEnc.encode(str)))); }
function svGetCookie(request, name) {
  const h = request.headers.get('Cookie') || '';
  for (const part of h.split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return null;
}

// ── Accounts ────────────────────────────────────────────────────────────
// Returns Map(id -> account) of valid, active records; null when SOLAR_VERIFIERS is missing/unparseable.
function svParseVerifiers(env) {
  let arr;
  try { arr = JSON.parse(env.SOLAR_VERIFIERS || ''); } catch (e) { return null; }
  if (!Array.isArray(arr)) return null;
  const map = new Map(), bad = new Set();
  for (const r of arr) {
    if (!r || typeof r !== 'object') continue;
    if (typeof r.id !== 'string' || !/^[a-z0-9-]{3,32}$/.test(r.id) || bad.has(r.id)) continue;
    if (map.has(r.id)) { map.delete(r.id); bad.add(r.id); continue; }   // duplicate id: neither copy is trusted
    if (!Object.prototype.hasOwnProperty.call(SV_ROLES, r.role) || r.status !== 'active') continue;
    if (!Number.isInteger(r.accountVersion) || r.accountVersion < 0) continue;
    if (!Number.isInteger(r.iterations) || r.iterations < SV_PBKDF2_MIN || r.iterations > SV_PBKDF2_MAX) continue;
    const salt = svHexToBytes(r.salt), hash = svHexToBytes(r.hash);
    if (!salt || salt.length < 16 || !hash || hash.length !== 32) continue;
    const name = (typeof r.name === 'string' && r.name.trim().length > 0 && r.name.length <= 64) ? r.name.trim() : r.id;
    map.set(r.id, { id: r.id, name, role: r.role, accountVersion: r.accountVersion, iterations: r.iterations, salt, hash });
  }
  return map;
}
function svConfig(env) {
  if (typeof env.SESSION_SECRET !== 'string' || env.SESSION_SECRET.length < 32) return null;
  const accounts = svParseVerifiers(env);
  if (!accounts || accounts.size === 0) return null;
  return { accounts };
}
async function svPbkdf2(password, saltBytes, iterations) {
  const key = await crypto.subtle.importKey('raw', svEnc.encode(password), 'PBKDF2', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', salt: saltBytes, iterations, hash: 'SHA-256' }, key, 256));
}

// ── Session token  v1.<id>.<expiryMs>.<sessionId>.<hmacHex> ──────────────
// Key is derived from SESSION_SECRET for this purpose only (domain separation from the /admin token).
async function svSessionKey(secret) {
  const base = await crypto.subtle.importKey('raw', svEnc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const raw = await crypto.subtle.sign('HMAC', base, svEnc.encode('on-solar-verifier-session-key-v1'));
  return crypto.subtle.importKey('raw', raw, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
}
async function svMakeToken(env, acct) {
  const expiry = Date.now() + SV_SESSION_MS;
  const sid = svBytesToHex(crypto.getRandomValues(new Uint8Array(16)));
  const key = await svSessionKey(env.SESSION_SECRET);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, svEnc.encode(`v1|${acct.id}|${expiry}|${sid}|${acct.accountVersion}`)));
  return { token: `v1.${acct.id}.${expiry}.${sid}.${svBytesToHex(sig)}`, expiry };
}
async function svVerifyToken(env, token, accounts) {
  if (typeof token !== 'string' || token.length > 300) return null;
  const p = token.split('.');
  if (p.length !== 5 || p[0] !== 'v1') return null;
  const [, id, expStr, sid, sigHex] = p;
  if (!/^[a-z0-9-]{3,32}$/.test(id) || !/^[0-9]{10,16}$/.test(expStr) || !/^[0-9a-f]{32}$/.test(sid) || !/^[0-9a-f]{64}$/.test(sigHex)) return null;
  const acct = accounts.get(id);
  if (!acct) return null;                                   // removed, disabled or invalid record
  const sig = svHexToBytes(sigHex);
  const key = await svSessionKey(env.SESSION_SECRET);
  const ok = await crypto.subtle.verify('HMAC', key, sig, svEnc.encode(`v1|${id}|${expStr}|${sid}|${acct.accountVersion}`));  // constant-time
  if (!ok) return null;
  const expiry = parseInt(expStr, 10), now = Date.now();
  if (!(now < expiry) || expiry > now + SV_SESSION_MS + 60000) return null;
  return acct;
}

// ── Request gates ───────────────────────────────────────────────────────
function svOriginOk(request, url) {
  const o = request.headers.get('Origin');
  if (!o || o !== url.origin) return false;                 // missing Origin is rejected; Referer is never used
  const sfs = request.headers.get('Sec-Fetch-Site');
  if (sfs && sfs !== 'same-origin') return false;
  return true;
}
function svClientIp(request) { return request.headers.get('CF-Connecting-IP') || 'unknown'; }
// Rate limiting runs in ONE Durable Object (SvLimiter): a single instance gives strongly consistent, serialized counters.
// The earlier KV counters were eventually consistent (stale reads) and never reached their limit in production.
// Fail-closed: if the limiter cannot be reached, the request is refused with 503 limiter_unavailable.
async function svLimiter(env, op, payload) {
  try {
    const ns = env.SV_LIMITER;
    if (!ns || typeof ns.idFromName !== 'function') return null;
    const stub = ns.get(ns.idFromName(SV_LIMITER_NAME));
    let timer;
    const to = new Promise((_, rej) => { timer = setTimeout(() => rej(new Error('limiter timeout')), SV_LIMITER_TIMEOUT_MS); });
    try {
      const r = await Promise.race([stub.fetch('https://sv-limiter/' + op, { method: 'POST', body: JSON.stringify(payload) }), to]);
      if (!r || !r.ok) return null;
      return await r.json();
    } finally { clearTimeout(timer); }
  } catch (e) { return null; }
}
// Order: config 503 -> Origin 403 -> session 401 -> permission 403 -> rate limit 429. First failure wins.
async function svRequireVerifier(request, url, env, permission) {
  const cfg = svConfig(env);
  if (!cfg) return { resp: svErr(503, 'not_configured') };
  if (!svOriginOk(request, url)) return { resp: svErr(403, 'forbidden') };
  const acct = await svVerifyToken(env, svGetCookie(request, SV_COOKIE), cfg.accounts);
  if (!acct) return { resp: svErr(401, 'unauthenticated') };
  if (SV_ROLES[acct.role].indexOf(permission) < 0) return { resp: svErr(403, 'forbidden') };
  const ip = svClientIp(request);
  const rl = await svLimiter(env, 'take', { ttl: SV_WRITE_TTL, keys: [{ k: `w:id:${acct.id}`, limit: SV_WRITE_LIMIT_ID }, { k: `w:ip:${ip}`, limit: SV_WRITE_LIMIT_IP }] });
  if (!rl) return { resp: svErr(503, 'limiter_unavailable') };
  if (!rl.ok) return { resp: svErr(429, 'rate_limited') };
  return { verifier: acct };
}

// ── Body + validation ───────────────────────────────────────────────────
async function svReadJson(request, cap) {
  const ct = (request.headers.get('Content-Type') || '').trim().toLowerCase();
  if (!/^application\/json(\s*;\s*charset=utf-8)?$/.test(ct)) return { err: ['bad_content_type', 400] };
  let total = 0; const chunks = [];
  if (request.body) {
    const reader = request.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > cap) { try { await reader.cancel(); } catch (e) {} return { err: ['body_too_large', 413] }; }   // Content-Length is not trusted
      chunks.push(value);
    }
  }
  const all = new Uint8Array(total); let o = 0;
  for (const c of chunks) { all.set(c, o); o += c.length; }
  let obj;
  try { obj = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(all)); } catch (e) { return { err: ['malformed_json', 400] }; }
  if (obj === null || typeof obj !== 'object' || Array.isArray(obj)) return { err: ['malformed_json', 400] };
  return { body: obj };
}
const SV_CTRL = /[\u0000-\u001F\u007F-\u009F]/;
const SV_INVISIBLE = /[­​-‏‪-‮⁠-⁤⁦-⁩﻿]/;
const SV_NAME_OK = /^[\p{L}\p{N} .,\-_/+()&%#']+$/u;
function svNormName(raw) {
  if (typeof raw !== 'string') return null;
  if (SV_CTRL.test(raw) || SV_INVISIBLE.test(raw)) return null;
  const n = raw.normalize('NFC').trim().replace(/\s+/g, ' ');
  const len = [...n].length;
  if (len < 2 || len > 100) return null;
  if (!SV_NAME_OK.test(n)) return null;
  if (/^[=+\-@]/.test(n)) return null;                      // spreadsheet formula injection
  return n;
}
function svText(raw, max) {
  if (typeof raw !== 'string') return null;
  if (SV_CTRL.test(raw) || SV_INVISIBLE.test(raw)) return null;
  const n = raw.normalize('NFC').trim().replace(/\s+/g, ' ');
  const len = [...n].length;
  if (len < 1 || len > max) return null;
  if (!SV_NAME_OK.test(n)) return null;
  if (/^[=+\-@]/.test(n)) return null;
  return n;
}
function svPktDay(ms) { return Math.floor((ms + 5 * 3600000) / 86400000); }
function svIsoDay(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(typeof iso === 'string' ? iso : '');
  if (!m) return null;
  const t = Date.UTC(+m[1], +m[2] - 1, +m[3]), d = new Date(t);
  if (d.getUTCFullYear() !== +m[1] || d.getUTCMonth() !== +m[2] - 1 || d.getUTCDate() !== +m[3]) return null;
  return Math.floor(t / 86400000);
}
function svValidate(op, body) {
  const base = op === 'solar-upsert' ? ['category', 'name', 'price', 'unit'] : ['category', 'name'];
  const full = op === 'solar-upsert' && Object.prototype.hasOwnProperty.call(body, 'brand');
  const allowed = full ? base.concat(SV_REC_FIELDS) : base;
  const need = allowed.slice();
  const cleanup = op === 'solar-delete' && Object.prototype.hasOwnProperty.call(body, 'cleanup');   // deliberate delete of a modified/incomplete row
  if (cleanup) allowed.push('cleanup');
  for (const k of need) if (!Object.prototype.hasOwnProperty.call(body, k)) return { err: ['missing_field', 400] };
  for (const k of Object.keys(body)) if (allowed.indexOf(k) < 0) return { err: ['unexpected_field', 400] };
  if (typeof body.category !== 'string' || SV_CATEGORIES.indexOf(body.category) < 0) return { err: ['bad_category', 400] };
  const name = svNormName(body.name);
  if (name === null) return { err: ['bad_name', 400] };
  const v = { category: body.category, name };
  if (cleanup) { if (body.cleanup !== true) return { err: ['bad_cleanup', 400] }; v.cleanup = true; }
  if (op === 'solar-upsert') {
    const p = body.price;
    if (typeof p !== 'number' || !isFinite(p) || p < 1 || p > 10000000 || Math.round(p * 100) / 100 !== p) return { err: ['bad_price', 400] };
    if (typeof body.unit !== 'string' || SV_UNITS.indexOf(body.unit) < 0) return { err: ['bad_unit', 400] };
    v.price = p; v.unit = body.unit;
    if (full) {
      const brand = svText(body.brand, 50), model = svText(body.model, 80), specs = svText(body.specs, 120), source = svText(body.source, 160);
      if (brand === null) return { err: ['bad_brand', 400] };
      if (model === null) return { err: ['bad_model', 400] };
      if (specs === null) return { err: ['bad_specs', 400] };
      if (source === null) return { err: ['bad_source', 400] };
      const sc = body.sourceCount;
      if (typeof sc !== 'number' || !Number.isInteger(sc) || sc < 1 || sc > 5) return { err: ['bad_source_count', 400] };
      const day = svIsoDay(body.lastVerified);
      if (day === null) return { err: ['bad_last_verified', 400] };
      const age = svPktDay(Date.now()) - day;
      if (age < 0) return { err: ['future_last_verified', 400] };
      if (age > SV_MAX_AGE_DAYS) return { err: ['stale_last_verified', 400] };
      if (body.status !== 'verified') return { err: ['bad_status', 400] };           // incomplete/unverified records are never written through this route
      if (typeof body.gstTreatment !== 'string' || SV_GST.indexOf(body.gstTreatment) < 0) return { err: ['bad_gst_treatment', 400] };
      Object.assign(v, { brand, model, specs, source, sourceCount: sc, lastVerified: body.lastVerified, status: 'verified', gstTreatment: body.gstTreatment });
    }
  }
  return { value: v };
}
// Edit: the full evidence record, plus which record was loaded and whether the evidence was checked again.
const SV_EDIT_FIELDS = ['originalCategory', 'expectRev', 'reverified'];
function svValidateEdit(body) {
  if (!body || typeof body !== 'object') return { err: ['malformed_json', 400] };
  for (const k of SV_EDIT_FIELDS.concat(SV_REC_FIELDS)) if (!Object.prototype.hasOwnProperty.call(body, k)) return { err: ['missing_field', 400] };
  const rest = Object.assign({}, body); for (const k of SV_EDIT_FIELDS) delete rest[k];
  const r = svValidate('solar-upsert', rest);
  if (r.err) return r;
  if (SV_CATEGORIES.indexOf(body.originalCategory) < 0) return { err: ['bad_category', 400] };
  if (typeof body.expectRev !== 'string' || !SV_REV_RE.test(body.expectRev)) return { err: ['bad_revision', 400] };
  if (typeof body.reverified !== 'boolean') return { err: ['bad_reverified', 400] };
  return { value: Object.assign(r.value, { originalCategory: body.originalCategory, expectRev: body.expectRev, reverified: body.reverified }) };
}
// Current Sheet rows with evidence (authenticated read). null = could not be read; callers must not guess.
async function svReadRows(env, why) {
  try {
    const r = await fetch(env.APPS_SCRIPT_URL, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ secret: env.FUEL_API_SECRET, action: 'solar-read-v2' }), signal: AbortSignal.timeout(SV_LOOKUP_TIMEOUT_MS) });
    const d = JSON.parse(await r.text());
    if (why) why.reply = d;
    return d && d.ok === true && d.solarSchema === SOLAR_SCHEMA && Array.isArray(d.items) ? d.items : null;
  } catch (e) { return null; }
}
// Same record identity as the Apps Script (solarKeyPart_): Unicode forms, invisible characters, repeated spaces and case do not matter.
const svKeyPart = (v) => String(v == null ? '' : v).normalize('NFKC').replace(/[\u00ad\u200b-\u200f\u2060\ufeff]/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
const svSame = (i, category, name) => !!i && svKeyPart(i.category) === svKeyPart(category) && svKeyPart(i.name) === svKeyPart(name);
// Revision token: a hash of everything a person can change in a row. Any change (editor or hand edit in the Sheet) gives a new token.
const SV_REV_RE = /^[0-9a-f]{64}$/;
const SV_REV_FIELDS = ['category', 'name', 'price', 'unit', 'brand', 'model', 'specs', 'source', 'sourceCount', 'lastVerified', 'gstTreatment', 'status'];
const svRev = (i) => svSha256Hex(JSON.stringify(SV_REV_FIELDS.map((k) => String(i[k] == null ? '' : i[k]))));
// True when the row already holds exactly what this request wants to save (a retry of a save that did land).
const svHolds = (i, v) => i.status === 'verified' && Number(i.price) === v.price &&
  ['unit', 'brand', 'model', 'specs', 'source', 'sourceCount', 'lastVerified', 'gstTreatment'].every((k) => String(i[k] == null ? '' : i[k]) === String(v[k]));
// True when an Add New asks for what the row already holds. A four-field (legacy) add matches only an unverified row without evidence.
const svUnchanged = (i, v) => v.brand ? svHolds(i, v) : !i.status && !i.brand && Number(i.price) === v.price && String(i.unit) === v.unit;
// Rules for an edit, judged against the rows as they are now (call while holding the write lock). The item name is the record ID.
async function svEditCheck(rows, v) {
  const hit = rows.filter((i) => svSame(i, v.originalCategory, v.name));
  const moved = v.category !== v.originalCategory;
  const target = moved ? rows.filter((i) => svSame(i, v.category, v.name)) : [];
  // Resuming a category move that stopped half way: the new row already holds exactly this record.
  const resumed = moved && target.length === 1 && svHolds(target[0], v);
  if (resumed && !hit.length) return { done: true };
  if (!hit.length) return { err: 'record_not_found' };
  if (hit.length > 1 || (moved && target.length && !resumed)) return { err: 'duplicate_record' };
  const old = hit[0];
  if ((await svRev(old)) !== v.expectRev && !(!moved && svHolds(old, v))) return { err: 'stale_record' };
  const changed = old.status !== 'verified' || moved || Number(old.price) !== v.price ||
    ['unit', 'brand', 'model', 'specs', 'source', 'sourceCount', 'lastVerified', 'gstTreatment'].some((k) => String(v[k]) !== String(old[k] == null ? '' : old[k]));
  if (changed && !v.reverified) return { err: 'reverification_required' };
  if (old.lastVerified && v.lastVerified < old.lastVerified) return { err: 'date_moved_back' };
  return { old, moved, resumed };
}
// Read the Sheet again after a delete: 'confirmed', 'still_present' or 'unavailable' (never guessed).
async function svDeleteReadback(env, v) {
  const rows = await svReadRows(env);
  return rows === null ? 'unavailable' : rows.some((i) => svSame(i, v.category, v.name)) ? 'still_present' : 'confirmed';
}
function svCheckHeaders(request) {
  const key = request.headers.get('Idempotency-Key');
  if (!key) return { err: ['missing_key', 400] };
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(key)) return { err: ['bad_key', 400] };
  const rt = request.headers.get('X-Request-Time');
  if (!rt || !/^[0-9]{10,16}$/.test(rt) || Math.abs(Date.now() - parseInt(rt, 10)) > SV_REQUEST_WINDOW_MS) return { err: ['stale_request', 400] };
  return { key: key.toLowerCase() };
}

// ── Audit (KV, additive keys only) ──────────────────────────────────────
async function svAuditPut(env, key, rec) { await env.LICENSE_KV.put(key, JSON.stringify(rec), { expirationTtl: 400 * 86400 }); }
async function svAuditFinalize(env, key, rec, outcome, upstreamStatus) {
  rec.outcome = outcome; rec.upstreamStatus = upstreamStatus; rec.finalizedAt = new Date().toISOString();
  for (let i = 0; i < 2; i++) { try { await svAuditPut(env, key, rec); return true; } catch (e) { /* retry once */ } }
  return false;
}
async function svLookupPrev(env, v) {
  try {
    const r = await fetch(env.APPS_SCRIPT_URL + '?type=solar', { method: 'GET', signal: AbortSignal.timeout(SV_LOOKUP_TIMEOUT_MS) });
    const d = JSON.parse(await r.text());
    if (!d || d.ok !== true || !Array.isArray(d.items)) return { prevPrice: null, prevLookup: 'unavailable' };
    const hit = d.items.find((i) => i && String(i.category).toLowerCase() === v.category.toLowerCase() && String(i.name).toLowerCase() === v.name.toLowerCase());
    if (!hit) return { prevPrice: null, prevLookup: 'not_found' };
    const n = Number(hit.price);
    return { prevPrice: isFinite(n) ? n : null, prevLookup: 'ok' };
  } catch (e) { return { prevPrice: null, prevLookup: 'unavailable' }; }
}
const SOLAR_SCHEMA = 2;   // must match SOLAR_SCHEMA_ in the Apps Script solar patch
const SOLAR_FRESH_MS = 60000, SOLAR_RETRY_MS = 15000;
const solarReadFailed = new WeakMap();   // per isolate, keyed by the KV binding: time of the last failed Sheet read
// After a write (or a possible write): copies of the Sheet read before this moment must not be served or re-cached,
// including one that an in-flight public read stores after the delete. Throws only if the delete fails.
async function svSolarDirty(env) {
  try { await env.LICENSE_KV.put('solar_written_at', String(Date.now()), { expirationTtl: 86400 }); } catch (e) {}
  await env.LICENSE_KV.delete('solar_prices');
}
async function solarWrittenAt(env) { try { return Number(await env.LICENSE_KV.get('solar_written_at')) || 0; } catch (e) { return 0; } }
function svUpstreamCode(msg) {
  const m = String(msg || '');
  const own = /^(duplicate_record|evidence_required|identity_conflict|unexpected_row_data|modified_row|cleanup_not_needed|signing_secret_missing|write_failed|readback_failed|write_not_verified|restore_failed|delete_failed|delete_unconfirmed|hold_unavailable|hold_not_cleared|row_moved|record_not_registered|record_not_removed)\b/.exec(m);
  if (own) return ['upstream_' + own[1], /^(write|readback|restore|delete|signing|hold|record)/.test(own[1]) ? 502 : 409];
  if (/^stale_record\b/.test(m)) return ['stale_record', 409];
  if (/^record_exists\b/.test(m)) return ['record_exists', 409];
  if (/busy|lock/i.test(m)) return ['upstream_busy', 503];
  if (/unauthori|secret|forbidden/i.test(m)) return ['upstream_unauthorized', 502];
  if (/tab .*not found|solar tab/i.test(m)) return ['upstream_sheet_unavailable', 502];
  return ['upstream_rejected', 502];
}

const SV_REVISION_REQUIRED = 'Kuch delete nahi hua. Page purana hai: page reload karein, phir Delete dobara dabayen.';
// ── Write handler (solar-upsert / solar-delete) ─────────────────────────
async function svHandleWrite(op, request, url, env) {
  if (request.method !== 'POST') return svJson(405, { ok: false, error: 'method_not_allowed' }, { Allow: 'POST' });
  const isSave = op !== 'solar-delete';   // solar-upsert and solar-edit
  const perm = isSave ? 'solar:update' : 'solar:delete';
  const gate = await svRequireVerifier(request, url, env, perm);
  if (gate.resp) return gate.resp;
  const verifier = gate.verifier;

  const rb = await svReadJson(request, isSave ? 2048 : 1024);
  if (rb.err) return svErr(rb.err[1], rb.err[0]);
  const hd = svCheckHeaders(request);
  if (hd.err) return svErr(hd.err[1], hd.err[0]);
  // Optional guards, taken out before the strict field check: createOnly (Add New) and expectRev (Delete).
  const body = rb.body && typeof rb.body === 'object' ? Object.assign({}, rb.body) : rb.body;
  const guard = {};
  if (op === 'solar-upsert' && body && Object.prototype.hasOwnProperty.call(body, 'createOnly')) {
    if (body.createOnly !== true) return svErr(400, 'bad_create_only');
    guard.createOnly = true; delete body.createOnly;
  }
  // /api/solar-update is add-only, with or without the flag: an old cached page or a direct call must never change an existing row.
  // Changes go through /api/solar-edit, which requires the revision the editor loaded.
  // Kept out of `guard` on purpose: guard is part of the payload hash, and a same-key retry must hash as it did before this rule.
  const addOnly = op === 'solar-upsert';
  // Every delete must name the revision of the row it was shown. There is no delete without one: not for a first attempt, a retry
  // or a lease re-entry. The message is a sentence because a page cached from before this rule prints an unknown error text as it is.
  if (op === 'solar-delete') {
    if (!body || typeof body !== 'object' || !Object.prototype.hasOwnProperty.call(body, 'expectRev')) return svErr(428, SV_REVISION_REQUIRED, { code: 'revision_required' });
    if (typeof body.expectRev !== 'string' || !SV_REV_RE.test(body.expectRev)) return svErr(400, 'bad_revision');
    guard.expectRev = body.expectRev; delete body.expectRev;
  }
  const vr = op === 'solar-edit' ? svValidateEdit(body) : svValidate(op, body);
  if (vr.err) return svErr(vr.err[1], vr.err[0]);
  const v = vr.value;

  if (!env.APPS_SCRIPT_URL || !env.FUEL_API_SECRET) return svErr(500, 'server_config_missing');

  const keyHash = await svSha256Hex(hd.key);
  const idemRef = keyHash.slice(0, 12);
  const payloadHash = await svSha256Hex(JSON.stringify({ op, category: v.category, name: v.name, price: isSave ? v.price : null, unit: isSave ? v.unit : null, ...(op === 'solar-edit' ? { edit: [v.originalCategory, v.expectRev, v.reverified] } : {}), ...guard, ...(v.cleanup ? { cleanup: true } : {}), ...(v.brand ? { rec: [v.brand, v.model, v.specs, v.source, v.sourceCount, v.lastVerified, v.status, v.gstTreatment] } : {}) }));
  const idemKey = `solar_idem:${verifier.id}:${keyHash}`;

  // Idempotency reservation: best-effort (KV has no compare-and-set); real safety is the idempotent Apps Script upsert.
  let existing = null;
  try { const raw = await env.LICENSE_KV.get(idemKey); if (raw) existing = JSON.parse(raw); } catch (e) { existing = null; }
  if (existing) {
    if (existing.payloadHash !== payloadHash) return svErr(409, 'key_conflict');
    const stale = existing.state === 'reserved' && (Date.now() - (existing.ts || 0)) > SV_RESERVE_STALE_MS;
    if (existing.state === 'done' || (existing.state === 'reserved' && !stale)) return svErr(409, 'duplicate_request', { state: existing.state, outcome: existing.outcome || null });
    // 'unknown' / 'failed' / stale 'reserved': a retry with the same key may run again (re-running an idempotent write is safe)
  }
  try { await env.LICENSE_KV.put(idemKey, JSON.stringify({ payloadHash, state: 'reserved', ts: Date.now() }), { expirationTtl: 86400 }); } catch (e) { /* best effort */ }
  const setIdem = async (state, outcome) => { try { await env.LICENSE_KV.put(idemKey, JSON.stringify({ payloadHash, state, outcome, ts: Date.now() }), { expirationTtl: 86400 }); } catch (e) {} };

  // One solar write at a time (Durable Object lease), so the row checked below cannot be changed by another editor before it is written.
  // The same request (same verifier and Idempotency-Key) may take its own lease again: that is a safe retry.
  const forget = async () => { try { if (existing) await env.LICENSE_KV.put(idemKey, JSON.stringify(existing), { expirationTtl: 86400 }); else await env.LICENSE_KV.delete(idemKey); } catch (e) {} };
  const lock = { name: 'solar-write', owner: `${verifier.id}:${keyHash}` };
  const got = await svLimiter(env, 'lock', Object.assign({ ttlMs: SV_LOCK_TTL_MS }, lock));
  if (!got || !got.ok) {
    await forget();
    return got ? svErr(409, 'write_in_progress', { retryable: true }) : svErr(503, 'limiter_unavailable');
  }
  let keepLock = false;   // set when the Sheet may still be writing: the lease then runs out by itself
  const run = async () => {
  // Fail-closed audit: intent record BEFORE the upstream call.
  const nowIso = new Date().toISOString();
  const auditKey = `solar_audit:${nowIso.replace(/[-:.TZ]/g, '')}:${idemRef}:${svBytesToHex(crypto.getRandomValues(new Uint8Array(3)))}`;
  const rec = { ts: nowIso, verifierId: verifier.id, verifierName: verifier.name, op, category: v.category, name: v.name,
    prevPrice: null, prevLookup: 'pending', newPrice: isSave ? v.price : null, unit: isSave ? v.unit : null,
    idemRef, payloadHash, outcome: 'pending', upstreamStatus: null };
  if (v.cleanup) rec.cleanup = true;
  if (v.brand) Object.assign(rec, { brand: v.brand, model: v.model, specs: v.specs, source: v.source, sourceCount: v.sourceCount, lastVerified: v.lastVerified, status: v.status, gstTreatment: v.gstTreatment });
  if (op === 'solar-edit') Object.assign(rec, { originalCategory: v.originalCategory, reverified: v.reverified });
  try { await svAuditPut(env, auditKey, rec); }
  catch (e) { await forget(); return svErr(503, 'audit_unavailable'); }
  // Previous price (read-only GET, bounded); recorded in the final audit record. Failure never blocks the edit.
  const prev = await svLookupPrev(env, op === 'solar-edit' ? { category: v.originalCategory, name: v.name } : v);
  rec.prevPrice = prev.prevPrice; rec.prevLookup = prev.prevLookup;

  // Always checked, also for a retry that still holds its lease: a lease does not prove that an earlier attempt wrote anything.
  // A retry passes only on what the Sheet shows (row already exactly as requested, row unchanged, or row already gone).
  if (addOnly || guard.expectRev) {
    let same = false;   // Add New of exactly what the row already holds: nothing is written again
    let gone = false;   // Delete of a row that is not there: nothing is sent to the script
    const why = {}, rows = await svReadRows(env, why);
    let err = rows === null ? 'read_failed' : null, errStatus = 0;
    // A failed read keeps the same code the write itself would have reported (outdated script, refused secret).
    const d = why.reply;
    if (err && d && typeof d === 'object') {
      if (d.solarSchema !== SOLAR_SCHEMA && !/busy|lock|unauthori|secret|forbidden/i.test(String(d.error || ''))) { err = 'upstream_script_outdated'; errStatus = 502; }
      else if (d.ok !== true) [err, errStatus] = svUpstreamCode(d.error);
    }
    if (!err) {
      const hit = rows.filter((i) => svSame(i, v.category, v.name));
      if (addOnly && hit.length > 1) err = 'duplicate_record';
      else if (addOnly && hit.length) { if (svUnchanged(hit[0], v)) same = true; else err = 'record_exists'; }
      // Delete: exactly one row, unchanged since it was shown. The script deletes by name, so two rows of one name are never guessed between.
      if (op === 'solar-delete') {
        if (!hit.length) gone = true;
        else if (hit.length > 1) err = 'duplicate_record';
        else if ((await svRev(hit[0])) !== guard.expectRev) err = 'stale_record';
      }
    }
    if (err) {
      if (got.resumed) keepLock = true;   // an earlier attempt may still be writing: a refused retry does not release its lease
      await setIdem('failed', err);
      const fin = await svAuditFinalize(env, auditKey, rec, 'rejected', err);
      return svErr(errStatus || (err === 'read_failed' ? 502 : 409), err, { retryable: err === 'read_failed' || err === 'upstream_busy', auditFinalized: fin, ref: idemRef });
    }
    if (gone) {
      try { await svSolarDirty(env); } catch (e) {}
      await setIdem('done', 'already_applied');
      const fin = await svAuditFinalize(env, auditKey, rec, 'already_applied', 'not_found');
      return svJson(200, { ok: true, status: 'already_applied', auditFinalized: fin, ref: idemRef });
    }
    if (same) {
      try { await svSolarDirty(env); } catch (e) {}
      await setIdem('done', 'already_applied');
      const fin = await svAuditFinalize(env, auditKey, rec, 'already_applied', 'found_complete');
      return svJson(200, { ok: true, status: 'already_applied', verified: !!v.brand, auditFinalized: fin, ref: idemRef });
    }
  }

  // Edit: check the row as it is now. Nothing is written unless it is still the row the editor loaded.
  let edit = null;
  if (op === 'solar-edit') {
    const rows = await svReadRows(env);
    edit = rows === null ? { err: 'read_failed' } : await svEditCheck(rows, v);
    if (!edit.err && edit.moved && SV_ROLES[verifier.role].indexOf('solar:delete') < 0) edit = { err: 'category_move_forbidden' };
    if (edit.err) {
      await setIdem('failed', edit.err);
      const fin = await svAuditFinalize(env, auditKey, rec, 'rejected', edit.err);
      return svErr(edit.err === 'read_failed' ? 502 : edit.err === 'category_move_forbidden' ? 403 : 409, edit.err, { retryable: edit.err === 'read_failed', auditFinalized: fin, ref: idemRef });
    }
    if (edit.done) {
      await setIdem('done', 'already_applied');
      const fin = await svAuditFinalize(env, auditKey, rec, 'already_applied', 'found_complete');
      return svJson(200, { ok: true, status: 'already_applied', auditFinalized: fin, ref: idemRef });
    }
    const o = edit.old;   // full before-values
    rec.previous = { category: o.category, price: o.price, unit: o.unit, brand: o.brand, model: o.model, specs: o.specs, source: o.source, sourceCount: o.sourceCount, lastVerified: o.lastVerified, gstTreatment: o.gstTreatment, status: o.status || 'unverified' };
  }

  // Upstream call (shape unchanged: {secret, action, category, name, price, unit}).
  // '-v2' action names: a script without the current solar patch has no route for them and rejects the request before writing anything.
  const payload = { secret: env.FUEL_API_SECRET, action: (op === 'solar-edit' ? 'solar-upsert' : op) + '-v2', category: v.category, name: v.name };
  if (isSave) { payload.price = v.price; payload.unit = v.unit; }
  if (v.cleanup) payload.cleanup = true;
  // The script checks the revision again under its own lock (patch revision 12). An older script ignores the field.
  if (op === 'solar-delete') payload.expectRev = guard.expectRev;
  // Add New and Edit are guarded the same way. Edit sends the revision of the row as it was just read, so a same-key retry still passes.
  if (addOnly) payload.createOnly = true;
  if (edit && !edit.resumed) {
    payload.expectRev = await svRev(edit.old);
    if (edit.moved) payload.moveFrom = v.originalCategory;   // patch revision 13 moves the row in one write; an older script adds a new row
  }
  if (edit && !edit.resumed && (edit.old.brand || edit.old.model) && (edit.old.brand !== v.brand || edit.old.model !== v.model)) payload.identityChange = true;   // needs the one-line Apps Script update
  if (isSave && v.brand) Object.assign(payload, { brand: v.brand, model: v.model, specs: v.specs, source: v.source, sourceCount: v.sourceCount, lastVerified: v.lastVerified, status: v.status, gstTreatment: v.gstTreatment, verifiedBy: verifier.name });   // verifiedBy is always the logged-in account, never client-supplied
  let shData;
  try {
    const shResp = await fetch(env.APPS_SCRIPT_URL, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload), signal: AbortSignal.timeout(SV_UPSTREAM_TIMEOUT_MS) });
    const text = await shResp.text();
    try { shData = JSON.parse(text); } catch (pe) { shData = null; }
    if (!shData || typeof shData !== 'object') {
      try { await svSolarDirty(env); } catch (e2) {}
      await setIdem('failed', 'bad_response');
      const fin = await svAuditFinalize(env, auditKey, rec, 'rejected_upstream', 'bad_response');
      return svErr(502, 'upstream_bad_response', { auditFinalized: fin, ref: idemRef });
    }
  } catch (e) {
    keepLock = true;
    const timedOut = !!e && (e.name === 'TimeoutError' || e.name === 'AbortError');
    try { await svSolarDirty(env); } catch (e2) {}   // the write may have landed
    await setIdem('unknown', timedOut ? 'timeout_unknown' : 'upstream_unreachable');
    const fin = await svAuditFinalize(env, auditKey, rec, timedOut ? 'timeout_unknown' : 'upstream_unreachable', timedOut ? 'timeout' : 'network');
    return timedOut ? svErr(504, 'upstream_timeout', { retryable: true, auditFinalized: fin, ref: idemRef })
                    : svErr(502, 'upstream_unreachable', { retryable: true, auditFinalized: fin, ref: idemRef });
  }

  // Every reply from the current patch carries solarSchema 2. Without it the script is outdated (or failed before the solar handler).
  if (shData.solarSchema !== SOLAR_SCHEMA && (shData.ok === true || !/busy|lock|unauthori|secret|forbidden/i.test(String(shData.error || '')))) {
    try { await svSolarDirty(env); } catch (e) {}
    await setIdem('failed', 'script_outdated');
    const fin = await svAuditFinalize(env, auditKey, rec, 'rejected_upstream', 'script_outdated');
    return svErr(502, 'upstream_script_outdated', { retryable: false, auditFinalized: fin, ref: idemRef });
  }

  if (shData.ok !== true) {
    if (op === 'solar-delete' && /no item found/i.test(String(shData.error || shData.message || ''))) {
      // Cannot tell "already deleted" from "never existed" from this answer; decided here from the audit record only.
      await setIdem('done', 'already_applied');
      const fin = await svAuditFinalize(env, auditKey, rec, 'already_applied', 'not_found');
      return svJson(200, { ok: true, status: 'already_applied', auditFinalized: fin, ref: idemRef });
    }
    let [code, st] = svUpstreamCode(shData.error || shData.message);
    if (payload.identityChange && code === 'upstream_identity_conflict') code = 'identity_change_not_installed';
    // The script's own diagnostics go to the audit record only, never to the client.
    if (shData.originalError || shData.restoreError) rec.upstreamDetail = { cause: String(shData.cause || '').slice(0, 40), originalError: String(shData.originalError || '').slice(0, 200), restoreError: String(shData.restoreError || '').slice(0, 200), sheetRow: Number(shData.sheetRow) || null, quarantined: shData.quarantined === true, sheetState: String(shData.sheetState || '').slice(0, 20) };
    const unsure = code === 'upstream_restore_failed' || code === 'upstream_delete_unconfirmed' || code === 'upstream_hold_not_cleared' || code === 'upstream_record_not_registered';   // the Sheet may have changed
    if (unsure) { try { await svSolarDirty(env); } catch (e) {} }
    await setIdem(unsure ? 'unknown' : 'failed', unsure ? code : 'rejected_upstream');
    const fin = await svAuditFinalize(env, auditKey, rec, unsure ? code.replace('upstream_', '') : 'rejected_upstream', 'rejected');
    return svErr(st, code, { retryable: code === 'upstream_busy', auditFinalized: fin, ref: idemRef });
  }

  // An Apps Script without the v40 solar patch answers ok but drops the evidence fields: never report that as a verified save.
  if (isSave && v.brand && shData.evidence !== true) {
    let invalidated = true;
    try { await svSolarDirty(env); } catch (e) { invalidated = false; }
    await setIdem('failed', 'evidence_not_saved');
    const fin = await svAuditFinalize(env, auditKey, rec, 'evidence_not_saved', 'ok_without_evidence');
    return svErr(502, 'upstream_evidence_not_saved', { retryable: false, cacheInvalidated: invalidated, auditFinalized: fin, ref: idemRef });
  }

  // Write applied: invalidate the Worker cache (existing key, same call as before), then finalise the audit.
  let cacheInvalidated = true;
  try { await svSolarDirty(env); } catch (e) { cacheInvalidated = false; }
  // Category move: save in the new category, CONFIRM it by reading the Sheet, make sure the old row is still the one that was checked,
  // and only then remove the old row. Every other outcome keeps the old row and says so.
  if (op === 'solar-edit') rec.scriptRevChecked = shData.revChecked === true;
  if (edit && edit.moved && shData.moved === true) {   // moved in place by the script: confirm one row, in the new category, and none in the old
    const rows = await svReadRows(env);
    const added = rows ? rows.filter((i) => svSame(i, v.category, v.name)) : [];
    const problem = !rows || added.length !== 1 || !svHolds(added[0], v) ? 'new_row_unconfirmed' : rows.some((i) => svSame(i, v.originalCategory, v.name)) ? 'old_row_unconfirmed' : null;
    try { await svSolarDirty(env); } catch (e) { cacheInvalidated = false; }
    if (problem) {
      await setIdem('unknown', 'category_move_incomplete');
      const fin = await svAuditFinalize(env, auditKey, rec, 'category_move_incomplete', problem);
      return svErr(502, 'category_move_incomplete', { retryable: true, reason: problem, auditFinalized: fin, ref: idemRef });
    }
  } else if (edit && edit.moved) {
    let problem = null;
    const rows = await svReadRows(env);
    const added = rows ? rows.filter((i) => svSame(i, v.category, v.name)) : [];
    const olds = rows ? rows.filter((i) => svSame(i, v.originalCategory, v.name)) : [];
    if (rows === null) problem = 'new_row_unconfirmed';
    else if (added.length !== 1 || !svHolds(added[0], v)) problem = 'new_row_unconfirmed';
    else if (olds.length !== 1 || (await svRev(olds[0])) !== (await svRev(edit.old))) problem = 'old_row_changed';
    else {
      try {
        const del = { secret: env.FUEL_API_SECRET, action: 'solar-delete-v2', category: v.originalCategory, name: v.name, expectRev: await svRev(olds[0]), ...(edit.old.status === 'modified' || edit.old.status === 'incomplete' ? { cleanup: true } : {}) };
        const d = JSON.parse(await (await fetch(env.APPS_SCRIPT_URL, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(del), signal: AbortSignal.timeout(SV_UPSTREAM_TIMEOUT_MS) })).text());
        const after = await svReadRows(env);
        if (after === null) problem = 'old_row_unconfirmed';
        else if (after.filter((i) => svSame(i, v.category, v.name)).length !== 1) problem = 'new_row_unconfirmed';
        else if (after.some((i) => svSame(i, v.originalCategory, v.name))) problem = d.ok === true ? 'old_row_unconfirmed' : 'old_row_not_removed';
      } catch (e) { problem = 'old_row_unconfirmed'; keepLock = true; }
    }
    try { await svSolarDirty(env); } catch (e) { cacheInvalidated = false; }
    if (problem) {
      await setIdem('unknown', 'category_move_incomplete');
      const fin = await svAuditFinalize(env, auditKey, rec, 'category_move_incomplete', problem);
      return svErr(502, 'category_move_incomplete', { retryable: true, reason: problem, auditFinalized: fin, ref: idemRef });
    }
  }
  let readback;
  if (op === 'solar-delete') {
    rec.scriptRevChecked = shData.revChecked === true;   // false: only the Worker's own check guarded this delete
    readback = await svDeleteReadback(env, v);
    rec.readback = readback;
    if (readback === 'still_present') {
      await setIdem('unknown', 'delete_unconfirmed');
      const fin = await svAuditFinalize(env, auditKey, rec, 'delete_unconfirmed', 'ok_but_row_present');
      return svErr(502, 'upstream_delete_unconfirmed', { retryable: false, auditFinalized: fin, ref: idemRef });
    }
  }
  await setIdem('done', cacheInvalidated ? 'ok' : 'cache_invalidation_failed');
  const fin = await svAuditFinalize(env, auditKey, rec, cacheInvalidated ? 'ok' : 'cache_invalidation_failed', 'ok');
  return svJson(200, { ok: true, status: typeof shData.status === 'string' ? shData.status.slice(0, 40) : 'ok', verified: !!v.brand, cacheInvalidated, ...(readback ? { readback, scriptRevChecked: rec.scriptRevChecked } : {}), auditFinalized: fin, ref: idemRef });
  };
  try { return await run(); }
  finally { if (!keepLock) await svLimiter(env, 'unlock', lock); }
}

// ── Login / logout / session ────────────────────────────────────────────
async function svHandleLogin(request, url, env) {
  if (request.method !== 'POST') return svJson(405, { ok: false, error: 'method_not_allowed' }, { Allow: 'POST' });
  const cfg = svConfig(env);
  if (!cfg) return svErr(503, 'not_configured');
  if (!svOriginOk(request, url)) return svErr(403, 'forbidden');
  const ip = svClientIp(request);
  const rb = await svReadJson(request, 1024);
  if (rb.err) return svErr(rb.err[1], rb.err[0]);
  const b = rb.body, keys = Object.keys(b);
  if (keys.length !== 2 || keys.indexOf('id') < 0 || keys.indexOf('password') < 0) return svErr(400, 'bad_request');
  if (typeof b.id !== 'string' || typeof b.password !== 'string' || b.password.length < 1 || b.password.length > 256 || b.id.length > 64) return svErr(400, 'bad_request');
  const idOk = /^[a-z0-9-]{3,32}$/.test(b.id);
  // Reserve the attempt atomically BEFORE the (slow) password check, so parallel guesses cannot all slip under the limit.
  const lkeys = [{ k: `l:ip:${ip}`, limit: SV_LOGIN_LIMIT_IP }]; if (idOk) lkeys.push({ k: `l:id:${b.id}`, limit: SV_LOGIN_LIMIT_ID });
  const rl = await svLimiter(env, 'take', { ttl: SV_LOGIN_TTL, keys: lkeys });
  if (!rl) return svErr(503, 'limiter_unavailable');
  if (!rl.ok) return svErr(429, 'rate_limited');
  const acct = idOk ? cfg.accounts.get(b.id) : null;
  const first = cfg.accounts.values().next().value;
  const salt = acct ? acct.salt : new Uint8Array(16).fill(7);
  const iters = acct ? acct.iterations : first.iterations;          // same-cost dummy work for unknown ids
  const derived = await svPbkdf2(b.password, salt, iters);
  const match = svEqBytes(derived, acct ? acct.hash : new Uint8Array(32));
  if (!acct || !match) return svErr(401, 'invalid_credentials');
  await svLimiter(env, 'reset', { keys: lkeys.map((x) => x.k) });     // success clears this id's and IP's attempt counters (best effort)
  const t = await svMakeToken(env, acct);
  return svJson(200, { ok: true, id: acct.id, name: acct.name, role: acct.role, permissions: SV_ROLES[acct.role], expiresAt: t.expiry },
    { 'Set-Cookie': `${SV_COOKIE}=${t.token}; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=${SV_SESSION_MS / 1000}` });
}
async function svHandleLogout(request, url, env) {
  if (request.method !== 'POST') return svJson(405, { ok: false, error: 'method_not_allowed' }, { Allow: 'POST' });
  if (!svOriginOk(request, url)) return svErr(403, 'forbidden');
  return svJson(200, { ok: true }, { 'Set-Cookie': `${SV_COOKIE}=; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=0` });
}
async function svHandleSession(request, url, env) {
  if (request.method !== 'GET') return svJson(405, { ok: false, error: 'method_not_allowed' }, { Allow: 'GET' });
  const cfg = svConfig(env);
  if (!cfg) return svErr(503, 'not_configured');
  const sfs = request.headers.get('Sec-Fetch-Site');
  if (sfs && sfs !== 'same-origin') return svErr(403, 'forbidden');
  const o = request.headers.get('Origin');
  if (o && o !== url.origin) return svErr(403, 'forbidden');
  const acct = await svVerifyToken(env, svGetCookie(request, SV_COOKIE), cfg.accounts);
  if (!acct) return svErr(401, 'unauthenticated');
  return svJson(200, { ok: true, id: acct.id, name: acct.name, role: acct.role, permissions: SV_ROLES[acct.role] });   // a hint only; every write re-checks
}

// Durable Object: strongly consistent fixed-window counters. One named instance serves all keys.
// take: all-or-nothing across the given keys (a denied request consumes nothing). reset: clear keys. alarm: purge expired rows.
export class SvLimiter {
  constructor(state, env) { this.state = state; this.env = env; }
  async fetch(request) {
    const op = new URL(request.url).pathname.replace(/^\//, '');
    let b; try { b = JSON.parse(await request.text()); } catch (e) { return new Response('bad', { status: 400 }); }
    if (op === 'run-exec') return smExecOp(this.env, b);   // the collection itself (parsing runs in this object, not in the Worker)
    if (op.startsWith('run-')) return smRunOp(this.state, this.env, op.slice(4), b);   // Solar market run lock (separate named instance)
    if (op === 'lock' || op === 'unlock') {   // lease used to serialise solar writes; stored under 'l:', apart from the counters
      if (!b || typeof b.name !== 'string' || !b.name || b.name.length > 60 || typeof b.owner !== 'string' || !b.owner || b.owner.length > 120) return new Response('bad', { status: 400 });
      if (op === 'lock' && !(Number.isInteger(b.ttlMs) && b.ttlMs >= 1000 && b.ttlMs <= 600000)) return new Response('bad', { status: 400 });
      return this.state.blockConcurrencyWhile(async () => {
        const st = this.state.storage, key = 'l:' + b.name, cur = await st.get(key), now = Date.now();
        const live = cur && cur.exp > now, mine = !live || cur.owner === b.owner;
        if (mine && op === 'lock') await st.put(key, { owner: b.owner, exp: now + b.ttlMs });
        if (op === 'unlock' && cur && cur.owner === b.owner) await st.delete(key);
        return new Response(JSON.stringify({ ok: mine, resumed: !!(live && mine) }), { headers: { 'Content-Type': 'application/json' } });
      });
    }
    if (!b || !Array.isArray(b.keys) || b.keys.length < 1 || b.keys.length > 4) return new Response('bad', { status: 400 });
    for (const x of b.keys) { const k = typeof x === 'string' ? x : x && x.k; if (typeof k !== 'string' || k.length < 1 || k.length > 120) return new Response('bad', { status: 400 }); }
    const json = (o) => new Response(JSON.stringify(o), { headers: { 'Content-Type': 'application/json' } });
    if (op === 'reset') {
      return this.state.blockConcurrencyWhile(async () => { for (const k of b.keys) await this.state.storage.delete('c:' + k); return json({ ok: true }); });
    }
    if (op !== 'take') return new Response('bad', { status: 404 });
    const ttl = b.ttl;
    if (!Number.isInteger(ttl) || ttl < 1 || ttl > 3600) return new Response('bad', { status: 400 });
    for (const x of b.keys) if (!x || !Number.isInteger(x.limit) || x.limit < 1 || x.limit > 1000) return new Response('bad', { status: 400 });
    return this.state.blockConcurrencyWhile(async () => {
      const st = this.state.storage, now = Date.now(), rows = [];
      for (const x of b.keys) {
        const cur = await st.get('c:' + x.k), live = cur && cur.exp > now ? cur : null;
        if (live && live.n >= x.limit) return json({ ok: false, retryAfter: Math.max(1, Math.ceil((live.exp - now) / 1000)) });
        rows.push({ k: x.k, n: live ? live.n : 0, exp: live ? live.exp : now + ttl * 1000 });
      }
      for (const r of rows) await st.put('c:' + r.k, { n: r.n + 1, exp: r.exp });
      try { if ((await st.getAlarm()) == null) await st.setAlarm(now + ttl * 1000 + 1000); } catch (e) { /* purge is housekeeping only; expiry is checked on every read */ }
      return json({ ok: true });
    });
  }
  async alarm() {
    const st = this.state.storage, now = Date.now(); let next = 0;
    const all = await st.list({ prefix: 'c:' });
    for (const [k, v] of all) { if (!v || v.exp <= now) await st.delete(k); else if (!next || v.exp < next) next = v.exp; }
    if (next) await st.setAlarm(next + 1000);
  }
}
// ==== SOLAR_VERIFIER END ====

const __siteWorker = {
  async fetch(request, env, ctx) {
    // ── Load secrets from Cloudflare Secrets bindings ──────────────────────
    // These are never hard-coded here; set them in the Cloudflare dashboard
    // under Settings → Environment variables → Secrets.
    // Load password: KV override (set via recovery flow) takes priority over env secret
    ADMIN_PASS              = env.ADMIN_PASS              ?? "";
    RECOVERY_CODE           = env.RECOVERY_CODE          ?? "";
    RESEND_API_KEY          = env.RESEND_API_KEY          ?? "";
    RECOVERY_EMAIL          = env.RECOVERY_EMAIL          ?? "";
    SESSION_SECRET          = env.SESSION_SECRET          ?? "";
    LICENSE_SECRET          = env.LICENSE_SECRET          ?? "";
    ED25519_PRIVATE_KEY_HEX = env.ED25519_PRIVATE_KEY_HEX ?? "";
    GITHUB_TOKEN            = env.GITHUB_TOKEN            ?? "";
    // Reset the Ed25519 key cache whenever the env binding changes
    // (new deployment with rotated key) — forces fresh importKey().
    _ed25519PrivateKeyCache = null;

    const url = new URL(request.url);

    // v53: Fast pass-through for static assets — with run_worker_first=true the Worker
    // runs for every request, so we immediately hand off static files (CSS, JS, images,
    // fonts, etc.) to env.ASSETS without any further processing.  Admin paths are
    // explicitly excluded so the auth gate below always fires for them.
    const _p = url.pathname;
    const _isAdmin = _p === "/admin" || _p === "/admin.html";
    const _isDashboard = _p === "/dashboard" || _p === "/dashboard.html";
    if (!_isAdmin && !_isDashboard && /\.(?:css|js|mjs|map|png|jpe?g|gif|webp|svg|ico|woff2?|ttf|otf|eot|pdf|zip|exe|txt|xml|json|webmanifest)$/i.test(_p)) {
      return env.ASSETS.fetch(request);
    }

    // Local badge SVGs — served inline from Worker so no ASSETS/CORS issues
    const BADGE_SVGS = {
      "launchnest": `<svg xmlns="http://www.w3.org/2000/svg" width="210" height="44" viewBox="0 0 210 44"><rect width="210" height="44" rx="8" fill="#0f172a"/><circle cx="22" cy="22" r="13" fill="#f97316"/><polygon points="22,12 17,24 20,24 20,32 24,32 24,24 27,24" fill="#ffffff"/><text x="43" y="15" font-family="Arial,Helvetica,sans-serif" font-size="8.5" font-weight="700" fill="rgba(255,255,255,0.65)" letter-spacing="0.9">FEATURED ON</text><text x="43" y="32" font-family="Arial,Helvetica,sans-serif" font-size="15" font-weight="800" fill="#ffffff">LaunchNest</text></svg>`,
      "lookingfortools": `<svg xmlns="http://www.w3.org/2000/svg" width="230" height="44" viewBox="0 0 230 44"><rect width="230" height="44" rx="8" fill="#f97316"/><circle cx="22" cy="22" r="13" fill="rgba(255,255,255,0.2)"/><circle cx="20" cy="20" r="6" fill="none" stroke="#ffffff" stroke-width="2.5"/><line x1="25" y1="25" x2="31" y2="31" stroke="#ffffff" stroke-width="3" stroke-linecap="round"/><text x="43" y="15" font-family="Arial,Helvetica,sans-serif" font-size="8.5" font-weight="700" fill="rgba(255,255,255,0.65)" letter-spacing="0.9">FEATURED ON</text><text x="43" y="32" font-family="Arial,Helvetica,sans-serif" font-size="14" font-weight="800" fill="#ffffff">Looking For Tools</text></svg>`,
      "shiplaunch": `<svg xmlns="http://www.w3.org/2000/svg" width="205" height="44" viewBox="0 0 205 44"><rect width="205" height="44" rx="8" fill="#dc2626"/><circle cx="22" cy="22" r="13" fill="rgba(255,255,255,0.2)"/><ellipse cx="22" cy="19" rx="4" ry="7" fill="#ffffff"/><polygon points="18,23 13,31 22,27" fill="#ffffff"/><polygon points="26,23 31,31 22,27" fill="#ffffff"/><circle cx="22" cy="19" r="2" fill="#dc2626"/><text x="43" y="15" font-family="Arial,Helvetica,sans-serif" font-size="8.5" font-weight="700" fill="rgba(255,255,255,0.65)" letter-spacing="0.9">FEATURED ON</text><text x="43" y="32" font-family="Arial,Helvetica,sans-serif" font-size="15" font-weight="800" fill="#ffffff">Ship Launch</text></svg>`,
      "peerpush": `<svg xmlns="http://www.w3.org/2000/svg" width="195" height="44" viewBox="0 0 195 44"><rect width="195" height="44" rx="8" fill="#7c3aed"/><circle cx="22" cy="22" r="13" fill="rgba(255,255,255,0.2)"/><circle cx="17" cy="18" r="4" fill="#ffffff"/><circle cx="27" cy="18" r="4" fill="#ffffff"/><path d="M10,30 Q17,24 24,30" stroke="#ffffff" stroke-width="2.5" fill="none" stroke-linecap="round"/><path d="M20,30 Q27,24 34,30" stroke="#ffffff" stroke-width="2.5" fill="none" stroke-linecap="round"/><text x="43" y="15" font-family="Arial,Helvetica,sans-serif" font-size="8.5" font-weight="700" fill="rgba(255,255,255,0.65)" letter-spacing="0.9">FEATURED ON</text><text x="43" y="32" font-family="Arial,Helvetica,sans-serif" font-size="15" font-weight="800" fill="#ffffff">PeerPush</text></svg>`,
      "indieneed": `<svg xmlns="http://www.w3.org/2000/svg" width="195" height="44" viewBox="0 0 195 44"><rect width="195" height="44" rx="8" fill="#059669"/><circle cx="22" cy="22" r="13" fill="rgba(255,255,255,0.2)"/><ellipse cx="22" cy="18" rx="5.5" ry="6.5" fill="#ffffff"/><rect x="19.5" y="24" width="5" height="2.5" rx="0.5" fill="#ffffff"/><rect x="20.5" y="27" width="3" height="2" rx="0.5" fill="#ffffff"/><text x="43" y="15" font-family="Arial,Helvetica,sans-serif" font-size="8.5" font-weight="700" fill="rgba(255,255,255,0.65)" letter-spacing="0.9">LISTED ON</text><text x="43" y="32" font-family="Arial,Helvetica,sans-serif" font-size="15" font-weight="800" fill="#ffffff">IndieNeed</text></svg>`,
      "smolhunt": `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="44" viewBox="0 0 200 44"><rect width="200" height="44" rx="8" fill="#0ea5e9"/><circle cx="22" cy="22" r="13" fill="rgba(255,255,255,0.2)"/><circle cx="20" cy="20" r="6" fill="none" stroke="#ffffff" stroke-width="2.5"/><line x1="25" y1="25" x2="31" y2="31" stroke="#ffffff" stroke-width="3" stroke-linecap="round"/><text x="43" y="15" font-family="Arial,Helvetica,sans-serif" font-size="8.5" font-weight="700" fill="rgba(255,255,255,0.65)" letter-spacing="0.9">FEATURED ON</text><text x="43" y="32" font-family="Arial,Helvetica,sans-serif" font-size="15" font-weight="800" fill="#ffffff">SmolHunt</text></svg>`,
      "shipthing": `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="44" viewBox="0 0 200 44"><rect width="200" height="44" rx="8" fill="#0284c7"/><circle cx="22" cy="22" r="13" fill="rgba(255,255,255,0.2)"/><rect x="14" y="18" width="16" height="10" rx="2" fill="#ffffff"/><polygon points="14,22 10,28 32,28 28,22" fill="#ffffff"/><rect x="19" y="14" width="6" height="6" rx="1" fill="#ffffff"/><text x="43" y="15" font-family="Arial,Helvetica,sans-serif" font-size="8.5" font-weight="700" fill="rgba(255,255,255,0.65)" letter-spacing="0.9">FEATURED ON</text><text x="43" y="32" font-family="Arial,Helvetica,sans-serif" font-size="15" font-weight="800" fill="#ffffff">ShipThing</text></svg>`,
      "launch01": `<svg xmlns="http://www.w3.org/2000/svg" width="190" height="44" viewBox="0 0 190 44"><rect width="190" height="44" rx="8" fill="#ea580c"/><circle cx="22" cy="22" r="13" fill="rgba(255,255,255,0.2)"/><polygon points="24,11 16,24 21,24 20,33 28,20 23,20" fill="#ffffff"/><text x="43" y="15" font-family="Arial,Helvetica,sans-serif" font-size="8.5" font-weight="700" fill="rgba(255,255,255,0.65)" letter-spacing="0.9">FEATURED ON</text><text x="43" y="32" font-family="Arial,Helvetica,sans-serif" font-size="15" font-weight="800" fill="#ffffff">Launch01</text></svg>`,
      "makerhunt": `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="44" viewBox="0 0 200 44"><rect width="200" height="44" rx="8" fill="#9333ea"/><circle cx="22" cy="22" r="13" fill="rgba(255,255,255,0.2)"/><rect x="13" y="20" width="18" height="11" rx="2" fill="#ffffff"/><rect x="17" y="16" width="10" height="6" rx="2" fill="#ffffff"/><rect x="20" y="13" width="4" height="5" rx="1" fill="#ffffff"/><text x="43" y="15" font-family="Arial,Helvetica,sans-serif" font-size="8.5" font-weight="700" fill="rgba(255,255,255,0.65)" letter-spacing="0.9">FEATURED ON</text><text x="43" y="32" font-family="Arial,Helvetica,sans-serif" font-size="15" font-weight="800" fill="#ffffff">MakerHunt</text></svg>`,
      "directree": `<svg xmlns="http://www.w3.org/2000/svg" width="195" height="44" viewBox="0 0 195 44"><rect width="195" height="44" rx="8" fill="#16a34a"/><circle cx="22" cy="22" r="13" fill="rgba(255,255,255,0.2)"/><polygon points="22,11 15,21 29,21" fill="#ffffff"/><polygon points="22,17 13,28 31,28" fill="#ffffff"/><rect x="20" y="28" width="4" height="5" rx="1" fill="#ffffff"/><text x="43" y="15" font-family="Arial,Helvetica,sans-serif" font-size="8.5" font-weight="700" fill="rgba(255,255,255,0.65)" letter-spacing="0.9">VERIFIED ON</text><text x="43" y="32" font-family="Arial,Helvetica,sans-serif" font-size="15" font-weight="800" fill="#ffffff">Directree</text></svg>`,
      "smolsaas": `<svg xmlns="http://www.w3.org/2000/svg" width="195" height="44" viewBox="0 0 195 44"><rect width="195" height="44" rx="8" fill="#0891b2"/><circle cx="22" cy="22" r="13" fill="rgba(255,255,255,0.2)"/><rect x="13" y="19" width="18" height="13" rx="2" fill="#ffffff"/><path d="M18,19 L18,16 Q18,14 22,14 Q26,14 26,16 L26,19" fill="none" stroke="#ffffff" stroke-width="2.2"/><line x1="13" y1="25" x2="31" y2="25" stroke="#0891b2" stroke-width="1.5"/><text x="43" y="15" font-family="Arial,Helvetica,sans-serif" font-size="8.5" font-weight="700" fill="rgba(255,255,255,0.65)" letter-spacing="0.9">FEATURED ON</text><text x="43" y="32" font-family="Arial,Helvetica,sans-serif" font-size="15" font-weight="800" fill="#ffffff">SmolSaas</text></svg>`,
      "tinyhunt": `<svg xmlns="http://www.w3.org/2000/svg" width="195" height="44" viewBox="0 0 195 44"><rect width="195" height="44" rx="8" fill="#be185d"/><circle cx="22" cy="22" r="13" fill="rgba(255,255,255,0.2)"/><circle cx="20" cy="20" r="6" fill="none" stroke="#ffffff" stroke-width="2.5"/><line x1="25" y1="25" x2="31" y2="31" stroke="#ffffff" stroke-width="3" stroke-linecap="round"/><text x="43" y="15" font-family="Arial,Helvetica,sans-serif" font-size="8.5" font-weight="700" fill="rgba(255,255,255,0.65)" letter-spacing="0.9">FEATURED ON</text><text x="43" y="32" font-family="Arial,Helvetica,sans-serif" font-size="15" font-weight="800" fill="#ffffff">TinyHunt</text></svg>`,
      "startupscrolls": `<svg xmlns="http://www.w3.org/2000/svg" width="225" height="44" viewBox="0 0 225 44"><rect width="225" height="44" rx="8" fill="#b45309"/><circle cx="22" cy="22" r="13" fill="rgba(255,255,255,0.2)"/><rect x="14" y="12" width="16" height="20" rx="2" fill="#ffffff"/><line x1="17" y1="17" x2="27" y2="17" stroke="#b45309" stroke-width="1.5"/><line x1="17" y1="21" x2="27" y2="21" stroke="#b45309" stroke-width="1.5"/><line x1="17" y1="25" x2="23" y2="25" stroke="#b45309" stroke-width="1.5"/><text x="43" y="15" font-family="Arial,Helvetica,sans-serif" font-size="8.5" font-weight="700" fill="rgba(255,255,255,0.65)" letter-spacing="0.9">FEATURED ON</text><text x="43" y="32" font-family="Arial,Helvetica,sans-serif" font-size="13.5" font-weight="800" fill="#ffffff">StartupScrolls</text></svg>`,
      "supalaunch": `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="44" viewBox="0 0 200 44"><rect width="200" height="44" rx="8" fill="#0d9488"/><circle cx="22" cy="22" r="13" fill="rgba(255,255,255,0.2)"/><ellipse cx="22" cy="19" rx="4" ry="7" fill="#ffffff"/><polygon points="18,23 13,31 22,27" fill="#ffffff"/><polygon points="26,23 31,31 22,27" fill="#ffffff"/><circle cx="22" cy="19" r="2" fill="#0d9488"/><text x="43" y="15" font-family="Arial,Helvetica,sans-serif" font-size="8.5" font-weight="700" fill="rgba(255,255,255,0.65)" letter-spacing="0.9">FEATURED ON</text><text x="43" y="32" font-family="Arial,Helvetica,sans-serif" font-size="15" font-weight="800" fill="#ffffff">SupaLaunch</text></svg>`,
      "findtoptools": `<svg xmlns="http://www.w3.org/2000/svg" width="210" height="44" viewBox="0 0 210 44"><rect width="210" height="44" rx="8" fill="#ca8a04"/><circle cx="22" cy="22" r="13" fill="rgba(255,255,255,0.2)"/><path d="M15,27 Q15,14 22,14 Q29,14 29,27 Z" fill="#ffffff"/><path d="M15,16 Q11,16 11,21 Q11,25 16,25" fill="none" stroke="#ffffff" stroke-width="2"/><path d="M29,16 Q33,16 33,21 Q33,25 28,25" fill="none" stroke="#ffffff" stroke-width="2"/><rect x="19" y="27" width="6" height="2.5" rx="0.5" fill="#ffffff"/><rect x="17" y="30" width="10" height="2" rx="0.5" fill="#ffffff"/><text x="43" y="15" font-family="Arial,Helvetica,sans-serif" font-size="8.5" font-weight="700" fill="rgba(255,255,255,0.65)" letter-spacing="0.9">FEATURED ON</text><text x="43" y="32" font-family="Arial,Helvetica,sans-serif" font-size="14" font-weight="800" fill="#ffffff">FindTopTools</text></svg>`,
    };
    if (url.pathname.startsWith("/badges/") && url.pathname.endsWith(".svg")) {
      const name = url.pathname.replace("/badges/", "").replace(".svg", "");
      const svg = BADGE_SVGS[name];
      if (svg) {
        return new Response(svg, {
          status: 200,
          headers: { "Content-Type": "image/svg+xml", "Cache-Control": "public, max-age=604800" }
        });
      }
    }

    // SEO: send page requests to their final address in one 301 instead of a chain.
    // GET/HEAD only and never /api/; the older rules below still cover other requests.
    const finalUrl = canonicalPageUrl(url, request.method);
    if (finalUrl) return Response.redirect(finalUrl, 301);

    // v62: canonical redirect — www. and http:// → https://getoutreachnest.com
    if (url.hostname === "www.getoutreachnest.com" || url.protocol === "http:") {
      const canonical = "https://getoutreachnest.com" + url.pathname + url.search;
      return Response.redirect(canonical, 301);
    }
    // v62: /index.html → /
    if (url.pathname === "/index.html") {
      return Response.redirect("https://getoutreachnest.com/", 301);
    }

    // v53: redirect orphan page (in sitemap but no content) to canonical equivalent
    if (_p === "/blog/electrical-contractor-lead-generation") {
      return Response.redirect("https://getoutreachnest.com/blog/b2b-lead-generation-electrical-contractors", 301);
    }

    // v41: redirect .html duplicates to clean canonical URLs
    if (url.pathname === "/blog.html") { return Response.redirect("https://getoutreachnest.com/blog", 301); }
    if (url.pathname === "/services.html") { return Response.redirect("https://getoutreachnest.com/services", 301); }
    if (url.pathname === "/niches.html") { return Response.redirect("https://getoutreachnest.com/niches", 301); }
    if (url.pathname === "/contact.html") { return Response.redirect("https://getoutreachnest.com/contact", 301); }
    if (url.pathname === "/download.html") { return Response.redirect("https://getoutreachnest.com/download", 301); }

    // SEO: Cloudflare also answers on alternate ports (:8443 and others). Send page
    // requests to the clean address. /api/ and non-GET requests are left unchanged.
    if (url.hostname === "getoutreachnest.com" && url.port && !url.pathname.startsWith("/api/") &&
        (request.method === "GET" || request.method === "HEAD")) {
      return Response.redirect("https://getoutreachnest.com" + url.pathname + url.search, 301);
    }

    // v150: Direct serve for market.html and solar-calculator.html (no clean URL redirect needed)
    if (url.pathname === "/market.html" || url.pathname === "/solar-calculator.html" || url.pathname === "/marketplace.html") {
      const assetUrl = new URL(request.url);
      return env.ASSETS.fetch(new Request(assetUrl.toString(), { method: "GET", headers: request.headers }));
    }

    // V13.1: Explicit clean URL → .html file serving
    // Must come BEFORE HTML_PAGES block and BEFORE env.ASSETS.fetch()
    // This handles /download, /services, /niches, /contact, /blog
    // when Cloudflare Assets cannot auto-map clean URLs to .html files
    const CLEAN_URL_MAP = {
      "/download": "download.html",
      "/services": "services.html", 
      "/niches": "niches.html",
      "/contact": "contact.html",
    };
    if (CLEAN_URL_MAP[url.pathname] && request.method === "GET") {
      const fileUrl = new URL(request.url);
      fileUrl.pathname = "/" + CLEAN_URL_MAP[url.pathname];
      fileUrl.search = "";
      const fileResp = await env.ASSETS.fetch(new Request(fileUrl.toString(), {method: "GET"}));
      if (fileResp.ok) return fileResp;
    }

    // Databank config API — save/load settings server-side via KV
    // GET /api/databank-data — Data Bank rows from the "Getoutreachnest Finder" Google Sheet (shared "anyone with the link can view").
    // Replaces the retired api.getoutreachnest.com endpoint. Only the four niche tabs are served; edge-cached 5 min; read-only.
    if (url.pathname === "/api/databank-data" && request.method === "GET") {
      return await databankData(request, ctx);
    }

    // GET /api/databank-config — returns current config JSON
    if (url.pathname === "/api/databank-config" && request.method === "GET") {
      try {
        const cfg = await env.LICENSE_KV.get("databank_config");
        const DEFAULT_CFG = {
          cols: ["Domain","Niche","Category","DA","DR","Traffic","Emails","Phone","Country","Type","Status"],
          niches: [],
          pub_hash: "5e884898da28047151d0e56f8dc6292773603d0d6aabbdd62a11ef721d1542d8"
        };
        let parsed = cfg ? JSON.parse(cfg) : DEFAULT_CFG;
        // Sanitize niches: only keep values that match actual API sheet names
        // If niches contains unrecognized values, reset to [] (show all)
        const VALID_NICHES = ["Solar Sites","Electrical Contractors","Industrial Automation","Electronics Repair","GBOB Tracker","Publisher Inventory"];
        if (parsed.niches && parsed.niches.length > 0) {
          const filtered = parsed.niches.filter(n => VALID_NICHES.includes(n));
          if (filtered.length !== parsed.niches.length) {
            // Some invalid niches were present — reset to show all
            parsed.niches = [];
          }
        }
        const data = JSON.stringify(parsed);
        return new Response(data, {
          headers: {
            "Content-Type": "application/json",
            "Access-Control-Allow-Origin": "*",
            "Cache-Control": "no-store"
          }
        });
      } catch(e) {
        return new Response('{"error":"KV unavailable"}', { status: 500, headers: { "Content-Type": "application/json" } });
      }
    }

    // POST /api/databank-config — save config (requires admin token)
    if (url.pathname === "/api/databank-config" && request.method === "POST") {
      try {
        const body = await request.json();
        // Verify admin token — hash incoming token and compare with stored hash
        // Default hash = SHA256("password")
        const DEFAULT_ADMIN_HASH = "5e884898da28047151d0e56f8dc6292773603d0d6aabbdd62a11ef721d1542d8";
        const token = request.headers.get("X-Admin-Token") || "";
        let storedHash = null;
        try { storedHash = await env.LICENSE_KV.get("databank_admin_hash"); } catch(e) {}
        // SECURITY: the former built-in default password is gone. With no stored hash (or the old default hash) writes are refused.
        if (!storedHash || storedHash === DEFAULT_ADMIN_HASH) {
          return new Response('{"error":"Data Bank admin password is not set. Sign in at /admin, then set it with POST /api/databank-change-password."}', { status: 403, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
        }
        const enc = new TextEncoder().encode(token);
        const buf = await crypto.subtle.digest("SHA-256", enc);
        const hash = Array.from(new Uint8Array(buf)).map(b=>b.toString(16).padStart(2,"0")).join("");
        if (hash !== storedHash) {
          return new Response('{"error":"Unauthorized"}', { status: 401, headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" } });
        }
        await env.LICENSE_KV.put("databank_config", JSON.stringify(body));
        return new Response('{"ok":true}', { headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" } });
      } catch(e) {
        return new Response('{"error":"' + e.message + '"}', { status: 500, headers: { "Content-Type": "application/json" } });
      }
    }

    // POST /api/databank-change-password — change databank admin password
    if (url.pathname === "/api/databank-change-password" && request.method === "POST") {
      try {
        const body = await request.json();
        const DEFAULT_ADMIN_HASH = "5e884898da28047151d0e56f8dc6292773603d0d6aabbdd62a11ef721d1542d8";
        const currentToken = request.headers.get("X-Admin-Token") || "";
        let storedHash = null;
        try { storedHash = await env.LICENSE_KV.get("databank_admin_hash"); } catch(e) {}
        if (!storedHash || storedHash === DEFAULT_ADMIN_HASH) {
          // No real password yet: only the signed-in site admin (existing /admin session) may set the first one.
          const denied = await requireFuelAdmin(request, url);
          if (denied) return denied;
        } else {
          const enc = new TextEncoder().encode(currentToken);
          const buf = await crypto.subtle.digest("SHA-256", enc);
          const hash = Array.from(new Uint8Array(buf)).map(b=>b.toString(16).padStart(2,"0")).join("");
          if (hash !== storedHash) {
            return new Response('{"error":"Current password is incorrect"}', { status: 401, headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" } });
          }
        }
        const newPass = (body.newPassword || "").trim();
        if (newPass.length < 6) {
          return new Response('{"error":"New password must be at least 6 characters"}', { status: 400, headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" } });
        }
        const newEnc = new TextEncoder().encode(newPass);
        const newBuf = await crypto.subtle.digest("SHA-256", newEnc);
        const newHash = Array.from(new Uint8Array(newBuf)).map(b=>b.toString(16).padStart(2,"0")).join("");
        if (newHash === DEFAULT_ADMIN_HASH) {
          return new Response('{"error":"Choose a different password."}', { status: 400, headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" } });
        }
        await env.LICENSE_KV.put("databank_admin_hash", newHash);
        return new Response('{"ok":true}', { headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" } });
      } catch(e) {
        return new Response('{"error":"' + e.message + '"}', { status: 500, headers: { "Content-Type": "application/json" } });
      }
    }

    // OPTIONS preflight for config API
    if (url.pathname === "/api/databank-config" && request.method === "OPTIONS") {
      return new Response(null, { headers: { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "GET, POST, OPTIONS", "Access-Control-Allow-Headers": "Content-Type, X-Admin-Token" } });
    }

    // OPTIONS preflight for change-password API
    if (url.pathname === "/api/databank-change-password" && request.method === "OPTIONS") {
      return new Response(null, { headers: { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "POST, OPTIONS", "Access-Control-Allow-Headers": "Content-Type, X-Admin-Token" } });
    }

    // Databank routes — serve .html files directly, no redirect loop
    if (url.pathname === "/databank" || url.pathname === "/databank/") {
      const assetUrl = new URL(request.url);
      assetUrl.pathname = "/databank.html";
      return env.ASSETS.fetch(new Request(assetUrl.toString(), { method: "GET", headers: request.headers }));
    }
    if (url.pathname === "/databank-admin" || url.pathname === "/databank-admin/") {
      const assetUrl = new URL(request.url);
      assetUrl.pathname = "/databank-admin.html";
      return env.ASSETS.fetch(new Request(assetUrl.toString(), { method: "GET", headers: request.headers }));
    }
    // Also handle direct .html access without redirect loop
    if (url.pathname === "/databank.html" || url.pathname === "/databank-admin.html") {
      return env.ASSETS.fetch(request);
    }

    // POST /api/track-download — simple download click counter stored in KV
    if (url.pathname === "/api/track-download" && request.method === "POST") {
      try {
        const body = await request.json().catch(() => ({}));
        const today = new Date().toISOString().slice(0, 10); // YYYY-MM-DD
        const key = `dl_count_${today}`;
        const existing = parseInt(await env.ON_KV.get(key) || "0");
        await env.ON_KV.put(key, String(existing + 1), { expirationTtl: 60 * 60 * 24 * 90 }); // 90 days
        return new Response(JSON.stringify({ ok: true, count: existing + 1, date: today }), {
          headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" }
        });
      } catch(e) {
        return new Response(JSON.stringify({ ok: false }), { status: 200,
          headers: { "Content-Type": "application/json" }
        });
      }
    }

    // GET /api/track-download — see total counts (admin use)
    if (url.pathname === "/api/track-download" && request.method === "GET") {
      try {
        const { keys } = await env.ON_KV.list({ prefix: "dl_count_" });
        const counts = {};
        let total = 0;
        for (const k of keys) {
          const val = parseInt(await env.ON_KV.get(k.name) || "0");
          counts[k.name.replace("dl_count_", "")] = val;
          total += val;
        }
        return new Response(JSON.stringify({ ok: true, total, daily: counts }), {
          headers: { "Content-Type": "application/json" }
        });
      } catch(e) {
        return new Response(JSON.stringify({ ok: false }), { status: 200,
          headers: { "Content-Type": "application/json" }
        });
      }
    }

    // GET /api/app-settings — Windows app feed: allowlisted public plans/payment only (see APP_SETTINGS)
    if (url.pathname === "/api/app-settings") { return await appSettingsRoute(request, env, ctx); }

    if (url.pathname === "/api/activate") {
      return handleActivate(request, env);
    }

    // Server-side publishing: admin POSTs post data here; Worker commits all
    // four files atomically to GitHub using env.GITHUB_TOKEN (a Cloudflare Secret).
    if (url.pathname === "/api/publish" && request.method === "POST") {
      return handlePublish(request, env);
    }

    // ── PSX KSE-100 proxy ────────────────────────────────────────────────
    if (url.pathname === "/api/psx" && request.method === "GET") {
      // Dashboard is already session-gated by the Worker; just verify same-origin referer
      const referer = request.headers.get('Referer') || '';
      const origin  = url.origin;
      if (!referer.startsWith(origin)) {
        return new Response('{"error":"forbidden"}', { status:403, headers:{'Content-Type':'application/json'} });
      }
      try {
        // PSX KSE-100 — multi-source fallback chain
        // Source 1: dps.psx.com.pk/indices (HTML page, parse topIndices CSS classes)
        // Source 2: dps.psx.com.pk/indices/KSE100 (constituent page, parse current price from header)
        // Source 3: stooq.com CSV
        let meta = null;
        const errors = [];

        // Helper to parse PSX /indices HTML (uses topIndices__item__* CSS classes)
        function parsePSXHtml(html) {
          // HTML structure per index:
          // <div class="topIndices__item__name">KSE100</div>
          // <div class="topIndices__item__val">178,644.35</div>
          // <div class="topIndices__item__change"><i class="icon-up-dir"></i> 1261.78</div>
          // <div class="topIndices__item__changep">(0.71%)</div>
          const nameRx = /topIndices__item__name">([^<]+)<\/div>/g;
          const valRx  = /topIndices__item__val">([^<]+)<\/div>/g;
          // Change div contains an <i> tag then the number — strip all tags
          const chgRx  = /topIndices__item__change">([^<]*(?:<[^>]+>[^<]*)*)<\/div>/g;
          const names=[], vals=[], changes=[];
          let m;
          while ((m=nameRx.exec(html)) !== null) names.push(m[1].trim());
          while ((m=valRx.exec(html))  !== null) vals.push(m[1].trim());
          while ((m=chgRx.exec(html))  !== null) {
            // Strip any HTML tags from change text, keep only numbers/punctuation
            const stripped = m[1].replace(/<[^>]+>/g,'').trim();
            changes.push(stripped);
          }
          const idx = names.indexOf('KSE100');
          if (idx < 0 || !vals[idx]) return null;
          const current = parseFloat(vals[idx].replace(/,/g,''));
          if (!current || current < 50000 || current > 400000) return null;
          const change = changes[idx] ? parseFloat(changes[idx].replace(/,/g,'')) || 0 : 0;
          return {
            symbol: 'KSE100', regularMarketPrice: current,
            chartPreviousClose: current - change,
            regularMarketDayHigh: null, regularMarketDayLow: null,
            fiftyTwoWeekHigh: null, fiftyTwoWeekLow: null,
            regularMarketTime: Math.floor(Date.now()/1000),
            currency: 'PKR', exchangeName: 'PSX',
            _raw: 'psx-html-class:'+current+'|'+change,
          };
        }

        // ── Fetch PSX indices HTML (price+change) + PSX constituent pages (OHLCV) in PARALLEL
        // Yahoo Finance and stooq both return 401/522 from Cloudflare Workers IPs.
        // PSX company HTML pages ARE accessible from CF Workers.
        // Strategy: fetch /indices for price+change, fetch top-3 constituent pages for OHLCV aggregate.
        const PSX_HDR = {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
          'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'en-US,en;q=0.5',
          'Referer': 'https://dps.psx.com.pk/',
          'Cache-Control': 'no-cache',
        };
        // Top KSE-100 constituents by weight — used to estimate index OHLCV
        const TOP_SYMS = ['OGDC','PPL','HBL','MCB','ENGRO'];

        const [psxHtmlResult, ...constituentResults] = await Promise.allSettled([
          fetch('https://dps.psx.com.pk/indices', { headers: PSX_HDR }).then(r => r.text()),
          ...TOP_SYMS.map(sym =>
            fetch('https://dps.psx.com.pk/company/' + sym, { headers: PSX_HDR })
              .then(r => r.ok ? r.text() : Promise.reject(sym+'-'+r.status))
          ),
        ]);

        // Parse PSX indices HTML for live price + change
        let psxMeta = null;
        if (psxHtmlResult.status === 'fulfilled') {
          psxMeta = parsePSXHtml(psxHtmlResult.value);
          if (!psxMeta) errors.push('psx-html:parse-fail(len='+psxHtmlResult.value.length+')');
        } else { errors.push('psx-html:'+psxHtmlResult.reason); }

        // Parse constituent pages for OHLCV fields (Open, High, Low, Volume)
        // We use them as proxies for index activity — primarily just need any real values to show
        let ohlcvOpen = null, ohlcvHigh = null, ohlcvLow = null, ohlcvVol = 0;
        let constituentCount = 0;
        for (let i = 0; i < constituentResults.length; i++) {
          const cr = constituentResults[i];
          if (cr.status !== 'fulfilled') { errors.push('const-'+TOP_SYMS[i]+':failed'); continue; }
          try {
            const ch = cr.value;
            const statsM = ch.match(/data-name="REG"><div class="stats[^"]*">([\s\S]{0,1500}?)(?:data-name="FUT"|<\/div><\/div><\/div>)/);
            const stats  = statsM ? statsM[1] : '';
            function getStatVal(label) {
              const rx = new RegExp(label + '</div>\\s*<div class="stats_value">([\\d,]+\\.?\\d*)');
              const m  = stats.match(rx);
              return m ? parseFloat(m[1].replace(/,/g,'')) : null;
            }
            function getStatIntVal(label) {
              const rx = new RegExp(label + '</div>\\s*<div class="stats_value">([\\d,]+)');
              const m  = stats.match(rx);
              return m ? parseInt(m[1].replace(/,/g,'')) : 0;
            }
            const h = getStatVal('High');
            const l = getStatVal('Low');
            const o = getStatVal('Open');
            const v = getStatIntVal('Volume');
            if (h && l && o) {
              constituentCount++;
              // Track extreme values across constituents (not a perfect index metric but gives real data)
              if (ohlcvHigh === null || h > ohlcvHigh) ohlcvHigh = h;
              if (ohlcvLow  === null || l < ohlcvLow)  ohlcvLow  = l;
              if (ohlcvOpen === null) ohlcvOpen = o; // use first constituent's open
              ohlcvVol += (v || 0);
            }
          } catch(ec) { errors.push('const-'+TOP_SYMS[i]+':parse-err'); }
        }

        // Build ohlcvMeta if we got at least 1 constituent
        const ohlcvMeta = constituentCount > 0 ? {
          open: ohlcvOpen, high: ohlcvHigh, low: ohlcvLow, volume: ohlcvVol || null,
          date: new Date().toISOString().slice(0,10),
          _raw: 'psx-constituents('+constituentCount+'):h='+ohlcvHigh+'|l='+ohlcvLow+'|v='+ohlcvVol,
        } : null;

        const fiftyTwoHigh = null, fiftyTwoLow = null; // 52wk not available from PSX HTML

        // MERGE: PSX indices HTML for price/change, constituent pages for OHLCV
        if (psxMeta) {
          meta = {
            symbol: 'KSE100',
            regularMarketPrice:   psxMeta.regularMarketPrice,
            chartPreviousClose:   psxMeta.chartPreviousClose,
            regularMarketDayHigh: ohlcvMeta ? ohlcvMeta.high   : null,
            regularMarketDayLow:  ohlcvMeta ? ohlcvMeta.low    : null,
            regularMarketVolume:  ohlcvMeta ? ohlcvMeta.volume  : null,
            regularMarketTime:    Math.floor(Date.now()/1000),
            currency: 'PKR', exchangeName: 'PSX',
            _raw: 'psx-html+constituents:price='+psxMeta.regularMarketPrice+'|high='+(ohlcvMeta?ohlcvMeta.high:null)+'|low='+(ohlcvMeta?ohlcvMeta.low:null)+'|vol='+(ohlcvMeta?ohlcvMeta.volume:null),
          };
        } else if (ohlcvMeta) {
          // PSX indices HTML failed — use first constituent price as fallback
          meta = {
            symbol: 'KSE100',
            regularMarketPrice:   ohlcvMeta.open, // best available
            chartPreviousClose:   null,
            regularMarketDayHigh: ohlcvMeta.high,
            regularMarketDayLow:  ohlcvMeta.low,
            regularMarketVolume:  ohlcvMeta.volume,
            regularMarketTime:    Math.floor(Date.now()/1000),
            currency: 'PKR', exchangeName: 'PSX',
            _raw: ohlcvMeta._raw,
          };
        }

        if (!meta) {
          return new Response('{"error":"all_sources_failed","details":"'+errors.join('; ')+'"}',
            { status:502, headers:{'Content-Type':'application/json'} });
        }
        const result = {
          symbol:        meta.symbol || 'KSE100',
          price:         meta.regularMarketPrice,
          prev:          meta.chartPreviousClose,
          open:          ohlcvMeta ? ohlcvMeta.open : null,
          change:        meta.regularMarketPrice && meta.chartPreviousClose
                           ? (meta.regularMarketPrice - meta.chartPreviousClose).toFixed(2)
                           : null,
          changePct:     meta.regularMarketPrice && meta.chartPreviousClose
                           ? (((meta.regularMarketPrice - meta.chartPreviousClose) / meta.chartPreviousClose) * 100).toFixed(2)
                           : null,
          dayHigh:       meta.regularMarketDayHigh,
          dayLow:        meta.regularMarketDayLow,
          volume:        meta.regularMarketVolume || null,
          fiftyTwoHigh:  fiftyTwoHigh,
          fiftyTwoLow:   fiftyTwoLow,
          dataDate:      ohlcvMeta ? ohlcvMeta.date : null,
          currency:      meta.currency,
          exchangeName:  meta.exchangeName,
          ts:            meta.regularMarketTime,
          _debug:        meta._raw,
        };
        return new Response(JSON.stringify(result), {
          status: 200,
          headers: {
            'Content-Type': 'application/json',
            'Cache-Control': 'no-store',
            'Access-Control-Allow-Origin': '*',
          }
        });
      } catch(e) {
        return new Response('{"error":"fetch_failed","msg":"' + e.message + '"}', { status:502, headers:{'Content-Type':'application/json'} });
      }
    }

    // ── KSE Top Stocks — PSX market-watch page (single request, all stocks) ──────
    if (url.pathname === "/api/stocks" && request.method === "GET") {
      const ref = request.headers.get('Referer') || '';
      if (!ref.startsWith(url.origin)) {
        return new Response('{"error":"forbidden"}', { status:403, headers:{'Content-Type':'application/json'} });
      }

      // v110: Use ACTUAL current KSE-100 constituents from PSX (Nov 2026).
      // These are the real PSX ticker symbols as shown on dps.psx.com.pk/indices/KSE100.
      // No mapping needed — we display PSX's own symbols directly.
      const PSX_TO_DISPLAY = {}; // No remapping — use PSX symbols as-is

      // Current KSE-100 constituents (100 symbols, Nov 2026) — from dps.psx.com.pk/indices/KSE100
      const KSE100_DISPLAY_SYMS = new Set([
        'ABL','ABOT','AGP','AHCL','AICL','AIRLINK','AKBL','APL','ATLH','ATRL',
        'BAFL','BAHL','BML','BNWM','BOP','BWCL','CHCC','CNERGY','COLG','CPHL',
        'DCR','DGKC','EFERT','ENGROH','FABL','FATIMA','FCCL','FFC','FFL','FHAM',
        'GADT','GAL','GHGL','GHNI','GLAXO','HALEON','HBL','HCAR','HGFA','HINOON',
        'HMB','HUBC','IBFL','ILP','IMAGE','INDU','INIL','ISL','JDWS','JVDC',
        'KAPCO','KEL','KOHC','KTML','LCI','LOTCHEM','LUCK','MARI','MCB','MEBL',
        'MLCF','MTL','MUREB','NATF','NBP','NCPL','NESTLE','NML','NPL','OGDC',
        'PAEL','PAKT','PGLC','PIBTL','PIOC','PKGS','POL','POWER','PPL','PSEL',
        'PSO','PSX','PTC','SAZEW','SCBPL','SEARL','SHFA','SNGP','SRVI','SSGC',
        'SSOM','SYS','TGL','THALL','THCCL','TPLRF1','TRG','UBL','UPFL','YOUW'
      ]);

      // Parse PSX indices/KSE100 HTML — uses data-order attributes on <td> elements.
      // Row structure: <tr><td data-order="SYM">...<td data-order="ldcp">...<td data-order="price">
      //   ...<td data-order="chgAbs">...<td data-order="chgPct">...(idxWtg,idxPt)<td data-order="vol">
      // Col indices in data-order sequence: 0=sym, 1=ldcp, 2=price, 3=chgAbs, 4=chgPct, 7=vol
      function parseKse100Index(html) {
        const stocks = [];
        const rowRx = /<tr>([\s\S]*?)<\/tr>/g;
        let m;
        while ((m = rowRx.exec(html)) !== null) {
          const row = m[1];
          // Get symbol from first data-order
          const symM = row.match(/data-order="([A-Z0-9]+)"/);
          if (!symM) continue;
          const psxSym = symM[1];
          // Map PSX symbol → our display symbol
          const displaySym = PSX_TO_DISPLAY[psxSym] || psxSym;
          if (!KSE100_DISPLAY_SYMS.has(displaySym)) continue;
          // Extract all numeric data-order values (after the symbol one)
          const vals = [...row.matchAll(/data-order="([\d.e+\-]+)"/g)].map(x => parseFloat(x[1]));
          // vals[0]=ldcp, vals[1]=price, vals[2]=chgAbs, vals[3]=chgPct(decimal), ..., vals[6]=vol
          if (vals.length < 4) continue;
          const ldcp   = vals[0] || 0;
          const price  = vals[1] || 0;
          const chgAbs = vals[2] || 0;
          const chgPct = vals[3] || 0; // e.g. 0.731 = 0.731%
          const vol    = vals[6] || 0;
          if (!price || price <= 0) continue;
          stocks.push({
            sym: displaySym,
            price: parseFloat(price.toFixed(2)),
            chg: parseFloat(chgPct.toFixed(2)),
            chgAbs: parseFloat(chgAbs.toFixed(2)),
            ldcp: parseFloat(ldcp.toFixed(2)),
            vol: Math.round(vol)
          });
        }
        return stocks;
      }

      const IDX_HDRS = {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'en-US,en;q=0.5',
        'Referer': 'https://dps.psx.com.pk/',
        'Cache-Control': 'no-cache',
      };

      // page param: kept for backward compat but now we always fetch all stocks from one endpoint
      const page = parseInt(url.searchParams.get('page') || '0');

      try {
        const idxR = await fetch('https://dps.psx.com.pk/indices/KSE100', { headers: IDX_HDRS });
        if (!idxR.ok) throw new Error('idx-'+idxR.status);
        const text = await idxR.text();
        // Extract text content from HTML table (strip tags)
        const stocks = parseKse100Index(text);
        if (stocks.length < 10) throw new Error('idx-parsed-'+stocks.length);
        // For page=1 or page=2, return all — market.html merges and deduplicates
        return new Response(JSON.stringify({ stocks, source:'psx-idx', ts: Date.now(), total: stocks.length }), {
          headers: { 'Content-Type':'application/json', 'Cache-Control':'no-store', 'Access-Control-Allow-Origin':'*' }
        });
      } catch(e1) {
        // Fallback: individual PSX company pages for up to 50 symbols at a time
        try {
          const PSX_HDRS = {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
            'Referer': 'https://dps.psx.com.pk/indices',
          };
          const symsArr = [...KSE100_DISPLAY_SYMS];
          const symsToFetch = page === 2 ? symsArr.slice(50) : page === 1 ? symsArr.slice(0,50) : symsArr.slice(0,50);
          const fetches = symsToFetch.map(sym =>
            fetch('https://dps.psx.com.pk/company/' + sym, { headers: PSX_HDRS })
              .then(r => r.ok ? r.text().then(html => {
                const priceM = html.match(/quote__close[^>]*>Rs\.([\d,]+\.?\d*)/);
                if (!priceM) return null;
                const price = parseFloat(priceM[1].replace(/,/g,''));
                if (!price) return null;
                const chgM = html.match(/change__percent[^>]*>[\s\S]{0,20}\(([\d.]+)%\)/);
                const chgPct = chgM ? parseFloat(chgM[1]) : 0;
                const isUp = html.indexOf('icon-up-dir') > html.indexOf('quote__close');
                return { sym, price, chg: parseFloat((isUp ? chgPct : -chgPct).toFixed(2)), vol: 0 };
              }) : null)
              .catch(() => null)
          );
          const stocks = (await Promise.all(fetches)).filter(Boolean);
          if (stocks.length < 3) throw new Error('fb-'+stocks.length);
          return new Response(JSON.stringify({ stocks, source:'psx-co', ts: Date.now() }), {
            headers: { 'Content-Type':'application/json', 'Cache-Control':'no-store', 'Access-Control-Allow-Origin':'*' }
          });
        } catch(e2) {
          return new Response(JSON.stringify({ stocks:[], error: e1.message+'/'+e2.message }), {
            status: 502,
            headers: { 'Content-Type':'application/json', 'Cache-Control':'no-store', 'Access-Control-Allow-Origin':'*' }
          });
        }
      }
    }

    // ── OGRA Fuel Prices — Live (OGRA announces daily) ──────────────────────────────
    // ── Fuel Admin: Send OTP to owner email ──────────────────────────
    if (url.pathname === "/api/fuel-otp" && request.method === "POST") {
      const ref = request.headers.get('Referer') || '';
      if (!ref.startsWith(url.origin)) {
        return new Response('{"error":"forbidden"}', { status:403, headers:{'Content-Type':'application/json'} });
      }
      try {
        // Generate 6-digit OTP, store in KV for 10 minutes
        const otp = String(Math.floor(100000 + Math.random() * 900000));
        await env.LICENSE_KV.put('fuel_otp', otp, { expirationTtl: 600 });

        // Send via Zoho SMTP using fetch to Zoho API
        const ZOHO_USER = 'queries@getoutreachnest.com';
        const ZOHO_PASS = 'YOUR_APP_PASSWORD_HERE'; // ← aap yahan apna naya App Password paste karo
        const TO_EMAIL  = 'queries@getoutreachnest.com';

        // Zoho SMTP via their mail send API
        const emailBody = [
          'From: OutreachNest <'+ZOHO_USER+'>',
          'To: '+TO_EMAIL,
          'Subject: Fuel Admin OTP — '+otp,
          'Content-Type: text/plain; charset=UTF-8',
          '',
          'Aapka OTP: '+otp,
          '',
          'Yeh OTP 10 minutes ke liye valid hai.',
          'Agar aapne request nahi ki toh ignore karein.',
        ].join('\r\n');

        // Base64 encode credentials
        const creds = btoa(ZOHO_USER + ':' + ZOHO_PASS);
        const smtpResp = await fetch('https://smtp.zoho.com', {
          method: 'POST',
          headers: {
            'Authorization': 'Basic ' + creds,
            'Content-Type': 'message/rfc822',
          },
          body: emailBody,
        }).catch(() => null);

        // Zoho doesn't support REST SMTP — use their transactional email API instead
        const zResp = await fetch('https://api.zoho.com/email/v1/email', {
          method: 'POST',
          headers: {
            'Authorization': 'Basic ' + creds,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            from: { address: ZOHO_USER },
            to: [{ email_address: { address: TO_EMAIL } }],
            subject: 'Fuel Admin OTP: ' + otp,
            textpart: 'Aapka OTP: ' + otp + '\n\n10 minutes valid hai.',
          }),
        }).catch(() => null);

        // Always return ok — OTP is in KV regardless of email success
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }
        });
      } catch(e) {
        return new Response('{"error":"'+e.message+'"}', { status:500, headers:{'Content-Type':'application/json'} });
      }
    }

    // ── Fuel Admin: Verify OTP ────────────────────────────────────────
    if (url.pathname === "/api/fuel-otp-verify" && request.method === "POST") {
      const ref = request.headers.get('Referer') || '';
      if (!ref.startsWith(url.origin)) {
        return new Response('{"error":"forbidden"}', { status:403, headers:{'Content-Type':'application/json'} });
      }
      try {
        const body = await request.json();
        const entered = String(body.otp || '').trim();
        const stored  = await env.LICENSE_KV.get('fuel_otp');
        if (!stored) return new Response('{"error":"OTP expired"}', { status:400, headers:{'Content-Type':'application/json'} });
        if (entered !== stored) return new Response('{"error":"Wrong OTP"}', { status:400, headers:{'Content-Type':'application/json'} });
        await env.LICENSE_KV.delete('fuel_otp');
        return new Response('{"ok":true}', { status:200, headers:{'Content-Type':'application/json','Cache-Control':'no-store'} });
      } catch(e) {
        return new Response('{"error":"'+e.message+'"}', { status:500, headers:{'Content-Type':'application/json'} });
      }
    }

    // ── Fuel Admin Update (POST) ────────────────────────────────────────
    // Flow: validate → POST to Apps Script (Google Sheets write, primary) →
    //       verify Sheet response → update KV cache → return result.
    // Google Sheets is the permanent record. KV is cache only.
    if (url.pathname === "/api/fuel-update" && request.method === "POST") {
      const _deny = await requireFuelAdmin(request, url);
      if (_deny) return _deny;
      try {
        const body = await request.json();

        // ── Validate inputs ──────────────────────────────────────────────
        const effective = body.effective || new Date().toISOString().slice(0,10);
        const source    = body.source   || 'manual';

        // Parse and validate prices — reject non-numeric strings like "310abc"
        function strictFloat(v, name) {
          const s = String(v ?? '').trim();
          if (!/^-?\d+(\.\d+)?$/.test(s)) throw new Error('Invalid ' + name + ': "' + s + '" is not a number');
          const n = parseFloat(s);
          if (!isFinite(n) || n < 50 || n > 2000) throw new Error('Invalid ' + name + ': ' + n + ' out of range [50,2000]');
          return n;
        }
        const petrol   = strictFloat(body.petrol,   'petrol');
        const diesel   = strictFloat(body.diesel,   'diesel');
        const ldo      = body.ldo      ? parseFloat(body.ldo)      : null;
        const kerosene = body.kerosene ? parseFloat(body.kerosene) : null;
        // LPG policy: accepted only when explicitly declared the OGRA producer price; otherwise dropped.
        const lpgDeclaredOgra = body.lpgSource === FUEL_OGRA_LPG_SOURCE;
        if (body.lpg && !lpgDeclaredOgra) {
          return new Response(JSON.stringify({ ok:false, error:'LPG rejected: only the OGRA producer price is accepted (lpgSource must be "ogra-producer")' }),
            { status:400, headers:{'Content-Type':'application/json'} });
        }
        const lpg      = body.lpg ? strictFloat(body.lpg, 'lpg') : null;
        const lpgIgnored = false;
        // OGRA LPG must be documented: notification date (YYYY-MM-DD) and/or reference.
        const lpgEffective = String(body.lpgEffective || '').trim();
        const lpgRef = String(body.lpgRef || '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 100);
        if (lpg) {
          if (lpgEffective && !/^\d{4}-\d{2}-\d{2}$/.test(lpgEffective)) {
            return new Response(JSON.stringify({ ok:false, error:'LPG rejected: lpgEffective must be YYYY-MM-DD' }), { status:400, headers:{'Content-Type':'application/json'} });
          }
          if (!lpgEffective && !lpgRef) {
            return new Response(JSON.stringify({ ok:false, error:'LPG rejected: an OGRA notification date (lpgEffective) or reference (lpgRef) is required' }), { status:400, headers:{'Content-Type':'application/json'} });
          }
        }

        // Build human date "D Mon YYYY" for Sheet and history display
        const MONTHS = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
        const [yr,mo,dy] = effective.split('-');
        const humanDate = parseInt(dy) + ' ' + MONTHS[parseInt(mo)-1] + ' ' + yr;

        // ── Step 1: Write to Google Sheet via Apps Script (PRIMARY) ─────
        const appsScriptUrl = env.APPS_SCRIPT_URL;
        if (!appsScriptUrl) {
          return new Response(JSON.stringify({
            ok: false,
            error: 'APPS_SCRIPT_URL not configured. Set it in Cloudflare environment variables.'
          }), { status: 503, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
        }
        const fuelSecret = env.FUEL_API_SECRET;
        if (!fuelSecret) {
          return new Response(JSON.stringify({
            ok: false,
            error: 'FUEL_API_SECRET not configured. Set it in Cloudflare environment variables.'
          }), { status: 503, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
        }

        let sheetResult;
        try {
          const sheetResp = await fetch(appsScriptUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              secret:   fuelSecret,   // shared secret — never echoed in response
              date:     humanDate,
              petrol,
              diesel,
              ldo,
              kerosene,
              lpg,
              lpgSource: lpg ? FUEL_OGRA_LPG_SOURCE : '',
              ...(lpg ? { lpgEffective, lpgRef } : {}),
              meta: { petrol: { source: 'manual-admin', effective }, diesel: { source: 'manual-admin', effective },
                      ...(ldo ? { ldo: { source: 'manual-admin', effective } } : {}),
                      ...(kerosene ? { kerosene: { source: 'manual-admin', effective } } : {}) }
            }),
            signal: AbortSignal.timeout(FUEL_APPS_SCRIPT_TIMEOUT_MS)   // v35: 30s (measured doPost ~6s after v35; was 15s vs 10-24s before)
          });
          const sheetText = await sheetResp.text();
          try { sheetResult = JSON.parse(sheetText); }
          catch { throw new Error('Apps Script returned non-JSON: ' + sheetText.slice(0, 200)); }
        } catch(fetchErr) {
          // Sheet write failed — do NOT update KV, do NOT show success
          return new Response(JSON.stringify({
            ok:    false,
            error: 'Google Sheets write failed: ' + fetchErr.message,
            source: 'apps_script_fetch'
          }), { status: 502, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
        }

        // Apps Script must return ok:true with verified written values
        if (!sheetResult || sheetResult.ok !== true) {
          return new Response(JSON.stringify({
            ok:    false,
            error: 'Google Sheets write rejected: ' + (sheetResult?.error || 'unknown error'),
            sheetResponse: sheetResult
          }), { status: 502, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
        }

        // ── Step 2: Sheet verified — now update KV cache ─────────────────
        const kvData = { petrol, diesel, ldo, kerosene, lpg, effective, source,
                         ...(lpg ? { lpgSource: FUEL_OGRA_LPG_SOURCE, ...(lpgEffective ? { lpgEffective } : {}), ...(lpgRef ? { lpgRef } : {}) } : {}),
                         savedAt: Date.now(), manualUpdate: true };
        // Mandate item 1: same stale carry-forward as the cron path, so an admin save that omits
        // LDO/kerosene never drops their stale flags / Effective / FirstSeen.
        await carryForwardStale(kvData, env);
        await env.LICENSE_KV.put('fuel_rates', JSON.stringify(kvData), { expirationTtl: 86400 * 15 });

        // Update fuel_history KV cache (sorted newest-first, dedup by effective)
        let kvHistoryStatus = 'ok';
        let kvHistoryDetail = '';
        try {
          const rawHistory = await env.LICENSE_KV.get('fuel_history');
          let history = rawHistory ? JSON.parse(rawHistory) : [];
          const newEntry = { date: humanDate, effective, petrol, diesel, ldo, kerosene, lpg };
          history = history.filter(h => h.effective !== effective);
          const newTime = new Date(effective).getTime();
          const idx = history.findIndex(h => new Date(h.effective).getTime() < newTime);
          if (idx === -1) history.push(newEntry); else history.splice(idx, 0, newEntry);
          await env.LICENSE_KV.put('fuel_history', JSON.stringify(history), { expirationTtl: 86400 * 365 });
        } catch(kvErr) {
          // KV cache update failed — this is NOT a failure (Sheet is already written)
          kvHistoryStatus = 'cache_error';
          kvHistoryDetail = kvErr.message;
        }

        // ── Step 3: Return success (Sheet write confirmed) ───────────────
        return new Response(JSON.stringify({
          ok:          true,
          petrol, diesel, kerosene, lpg, effective, humanDate,
          ...(lpgIgnored ? { lpgIgnored: true, lpgNote: 'LPG ignored: only the OGRA producer price (lpgSource "ogra-producer") is accepted' } : {}),
          sheetAction: sheetResult.action,       // "inserted" | "updated"
          sheetRow:    sheetResult.sheetRow,
          sheetWritten: sheetResult.written,     // values as confirmed by Apps Script read-back
          kvCache:     kvHistoryStatus,          // "ok" or "cache_error" (not a primary failure)
          kvDetail:    kvHistoryDetail || undefined,
          syncedAt:    Date.now()
        }), { status: 200, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });

      } catch(e) {
        return new Response(JSON.stringify({ ok: false, error: e.message }),
          { status: 500, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
      }
    }

    // ── /api/fuel-delete — Sheet-primary delete, then KV sync ───────────────
    if (url.pathname === "/api/fuel-delete" && request.method === "POST") {
      const _deny = await requireFuelAdmin(request, url);
      if (_deny) return _deny;
      try {
        const body = await request.json();
        const date = (body.date || '').trim();
        const effective = (body.effective || '').trim();
        if (!date) return new Response(JSON.stringify({ ok:false, error:'date required' }),
          { status:400, headers:{'Content-Type':'application/json','Cache-Control':'no-store'} });

        const appsScriptUrl = env.APPS_SCRIPT_URL;
        const fuelSecret = env.FUEL_API_SECRET;
        if (!appsScriptUrl || !fuelSecret) {
          return new Response(JSON.stringify({ ok:false, error:'Server not configured.' }),
            { status:503, headers:{'Content-Type':'application/json','Cache-Control':'no-store'} });
        }

        // ── Step 1: Delete from Google Sheet via Apps Script ─────────────
        let sheetResult;
        try {
          const sheetResp = await fetch(appsScriptUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ secret: fuelSecret, action: 'delete', date }),
            signal: AbortSignal.timeout(FUEL_APPS_SCRIPT_TIMEOUT_MS)
          });
          const sheetText = await sheetResp.text();
          try { sheetResult = JSON.parse(sheetText); }
          catch { throw new Error('Apps Script returned non-JSON: ' + sheetText.slice(0,200)); }
        } catch(fetchErr) {
          return new Response(JSON.stringify({ ok:false, error:'Sheet delete failed: '+fetchErr.message }),
            { status:502, headers:{'Content-Type':'application/json','Cache-Control':'no-store'} });
        }

        if (!sheetResult || sheetResult.ok !== true) {
          return new Response(JSON.stringify({ ok:false, error:'Sheet delete rejected: '+(sheetResult?.error||'unknown'), sheetResponse:sheetResult }),
            { status:502, headers:{'Content-Type':'application/json','Cache-Control':'no-store'} });
        }

        // ── Step 2: Sheet confirmed — update KV cache ────────────────────
        try {
          const rawHistory = await env.LICENSE_KV.get('fuel_history');
          let history = rawHistory ? JSON.parse(rawHistory) : [];
          history = history.filter(h => h.date !== date && (effective ? h.effective !== effective : true));
          await env.LICENSE_KV.put('fuel_history', JSON.stringify(history), { expirationTtl: 86400 * 365 });
        } catch(kvErr) { /* KV failure non-fatal — Sheet already deleted */ }

        return new Response(JSON.stringify({ ok:true, deleted:date, sheetAction:sheetResult.action }),
          { status:200, headers:{'Content-Type':'application/json','Cache-Control':'no-store'} });

      } catch(e) {
        return new Response(JSON.stringify({ ok:false, error:e.message }),
          { status:500, headers:{'Content-Type':'application/json','Cache-Control':'no-store'} });
      }
    }

    // ── /api/fuel-history — Sheet-primary, KV fallback ────────────────────
    // Tries Apps Script GET first (Google Sheet = authoritative source).
    // Falls back to KV cache if Apps Script unavailable, with source flag.
    if (url.pathname === "/api/fuel-history" && request.method === "GET") {
      const histRef = request.headers.get('Referer') || '';
      if (!histRef.startsWith(url.origin)) {
        return new Response('{"error":"forbidden"}', { status:403, headers:{'Content-Type':'application/json'} });
      }
      const appsScriptUrl = env.APPS_SCRIPT_URL;

      // ── Try Sheet (primary) ───────────────────────────────────────────
      if (appsScriptUrl) {
        try {
          const sheetResp = await fetch(appsScriptUrl, {
            method: 'GET',
            signal: AbortSignal.timeout(8000)
          });
          const sheetText = await sheetResp.text();
          const sheetData = JSON.parse(sheetText);
          if (sheetData.ok && Array.isArray(sheetData.history) && sheetData.history.length > 0) {
            // Sheet returned data — convert to expected format and refresh KV cache
            const history = sheetData.history.map(r => {
              // Convert "D Mon YYYY" date to effective (YYYY-MM-DD) for internal use
              const MONTHS = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
              const parts = String(r.date).split(' ');
              let effective = '';
              if (parts.length === 3) {
                const mon = MONTHS.indexOf(parts[1]);
                if (mon !== -1) {
                  effective = parts[2] + '-' + String(mon+1).padStart(2,'0') + '-' + String(parts[0]).padStart(2,'0');
                }
              }
              const row = { date: r.date, effective, petrol: r.petrol, diesel: r.diesel,
                            ldo: r.ldo || null, kerosene: r.kerosene, lpg: r.lpg };
              applySheetStaleFlags(row, r);   // same flag semantics as /api/fuel
              if (r.meta) row._sheetMeta = r.meta;
              return row;
            });
            // Latest row: same KV-matched Effective/FirstSeen metadata as /api/fuel (never invented)
            try {
              const kvH = await env.LICENSE_KV.get('fuel_rates');
              if (history.length) attachMatchingKvMeta(history[0], kvH ? JSON.parse(kvH) : null);
            } catch(eH) {}
            history.forEach(finalizeFuelMeta);   // v36 per-fuel provenance (after KV-matched metadata is attached)
            // Refresh KV cache silently (best-effort — don't fail if this fails)
            env.LICENSE_KV.put('fuel_history', JSON.stringify(history.map(h => (h.lpg > 0 ? { ...h, lpgSource: FUEL_OGRA_LPG_SOURCE } : h))), { expirationTtl: 86400 * 365 })
              .catch(() => {});
            return new Response(JSON.stringify({
              ok: true, source: 'sheet', count: history.length, history
            }), { status: 200, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
          }
        } catch(sheetErr) {
          // Fall through to KV fallback
        }
      }

      // ── KV fallback (cache only — flagged as such) ────────────────────
      try {
        const raw = await env.LICENSE_KV.get('fuel_history');
        const history = raw ? JSON.parse(raw) : [];
        return new Response(JSON.stringify({
          ok: true, source: 'kv-cache', count: history.length, history,
          warning: history.length === 0
            ? 'No history available. Google Sheet sync not yet completed.'
            : 'Serving from KV cache. Google Sheet could not be reached.'
        }), { status: 200, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
      } catch(e) {
        return new Response('{"ok":false,"error":"'+e.message+'"}',
          { status:500, headers:{'Content-Type':'application/json'} });
      }
    }

    // ── PRICE_EXT routes: /api/brent, /api/lpg-consumer (GET, same-origin) and /api/lpg-consumer-update (admin POST) ──
    // ── SOLAR_MARKET route: Sheet-confirmed market price range (GET, same-origin, one KV read, edge-cacheable) ──
    if (url.pathname === "/api/solar-market" && request.method === "GET") {
      if (!pxSameOrigin(request, url)) return pxJson({ error: 'forbidden' }, 403);
      // Collected prices are Pending until a verifier enters them with evidence. The public range stays empty unless the owner opts in.
      if (env.SOLAR_MARKET_PUBLIC !== 'yes') return pxJson({ ok: true, items: [] });
      try { return pxJson(solarMarketPayload(JSON.parse((await env.LICENSE_KV.get('solar_market')) || '[]'), Date.now())); }
      catch (e) { return pxJson({ ok: false, error: 'read failed' }, 500); }
    }
    if ((url.pathname === "/api/brent" || url.pathname === "/api/lpg-consumer") && request.method === "GET") {
      if (!pxSameOrigin(request, url)) return pxJson({ error: 'forbidden' }, 403);
      try {
        if (url.pathname === "/api/brent") {
          // Only Sheet-confirmed rows. Before the first read-back, fall back to rows the Sheet already acknowledged.
          let rows = JSON.parse((await env.LICENSE_KV.get('brent_public')) || 'null');
          if (!rows) rows = JSON.parse((await env.LICENSE_KV.get('brent_history')) || '[]').filter(h => h.sheetSynced === true);
          const st = JSON.parse((await env.LICENSE_KV.get('brent_status')) || '{}');
          return pxJson(brentApiPayload(rows, st, Date.now()));
        }
        const hist = JSON.parse((await env.LICENSE_KV.get('lpg_consumer_history')) || '[]');
        const lpgCur = hist[0] && typeof hist[0].effective === 'string' && hist[0].effective >= LPG_CONSUMER_POLICY.since;
        return pxJson({ ok: true, commodity: 'LPG consumer price (OGRA maximum consumer price)', unit: 'Rs./kg',
          policy: LPG_CONSUMER_POLICY,
          status: !hist[0] ? 'no-official-price' : (lpgCur ? 'current' : 'last-recorded'),
          notice: 'Consumer price. Separate from the OGRA producer price (Rs./MT) — the two are never mixed.',
          latest: hist[0] || null, history: hist.slice(0, 12),
          message: hist[0] ? null : 'No OGRA consumer price is on record. Press reports say that from 1 December 2026 OGRA announces only the LPG producer price and that PSO and SSGC LPG set their own selling prices; this has NOT been verified against the original OGRA notification. No consumer price is shown unless a verified, dated notification is recorded.' });
      } catch (e) { return pxJson({ ok: false, error: 'read failed' }, 500); }
    }
    // ── PSX_SESSION route: market status (schedule engine + PSX state) and the last valid KSE-100 session (GET, same-origin) ──
    if (url.pathname === "/api/psx-session" && request.method === "GET") {
      if (!pxSameOrigin(request, url)) return pxJson({ error: 'forbidden' }, 403);
      try {
        const nowMs = Date.now(), ov = await psxLoadOverrides(env);
        let st = JSON.parse((await env.LICENSE_KV.get('psx_session')) || '{}');
        const eff = psxEffectiveStatus(nowMs, ov, st.pstate);
        const gap = eff.state === 'OPEN' ? PSX_REFRESH_OPEN_MS : PSX_REFRESH_CLOSED_MS;
        if (!st.status || !st.status.lastAttempt || nowMs - st.status.lastAttempt >= gap) {
          try { await psxRefresh(env, { nowMs, overrides: ov }); st = JSON.parse((await env.LICENSE_KV.get('psx_session')) || '{}'); } catch (e) { /* stored data is served as-is */ }
        }
        return pxJson(psxSessionPayload(st, nowMs, ov));
      } catch (e) { return pxJson({ ok: false, error: 'read failed' }, 500); }
    }
    // ── KSE30_SESSION route: last valid KSE-30 session (GET, same-origin). Market state is read from the KSE-100 store, never written. ──
    if (url.pathname === "/api/psx-kse30" && request.method === "GET") {
      if (!pxSameOrigin(request, url)) return pxJson({ error: 'forbidden' }, 403);
      try {
        const nowMs = Date.now(), ov = await psxLoadOverrides(env);
        let main = {}; try { main = JSON.parse((await env.LICENSE_KV.get('psx_session')) || '{}'); } catch (e) { main = {}; }
        let st = JSON.parse((await env.LICENSE_KV.get('psx_kse30')) || '{}');
        const eff = psxEffectiveStatus(nowMs, ov, main.pstate);
        const gap = eff.state === 'OPEN' ? PSX_REFRESH_OPEN_MS : PSX_REFRESH_CLOSED_MS;
        if (!st.status || !st.status.lastAttempt || nowMs - st.status.lastAttempt >= gap) {
          try { await kse30Refresh(env, { nowMs, overrides: ov }); st = JSON.parse((await env.LICENSE_KV.get('psx_kse30')) || '{}'); } catch (e) { /* stored data is served as-is */ }
        }
        return pxJson(kse30SessionPayload(st, nowMs, ov, main.pstate));
      } catch (e) { return pxJson({ ok: false, error: 'read failed' }, 500); }
    }
    // ── SOLAR_IRR route: observed daily GHI per city (GET, same-origin). Reads KV only — never calls NASA from a visitor request. ──
    if (url.pathname === "/api/solar-irradiation" && request.method === "GET") {
      if (!pxSameOrigin(request, url)) return pxJson({ error: 'forbidden' }, 403);
      try {
        const st = JSON.parse((await env.LICENSE_KV.get('solar_irr')) || '{}');
        return pxJson(solarIrrApiPayload(st, Date.now()));
      } catch (e) { return pxJson({ ok: false, error: 'read failed' }, 500); }
    }
    if (url.pathname === "/api/lpg-consumer-update" && request.method === "POST") {
      const _pxDeny = await requireFuelAdmin(request, url);
      if (_pxDeny) return _pxDeny;
      try {
        const v = validateLpgConsumerEntry(await request.json());
        if (!v.ok) return pxJson({ ok: false, error: v.error }, 400);
        const hist = JSON.parse((await env.LICENSE_KV.get('lpg_consumer_history')) || '[]');
        const m = mergeLpgConsumerHistory(hist, { ...v.record, enteredAt: new Date().toISOString() });
        if (m.status === 'conflict') return pxJson({ ok: false, error: 'A different consumer price already exists for effective date ' + v.record.effective + ' (' + m.stored + ' Rs./kg). Existing records are never overwritten.' }, 409);
        if (!env.APPS_SCRIPT_URL || !env.FUEL_API_SECRET) return pxJson({ ok: false, error: 'APPS_SCRIPT_URL / FUEL_API_SECRET not configured' }, 503);
        let sheet;
        try {
          const r = await fetch(env.APPS_SCRIPT_URL, { method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ secret: env.FUEL_API_SECRET, action: 'lpg-consumer-upsert', record: v.record }),
            signal: AbortSignal.timeout(FUEL_APPS_SCRIPT_TIMEOUT_MS) });
          sheet = await r.json();
        } catch (e) { return pxJson({ ok: false, error: 'Sheet write failed: ' + String(e && e.message || e).slice(0, 150) }, 502); }
        if (!sheet || !sheet.ok || !['inserted', 'unchanged'].includes(sheet.status))
          return pxJson({ ok: false, error: 'Sheet rejected the record: ' + String((sheet && (sheet.error || sheet.status)) || 'unknown').slice(0, 150) }, 502);
        if (m.status === 'inserted') await env.LICENSE_KV.put('lpg_consumer_history', JSON.stringify(m.history), { expirationTtl: 86400 * 800 });
        return pxJson({ ok: true, status: m.status, sheetStatus: sheet.status, saved: v.record });
      } catch (e) { return pxJson({ ok: false, error: 'Invalid request' }, 400); }
    }

    { const _ogm = await ogmRoute(request, url, env, ctx); if (_ogm) return _ogm; }   // OGRA monitor routes (/ogra-monitor, /api/ogra-monitor*)
    if (url.pathname === "/api/fuel" && request.method === "GET") {
      await ogmLoadNotices(env);
      const fuelRef = request.headers.get('Referer') || '';
      if (!fuelRef.startsWith(url.origin)) {
        return new Response('{"error":"forbidden"}', { status:403, headers:{'Content-Type':'application/json'} });
      }
      try {
        let fuelResult = null;

        // ── Step 1: Try Google Sheet via Apps Script (PRIMARY — always authoritative) ──
        const appsScriptUrlF = env.APPS_SCRIPT_URL;
        if (appsScriptUrlF) {
          try {
            const sheetResp = await fetch(appsScriptUrlF, {
              method: 'GET',
              signal: AbortSignal.timeout(8000)
            });
            const sheetText = await sheetResp.text();
            const sheetData = JSON.parse(sheetText);
            if (sheetData.ok && Array.isArray(sheetData.history) && sheetData.history.length > 0) {
              const latest = sheetData.history[0];
              if (latest.petrol > 200) {
                // Build effective date from date string "1 Dec 2026" -> "2026-12-01"
                const MONTHS2 = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
                const dp = (latest.date||'').split(' ');
                let eff = latest.effective || '';
                if (!eff && dp.length === 3) {
                  const mo = MONTHS2.indexOf(dp[1]);
                  if (mo !== -1) eff = dp[2]+'-'+('0'+(mo+1)).slice(-2)+'-'+('0'+parseInt(dp[0])).slice(-2);
                }
                fuelResult = {
                  petrol: latest.petrol, diesel: latest.diesel,
                  ldo: latest.ldo || null,
                  kerosene: latest.kerosene, lpg: latest.lpg,
                  effective: eff, source: 'sheet', manualUpdate: true, savedAt: Date.now()
                };
                // The Sheet's explicit stale flags (K/L/M) are authoritative: forward them even when the
                // price cells are populated.
                applySheetStaleFlags(fuelResult, latest);
                if (latest.meta) fuelResult._sheetMeta = latest.meta;
                // Sync KV with fresh Sheet data
                try {
                  await env.LICENSE_KV.put('fuel_history', JSON.stringify(sheetData.history.map(h => (h.lpg > 0 ? { ...h, lpgSource: FUEL_OGRA_LPG_SOURCE } : h))), { expirationTtl: 86400 * 365 });
                } catch(kvSyncErr) {}
              }
            }
          } catch(sheetErr) { /* fall through to KV */ }
        }

        // ── Step 1b: KV fallback if Sheet unavailable ─────────────────────────
        if (!fuelResult) {
          try {
            const histVal = await env.LICENSE_KV.get('fuel_history');
            if (histVal) {
              const hist = JSON.parse(histVal);
              if (Array.isArray(hist) && hist.length > 0) {
                const latest = hist[0];
                if (latest.petrol > 200) {
                  fuelResult = {
                    petrol: latest.petrol, diesel: latest.diesel,
                    ldo: latest.ldo || null,
                    kerosene: latest.kerosene, lpg: kvLpgVerified(latest) ? latest.lpg : null,
                    effective: latest.effective || '', source: 'kv-cache',
                    manualUpdate: true, savedAt: Date.now()
                  };
                }
              }
            }
          } catch(eKv) {}
        }

        // ── Step 2: If Sheet+KV both empty, try live scrape ──────────────────
        // Helper: parse price+date from scraped HTML
        function parseFuelHtml(html) {
          const petrolM  = html.match(/[Pp]etrol[^<]{0,200}Rs\.?\s*(\d{3}(?:\.\d{1,2})?)/i)
                        || html.match(/Rs\.?\s*(\d{3}(?:\.\d{1,2})?)[^<]{0,60}[Pp]etrol/i);
          const dieselM  = html.match(/[Hh]igh.{0,10}[Ss]peed[^<]{0,200}Rs\.?\s*(\d{3}(?:\.\d{1,2})?)/i)
                        || html.match(/[Dd]iesel[^<]{0,200}Rs\.?\s*(\d{3}(?:\.\d{1,2})?)/i)
                        || html.match(/Rs\.?\s*(\d{3}(?:\.\d{1,2})?)[^<]{0,60}[Dd]iesel/i);
          const keroM    = html.match(/[Kk]erosene[^<]{0,200}Rs\.?\s*(\d{3}(?:\.\d{1,2})?)/i);
          const dateM    = html.match(/effective[^<]{0,50}(\d{1,2}\s+\w+\s+\d{4})/i)
                        || html.match(/from\s+(\w+\s+\d{1,2},?\s+\d{4})/i)
                        || html.match(/(\d{4}-\d{2}-\d{2})/);
          const petrol   = petrolM  ? parseFloat(petrolM[1])  : null;
          const diesel   = dieselM  ? parseFloat(dieselM[1])  : null;
          const kerosene = keroM    ? parseFloat(keroM[1])    : null;
          let effectiveDate = new Date().toISOString().slice(0,10);
          if (dateM) {
            const parsed = new Date(dateM[1].trim());
            if (!isNaN(parsed.getTime())) effectiveDate = parsed.toISOString().slice(0,10);
          }
          if (petrol && petrol > 200 && petrol < 500 && diesel && diesel > 200) {
            return { petrol, diesel, kerosene: kerosene || null, effective: effectiveDate };
          }
          return null;
        }

        // ── Live source A: oilprices.pk JSON API — OGRA-notified rates for Petrol/Diesel/SKO/LPG
        //    Free, no auth, CC BY 4.0 — attribution: https://oilprices.pk
        //    Does NOT include LDO (OGRA does not notify LDO at the same cycle).
        if (!fuelResult) {
          try {
            const opResp = await fetch('https://oilprices.pk/api/latest', {
              headers: {
                'Accept': 'application/json',
                'User-Agent': 'OutreachNest-Market/1.0 (getoutreachnest.com)',
                'Origin': 'https://getoutreachnest.com',
              },
              signal: AbortSignal.timeout(8000)
            });
            if (opResp.ok) {
              const opData = await opResp.json();
              // Schema: { effective_date: "YYYY-MM-DD", products: [{name, price, unit}, ...] }
              const products = opData.products || opData.data || [];
              const findProd = (re) => products.find(p => re.test(p.name || p.product || ''));
              const petrolRow  = findProd(/motor\s*spirit|petrol/i);
              const dieselRow  = findProd(/high\s*speed\s*diesel|HSD/i);
              const keroRow    = findProd(/kerosene|SKO/i);
              const lpgRow     = findProd(/liquefied\s*petroleum|LPG/i);
              const petrol     = petrolRow  ? parseFloat(petrolRow.price)  : null;
              const diesel     = dieselRow  ? parseFloat(dieselRow.price)  : null;
              const kerosene   = keroRow    ? parseFloat(keroRow.price)    : null;
              // LPG: preserve PKR/kg unit — do NOT mix with per-litre rates
              const lpg        = lpgRow     ? parseFloat(lpgRow.price)     : null;
              const effective  = opData.effective_date
                                 ? String(opData.effective_date).slice(0,10)
                                 : (petrolRow && petrolRow.effective_date ? String(petrolRow.effective_date).slice(0,10) : null);
              if (petrol && petrol > 200 && petrol < 500 && diesel && diesel > 200 && effective) {
                fuelResult = {
                  petrol, diesel,
                  kerosene: kerosene || null,
                  lpg: null,                 // OGRA-only LPG design: not taken from aggregators
                  lpgUnit: 'PKR/kg',         // Gap 7: explicit unit in every record
                  ldo: null,                 // LDO not in OGRA notifications — fetched separately from PSO
                  effective,
                  fetchedAt: Date.now(),
                  source: 'oilprices.pk',
                  attribution: 'https://oilprices.pk',  // CC BY 4.0 requirement
                };
              }
            }
          } catch(e0) {}
        }

        // ── Live source B: psopk.com — PSO supply-point prices.
        //    Used specifically for LDO (not in OGRA notifications).
        //    Pricing basis: "exclusive of applicable freight charges" (PSO's own note).
        //    If fuelResult already set from oilprices.pk, only extract LDO from PSO.
        //    If oilprices.pk failed, also extract petrol/diesel/SKO from PSO as fallback.
        try {
          const pResp = await fetch('https://www.psopk.com/en/fuels/fuel-prices', {
            headers: {
              'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
              'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
              'Referer': 'https://www.google.com/',
            },
            signal: AbortSignal.timeout(10000)
          });
          if (pResp.ok) {
            const pHtml = await pResp.text();
            // PSO puts product name and price in adjacent <td> cells: <td>PRODUCT</td><td>Rs.NNN/Ltr</td>
            // [^<]* stays in one cell; </td>\s*<td[^>]*> bridges to the price cell without crossing rows.
            const petrolM  = pHtml.match(/PREMIER[^<]*<\/td>\s*<td[^>]*>\s*Rs\.?\s*([\d,]+(?:\.\d+)?)\s*(?:\/\s*(?:Ltr|Litre|L))?\s*<\/td>/i);
            const dieselM  = pHtml.match(/(?:HI-CETANE|HIGH.SPEED.DIESEL)[^<]*<\/td>\s*<td[^>]*>\s*Rs\.?\s*([\d,]+(?:\.\d+)?)\s*(?:\/\s*(?:Ltr|Litre|L))?\s*<\/td>/i);
            const keroM    = pHtml.match(/<td[^>]*>\s*SKO\s*<\/td>\s*<td[^>]*>\s*Rs\.?\s*([\d,]+(?:\.\d+)?)\s*(?:\/\s*(?:Ltr|Litre|L))?\s*<\/td>/i);
            // LDO: PSO supply-point (exclusive of freight); not equivalent to OGRA consumer retail
            const ldoM     = pHtml.match(/<td[^>]*>\s*LDO\s*<\/td>\s*<td[^>]*>\s*Rs\.?\s*([\d,]+(?:\.\d+)?)\s*(?:\/\s*(?:Ltr|Litre|L))?\s*<\/td>/i);
            // Date formats: "Effective From: December 05, 2026" / "Effective From:2022-08-16"
            const dateM    = pHtml.match(/Effective\s+From\s*:?\s*([A-Za-z]+\s+\d{1,2},?\s+\d{4})/i)
                          || pHtml.match(/Effective\s+From\s*:?\s*(\d{4}-\d{2}-\d{2})/i)
                          || pHtml.match(/Last\s+Updated\s+on\s*:\s*(\d{1,2}\s+[A-Za-z]+\s+\d{4})/i);
            // LDO: range 150–400 PKR; null if absent, out of range, or scrape failed
            const ldoPso   = ldoM && parseFloat(ldoM[1]) > 150 && parseFloat(ldoM[1]) < 400
                             ? parseFloat(ldoM[1]) : null;
            let psoEffective = null;
            if (dateM) {
              const raw = dateM[1].trim();
              // Parse without timezone interpretation to avoid UTC off-by-one
              const isoMatch = raw.match(/^(\d{4})-(\d{2})-(\d{2})$/);
              if (isoMatch) {
                psoEffective = raw;
              } else {
                const months = ['january','february','march','april','may','june',
                                'july','august','september','october','november','december'];
                const pA = raw.match(/([A-Za-z]+)\s+(\d{1,2}),?\s+(\d{4})/);
                const pB = raw.match(/(\d{1,2})\s+([A-Za-z]+)\s+(\d{4})/);
                if (pA) {
                  const mi = months.indexOf(pA[1].toLowerCase());
                  if (mi !== -1) psoEffective = pA[3]+'-'+String(mi+1).padStart(2,'0')+'-'+String(pA[2]).padStart(2,'0');
                } else if (pB) {
                  const mi = months.indexOf(pB[2].toLowerCase());
                  if (mi !== -1) psoEffective = pB[3]+'-'+String(mi+1).padStart(2,'0')+'-'+String(pB[1]).padStart(2,'0');
                }
              }
            }

            if (fuelResult) {
              // oilprices.pk already gave us petrol/diesel/SKO/LPG — only take LDO from PSO
              if (ldoPso && psoEffective) {
                fuelResult.ldo = ldoPso;
                fuelResult.ldoSource = 'psopk.com';
                fuelResult.ldoPricingBasis = 'supply-point (excl. freight)';
                fuelResult.ldoEffectivePso = psoEffective;
              }
              // Kerosene: if the primary live source had none, take PSO's SKO (same as the cron path)
              // so a fresh PSO value is not shadowed by a stale KV carry-forward.
              const keroseneFromPso = keroM ? parseFloat(keroM[1]) : null;
              if (!(fuelResult.kerosene > 0) && keroseneFromPso && keroseneFromPso > 100 && keroseneFromPso < 600 && psoEffective) {
                fuelResult.kerosene = keroseneFromPso;
                fuelResult.keroseneSource = 'psopk.com';
                fuelResult.keroseneEffective = psoEffective;
              }
            } else {
              // oilprices.pk failed — try to build full result from PSO (all five products)
              const petrolPso  = petrolM ? parseFloat(petrolM[1]) : null;
              const dieselPso  = dieselM ? parseFloat(dieselM[1]) : null;
              const kerosePso  = keroM   ? parseFloat(keroM[1])   : null;
              if (petrolPso && petrolPso > 200 && petrolPso < 500 && dieselPso && dieselPso > 200 && psoEffective) {
                fuelResult = {
                  petrol: petrolPso, diesel: dieselPso,
                  kerosene: kerosePso || null,
                  lpg: null,                // PSO page does not list LPG in PKR/kg reliably
                  lpgUnit: 'PKR/kg',        // Gap 7: explicit unit even when lpg is null
                  ldo: ldoPso,
                  ldoSource: ldoPso ? 'psopk.com' : null,
                  ldoPricingBasis: ldoPso ? 'supply-point (excl. freight)' : null,
                  effective: psoEffective,
                  fetchedAt: Date.now(),
                  source: 'psopk.com',
                };
              }
            }
          }
        } catch(e1) {}

        // ── KV Fallback helper: validate a fuel record has all required fields ──
        function isValidFuelRecord(r) {
          if (!r || typeof r !== 'object') return false;
          const p = parseFloat(r.petrol), d = parseFloat(r.diesel);
          const k = parseFloat(r.kerosene), l = parseFloat(r.lpg);
          if (!(p > 100 && p < 1000)) return false;
          if (!(d > 100 && d < 1000)) return false;
          // Kerosene and LPG are optional (LPG is OGRA-only and may legitimately be unavailable):
          // absent/null is acceptable, but a PRESENT value must still be in range.
          const present = (v) => v !== null && v !== undefined && v !== '';
          if (present(r.kerosene) && !(k > 50 && k < 1000)) return false;
          if (present(r.lpg)      && !(l > 50 && l < 1000)) return false;
          if (!r.effective || typeof r.effective !== 'string') return false;
          if (isNaN(new Date(r.effective).getTime())) return false;
          return true;
        }

        // Null-safe numeric + stale metadata carried from a stored KV record (never invents dates).
        const numOrNull = (v) => { const n = parseFloat(v); return (isFinite(n) && n > 0) ? n : null; };
        const staleMeta = (r) => {
          const o = {};
          for (const f of ['ldo', 'kerosene', 'lpg']) {
            if (r[f + 'Stale'] === true) o[f + 'Stale'] = true;
            if (r[f + 'Effective']) o[f + 'Effective'] = r[f + 'Effective'];
            if (r[f + 'FirstSeen']) o[f + 'FirstSeen'] = r[f + 'FirstSeen'];
          }
          if (r.ldoPricingBasis) o.ldoPricingBasis = r.ldoPricingBasis;
          if (!kvLpgVerified(r)) { delete o.lpgStale; delete o.lpgEffective; delete o.lpgFirstSeen; }
          return o;
        };

        // ── Fallback 1: fuel_rates KV (latest manually-saved rate via Admin Panel) ──
        if (!fuelResult) {
          try {
            const kvRaw = await env.LICENSE_KV.get('fuel_rates');
            if (kvRaw) {
              const kv = JSON.parse(kvRaw);
              if (isValidFuelRecord(kv)) {
                fuelResult = {
                  petrol: parseFloat(kv.petrol), diesel: parseFloat(kv.diesel),
                  ldo: numOrNull(kv.ldo),
                  kerosene: numOrNull(kv.kerosene), lpg: kvLpgVerified(kv) ? numOrNull(kv.lpg) : null,
                  lpgUnit: kv.lpgUnit || 'PKR/kg',  // Gap 7: preserve from KV or add default
                  effective: kv.effective,
                  savedAt: kv.savedAt || null,
                  source: 'fuel_rates-kv',
                  ...staleMeta(kv)
                };
              }
            }
          } catch(e3) {}
        }

        // ── Fallback 2: fuel_history KV — find actual latest by effective date ──
        if (!fuelResult) {
          try {
            const histRaw = await env.LICENSE_KV.get('fuel_history');
            if (histRaw) {
              const hist = JSON.parse(histRaw);
              if (Array.isArray(hist) && hist.length > 0) {
                // Sort by effective date descending — do not assume index 0 is latest
                const valid = hist
                  .filter(h => isValidFuelRecord(h))
                  .sort((a, b) => new Date(b.effective).getTime() - new Date(a.effective).getTime());
                if (valid.length > 0) {
                  const h = valid[0];
                  fuelResult = {
                    petrol: parseFloat(h.petrol), diesel: parseFloat(h.diesel),
                    ldo: numOrNull(h.ldo),
                    kerosene: numOrNull(h.kerosene), lpg: kvLpgVerified(h) ? numOrNull(h.lpg) : null,
                    lpgUnit: h.lpgUnit || 'PKR/kg',  // Gap 7: preserve from KV or add default
                    effective: h.effective,
                    savedAt: h.savedAt || null,
                    source: 'fuel_history-kv',
                    ...staleMeta(h)
                  };
                }
              }
            }
          } catch(e4) {}
        }

        // ── All sources unavailable — return explicit error, never fabricate prices ──
        if (!fuelResult) {
          return new Response(JSON.stringify({
            error: 'unavailable',
            msg: 'Fuel prices temporarily unavailable. All live sources and KV cache are empty or invalid.'
          }), {
            status: 503,
            headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*' }
          });
        }

        // ── Stale secondary prices (LDO / kerosene / LPG): if the chosen record lacks one
        //    (e.g. PSO unavailable on a new date, Sheet cell intentionally blank), carry forward
        //    the last verified KV value, flagged `<field>Stale=true` with its ORIGINAL effective
        //    date in `<field>Effective`. Never invent a price or date.
        try {
          const need = ['ldo', 'kerosene', 'lpg'].filter(f => !(fuelResult[f] > 0));
          if (need.length) {
            const kvRaw = await env.LICENSE_KV.get('fuel_rates');
            if (kvRaw) {
              const kv = JSON.parse(kvRaw);
              const range = { ldo: [150, 400], kerosene: [100, 600], lpg: [100, 1500] };
              for (const f of need) {
                if (f === 'lpg' && !kvLpgVerified(kv)) continue;   // never resurrect unverified LPG
                const v = kv[f] ? parseFloat(kv[f]) : null;
                if (v && v > range[f][0] && v < range[f][1]) {
                  fuelResult[f] = v;
                  fuelResult[f + 'Stale'] = true;
                  // Never substitute the record-level date: if the stored value has no real effective
                  // date, report null (and FirstSeen, if known) instead of implying one.
                  fuelResult[f + 'Effective'] = kv[f + 'Effective'] || null;
                  if (kv[f + 'FirstSeen']) fuelResult[f + 'FirstSeen'] = kv[f + 'FirstSeen'];
                  if (f === 'ldo' && !fuelResult.ldoPricingBasis && kv.ldoPricingBasis) fuelResult.ldoPricingBasis = kv.ldoPricingBasis;
                }
              }
            }
          }
        } catch(e5) {}

        // Metadata for Sheet-flagged stale values: Effective/FirstSeen only from a MATCHING KV value, else null.
        try {
          if (['ldo', 'kerosene', 'lpg'].some(f => fuelResult[f + 'Stale'] === true && fuelResult[f + 'Effective'] === undefined)) {
            const kvRawM = await env.LICENSE_KV.get('fuel_rates');
            attachMatchingKvMeta(fuelResult, kvRawM ? JSON.parse(kvRawM) : null);
          }
        } catch(e6) {}

        // Gap 7: ensure lpgUnit is present in every API response
        if (!fuelResult.lpgUnit) fuelResult.lpgUnit = 'PKR/kg';
        finalizeFuelMeta(fuelResult);   // v36: per-fuel source/effective/fetched/stale

        return new Response(JSON.stringify(fuelResult), {
          status: 200,
          headers: {
            'Content-Type': 'application/json',
            'Cache-Control': 'no-store',  // Never edge-cache — always fetch fresh from source
            'Access-Control-Allow-Origin': '*',
          }
        });
      } catch(e) {
        return new Response('{"error":"fetch_failed","msg":"' + e.message + '"}', { status:502, headers:{'Content-Type':'application/json'} });
      }
    }

    // ── Solar Prices GET — Sheet-primary, KV fallback ──────────────────────
    if (url.pathname === "/api/solar" && request.method === "GET") {
      const solarRef = request.headers.get('Referer') || '';
      if (!solarRef.startsWith(url.origin)) {
        return new Response('{"error":"forbidden"}', { status:403, headers:{'Content-Type':'application/json'} });
      }
      try {
        const SOLAR_SHEET_APPS_URL = env.APPS_SCRIPT_URL; // same Apps Script, ?type=solar
        // No hard-coded price list: if neither the Sheet nor the KV copy has data the API says so (source 'unavailable'); it never invents prices.
        const SOLAR_UNAVAILABLE = { panels:[], inverters:[], batteries:[], others:[], allItems:[], groups:{}, source:'unavailable', updatedAt:null, contract:2 };
        // The Sheet can hand back a JS Date string ("Thu Dec 03 2026 00:00:00 GMT+0500 ..."); the API contract is an ISO PKT date (YYYY-MM-DD) or '' when unknown.
        const solarIsoDay = (v) => {
          const s = String(v == null ? '' : v).trim();
          if (!s) return '';
          if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
          const t = Date.parse(s);
          return isFinite(t) ? new Date(t + 5 * 3600000).toISOString().slice(0, 10) : '';
        };
        // A status is trusted only when the script that served the row checks its signature (solarSchema 2); otherwise it is dropped.
        const solarNormItem = (i) => {
          const o = Object.assign({}, i, { updatedAt: solarIsoDay(i && i.updatedAt) });
          if (o.solarSchema !== SOLAR_SCHEMA) for (const k of Object.keys(o)) if (/^(verification)?status$/i.test(k.replace(/[^a-z]/gi, ''))) delete o[k];
          return o;
        };

        // ── Public verified-only filter ─────────────────────────────────────────────
        // The Sheet only carries Category|Name|Price|Unit|UpdatedAt, so every Sheet row is unverified until evidence fields exist. The public API must never publish
        // unverified prices. This predicate mirrors the page's seClassify() (market.html SOLAR_EQ block) minus its display-only rules (14-day staleness, future-date
        // rejection and the owner-set panel price band), so the Worker never hides a record the page would draw (verified OR stale). The page still re-classifies everything.
        const SOLAR_ALIAS = { brand:['brand'], model:['model'], category:['category'], specs:['specs','specifications','specification'], price:['price'], unit:['unit'],
          source:['source'], count:['sourcecount','sources'], date:['lastverified','verifiedon','verifieddate'], status:['verificationstatus','status'], verifier:['verifiedby','verifier'] };
        const solarStr = (v) => (typeof v === 'string' || typeof v === 'number') ? String(v).trim() : '';
        const solarKeyMap = (it) => { const m = {}; if (it && typeof it === 'object') Object.keys(it).forEach((k) => { m[String(k).toLowerCase().replace(/[^a-z0-9]/g, '')] = it[k]; }); return m; };
        const solarField = (m, f) => { const a = SOLAR_ALIAS[f]; for (let i = 0; i < a.length; i++) { if (m[a[i]] !== undefined && m[a[i]] !== null) { const s = solarStr(m[a[i]]); if (s) return s; } } return ''; };
        const solarVerifiedRecord = (it) => {
          const m = solarKeyMap(it);
          if (!/^(panel|inverter|batter)/i.test(solarField(m, 'category'))) return false;
          for (const f of ['brand', 'model', 'specs', 'unit', 'source', 'verifier']) if (!solarField(m, f)) return false;
          const c = solarField(m, 'count'); if (!/^\d+$/.test(c) || +c < 1) return false;
          const d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(solarField(m, 'date')); if (!d) return false;
          const dt = new Date(Date.UTC(+d[1], +d[2] - 1, +d[3]));
          if (dt.getUTCFullYear() !== +d[1] || dt.getUTCMonth() !== +d[2] - 1 || dt.getUTCDate() !== +d[3]) return false;
          if (dt.getTime() > Date.now() + 5 * 3600000) return false;   // future date (PKT) is not a verification
          if (solarField(m, 'status').toLowerCase() !== 'verified') return false;
          const ps = solarStr(m.price); if (!ps || !/^(\d{1,3}(,\d{3})+|\d+)(\.\d+)?$/.test(ps)) return false;
          const pn = parseFloat(ps.replace(/,/g, '')); return isFinite(pn) && pn > 0 && pn < 1e9;
        };
        // Full payload only for a VALID, UNEXPIRED verifier session (existing svVerifyToken: HMAC + expiry + account still configured). A cookie merely being present proves nothing.
        const solarIsVerifierSession = async () => {
          try {
            const sfs = request.headers.get('Sec-Fetch-Site'); if (sfs && sfs !== 'same-origin') return false;
            const cfg = svConfig(env); if (!cfg) return false;
            return !!(await svVerifyToken(env, svGetCookie(request, SV_COOKIE), cfg.accounts));
          } catch (eV) { return false; }
        };
        const solarPublicView = (d) => {
          const items = (Array.isArray(d.allItems) ? d.allItems : []).filter(solarVerifiedRecord).filter((i) => env.SOLAR_SHOW_TEST_RECORDS === 'yes' || !svKeyPart(i.name).startsWith('zz-test')).map((i) => { const o = Object.assign({}, i); delete o.sheetRow; return o; });
          const cat = (i) => solarField(solarKeyMap(i), 'category');   // same header aliasing the predicate used
          // Evidence-format records identify themselves by brand + model, not by a 'name' column; keep the legacy array/group entries identifiable (never invented: both parts come from the record itself).
          const nm = (i) => solarStr(i.name) || [solarField(solarKeyMap(i), 'brand'), solarField(solarKeyMap(i), 'model')].filter(Boolean).join(' ');
          const cut = (i) => ({ name: nm(i), price: i.price, unit: i.unit, category: i.category, updatedAt: i.updatedAt });
          const groups = {};
          items.forEach((i) => { const c = cat(i) || 'Other'; (groups[c] = groups[c] || []).push({ name: nm(i), price: i.price, unit: i.unit, updatedAt: i.updatedAt }); });
          return Object.assign({}, d, {
            panels:    items.filter((i) => /panel/i.test(cat(i))).map(cut),
            inverters: items.filter((i) => /inverter/i.test(cat(i))).map(cut),
            batteries: items.filter((i) => /batter/i.test(cat(i))).map(cut),
            others:    items.filter((i) => !(/panel|inverter|batter/i.test(cat(i)))).map(cut),
            allItems:  items,
            groups:    groups,
            updatedAt: items.map((i) => i.updatedAt).filter(Boolean).sort().pop() || ''
          });
        };

        const verifierSession = await solarIsVerifierSession();
        // The board never shows who verified a record; it only needs the field to be present. Names stay with signed-in verifiers.
        const solarNoName = (i) => { const o = Object.assign({}, i); Object.keys(o).forEach((k) => { if (SOLAR_ALIAS.verifier.indexOf(k.toLowerCase().replace(/[^a-z0-9]/g, '')) >= 0 && solarStr(o[k])) o[k] = 'withheld'; }); return o; };

        let solarData = null;
        const writtenAt = await solarWrittenAt(env);

        // Public requests reuse a recent copy, so visitors (or a flood) do not each start an Apps Script run. Writes delete the copy.
        if (!verifierSession) {
          try {
            const c = JSON.parse(await env.LICENSE_KV.get('solar_prices'));
            const age = Date.now() - (c && c.sheetAt);
            const failedJustNow = Date.now() - (solarReadFailed.get(env.LICENSE_KV) || 0) < SOLAR_RETRY_MS;
            if (c && Array.isArray(c.allItems) && c.sheetAt && c.sheetAt >= writtenAt && ((age >= 0 && age < SOLAR_FRESH_MS) || failedJustNow))
              solarData = Object.assign({}, c, { allItems: c.allItems.map(solarNormItem), source: 'kv-cache' }, age < SOLAR_FRESH_MS ? {} : { stale: true, asOf: new Date(c.sheetAt).toISOString() });
          } catch (eC) {}
        }

        // Step 1: Try Google Sheet via Apps Script (PRIMARY)
        if (!solarData && SOLAR_SHEET_APPS_URL) {
          const startedAt = Date.now();
          try {
            // Evidence fields come only from an authenticated POST (secret in the body, server side; never in a URL or a response).
            const shCall = async (u, init) => JSON.parse(await (await fetch(u, Object.assign({ signal: AbortSignal.timeout(8000) }, init))).text());
            let shData = env.FUEL_API_SECRET ? await shCall(SOLAR_SHEET_APPS_URL, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ secret: env.FUEL_API_SECRET, action: 'solar-read-v2' }) }) : {};
            // A reply without solarSchema means the script has no such route: use the public six-field read, which can verify nothing.
            // A refused credential, a busy script or a network error is a failed read and goes to the KV copy instead.
            if (shData.solarSchema !== SOLAR_SCHEMA && !/busy|lock|unauthori/i.test(String(shData.error || ''))) shData = await shCall(SOLAR_SHEET_APPS_URL + '?type=solar', { method: 'GET' });
            // An empty Sheet from the authenticated read is a real answer: deleted records must not come back from the KV copy.
            if (shData.ok && Array.isArray(shData.items) && (shData.items.length > 0 || shData.solarSchema === SOLAR_SCHEMA)) {
              // Build panels/inverters/batteries structure from Sheet items
              const items     = shData.items.map(solarNormItem);
              const panels    = items.filter(i => /panel/i.test(i.category));
              const inverters = items.filter(i => /inverter/i.test(i.category));
              const batteries = items.filter(i => /batter/i.test(i.category));
              const others    = items.filter(i => !(/panel|inverter|batter/i.test(i.category)));
              solarData = {
                panels:    panels.map(i => ({name:i.name, price:i.price, unit:i.unit, category:i.category, updatedAt:i.updatedAt})),
                inverters: inverters.map(i => ({name:i.name, price:i.price, unit:i.unit, category:i.category, updatedAt:i.updatedAt})),
                batteries: batteries.map(i => ({name:i.name, price:i.price, unit:i.unit, category:i.category, updatedAt:i.updatedAt})),
                others:    others.map(i => ({name:i.name, price:i.price, unit:i.unit, category:i.category, updatedAt:i.updatedAt})),
                allItems:  items,
                groups:    shData.groups || {},
                source:    'google-sheet',
                contract:  2,
                updatedAt: items.map(i => i.updatedAt).filter(Boolean).sort().pop() || ''
              };
              // Sync to KV
              // The KV copy can outlive a rollback to a Worker that does not filter: no sheetRow, and no evidence for unverified rows.
              const solarCopy = (i) => { if (!solarVerifiedRecord(i)) return { category:i.category, name:i.name, price:i.price, unit:i.unit, updatedAt:i.updatedAt }; const o = solarNoName(i); delete o.sheetRow; return o; };
              try {
                // A slower, older read must not replace a newer copy or one taken after a write.
                let newer = false; try { newer = JSON.parse(await env.LICENSE_KV.get('solar_prices')).sheetAt > startedAt; } catch (eN) {}
                if (!newer && startedAt >= await solarWrittenAt(env))
                  await env.LICENSE_KV.put('solar_prices', JSON.stringify(Object.assign({}, solarData, { sheetAt: startedAt, allItems: items.map(solarCopy) })), {expirationTtl: 86400});
              } catch(eS){}
            }
          } catch(shErr) {}
          if (!solarData) solarReadFailed.set(env.LICENSE_KV, Date.now());
        }

        // Step 2: KV fallback
        if (!solarData) {
          try {
            const kvVal = await env.LICENSE_KV.get('solar_prices');
            if (kvVal) {
              const parsed = JSON.parse(kvVal);
              if (parsed && parsed.sheetAt && parsed.sheetAt < writtenAt) throw new Error('copy older than the last write');
              const kvAll = Array.isArray(parsed && parsed.allItems) && parsed.allItems.length
                ? parsed.allItems
                : [].concat(
                    ((parsed && parsed.panels) || []).map(i => Object.assign({ category: 'Panels' }, i)),
                    ((parsed && parsed.inverters) || []).map(i => Object.assign({ category: 'Inverters' }, i)),
                    ((parsed && parsed.batteries) || []).map(i => Object.assign({ category: 'Batteries' }, i)));
              if (kvAll.length > 0) {
                // The live read failed: a copy of the Sheet is marked as old, with its time. (Only such copies hold verified records.)
                solarData = { ...parsed, allItems: kvAll.map(solarNormItem), source: 'kv-cache', contract: 2 };
                if (parsed.sheetAt) Object.assign(solarData, { stale: true, asOf: new Date(parsed.sheetAt).toISOString() });
              }
            }
          } catch(eKv) {}
        }

        // Step 3: nothing available — say so (no invented prices)
        if (!solarData) solarData = SOLAR_UNAVAILABLE;

        // Public callers get verified records only; a valid verifier session keeps the full payload (the admin editor lists/deletes unverified rows).
        if (solarData !== SOLAR_UNAVAILABLE) {
          delete solarData.sheetAt;
          if (!verifierSession) { solarData = solarPublicView(solarData); solarData.allItems = solarData.allItems.map(solarNoName); }
          else if (Array.isArray(solarData.allItems)) solarData = Object.assign({}, solarData, { allItems: await Promise.all(solarData.allItems.map(async (i) => Object.assign({}, i, { rev: await svRev(i) }))) });   // token for Edit/Delete
        }

        return new Response(JSON.stringify(solarData), {
          status: 200,
          headers: {
            'Content-Type': 'application/json',
            'Cache-Control': 'no-store',
            'Access-Control-Allow-Origin': '*',
          }
        });
      } catch(e) {
        return new Response('{"error":"solar_failed"}', { status:502, headers:{'Content-Type':'application/json'} });
      }
    }

    // ── Solar verifier auth + writes (Phase A) ────────────────────────────
    // Replaces the Referer-only guard. Named verifiers, per-user session, strict validation,
    // idempotency and audit: see the SOLAR_VERIFIER block above. Cron, /admin and fuel routes are untouched.
    if (url.pathname === "/api/verifier-login")   return svHandleLogin(request, url, env);
    if (url.pathname === "/api/verifier-logout")  return svHandleLogout(request, url, env);
    if (url.pathname === "/api/verifier-session") return svHandleSession(request, url, env);
    if (url.pathname === "/api/solar-update")     return svHandleWrite('solar-upsert', request, url, env);
    if (url.pathname === "/api/solar-delete")     return svHandleWrite('solar-delete', request, url, env);
    if (url.pathname === "/api/solar-edit")       return svHandleWrite('solar-edit', request, url, env);
    { const _a = /^\/api\/solar-auto\/(status|run|enable|disable)$/.exec(url.pathname); if (_a) return svHandleAuto(_a[1], request, url, env); }

    // ── Gold/Silver proxy (session-authenticated) ─────────────────────────
    // Dashboard fetches /api/gold — Worker fetches xaus.com server-side
    // (no CORS issue) and returns the data with CORS headers for the dashboard.
    if (url.pathname === "/api/gold" && request.method === "GET") {
      const goldRef = request.headers.get('Referer') || '';
      if (!goldRef.startsWith(url.origin)) {
        return new Response('{"error":"forbidden"}', { status:403, headers:{'Content-Type':'application/json'} });
      }
      try {
        // Fallback chain: xaus.com → metals.live → frankfurter → error
        let goldResult = null;

        // Try 1: xaus.com — free, no auth, CORS open, returns spot_usd_oz + PKR fx_rate
        try {
          const xResp = await fetch('https://xaus.com/api/v1/spot', {
            headers: { 'Accept': 'application/json', 'User-Agent': 'Mozilla/5.0 (compatible; OutreachNest/1.0)' }
          });
          const xData = await xResp.json();
          if (xData && xData.spot_usd_oz && xData.spot_usd_oz > 100) {
            const pkrRate = (xData.fx_rates && xData.fx_rates.PKR) ? xData.fx_rates.PKR : null;
            goldResult = {
              XAU: xData.spot_usd_oz,
              XAG: xData.silver_usd_oz || null,
              PKR: pkrRate,
              source: 'xaus.com',
            };
          }
        } catch(e1) {}

        // Try 2: metals.live — free, no auth
        if (!goldResult) {
          try {
            const mResp = await fetch('https://api.metals.live/v1/spot', {
              headers: { 'User-Agent': 'Mozilla/5.0 (compatible; OutreachNest/1.0)', 'Accept': 'application/json' }
            });
            const mData = await mResp.json();
            if (Array.isArray(mData)) {
              const xau = mData.find(m => /gold/i.test(m.metal || m.name || ''));
              const xag = mData.find(m => /silver/i.test(m.metal || m.name || ''));
              if (xau && xau.price > 0) {
                goldResult = { XAU: xau.price, XAG: xag ? xag.price : null, source: 'metals.live' };
              }
            } else if (mData && (mData.XAU || mData.gold)) {
              goldResult = { XAU: mData.XAU || mData.gold, XAG: mData.XAG || mData.silver || null, source: 'metals.live' };
            }
          } catch(e2) {}
        }

        // Try 3: frankfurter.app — ECB rates, XAU available
        if (!goldResult) {
          try {
            const fResp = await fetch('https://api.frankfurter.app/latest?from=XAU&to=USD,XAG', {
              headers: { 'Accept': 'application/json' }
            });
            const fData = await fResp.json();
            if (fData && fData.rates && fData.rates.USD) {
              goldResult = { XAU: fData.rates.USD, XAG: fData.rates.XAG ? (fData.rates.USD / fData.rates.XAG) : null, source: 'frankfurter' };
            }
          } catch(e3) {}
        }

        if (!goldResult) throw new Error('all gold sources failed');

        return new Response(JSON.stringify(goldResult), {
          status: 200,
          headers: {
            'Content-Type': 'application/json',
            'Cache-Control': 'no-store',
            'Access-Control-Allow-Origin': '*',
          }
        });
      } catch(e) {
        return new Response('{"error":"fetch_failed","msg":"'+e.message+'"}', { status:502, headers:{'Content-Type':'application/json'} });
      }
    }

    // ── Blog post pages: inject per-post metadata server-side ──────────────
    // /post?p=SLUG is the clean-URL pattern for all blog posts. The static
    // post.html template has generic title/description/canonical for ALL posts;
    // this intercepts the request and returns a version with correct values
    // injected for the specific slug before any JavaScript runs, so Ahrefs,
    // Google, and all social OG bots see unique metadata per post.
    // v28: 301 redirect /post.html → /post to eliminate the duplicate-URL issue.
    // /post.html and /post serve identical content; having both indexable creates
    // canonical ambiguity. Redirect to the clean canonical form.
    
    // ── posts.js — v40: serve static file directly (has all img fields) ──
    // Dynamic generation from posts-data.json removed — posts.js is the source of truth.
    // Just pass through to static asset with no-store to prevent caching.
    if (url.pathname === "/posts.js") {
      const resp = await env.ASSETS.fetch(request);
      const headers = new Headers(resp.headers);
      headers.set("Cache-Control", "no-store");
      return new Response(resp.body, { status: resp.status, headers });
    }

    if (url.pathname === "/post.html") {
      // v41: Direct redirect to canonical /blog/slug (skip double-hop via /post)
      const slug = url.searchParams.get("p");
      if (slug) {
        const clean = Object.hasOwn(SLUG_REDIRECTS, slug) ? SLUG_REDIRECTS[slug] : slug;
        return Response.redirect("https://getoutreachnest.com/blog/" + clean, 301);
      }
      return Response.redirect("https://getoutreachnest.com/blog", 301);
    }

    // v41: /blog/slug → canonical article page
    // Trailing slash redirect: /blog/slug/ → /blog/slug
    if (url.pathname.match(/^\/blog\/[a-z0-9][a-z0-9-]{2,100}\/$/) ) {
      return Response.redirect("https://getoutreachnest.com" + url.pathname.slice(0, -1), 301);
    }
    const blogSlugMatch = url.pathname.match(/^\/blog\/([a-z0-9][a-z0-9-]{2,100})$/);
    if (blogSlugMatch) {
      if (Object.hasOwn(SLUG_REDIRECTS, blogSlugMatch[1])) {
        return Response.redirect("https://getoutreachnest.com/blog/" + SLUG_REDIRECTS[blogSlugMatch[1]], 301);
      }
      return handlePostPage(request, env, ctx, blogSlugMatch[1]);
    }

    if (url.pathname === "/post" && !url.searchParams.get("p")) {
      return Response.redirect("https://getoutreachnest.com/blog", 301);
    }

    if (url.pathname === "/post") {
      const slug = url.searchParams.get("p");
      if (slug) {
        // 301 redirect old truncated slugs → clean canonical slugs (v15)
        const newSlug = SLUG_REDIRECTS[slug];
        if (newSlug) {
          return Response.redirect(
            "https://getoutreachnest.com/blog/" + newSlug,
            301
          );
        }
        // v41: permanent redirect to canonical /blog/slug
        return Response.redirect("https://getoutreachnest.com/blog/" + slug, 301);
      }
      // /post with no ?p= param — serve the template with noindex so the bare
      // /post URL is not treated as a separate indexable page by crawlers.
      const rawResp = await env.ASSETS.fetch(request);
      const html = await rawResp.text();
      const noindexHtml = html.replace(
        /<meta\s+name="robots"[^>]*>/i,
        '<meta name="robots" content="noindex, follow">'
      );
      return new Response(noindexHtml, {
        status: 200,
        headers: { "Content-Type": "text/html; charset=UTF-8", "Cache-Control": "public, max-age=3600" },
      });
    }

    // IndexNow key verification file — served as plain text so search engines can
    // confirm site ownership and accept IndexNow URL-change submissions.
    if (url.pathname === "/1257f0fc794749fa896e8d3c4e1af272.txt") {
      return new Response("1257f0fc794749fa896e8d3c4e1af272", {
        status: 200,
        headers: { "Content-Type": "text/plain", "Cache-Control": "public, max-age=86400" },
      });
    }

    // v24: Dynamic sitemap.xml — generated from POSTS_META so it is always in sync.
    // GSC "invalid sitemap" was caused by the static sitemap.xml file being missing
    // or outdated. Now the Worker generates it on the fly from the canonical list.
    if (url.pathname === "/sitemap.xml") {
      const BASE = "https://getoutreachnest.com";
      const today = new Date().toISOString().slice(0, 10); // YYYY-MM-DD
      const SITE_PUB_DATE = "2026-09-01";
      const mainPages = [
        { loc: `${BASE}/`,         lastmod: today,         priority: "1.0", changefreq: "weekly"  },
        { loc: `${BASE}/blog`,     lastmod: today,         priority: "0.9", changefreq: "weekly"  },
        { loc: `${BASE}/download`, lastmod: today,         priority: "0.9", changefreq: "monthly" },
        { loc: `${BASE}/services`, lastmod: today,         priority: "0.8", changefreq: "monthly" },
        { loc: `${BASE}/niches`,   lastmod: today,         priority: "0.8", changefreq: "monthly" },
        { loc: `${BASE}/contact`,  lastmod: today,         priority: "0.7", changefreq: "monthly" },
      ];
      // v28: per-post lastmod from posts-data.json; fall back to SITE_PUB_DATE
      let postDatesMap = {};
      try {
        const pdResp = await env.ASSETS.fetch(
          new Request(new URL("/posts-data.json", request.url).href, { method: "GET" })
        );
        if (pdResp.ok) {
          const pdArr = await pdResp.json();
          pdArr.forEach(p => { postDatesMap[p.slug] = postDateToISO(p.date); });
        }
      } catch(e) {}

      // Use posts-data.json slugs if available (always up-to-date);
      // fall back to POSTS_META keys (covers pre-deployment edge case).
      const sitemapSlugs = Object.keys(postDatesMap).length
        ? Object.keys(postDatesMap)
        : Object.keys(POSTS_META);

      const postEntries = sitemapSlugs.map(slug => ({
        loc: `${BASE}/blog/${slug}`,
        lastmod: postDatesMap[slug] || SITE_PUB_DATE,
        priority: "0.7",
        changefreq: "monthly",
      }));
      const allEntries = [...mainPages, ...postEntries];
      const urlTags = allEntries.map(e =>
        `  <url>\n    <loc>${e.loc}</loc>\n    <lastmod>${e.lastmod}</lastmod>\n    <changefreq>${e.changefreq}</changefreq>\n    <priority>${e.priority}</priority>\n  </url>`
      ).join("\n");
      const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urlTags}\n</urlset>`;
      return new Response(xml, {
        status: 200,
        headers: {
          "Content-Type": "application/xml; charset=UTF-8",
          "Cache-Control": "public, max-age=3600, s-maxage=86400",
        },
      });
    }

    // robots.txt — served as a static file from ASSETS (not overridden here).
    // The existing static robots.txt already correctly: allows all AI SEARCH bots
    // (GPTBot, ClaudeBot, PerplexityBot, Google-Extended, etc.) and intentionally
    // blocks pure training scrapers (CCBot, Bytespider, Amazonbot) which provide
    // no SEO value. Ahrefs "AI bots blocked" warning fires because it lumps training
    // scrapers together with search bots — the configuration is correct as-is.
    // Fall through to env.ASSETS.fetch() below to serve the static file unchanged.

    // 301 redirect for /8443 → / (port number URL crawled by some bots)
    if (url.pathname === "/8443") {
      return new Response(null, {
        status: 301,
        headers: { "Location": "https://getoutreachnest.com/", "Cache-Control": "public, max-age=86400" },
      });
    }

    // 301 redirect for homepage tracking parameter variants → clean canonical URL.
    // /?ref=*, /?via=*, /?utm_source=* are how external listing platforms link to
    // this site. Ahrefs crawls them as separate orphan pages. Redirect to / to consolidate.
    if (url.pathname === "/" && request.method === "GET" &&
        (url.searchParams.has("ref") || url.searchParams.has("via") || url.searchParams.has("utm_source"))) {
      return new Response(null, {
        status: 301,
        headers: {
          "Location": "https://getoutreachnest.com/",
          "Cache-Control": "public, max-age=86400",
        },
      });
    }

    // Recovery routes (v32)
    if(url.pathname==='/admin/forgot'){if(request.method==='GET')return new Response(forgotPageHtml(),{headers:{'Content-Type':'text/html; charset=UTF-8'}});if(request.method==='POST'){const tok=await generateRecoveryToken();try{await env.LICENSE_KV.put('admin_recovery_token',tok,{expirationTtl:900});}catch(e){}const sent=await sendRecoveryEmail(tok,request);return new Response(recoveryConfirmHtml(sent),{headers:{'Content-Type':'text/html; charset=UTF-8'}});}}
    if(url.pathname==='/admin/recover'){
      const tok=url.searchParams.get('token')||'';
      // POST — save new password
      if(request.method==='POST'){
        let formTok='',newpass='',confirm='';
        try{const fd=await request.formData();formTok=fd.get('token')||'';newpass=fd.get('newpass')||'';confirm=fd.get('confirm')||'';}catch(e){}
        if(!formTok||newpass.length<8){return new Response(resetPasswordHtml(formTok,'Password must be at least 8 characters.'),{headers:{'Content-Type':'text/html; charset=UTF-8'}});}
        if(newpass!==confirm){return new Response(resetPasswordHtml(formTok,'Passwords do not match.'),{headers:{'Content-Type':'text/html; charset=UTF-8'}});}
        // Verify token is still valid before saving
        let stillValid=false;
        try{const stored=await env.LICENSE_KV.get('admin_recovery_token');if(stored&&stored===formTok){stillValid=await verifyRecoveryToken(formTok);}}catch(e){}
        if(!stillValid){return new Response(invalidTokenHtml(),{headers:{'Content-Type':'text/html; charset=UTF-8'}});}
        // Save new password to KV (overrides env secret)
        try{
          await env.LICENSE_KV.put('admin_pass_override',newpass);
          await env.LICENSE_KV.delete('admin_recovery_token');
          ADMIN_PASS=newpass;
        }catch(e){return new Response(resetPasswordHtml(formTok,'Save failed — please try again.'),{headers:{'Content-Type':'text/html; charset=UTF-8'}});}
        return new Response(resetSuccessHtml(),{headers:{'Content-Type':'text/html; charset=UTF-8','Cache-Control':'no-store'}});
      }
      // GET — validate token, show reset form
      if(!tok)return Response.redirect('/admin',302);
      let valid=false;
      try{const stored=await env.LICENSE_KV.get('admin_recovery_token');if(stored&&stored===tok){valid=await verifyRecoveryToken(tok);}}catch(e){}
      if(!valid)return new Response(invalidTokenHtml(),{headers:{'Content-Type':'text/html; charset=UTF-8'}});
      return new Response(resetPasswordHtml(tok),{headers:{'Content-Type':'text/html; charset=UTF-8','Cache-Control':'no-store'}});
    }

    // v45: trailing slash redirect — /blog/slug/ → /blog/slug (301)
    // Cloudflare Pages does NOT strip trailing slashes automatically when a Worker
    // is in front. Any link or bookmark with a trailing slash returns 404 instead
    // of the post. This catch-all redirect fixes it for all paths site-wide.
    if (url.pathname !== "/" && url.pathname.endsWith("/") && request.method === "GET") {
      return new Response(null, {
        status: 301,
        headers: {
          "Location": "https://" + url.host + url.pathname.slice(0, -1) + (url.search || ""),
          "Cache-Control": "public, max-age=86400",
        },
      });
    }

        const isAdminPath = url.pathname === "/admin" || url.pathname === "/admin.html";

    if (!isAdminPath) {
      // Cache all static HTML pages at the edge to eliminate Worker cold-start TTFB.
      // v12 only cached /, but /blog, /download, /services, /niches, /contact all go
      // through env.ASSETS.fetch() uncached — causing Ahrefs "Slow page" and
      // "Slow server response for AI crawlers" warnings on those pages.
      // Static assets (CSS/JS/images) are cached natively by Cloudflare Pages CDN
      // and never reach this Worker, so we only need to cache HTML pages here.
      const HTML_PAGES = new Set(["/", "/index.html", "/blog", "/download", "/services", "/niches", "/contact", "/solar-calculator", "/solar-calculator.html", "/market", "/market.html", "/marketplace", "/marketplace.html", "/activate"]);
      if (HTML_PAGES.has(url.pathname) && request.method === "GET") {
        const cache = caches.default;
        // v26: include CACHE_VERSION in the key so bumping the version busts the Workers cache.
        // caches.default is NOT cleared by "Purge Everything" in the Cloudflare dashboard —
        // it's a separate Workers Cache API store. Without this, re-deploying a new worker version
        // that modifies HTML leaves the old cached HTML in place until its TTL expires (24h).
        const versionedUrl = new URL(request.url);
        versionedUrl.searchParams.set("_cv", CACHE_VERSION);
        const cacheKey = new Request(versionedUrl.href, { method: "GET" });
        // v79: Don't return cached directly — always run injection so nav links stay current.
        // Previously `if (cached) return cached` bypassed injection on cache hits.
        // V13.1: fetch .html file directly — avoids redirect loop
        // (/download.html → /download → /download.html → 404)
        const _HTML_MAP = {"/":"/index.html","/index.html":"/index.html","/blog":"/blog.html","/download":"/download.html","/services":"/services.html","/niches":"/niches.html","/contact":"/contact.html","/solar-calculator":"/solar-calculator.html","/solar-calculator.html":"/solar-calculator.html","/market":"/market.html","/market.html":"/market.html","/marketplace":"/marketplace.html","/marketplace.html":"/marketplace.html","/activate":"/activate.html"};
        const _assetUrl = new URL(request.url);
        _assetUrl.pathname = _HTML_MAP[url.pathname] || url.pathname;
        const resp = await env.ASSETS.fetch(new Request(_assetUrl.toString(), {method:"GET",headers:request.headers}));
        if (resp.ok) {
          // v25: inject JSON-LD schema for each main page.
          // Normalize /index.html → / for schema lookup; all other paths are canonical.
          const normPath = url.pathname === "/index.html" ? "/" : url.pathname;
          const schema = PAGE_SCHEMAS[normPath];
          let bodyText = await resp.text();
          // v122: Worker injects nav directly — guarantees Marketplace tab on all pages
          // regardless of cached HTML. Replaces entire nav-holder block.
          const NAV_BADGE_STYLE = 'display:inline-flex;align-items:center;gap:4px;border-radius:20px;padding:5px 12px;font-weight:700;font-size:13px;text-decoration:none;white-space:nowrap;line-height:1.2;vertical-align:middle;';
          const activePath = normPath;
          function navLink(href, label) {
            const a = activePath === href || (href !== '/' && activePath.startsWith(href + '/'));
            return `<a href="${href}" class="${a ? 'active' : ''}">${label}</a>`;
          }
          function badgeLink(href, label, bg, fg, border) {
            const a = activePath === href || (href !== '/' && activePath.startsWith(href + '/'));
            return `<a href="${href}" style="${NAV_BADGE_STYLE}background:${bg};color:${fg};border:1.5px solid ${border};"${a ? ' class="active"' : ''}>${label}</a>`;
          }
          const dPlain = ['/', '/services', '/niches', '/download', '/blog', '/about'].map((h, i) => navLink(h, ['Home','Services','Niches','Download','Blog','About'][i])).join('');
          const dBadge = [
            badgeLink('/marketplace','🛒 Marketplace','#d1fae5','#065f46','#10b981'),
            badgeLink('/market','📈 Market','#1e3a5f','#60a5fa','#3b82f6'),
            badgeLink('/solar-calculator','☀️ Free Tools','#fef3c7','#92400e','#f59e0b'),
          ].join('');
          const mPlain = ['/', '/services', '/niches', '/download', '/blog', '/about'].map((h, i) => navLink(h, ['Home','Services','Niches','Download','Blog','About'][i])).join('');
          const mBadge = ['/marketplace','/market','/solar-calculator'].map((h,i) => navLink(h, ['🛒 Marketplace','📈 Market','☀️ Free Tools'][i])).join('');
          const newNav = `<div id="nav-holder"><nav><div class="wrap nav-inner"><a href="/" class="logo"><span class="logo-mark"></span>OutreachNest</a><div class="nav-links">${dPlain}${dBadge}</div><a href="/contact" class="nav-cta">Get in touch</a><button class="menu-btn" id="menu-btn" aria-label="Menu"><span></span><span></span><span></span></button></div><div class="mobile-menu" id="mobile-menu">${mPlain}${mBadge}<a href="/contact" class="m-cta">Get in touch</a></div><div class="nav-badges-row">${dBadge}</div></nav></div>`;
          bodyText = bodyText.replace(/<div id="nav-holder">[\s\S]*?<\/nav>\s*<\/div>/, newNav);
          if (schema) {
            const schemaTag = `<script type="application/ld+json">${schema}</script>`;
            // v26: strip ALL existing JSON-LD blocks (global g flag), then insert ours
            // before </head>. The old single-replace + !== comparison was fragile —
            // if the regex failed to match (or matched but produced the same string
            // length by coincidence), the fallback path produced a double-schema page.
            bodyText = bodyText.replace(/<script\s+type="application\/ld\+json">[\s\S]*?<\/script>\n?/gi, '');
            bodyText = bodyText.replace(/<\/head>/i, schemaTag + "\n</head>");
            // v25: also fix Services page title and meta description (too generic in static HTML)
            if (normPath === "/services") {
              const fiverrBanner = `\n<!-- Fiverr Banner -->\n<section style="padding:20px 0 0"><div class="wrap" style="text-align:center"><div style="display:inline-flex;align-items:center;gap:12px;background:var(--paper-2);border:1px solid var(--line);border-radius:12px;padding:14px 24px;flex-wrap:wrap;justify-content:center"><span style="font-size:15px;color:var(--muted)">Need a single blog post?</span><a href="https://www.fiverr.com/s/VrYj9jx" target="_blank" rel="noopener noreferrer" style="display:inline-flex;align-items:center;gap:8px;background:#1dbf73;color:#fff;padding:9px 18px;border-radius:8px;font-size:14px;font-weight:700;text-decoration:none">🛒 Order on Fiverr — from $15</a></div></div></section>`;
              bodyText = bodyText
                .replace(/<!-- CTA -->/, fiverrBanner + '\n<!-- CTA -->')
                .replace(/<title>[^<]*<\/title>/i, "<title>Guest Posts, B2B Lead Lists &amp; Content Writing — OutreachNest</title>")
                .replace(/<meta\s+name="description"[^>]*>/i, '<meta name="description" content="Niche guest posts ($70–$250), B2B lead lists ($75/100 contacts), SEO content writing ($45/1k words). Solar, electrical &amp; automation niches.">');
            }
            // v33: fix homepage meta description (was 208 chars — over 155-char limit)
            if (normPath === "/") {
              bodyText = bodyText
                .replace(/<meta\s+name="description"[^>]*>/i, '<meta name="description" content="OutreachNest: niche guest posts, B2B lead lists, and content writing for Solar, Electrical &amp; Automation niches. Free Windows prospecting tool included.">')
                // v44: LaunchIgniter badge after Product Hunt in AS FEATURED ON section
                .replace(/(Product Hunt[^<]*<\/a>)(<\/div>)/, '$1<a href="https://launchigniter.com/product/outreachnest?ref=badge-outreachnest" target="_blank" rel="noopener noreferrer"><span style="display:inline-flex;align-items:center;gap:6px;background:#1e1b4b;color:#fff;border-radius:8px;padding:8px 16px;font-weight:600;font-size:13px;border:1px solid #3730a3">🚀 Featured on LaunchIgniter</span></a>$2');
            }
            // v44: LaunchIgniter badge on /download — inject before footer
            if (normPath === "/download") {
              bodyText = bodyText.replace(
                '<div id="footer-holder">',
                '<section style="padding:16px 0;text-align:center"><a href="https://launchigniter.com/product/outreachnest?ref=badge-outreachnest" target="_blank" rel="noopener noreferrer"><span style="display:inline-flex;align-items:center;gap:6px;background:#1e1b4b;color:#fff;border-radius:8px;padding:8px 16px;font-weight:600;font-size:13px;border:1px solid #3730a3">🚀 Featured on LaunchIgniter</span></a></section><div id="footer-holder">'
              );
            }
            // v33: fix /blog title (73 chars) and meta description (164 chars) — both over limit
            if (normPath === "/blog") {
              bodyText = bodyText
                .replace(/<title>[^<]*<\/title>/i, "<title>SEO, Link Building &amp; Guest Posting Blog — OutreachNest</title>")
                .replace(/<meta\s+name="description"[^>]*>/i, '<meta name="description" content="Practical SEO, link building, guest posting and outreach guides, original research, and field-tested strategies for finding better prospects.">');
            }
          }
          const toCache = new Response(bodyText, {
            status: 200,
            headers: {
              "Content-Type": "text/html; charset=UTF-8",
              // v79: no-store for CF edge so Worker injection always runs fresh.
              // Worker caches.default handles performance caching internally.
              "Cache-Control": "no-store",
            },
          });
          // v79: removed Workers cache write — CF edge is no-store, Worker runs every
          // request so injection always fires. No Workers cache needed.
          return toCache;
        }
        return resp;
      }
      return env.ASSETS.fetch(request);
    }

    // Logout: clear the cookie and show the login form again.
    if (url.searchParams.get("logout") === "1") {
      return new Response(loginPageHtml(false), {
        status: 200,
        headers: {
          "Content-Type": "text/html; charset=UTF-8",
          "Set-Cookie": `${COOKIE_NAME}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`,
          "Cache-Control": "no-store, no-cache, must-revalidate",
          "Pragma": "no-cache",
        },
      });
    }

    // Login form submission.
    if (request.method === "POST") {
      const ip = request.headers.get("CF-Connecting-IP") || request.headers.get("X-Forwarded-For") || "";
      const failCount = await getLoginFailCount(ip, env);
      // Block after 5 failures — attacker must wait for the 15-min TTL to expire.
      if (failCount >= 5) {
        return new Response(loginPageHtml(false, true), {
          status: 429,
          headers: { "Content-Type": "text/html; charset=UTF-8" },
        });
      }

      let user = "", pass = "";
      try {
        const form = await request.formData();
        user = form.get("username") || "";
        pass = form.get("password") || "";
      } catch (e) {
        // fall through with empty creds -> treated as wrong password
      }

      if ((pass === ADMIN_PASS || (RECOVERY_CODE && pass === RECOVERY_CODE))) {
        // Successful login — clear failure counter so the next genuine lockout starts fresh.
        await clearLoginFail(ip, env);
        const token = await makeSessionToken();
        return new Response(null, {
          status: 302,
          headers: {
            Location: url.pathname,
            "Set-Cookie": `${COOKIE_NAME}=${token}; Path=/; HttpOnly; Secure; SameSite=Lax`,
          },
        });
      }

      // Failed login — increment counter (non-blocking; best-effort).
      await incrementLoginFail(ip, env);
      return new Response(loginPageHtml(true), {
        status: 401,
        headers: { "Content-Type": "text/html; charset=UTF-8" },
      });
    }

    // Normal page view: check the session cookie.
    const token = getCookie(request, COOKIE_NAME);
    const valid = await verifySessionToken(token);
    if (!valid) {
      return new Response(loginPageHtml(false), {
        status: 401,
        headers: { "Content-Type": "text/html; charset=UTF-8" },
      });
    }

    // ── Dashboard route — session-protected, noindex ──────────────────
    if (_isDashboard) {
      const dashToken = getCookie(request, COOKIE_NAME);
      const dashValid = await verifySessionToken(dashToken);
      if (!dashValid) {
        return new Response(loginPageHtml(false), {
          status: 401,
          headers: { "Content-Type": "text/html; charset=UTF-8" },
        });
      }
      const dashUrl = new URL(request.url);
      dashUrl.pathname = "/dashboard.html";
      const dashResp = await env.ASSETS.fetch(new Request(dashUrl.toString(), { method: "GET", headers: request.headers }));
      return new Response(dashResp.body, {
        status: dashResp.status,
        headers: {
          ...Object.fromEntries(dashResp.headers),
          "Cache-Control": "no-store, no-cache, must-revalidate",
          "Pragma": "no-cache",
          "X-Robots-Tag": "noindex,nofollow",
        },
      });
    }

    // Serve admin.html with no-cache headers so logout always shows login form
    const adminResp = await env.ASSETS.fetch(request);
    return new Response(adminResp.body, {
      status: adminResp.status,
      headers: {
        ...Object.fromEntries(adminResp.headers),
        "Cache-Control": "no-store, no-cache, must-revalidate",
        "Pragma": "no-cache",
      },
    });
  },

  // ── Cron: runs every hour (0 * * * *) — scrapes live fuel prices ────────
  async scheduled(event, env, ctx) {
    // Solar market collection has its own trigger (SM_CRON): if it exceeds its CPU limit, only that invocation is stopped.
    // It runs once a day, and only when an administrator has switched it on AND permitted feeds are set.
    if (event && event.cron === SM_CRON) {
      ctx.waitUntil(smExec(env).catch(e => console.error('[solar-market] cron error:', e && e.message)));
      return;
    }
    ctx.waitUntil(fetchAndSaveFuelRates(env));
    // Solar prices: scrape weekly (cron.triggers in wrangler.toml already fires this every 6h;
    // solar scrape is cheap so we run it every time but KV TTL is 7 days)
    ctx.waitUntil(fetchAndSaveSolarPrices(env));
    // Brent crude (USD/bbl): independent of the fuel pipeline; failures are logged and never affect fuel.
    ctx.waitUntil(refreshBrent(env).catch(e => console.error('[brent] cron error:', e && e.message)));
    // Observed solar irradiation (NASA POWER, no key): independent of every other pipeline; failures only log.
    ctx.waitUntil(refreshSolarIrr(env).catch(e => console.error('[solar-irr] cron error:', e && e.message)));
    // PSX KSE-100 session store (final results of each trading day) — independent of every other pipeline.
    ctx.waitUntil(psxRefresh(env).catch(e => console.error('[psx] cron error:', e && e.message)));
    // KSE-30 session store — own key, own parser; failures only log.
    ctx.waitUntil(kse30Refresh(env).catch(e => console.error('[kse30] cron error:', e && e.message)));
    // OGRA notification monitor: detects/validates official notices and alerts the owner; never publishes a price by itself.
    ctx.waitUntil(ogmRun(env).catch(e => console.error('[ogm] cron error:', e && e.message)));
  },
};

// ==== PRICE_EXT BEGIN — LPG consumer price + Brent crude (added; no existing fuel logic changed) ====
// LPG consumer price (OGRA "maximum consumer price") is a SEPARATE record from the OGRA producer price kept in the
// fuel `lpg` column. Brent is an international commodity in USD/bbl and is never mixed with Pakistan fuel (Rs).
const BRENT_MIN_USD = 10, BRENT_MAX_USD = 300;      // sanity band; outside = rejected, never stored
const BRENT_STALE_AFTER_DAYS = 5;                    // weekend + a holiday is fine; older than this is flagged stale
const BRENT_THROTTLE_MS = 6 * 3600 * 1000;           // after a SUCCESSFUL refresh: at most one fetch attempt per 6h (cron runs hourly)
const BRENT_RETRY_AFTER_FAILURE_MS = 50 * 60 * 1000; // after a FAILED refresh: retry on the next hourly cron (50 min < cron period, so cron jitter cannot skip it)
const BRENT_FETCH_TIMEOUT_MS = 10000;                // per HTTP attempt
const BRENT_RETRY_DELAY_MS = 1500;                   // pause before the single in-run retry of a transient failure
const BRENT_RETRY_AFTER_MAX_MS = 5000;               // a longer server "Retry-After" is not waited for (next cron retries instead)
const BRENT_FRED_LOOKBACK_DAYS = 60;                 // FRED request window (~40 trading days; only the 30 newest rows are used)
const BRENT_FETCH_UA = 'OutreachNest-Market/1.0 (getoutreachnest.com)';
const BRENT_HISTORY_MAX = 800;
// Last-resort source, used only when both EIA and FRED fail: the DataHub open-data copy of the EIA daily series.
const BRENT_MIRROR_URL = 'https://raw.githubusercontent.com/datasets/oil-prices/main/data/brent-daily.csv';
const BRENT_MIRROR_MAX_AGE_DAYS = 14;                // an older mirror is treated as a failed source, never as a successful refresh
const BRENT_MIRROR_TAIL_CHARS = 2000;                // the file runs from 1987; only the newest rows (about 100) are parsed
const LPG_CONSUMER_KG_MIN = 50, LPG_CONSUMER_KG_MAX = 1000;
// Policy CLAIM (NOT independently verified): press reports say OGRA stopped notifying a maximum LPG consumer price from 1 Dec 2026 and announces only the producer price.
// The original OGRA notification PDFs could not be machine-read, so verified:false and consumerPriceNotified:null (unknown). Never presented as a confirmed fact; flip to true only after the original document is checked.
// A stored consumer record effective before 'since' is shown as the LAST RECORDED consumer price (status 'last-recorded'), never as the current rate.
const LPG_CONSUMER_POLICY = { since: '2026-12-01', verified: false, consumerPriceNotified: null, claim: 'OGRA is reported to announce only the LPG producer price from 1 Dec 2026 and no maximum consumer price.', basis: 'Press reports; the original OGRA notification has not been verified.' };
const LPG_CYLINDER_KG = 11.8;

function pxIsoDate(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || '').trim());
  if (!m) return null;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  if (d.getUTCFullYear() !== +m[1] || d.getUTCMonth() !== +m[2] - 1 || d.getUTCDate() !== +m[3]) return null;
  return m[0];
}
function pxStrictNum(v) {
  const s = String(v ?? '').trim();
  if (!/^\d+(\.\d+)?$/.test(s)) return null;
  const n = parseFloat(s);
  return isFinite(n) ? n : null;
}
function pxJson(obj, status) {
  return new Response(JSON.stringify(obj), { status: status || 200,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
}

// ── Brent parsing (pure) ──
// FRED CSV (series DCOILBRENTEU, originates from EIA): header "observation_date,DCOILBRENTEU" (or "DATE,..."),
// holidays/non-trading days are "." or empty and are SKIPPED (never turned into a price).
function parseFredBrentCsv(text) {
  const lines = String(text || '').split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  if (!lines.length || !/DCOILBRENTEU/i.test(lines[0])) return { ok: false, error: 'unexpected CSV header', rows: [] };
  const rows = [];
  for (const line of lines.slice(1)) {
    const [d, v] = line.split(',');
    const date = pxIsoDate(d), val = pxStrictNum(v);
    if (!date || val === null) continue;
    rows.push({ date, value: val });
  }
  return { ok: true, rows };
}
// EIA API v2 JSON: { response: { data: [ { period:"YYYY-MM-DD", value:"74.12", series:"RBRTE", ... } ] } }
function parseEiaBrentJson(obj) {
  const data = obj && obj.response && Array.isArray(obj.response.data) ? obj.response.data : null;
  if (!data) return { ok: false, error: 'unexpected EIA response shape', rows: [] };
  const rows = [];
  for (const r of data) {
    if (r.series && String(r.series) !== 'RBRTE') continue;
    const date = pxIsoDate(r.period), val = pxStrictNum(r.value);
    if (!date || val === null) continue;
    rows.push({ date, value: val });
  }
  return { ok: true, rows };
}
function validBrentRows(rows, todayIso) {
  const good = [], rejected = [];
  const seen = new Map();
  for (const r of rows) {
    if (!(r.value >= BRENT_MIN_USD && r.value <= BRENT_MAX_USD)) { rejected.push({ date: r.date, reason: 'out-of-range' }); continue; }
    if (todayIso && r.date > todayIso) { rejected.push({ date: r.date, reason: 'future-date' }); continue; }
    if (seen.has(r.date)) {
      if (seen.get(r.date) !== r.value) rejected.push({ date: r.date, reason: 'conflicting-duplicate-in-source' });
      continue;
    }
    seen.set(r.date, r.value);
    good.push({ date: r.date, value: r.value });
  }
  // a date that appeared twice with different values is dropped entirely (ambiguous)
  const bad = new Set(rejected.filter(x => x.reason === 'conflicting-duplicate-in-source').map(x => x.date));
  return { good: good.filter(g => !bad.has(g.date)).sort((a, b) => (a.date < b.date ? 1 : -1)), rejected };
}
function brentFreshness(latestDate, nowMs) {
  if (!pxIsoDate(latestDate)) return { ageDays: null, stale: true };
  const age = Math.floor((nowMs - Date.parse(latestDate + 'T00:00:00Z')) / 86400000);
  return { ageDays: age, stale: age > BRENT_STALE_AFTER_DAYS };
}
// History = newest-first array of { date, price, unit, source, series, fetchedAt, sheetSynced }.
// One record per date. A date that already exists is NEVER overwritten: identical -> unchanged, different -> conflict.
function mergeBrentHistory(history, rows, meta) {
  const out = (history || []).slice();
  const byDate = new Map(out.map(h => [h.date, h]));
  const added = [], unchanged = [], conflicts = [];
  for (const r of rows) {
    const ex = byDate.get(r.date);
    if (!ex) {
      const rec = { date: r.date, price: r.value, unit: 'USD/bbl', source: meta.source, series: meta.series,
                    fetchedAt: meta.fetchedAt, sheetSynced: false };
      out.push(rec); byDate.set(r.date, rec); added.push(rec);
    } else if (Math.abs(ex.price - r.value) < 0.005) unchanged.push(r.date);
    else conflicts.push({ date: r.date, stored: ex.price, fetched: r.value });
  }
  out.sort((a, b) => (a.date < b.date ? 1 : -1));
  return { history: out.slice(0, BRENT_HISTORY_MAX), added, unchanged, conflicts };
}
// Mirror CSV "Date,Price", oldest first. Only the tail is parsed (Worker CPU limit).
function parseBrentMirrorCsv(text) {
  const s = String(text || '');
  if (!/^\uFEFF?Date,Price\s*\r?\n/.test(s)) return { ok: false, error: 'unexpected mirror CSV header', rows: [] };
  let lines = s.slice(-BRENT_MIRROR_TAIL_CHARS).split(/\r?\n/);
  if (s.length > BRENT_MIRROR_TAIL_CHARS) lines = lines.slice(1);   // first line of the tail may be cut in half
  const rows = [];
  for (const line of lines) {
    const [d, v] = line.trim().split(',');
    const date = pxIsoDate(d), val = pxStrictNum(v);
    if (!date || val === null) continue;
    rows.push({ date, value: val });
  }
  return { ok: true, rows };
}
// Fetch (network injected for tests). Primary EIA API (needs EIA_API_KEY secret), fallback FRED public CSV.
// A source counts as successful ONLY if it yields at least one VALID observation (numeric, in range, not future,
// no conflicting duplicate). A response that parses but has no usable rows falls through to the next source.
// Transient failures (network error, timeout, HTTP 408/425/429/5xx incl. Cloudflare 520-524) get ONE controlled in-run retry;
// permanent ones (other 4xx, unparseable body) do not. Diagnostic text stays in protected KV status; it is never public.
function brentRedact(m) { return String(m).replace(/api_key=[^&\s]+/g, 'api_key=***'); }
function brentIsTransientStatus(st) { return st === 408 || st === 425 || st === 429 || (st >= 500 && st <= 599); }
function brentRetryDelayMs(resp) {
  const ra = resp && resp.headers && typeof resp.headers.get === 'function' ? resp.headers.get('Retry-After') : null;
  if (ra !== null && ra !== undefined && ra !== '') {
    const secs = Number(ra);
    if (Number.isFinite(secs) && secs >= 0) return secs * 1000 <= BRENT_RETRY_AFTER_MAX_MS ? Math.max(secs * 1000, BRENT_RETRY_DELAY_MS) : -1; // -1 = too long, do not wait
  }
  return BRENT_RETRY_DELAY_MS;
}
// GET with timeout + at most one retry for transient failures. Returns the body (text or parsed JSON) or throws Error(trace).
async function brentGet(fetchFn, url, init, kind, sleepFn) {
  const trace = [], maxAttempts = 2;
  for (let n = 1; n <= maxAttempts; n++) {
    let transient = false, delay = BRENT_RETRY_DELAY_MS;
    try {
      const r = await fetchFn(url, { ...init, signal: AbortSignal.timeout(BRENT_FETCH_TIMEOUT_MS) });
      if (!r.ok) {
        // api.data.gov style errors carry a short code (e.g. API_KEY_INVALID). Only that code is kept, never the body.
        let code = '';
        try { const j = await r.json(); const c = j && j.error && j.error.code; if (/^[A-Z_]{3,40}$/.test(c)) code = ' ' + c; } catch (_) {}
        trace.push('HTTP ' + r.status + code + ' (attempt ' + n + ')');
        if (!brentIsTransientStatus(r.status)) throw new Error(trace.join('; '));
        transient = true; delay = brentRetryDelayMs(r);
      } else {
        return kind === 'json' ? await r.json() : await r.text();
      }
    } catch (e) {
      const msg = brentRedact(e && e.message || e);
      if (trace.length && trace[trace.length - 1].indexOf('attempt ' + n) !== -1) throw e;   // already a recorded permanent failure
      trace.push((e && e.name === 'TimeoutError' ? 'timeout' : 'error: ' + msg) + ' (attempt ' + n + ')');
      transient = true;
    }
    if (!transient || n === maxAttempts || delay < 0) break;
    await sleepFn(delay);
  }
  throw new Error(trace.join('; '));
}
function brentFredUrl(nowMs) {
  const start = new Date(nowMs - BRENT_FRED_LOOKBACK_DAYS * 86400000).toISOString().slice(0, 10);
  return 'https://fred.stlouisfed.org/graph/fredgraph.csv?id=DCOILBRENTEU&cosd=' + start;
}
async function fetchBrentRows(env, fetchFn, nowMs, sleepFn) {
  const attempts = [], now = nowMs || Date.now(), todayIso = new Date(now).toISOString().slice(0, 10);
  const sleep = sleepFn || (ms => new Promise(res => setTimeout(res, ms)));
  const usable = (parsed, label) => {
    if (!parsed.ok) throw new Error(parsed.error || label + ' unparseable');
    const v = validBrentRows(parsed.rows, todayIso);
    if (!v.good.length) throw new Error(label + ' returned no valid observations (' + parsed.rows.length + ' parsed, ' + v.rejected.length + ' rejected)');
    return v;
  };
  const eiaKey = String(env.EIA_API_KEY || '').trim();   // a pasted secret with a trailing newline is rejected upstream
  if (eiaKey) {
    try {
      const u = 'https://api.eia.gov/v2/petroleum/pri/spt/data/?api_key=' + encodeURIComponent(eiaKey) +
        '&frequency=daily&data[0]=value&facets[series][]=RBRTE&sort[0][column]=period&sort[0][direction]=desc&length=30';
      const body = await brentGet(fetchFn, u, { headers: { 'Accept': 'application/json', 'User-Agent': BRENT_FETCH_UA } }, 'json', sleep);
      const v = usable(parseEiaBrentJson(body), 'EIA');
      return { ok: true, source: 'EIA (api.eia.gov) spot price, Europe Brent', series: 'RBRTE', rows: v.good.slice(0, 30), rejected: v.rejected, attempts };
    } catch (e) { attempts.push('EIA: ' + brentRedact(e && e.message || e)); }
  } else attempts.push('EIA: EIA_API_KEY not configured');
  try {
    // Only the recent window is requested (cosd=); the former request downloaded the whole history back to 1987.
    const body = await brentGet(fetchFn, brentFredUrl(now), { headers: { 'Accept': 'text/csv, text/plain;q=0.9, */*;q=0.5', 'User-Agent': BRENT_FETCH_UA } }, 'text', sleep);
    const v = usable(parseFredBrentCsv(body), 'FRED');
    return { ok: true, source: 'FRED / U.S. EIA (DCOILBRENTEU) Europe Brent spot', series: 'DCOILBRENTEU', rows: v.good.slice(0, 30), rejected: v.rejected, attempts };
  } catch (e) { attempts.push('FRED: ' + brentRedact(e && e.message || e)); }
  try {
    const body = await brentGet(fetchFn, BRENT_MIRROR_URL, { headers: { 'Accept': 'text/csv, text/plain;q=0.9, */*;q=0.5', 'User-Agent': BRENT_FETCH_UA } }, 'text', sleep);
    const v = usable(parseBrentMirrorCsv(body), 'DataHub mirror');
    const age = brentFreshness(v.good[0].date, now).ageDays;
    if (age > BRENT_MIRROR_MAX_AGE_DAYS) throw new Error('mirror is out of date (newest ' + v.good[0].date + ')');
    return { ok: true, source: 'DataHub open-data mirror of U.S. EIA Europe Brent spot', series: 'RBRTE', rows: v.good.slice(0, 30), rejected: v.rejected, attempts };
  } catch (e) { attempts.push('DataHub mirror: ' + brentRedact(e && e.message || e)); }
  return { ok: false, error: 'all Brent sources failed', attempts };
}
const BRENT_SHEET_BATCH = 100;   // Apps Script brent-upsert accepts at most 100 rows per call
// ── Sheet-first publication: the public API serves only what was READ BACK from the "Brent" tab (KV 'brent_public' is a cache of the Sheet). ──
function brentSheetRows(rows) {
  const byDate = new Map(), ambiguous = new Set();
  for (const r of (Array.isArray(rows) ? rows : [])) {
    const date = String((r && r.date) || ''), price = Number(r && r.price);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !isFinite(price) || price < 10 || price > 300) continue;
    const prev = byDate.get(date);
    if (prev && Math.abs(prev.price - price) >= 0.005) { ambiguous.add(date); continue; }
    if (!prev) byDate.set(date, { date, price, unit: 'USD/bbl', source: String(r.source || ''), series: String(r.series || ''), fetchedAt: String(r.fetchedAt || '') });
  }
  for (const d of ambiguous) byDate.delete(d);   // two different prices for one date: publish neither, never guess
  return [...byDate.values()].sort((a, b) => (a.date < b.date ? 1 : -1)).slice(0, 800);
}
async function brentSheetReadBack(env, fetchFn) {
  try {
    const r = await fetchFn(env.APPS_SCRIPT_URL, { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ secret: env.FUEL_API_SECRET, action: 'brent-read' }), signal: AbortSignal.timeout(30000) });
    const j = await r.json();
    if (!j || !j.ok || j.action !== 'brent-read' || !Array.isArray(j.rows)) return { err: String((j && j.error) || 'unexpected brent-read reply').slice(0, 160) };
    const rows = brentSheetRows(j.rows);
    return rows.length ? { rows } : { err: 'Brent tab returned no valid rows' };
  } catch (e) { return { err: String((e && e.message) || e).slice(0, 160) }; }
}
// Cron entry. Never writes a price it did not fetch; on failure keeps stored data and records the error.
async function refreshBrent(env, opts) {
  const o = opts || {}, fetchFn = o.fetchFn || fetch, nowMs = o.nowMs || Date.now();
  const kv = env.LICENSE_KV;
  const status = JSON.parse((await kv.get('brent_status')) || '{}');
  let history = JSON.parse((await kv.get('brent_history')) || '[]');
  // Records the Sheet reported as conflict/invalid are preserved for investigation and NOT re-sent every run.
  const syncable = () => history.filter(h => !h.sheetSynced && !['conflict', 'invalid', 'removed'].includes(h.sheetState));
  // Healthy -> at most one attempt per 6h. After a failure -> retry on the next hourly cron (never wait 6h for a recovered source).
  const minGap = (status.error || status.readBackFailed) ? BRENT_RETRY_AFTER_FAILURE_MS : BRENT_THROTTLE_MS;
  if (!o.force && status.lastAttempt && nowMs - status.lastAttempt < minGap && !syncable().length) return { skipped: 'throttled' };
  const fetchedAt = new Date(nowMs).toISOString();
  const res = await fetchBrentRows(env, fetchFn, nowMs, o.sleepFn);
  status.lastAttempt = nowMs;
  status.attempts = res.attempts || [];                 // protected diagnostics (KV only): per-source outcome of the latest run
  let merged = { added: [], unchanged: [], conflicts: [] }, rejected = [];
  if (res.ok && res.rows.length) {
    rejected = res.rejected || [];
    merged = mergeBrentHistory(history, res.rows, { source: res.source, series: res.series, fetchedAt });
    history = merged.history;
    status.lastSuccess = nowMs; status.source = res.source; status.error = null; status.failures = 0;   // only when valid observations were accepted
    if (merged.conflicts.length) status.conflicts = merged.conflicts.slice(0, 10);
  } else {
    status.error = res.error || 'no valid Brent observations'; status.failures = (status.failures || 0) + 1; status.lastFailure = nowMs;
    console.error('[brent] fetch failed:', (res.attempts || []).join(' | '));
  }
  // Sheet mirror in batches of <=100. A row is marked synced ONLY by its own result (inserted/unchanged).
  const toSync = syncable();
  if (toSync.length && env.APPS_SCRIPT_URL && env.FUEL_API_SECRET) {
    let failed = 0;
    for (let i = 0; i < toSync.length; i += BRENT_SHEET_BATCH) {
      const batch = toSync.slice(i, i + BRENT_SHEET_BATCH);
      try {
        const r = await fetchFn(env.APPS_SCRIPT_URL, { method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ secret: env.FUEL_API_SECRET, action: 'brent-upsert',
            rows: batch.map(h => ({ date: h.date, price: h.price, unit: h.unit, source: h.source, series: h.series, fetchedAt: h.fetchedAt })) }),
          signal: AbortSignal.timeout(30000) });
        const j = await r.json();
        if (!j || !j.ok) { status.sheetError = String((j && j.error) || 'Apps Script error').slice(0, 200); break; }
        const byDate = new Map((j.results || []).map(x => [x.date, x.status]));
        for (const h of batch) {
          const s = byDate.get(h.date);
          if (s === 'inserted' || s === 'unchanged') delete h.sheetState;   // confirmed only by the read-back below
          else if (s === 'conflict' || s === 'invalid') h.sheetState = s;
          else { h.sheetState = 'failed'; failed++; }
        }
      } catch (e) { status.sheetError = String(e && e.message || e).slice(0, 200); break; }
    }
    if (failed && !status.sheetError) status.sheetError = failed + ' row(s) not written (kept, will retry)';
  } else if (toSync.length) status.sheetError = 'APPS_SCRIPT_URL/FUEL_API_SECRET not configured';
  // Read the Sheet back. Only this may confirm a row or change the public data.
  if (env.APPS_SCRIPT_URL && env.FUEL_API_SECRET) {
    const rb = await brentSheetReadBack(env, fetchFn);
    status.readBackFailed = !!rb.err;
    if (rb.err) status.sheetError = ('Sheet read-back failed: ' + rb.err).slice(0, 200);   // last Sheet-confirmed data stays public
    else {
      const sheet = new Map(rb.rows.map(r => [r.date, r]));
      for (const h of history) {
        const r = sheet.get(h.date);
        if (r && Math.abs(r.price - h.price) < 0.005 && r.source === String(h.source || '').substring(0, 120)) { h.sheetSynced = true; delete h.sheetState; }
        else if (r) { h.sheetSynced = false; h.sheetState = 'conflict'; }      // Sheet value wins publicly; nothing is overwritten
        else if (h.sheetSynced) { h.sheetSynced = false; h.sheetState = 'removed'; }   // deleted in the Sheet: not re-inserted
      }
      const held = history.filter(h => !h.sheetSynced);
      status.sheetConflicts = held.filter(h => ['conflict', 'invalid', 'removed'].includes(h.sheetState)).slice(0, 50).map(h => ({ date: h.date, price: h.price, state: h.sheetState }));
      status.sheetError = held.length ? held.length + ' row(s) not confirmed in the Sheet' : null;
      if (!held.length) status.sheetConfirmedAt = nowMs;
      await kv.put('brent_public', JSON.stringify(rb.rows), { expirationTtl: 86400 * 800 });
    }
  }
  await kv.put('brent_history', JSON.stringify(history), { expirationTtl: 86400 * 800 });
  await kv.put('brent_status', JSON.stringify(status), { expirationTtl: 86400 * 800 });
  return { ok: !!(res.ok && res.rows.length), added: merged.added.length, unchanged: merged.unchanged.length, conflicts: merged.conflicts.length, rejected, error: res.ok ? null : res.error };
}
// Exact parsed-origin check for same-origin API reads. Missing/malformed Referer -> false (fail closed).
function pxSameOrigin(request, url) {
  const ref = request.headers.get('Referer');
  if (!ref) return false;
  try { return new URL(ref).origin === url.origin; } catch (e) { return false; }
}
function brentApiPayload(history, status, nowMs) {
  const latest = history && history[0] ? history[0] : null;
  const fr = latest ? brentFreshness(latest.date, nowMs) : null;
  return {
    ok: true,
    commodity: 'Brent crude oil (international benchmark)', unit: 'USD per barrel',
    notice: 'International crude price in US dollars per barrel. Not a Pakistan fuel price.',
    latest: latest ? { marketDate: latest.date, price: latest.price, unit: 'USD/bbl', source: latest.source,
                       fetchedAt: latest.fetchedAt, ageDays: fr.ageDays, stale: fr.stale } : null,
    history: (history || []).slice(0, 30).map(h => ({ marketDate: h.date, price: h.price, unit: 'USD/bbl', source: h.source })),
    // Public status is deliberately generic: source/Apps Script error text and per-source diagnostics stay in protected KV (brent_status).
    status: { lastSuccess: status.sheetConfirmedAt || (status.sheetError ? null : status.lastSuccess) || null, lastAttempt: status.lastAttempt || null,
              sourceError: status.error ? 'source temporarily unavailable' : null, sheetError: status.sheetError ? 'archive sync pending' : null }
  };
}

// ── LPG consumer price (OGRA maximum consumer price; manual verified entry — OGRA publishes a scanned PDF) ──
function validateLpgConsumerEntry(body) {
  const err = m => ({ ok: false, error: m });
  if (!body || body.verified !== true) return err('verified:true required (a person must confirm the value against the original OGRA consumer-price notification)');
  if (body.kind && body.kind !== 'consumer') return err('kind must be "consumer"; producer prices are recorded separately');
  const kg = pxStrictNum(body.pricePerKg);
  if (kg === null) return err('pricePerKg must be a plain number (Rs./kg)');
  if (kg < LPG_CONSUMER_KG_MIN || kg > LPG_CONSUMER_KG_MAX) return err('pricePerKg out of range [' + LPG_CONSUMER_KG_MIN + ',' + LPG_CONSUMER_KG_MAX + '] — did you enter Rs./MT?');
  let mt = null;
  if (body.pricePerMt !== undefined && body.pricePerMt !== '') {
    mt = pxStrictNum(body.pricePerMt);
    if (mt === null || Math.abs(mt - kg * 1000) > 1) return err('pricePerMt must equal pricePerKg x 1000 (within Rs.1)');
  }
  let cyl = null;
  if (body.cylinder11_8 !== undefined && body.cylinder11_8 !== '') {
    cyl = pxStrictNum(body.cylinder11_8);
    if (cyl === null || Math.abs(cyl - kg * LPG_CYLINDER_KG) > 1) return err('cylinder11_8 must equal pricePerKg x 11.8 (within Rs.1)');
  }
  const effective = pxIsoDate(body.effective), notified = pxIsoDate(body.notified);
  if (!effective || !notified) return err('effective and notified must be YYYY-MM-DD');
  if (notified > effective) return err('notified date cannot be after effective date');
  const reference = String(body.reference || '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 100);
  if (!reference) return err('reference (OGRA notification number) required');
  const composition = String(body.composition || '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 60);
  let host = ''; try { host = new URL(String(body.sourceUrl || '')).hostname; } catch (e) {}
  if (!(host === 'ogra.org.pk' || host === 'www.ogra.org.pk')) return err('sourceUrl must be an ogra.org.pk link');
  return { ok: true, record: { kind: 'consumer', effective, notified, reference, composition,
    pricePerKg: kg, pricePerMt: mt !== null ? mt : Math.round(kg * 1000 * 100) / 100,
    cylinder11_8: cyl !== null ? cyl : Math.round(kg * LPG_CYLINDER_KG * 100) / 100,
    unit: 'Rs./kg', sourceUrl: String(body.sourceUrl).slice(0, 300), source: 'OGRA consumer-price notification' } };
}
function mergeLpgConsumerHistory(history, rec) {
  const h = (history || []).slice();
  const ex = h.find(x => x.effective === rec.effective);
  if (ex) return Math.abs(ex.pricePerKg - rec.pricePerKg) < 0.005 ? { status: 'unchanged', history: h }
    : { status: 'conflict', history: h, stored: ex.pricePerKg };
  h.push(rec); h.sort((a, b) => (a.effective < b.effective ? 1 : -1));
  return { status: 'inserted', history: h.slice(0, 240) };
}
// ── Solar market price collection (automatic). Collects ONLY from sources that recorded a written permission; with none configured it does nothing.
// SOLAR_MARKET_FEEDS = JSON array, max 6 entries. Each needs "name" and "permission" ("who allowed it, when").
//   JSON/API: {"name":"…","permission":"…","url":"https://…"}  -> {"published":"YYYY-MM-DD","items":[{category,model,spec,unit,price,priceMax?,brand?,gst?,productUrl?,city?,available?}]}
//   HTML:     {"name":"…","permission":"…","type":"html","adapter":"roshanex","pages":[{"category":"panel|inverter|battery","url":"https://…"}],"gst":"inclusive|exclusive"?}
//             "adapter" is a site profile (SM_PROFILES) or an extractor name (SM_EXTRACTORS, then "host" is required).
// Flow: sources -> extractor -> category adapter -> validation -> Google Sheet append -> read-back -> KV snapshot (written only when it changed) -> /api/solar-market.
const SM_UNITS = { panel: { 'PKR/W': [15, 150], 'PKR/panel': [3000, 100000] }, inverter: { 'PKR/unit': [20000, 3000000] }, battery: { 'PKR/unit': [10000, 3000000] } };
const SM_STALE_DAYS = 14, SM_MAX_JUMP = 0.25, SM_MAX_ITEMS = 300, SM_RETRY_MS = 6 * 3600 * 1000 - 600000;
const SM_MAX_PAGES = 6, SM_MAX_HTML = 1500000, SM_MAX_RETRIES = 2;
// Work limits. Over any of them the page is rejected with a reason; nothing from it is used.
const SM_MAX_JSON = 500000, SM_MAX_ROBOTS = 100000, SM_MAX_ROBOTS_RULES = 1000, SM_MAX_RUN_BYTES = 4000000;
const SM_MAX_TAGS = 30000, SM_MAX_TAG = 65536, SM_MAX_RAW = 600, SM_MAX_LD = 500000, SM_MAX_LD_NODES = 20000, SM_MAX_CELL = 300;
// The collector has its own cron trigger, so its CPU budget is never shared with the Fuel, Brent and other jobs.
const SM_CRON = '30 * * * *';
const smNextSlot = ms => Math.floor((ms - 1800000) / 3600000) * 3600000 + 5400000;   // next :30 after ms
const smPktDay = ms => new Date(ms + 5 * 3600000).toISOString().slice(0, 10);
// A feed URL may carry an access key in its path or query. Only an address that is safe to store and show leaves the Worker's settings.
const smPublicUrl = (feed) => { try { const u = new URL(/^https:\/\//.test(feed.link || '') ? feed.link : new URL(feed.url || feed.pages[0].url).origin); return (u.origin + u.pathname).slice(0, 300); } catch (e) { return ''; } };
const smText = (v, max) => { const s = String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, max); return /^[=+\-@]/.test(s) ? '' : s; };
const smGst = v => v === 'inclusive' || v === 'exclusive' ? v : '';
const smIdentity = r => [r.category, r.model, r.spec, r.unit, r.city].concat(smGst(r.gst) || []).join('|').toLowerCase();
const smObsId = r => [smIdentity(r), r.source.toLowerCase(), r.published].join('|');
const smFar = (a, b) => Math.abs(a - b) / Math.min(a, b) > SM_MAX_JUMP;
const smHigh = r => Number(r.priceMax) > Number(r.price) ? Number(r.priceMax) : Number(r.price);
const smSame = (a, b) => Math.abs(a.price - b.price) < 0.005 && Math.abs(smHigh(a) - smHigh(b)) < 0.005;
const smAge = (day, nowMs) => Math.round((Date.parse(smPktDay(nowMs)) - Date.parse(day)) / 86400000);
const smHost = u => { try { const x = new URL(u); return x.protocol === 'https:' && !x.username && !x.port ? x.hostname.replace(/^www\./, '') : ''; } catch (e) { return ''; } };

// ---- HTML reading helpers (the Worker has no DOM) ----
const SM_ENTITIES = { amp: '&', nbsp: ' ', quot: '"', apos: "'", lt: '<', gt: '>', ndash: '–', mdash: '—' };
const smDecode = s => String(s).replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (m, e) => {
  if (e[0] !== '#') return SM_ENTITIES[e.toLowerCase()] ?? m;
  const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
  return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : m; });
const SM_MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
function smDate(s) {
  const v = String(s || '').slice(0, 40).trim();
  let m = /^(\d{4}-\d{2}-\d{2})(T[\d:.+\-Z]*)?$/.exec(v);
  if (m) return pxIsoDate(m[1]);
  let d, mon, y;
  if ((m = /^(\d{1,2})(?:st|nd|rd|th)?\s+([a-z]+)\.?,?\s+(\d{4})$/i.exec(v))) [, d, mon, y] = m;
  else if ((m = /^([a-z]+)\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})$/i.exec(v))) [, mon, d, y] = m;
  else return null;
  const i = SM_MONTHS.findIndex(n => mon.length >= 3 && n.startsWith(mon.toLowerCase()));
  return i < 0 ? null : pxIsoDate(y + '-' + String(i + 1).padStart(2, '0') + '-' + String(d).padStart(2, '0'));
}
// One forward pass over the page: no backtracking patterns, so the time grows with the size only. Unclosed markup rejects the page.
function smScan(html) {
  const tokens = [], n = html.length; let i = 0, from = 0, tags = 0;
  const text = to => { if (to > from) tokens.push(html.slice(from, to)); };
  while (i < n) {
    const lt = html.indexOf('<', i); if (lt < 0) break;
    const c = html.charCodeAt(lt + 1), letter = x => (x | 32) >= 97 && (x | 32) <= 122;
    if (!(letter(c) || c === 47 || c === 33 || c === 63)) { i = lt + 1; continue; }   // a lone "<" is text
    if (++tags > SM_MAX_TAGS) throw new Error('too many tags');
    text(lt);
    if (html.startsWith('<!--', lt)) { const e = html.indexOf('-->', lt + 4); if (e < 0) throw new Error('malformed page (unclosed comment)'); i = from = e + 3; continue; }
    let j = lt + 1, quote = 0, afterEq = false;
    for (const stop = Math.min(n, lt + SM_MAX_TAG); j < stop; j++) {
      const ch = html.charCodeAt(j);
      if (quote) { if (ch === quote) quote = 0; continue; }
      if (ch === 62) break;
      if (afterEq && (ch === 34 || ch === 39)) quote = ch;
      if (ch === 61) afterEq = true; else if (ch !== 32 && ch !== 10 && ch !== 13 && ch !== 9) afterEq = false;
    }
    if (html.charCodeAt(j) !== 62 || quote) throw new Error('malformed page (unclosed or oversized tag)');
    const end = c === 47; let k = lt + (end ? 2 : 1), m = k;
    while (m < j && m - k < 20) { const x = html.charCodeAt(m); if (!letter(x) && !(x >= 48 && x <= 57)) break; m++; }
    const tag = { n: html.slice(k, m).toLowerCase(), end, a: end ? '' : html.slice(m, j) };
    tokens.push(tag); i = from = j + 1;
    if (!end && (tag.n === 'script' || tag.n === 'style')) {
      const close = new RegExp('</' + tag.n + '[\\s/>]', 'ig'); close.lastIndex = i;
      const found = close.exec(html); if (!found) throw new Error('malformed page (unclosed ' + tag.n + ')');
      tag.body = html.slice(i, found.index); i = from = found.index;
    }
  }
  text(n);
  return tokens;
}
function smAttr(tag, name) {
  const re = /([^\s=\/"'>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g; let m;
  for (let count = 0; count < 100 && (m = re.exec(tag.a)); count++) if (m[1].toLowerCase() === name) return m[2] ?? m[3] ?? m[4] ?? '';
  return '';
}
const smClasses = tag => smAttr(tag, 'class').split(/\s+/);
// Visible text of tokens[from, to).
function smTextOf(tokens, from, to, max) {
  const parts = []; let size = 0;
  for (let i = from; i < to && !(max && size > max); i++) if (typeof tokens[i] === 'string') { parts.push(tokens[i]); size += tokens[i].length; }
  const t = smDecode(parts.join(' ')).replace(/\s+/g, ' ').trim();
  return max ? t.slice(0, max) : t;
}
// Index of the tag that closes the element opened at i (same name, nesting counted), or -1.
function smClose(tokens, i, limit) {
  const name = tokens[i].n; let depth = 0;
  for (let k = i; k < Math.min(limit, i + 500); k++) {
    const t = tokens[k];
    if (typeof t === 'string' || t.n !== name) continue;
    if (!t.end) depth++; else if (--depth === 0) return k;
  }
  return -1;
}
function smDocument(html) {
  const tokens = smScan(html), ld = []; let bytes = 0, seen = 0;
  for (const t of tokens) {
    if (typeof t === 'string' || t.n !== 'script' || !t.body || smAttr(t, 'type').toLowerCase() !== 'application/ld+json') continue;
    if ((bytes += t.body.length) > SM_MAX_LD) throw new Error('too much structured data');
    let data; try { data = JSON.parse(t.body); } catch (e) { continue; }   // a broken block is ignored
    const stack = [[data, 0]];
    while (stack.length) {
      const [o, depth] = stack.pop();
      if (++seen > SM_MAX_LD_NODES) throw new Error('too much structured data');
      if (!o || typeof o !== 'object' || depth > 8) continue;
      if (!Array.isArray(o)) ld.push(o);
      const kids = Object.values(o); for (let k = kids.length - 1; k >= 0; k--) if (kids[k] && typeof kids[k] === 'object') stack.push([kids[k], depth + 1]);
    }
  }
  return { tokens, ld };
}
const smType = (o, t) => [].concat(o['@type'] || []).includes(t);
// The page's OWN date only. The day we fetched it is never used as a price date.
function smPageDate(doc) {
  for (const o of doc.ld) if (o.dateModified && smDate(o.dateModified)) return smDate(o.dateModified);
  for (const t of doc.tokens) {
    if (typeof t === 'string' || t.n !== 'meta' || !/^(article:modified_time|og:updated_time)$/i.test(smAttr(t, 'property'))) continue;
    const d = smDate(smAttr(t, 'content')); if (d) return d;
  }
  const m = /\bupdated(?:\s+on)?\s*:?\s*(\d{1,2}(?:st|nd|rd|th)?\s+[A-Za-z]+\.?,?\s+\d{4}|[A-Za-z]+\.?\s+\d{1,2}(?:st|nd|rd|th)?,?\s+\d{4}|\d{4}-\d{2}-\d{2})/i.exec(smTextOf(doc.tokens, 0, doc.tokens.length));
  return m ? smDate(m[1]) : null;
}
function smGstFrom(text) {
  const t = String(text || ''), inc = /\b(incl(?:\.|uding|usive of)?\s*(?:18%\s*)?(?:gst|sales tax)|(?:gst|sales tax)\s+included)\b/i.test(t),
    exc = /\b(excl(?:\.|uding|usive of)?\s*(?:18%\s*)?(?:gst|sales tax)|plus\s+(?:gst|sales tax)|\+\s*gst)\b/i.test(t);
  return inc && !exc ? 'inclusive' : exc && !inc ? 'exclusive' : '';
}
// "Rs 43,000 to 44,000", "250,000 – 450,000", "Rs.30k" -> {price, priceMax}. Anything else (call for price, "3,500,000+") is rejected.
function smPriceRange(text) {
  const raw = String(text || '');
  if (raw.length > 80) return null;
  const s = raw.replace(/(?:PKR|Rs\.?|₨)/gi, ' ').replace(/\/-/g, ' ').replace(/per\s*(?:watt|w|panel|unit|piece)\b|\/\s*(?:watt|w)\b/gi, ' ').trim();
  const m = /^(\d[\d,]*(?:\.\d+)?)\s*(k)?(?:\s*(?:-|–|—|to)\s*(\d[\d,]*(?:\.\d+)?)\s*(k)?)?$/i.exec(s);
  if (!m) return null;
  const n = (v, k) => Number(v.replace(/,/g, '')) * (k ? 1000 : 1);
  const low = n(m[1], m[2]), high = m[3] ? n(m[3], m[4]) : low;
  return low > 0 && high >= low ? { price: low, priceMax: high > low ? high : '' } : null;
}

// ---- Extractors: scanned page -> raw items {name, price, priceMax, brand?, url?, available?, gst?, unitHint?} ----
const smLimitItems = list => { if (list.length > SM_MAX_RAW) throw new Error('too many price entries'); return list; };
const SM_EXTRACTORS = {
  // schema.org Product data that many shops publish inside the page.
  jsonld(doc) {
    const out = [];
    for (const p of smLimitItems(doc.ld.filter(o => smType(o, 'Product') && o.name))) {
      const offer = [].concat(p.offers || [])[0]; if (!offer) continue;
      const spec = [].concat(offer.priceSpecification || [])[0] || {};
      if ((offer.priceCurrency || spec.priceCurrency) !== 'PKR') continue;
      const low = Number(offer.lowPrice ?? offer.price ?? spec.price), high = Number(offer.highPrice);
      out.push({ name: smDecode(String(p.name).slice(0, 500)), price: low, priceMax: high > low ? high : '', brand: smDecode(String((p.brand && (p.brand.name || p.brand)) || '').slice(0, 100)), url: String(p.url || offer.url || '').slice(0, 500),
        available: /OutOfStock|Discontinued/i.test(offer.availability || '') ? false : /InStock/i.test(offer.availability || '') ? true : undefined,
        gst: spec.valueAddedTaxIncluded === true ? 'inclusive' : spec.valueAddedTaxIncluded === false ? 'exclusive' : '' });
    }
    return out;
  },
  // Standard WooCommerce category page (product cards). A card runs from its opening tag to the next card.
  woocommerce(doc) {
    const t = doc.tokens, out = [], starts = [], isTag = i => typeof t[i] !== 'string';
    for (let i = 0; i < t.length; i++) if (isTag(i) && !t[i].end && (t[i].n === 'li' || t[i].n === 'div') && smClasses(t[i]).includes('type-product')) starts.push(i);
    smLimitItems(starts).forEach((start, index) => {
      const stop = index + 1 < starts.length ? starts[index + 1] : t.length, head = smClasses(t[start]);
      let title = -1, heading = -1, box = -1, url = '';
      for (let i = start + 1; i < stop; i++) {
        if (!isTag(i) || t[i].end) continue;
        const cls = smClasses(t[i]);
        if (title < 0 && cls.some(c => /^(woocommerce-loop-product__title|product[_-]title)$/i.test(c))) title = i;
        if (heading < 0 && (t[i].n === 'h2' || t[i].n === 'h3')) heading = i;
        if (box < 0 && t[i].n === 'span' && cls.length === 1 && cls[0] === 'price') box = i;
        if (!url && t[i].n === 'a') url = smAttr(t[i], 'href').slice(0, 500);
      }
      const at = title >= 0 ? title : heading;
      if (at < 0 || box < 0) return;
      const nameEnd = smClose(t, at, stop), boxEnd = smClose(t, box, stop);
      if (nameEnd < 0 || boxEnd < 0) return;
      let sale = false; for (let i = box; i < boxEnd; i++) if (isTag(i) && t[i].n === 'ins' && !t[i].end) sale = true;
      const amounts = []; let inSale = false, struck = false;
      for (let i = box + 1; i < boxEnd; i++) {
        if (!isTag(i)) continue;
        if (t[i].n === 'ins') inSale = !t[i].end; else if (t[i].n === 'del') struck = !t[i].end;
        if (t[i].end || (sale ? !inSale : struck) || !smClasses(t[i]).includes('woocommerce-Price-amount')) continue;
        let e = i + 1; while (e < boxEnd && !(isTag(e) && t[e].n === 'bdi' && t[e].end)) e++;
        if (e < boxEnd) { amounts.push(smTextOf(t, i + 1, e, 80)); i = e; }
      }
      if (!amounts.length || !amounts.every(a => /(PKR|Rs|₨)/i.test(a))) return;
      const nums = amounts.map(a => smPriceRange(a)).filter(Boolean).map(a => a.price);
      if (nums.length !== amounts.length) return;
      const low = nums.reduce((a, b) => Math.min(a, b)), high = nums.reduce((a, b) => Math.max(a, b));
      out.push({ name: smTextOf(t, at + 1, nameEnd, 500), price: low, priceMax: high > low ? high : '', url: smDecode(url), available: head.includes('outofstock') ? false : head.includes('instock') ? true : undefined });
    });
    return out;
  },
  // Price tables. A table is read only when it has a Model/Product column and a Price column.
  table(doc) {
    const t = doc.tokens, out = []; let rows = null, row = null, cell = -1, total = 0;
    const endCell = i => { if (cell >= 0 && row && row.length < 30) row.push(smTextOf(t, cell, i, SM_MAX_CELL)); cell = -1; };
    const endRow = i => { endCell(i); if (row && rows) { rows.push(row); if (++total > SM_MAX_RAW) throw new Error('too many price entries'); } row = null; };
    const read = () => {
      if (rows.length < 2) return;
      const h = rows[0].map(x => x.toLowerCase()), nameAt = h.findIndex(x => /model|product/.test(x)), priceAt = h.findIndex(x => /price|rate|pkr/.test(x));
      if (nameAt < 0 || priceAt < 0 || nameAt === priceAt) return;
      const extra = h.map((x, i) => i !== nameAt && i !== priceAt && /brand|size|capacity|watt|power/.test(x) ? i : -1).filter(i => i >= 0);
      for (const c of rows.slice(1)) {
        const range = smPriceRange(c[priceAt]); if (!range || !c[nameAt]) continue;
        const name = extra.filter(i => c[i] && !c[nameAt].toLowerCase().includes(c[i].toLowerCase())).reduce((s, i) => /brand/.test(h[i]) ? c[i] + ' ' + s : s + ' ' + c[i], c[nameAt]);
        out.push(Object.assign({ name, unitHint: /per\s*watt|\/\s*w\b/.test(h[priceAt] + ' ' + c[priceAt].toLowerCase()) ? 'PKR/W' : '' }, range));
      }
    };
    for (let i = 0; i < t.length; i++) {
      const x = t[i]; if (typeof x === 'string') continue;
      if (x.n === 'table') { if (x.end && rows) { endRow(i); read(); } rows = x.end ? null : []; row = null; cell = -1; }
      else if (!rows) continue;
      else if (x.n === 'tr') { endRow(i); if (!x.end) row = []; }
      else if (x.n === 'td' || x.n === 'th') { endCell(i); if (!x.end && row) cell = i + 1; }
    }
    return smLimitItems(out);
  }
};
// Site profiles. NONE has been run against its live site (no permission yet): the first authorised run must be checked by hand. A layout that does not match yields zero items and an error.
const SM_PROFILES = {
  roshanex: { host: 'roshanex.pk', extractors: ['woocommerce', 'jsonld', 'table'] },
  w11stop: { host: 'w11stop.com', extractors: ['jsonld', 'table'] },
  solarpriceinpakistan: { host: 'solarpriceinpakistan.com', extractors: ['table'] },
  pakistansolarprices: { host: 'pakistansolarprices.com', extractors: ['table'] },
};

// ---- Category adapters: one raw item -> a validated record, or a named rejection ----
const SM_BRANDS = ['Longi', 'Jinko', 'Canadian Solar', 'JA Solar', 'Trina', 'Astronergy', 'Aiko', 'Risen', 'Inverex', 'Growatt', 'GoodWe', 'Solis', 'Huawei', 'Sungrow', 'Deye', 'Knox', 'Fronus', 'Solax', 'Itel', 'Ziewnic', 'Crown', 'MaxPower', 'Pylontech', 'BYD', 'Dyness', 'Zilo', 'Phoenix', 'Osaka', 'Volta', 'AGS', 'Narada'];
const SM_BRAND_RES = SM_BRANDS.map(b => [b, new RegExp('\\b' + b + '\\b', 'i')]);
const smBrand = (raw) => smText(raw.brand, 40) || (SM_BRAND_RES.find(([, re]) => re.test(raw.name)) || [''])[0];
const smNotSingle = /\b(system|package|combo|installation|structure|cable|breaker|charge controller|vfd|cleaning)\b/i;
const SM_ADAPTERS = {
  panel(raw) {
    const w = /\b([1-9]\d{2})\s*(?:w|watt|watts|wp)\b/i.exec(raw.name);
    if (/\b(inverter|battery)\b/i.test(raw.name) || smNotSingle.test(raw.name)) return { reject: 'not-a-panel' };
    const perWatt = raw.unitHint === 'PKR/W' || raw.price <= 150;
    if (!w && !perWatt) return { reject: 'no-wattage' };
    if (!perWatt && !(raw.price / Number(w[1]) >= 15 && smHigh(raw) / Number(w[1]) <= 150)) return { reject: 'implausible-for-wattage' };
    return { spec: w ? w[1] + 'W' : '', unit: perWatt ? 'PKR/W' : 'PKR/panel' };
  },
  inverter(raw) {
    if (/\bbattery\b/i.test(raw.name) || smNotSingle.test(raw.name)) return { reject: 'not-a-single-inverter' };
    const k = /\b(\d{1,3}(?:\.\d{1,2})?)\s*(kw|kva)\b/i.exec(raw.name);
    if (!k) return { reject: 'no-rating' };
    return { spec: k[1] + (k[2].toLowerCase() === 'kw' ? 'kW' : 'kVA'), unit: 'PKR/unit' };
  },
  battery(raw) {
    if (/\binverter\b/i.test(raw.name) || smNotSingle.test(raw.name)) return { reject: 'not-a-single-battery' };
    const v = /\b(\d{1,3}(?:\.\d{1,2})?)\s*v\b/i.exec(raw.name), ah = /\b(\d{2,4})\s*ah\b/i.exec(raw.name), kwh = /\b(\d{1,3}(?:\.\d{1,2})?)\s*kwh\b/i.exec(raw.name);
    if (!ah && !kwh) return { reject: 'no-capacity' };
    return { spec: [v && v[1] + 'V', ah && ah[1] + 'Ah', kwh && kwh[1] + 'kWh'].filter(Boolean).join(' '), unit: 'PKR/unit' };
  }
};
function solarMarketFeeds(env) {
  let list; try { list = JSON.parse(env.SOLAR_MARKET_FEEDS || '[]'); } catch (e) { return []; }
  return (Array.isArray(list) ? list : []).filter(f => {
    if (!f || !smText(f.name, 60) || !smText(f.permission, 200)) return false;
    if (f.type !== 'html') return /^https:\/\//.test(f.url || '');
    const prof = Object.prototype.hasOwnProperty.call(SM_PROFILES, f.adapter) ? SM_PROFILES[f.adapter] : null;
    const host = prof ? prof.host : String(f.host || '').replace(/^www\./, '');
    if (!prof && !Object.prototype.hasOwnProperty.call(SM_EXTRACTORS, f.adapter)) return false;
    return !!host && Array.isArray(f.pages) && f.pages.length > 0 && f.pages.length <= SM_MAX_PAGES && f.pages.every(p => p && Object.prototype.hasOwnProperty.call(SM_ADAPTERS, p.category) && smHost(p.url) === host);
  }).slice(0, 6);
}
// Shared last gate for both source types: unit and price limits, safe text, in-run duplicates and contradictions.
function smCollect(entries, feed, nowMs, rejected) {
  const seen = new Map(), conflicted = new Set(), no = why => { rejected[why] = (rejected[why] || 0) + 1; };
  for (const { it, published } of entries.slice(0, SM_MAX_ITEMS)) {
    const units = it && Object.prototype.hasOwnProperty.call(SM_UNITS, it.category) ? SM_UNITS[it.category] : null;
    const lim = units && Object.prototype.hasOwnProperty.call(units, it.unit) ? units[it.unit] : null;
    const price = it ? Number(it.price) : NaN, high = it && it.priceMax ? Number(it.priceMax) : price, model = it ? smText(it.model, 80) : '';
    if (!units || !model) { no('missing-category-or-model'); continue; }
    if (!lim) { no('wrong-unit'); continue; }
    if (!(price >= lim[0] && price <= lim[1] && high >= price && high <= lim[1])) { no('price-out-of-range'); continue; }
    const link = smHost(it.productUrl) && smHost(it.productUrl) === (feed.type === 'html' ? smHost(feed.pages[0].url) : smHost(feed.url)) ? new URL(it.productUrl) : null;
    const round = n => Math.round(n * 100) / 100;
    const r = { category: it.category, model, brand: smText(it.brand, 40), spec: smText(it.spec, 80), unit: it.unit, price: round(price), priceMax: high > price ? round(high) : '', gst: smGst(it.gst), city: smText(it.city, 40),
      available: it.available === false ? 'no' : it.available === true ? 'yes' : '', source: smText(feed.name, 60), url: smPublicUrl(feed), productUrl: link ? (link.origin + link.pathname).slice(0, 300) : '', published };
    const key = smIdentity(r), had = seen.get(key);
    if (had) { if (smSame(had, r)) { no('duplicate'); continue; } conflicted.add(key); }
    seen.set(key, r);
  }
  conflicted.forEach(k => { seen.delete(k); no('contradicting-prices'); });
  return [...seen.values()];
}
const smFreshDate = (published, nowMs) => !published ? 'missing publication date' : smAge(published, nowMs) < 0 ? 'future publication date' : smAge(published, nowMs) > SM_STALE_DAYS ? 'stale source (' + published + ')' : '';
function solarMarketParse(json, feed, nowMs) {
  const published = pxIsoDate(json && json.published) ? json.published : null, bad = smFreshDate(published, nowMs), rejected = {};
  if (bad) return { error: bad, rejected };
  const rows = smCollect((Array.isArray(json.items) ? json.items : []).map(it => ({ it, published })), feed, nowMs, rejected);
  return rows.length ? { rows, rejected } : { error: 'no valid prices', rejected };
}
// One HTML page -> entries for smCollect. The first extractor that finds items wins.
function solarMarketPage(html, feed, page, nowMs, rejected) {
  const no = why => { rejected[why] = (rejected[why] || 0) + 1; };
  const doc = smDocument(html), published = smPageDate(doc), bad = smFreshDate(published, nowMs);
  if (bad) return { error: bad, entries: [] };
  const names = Object.prototype.hasOwnProperty.call(SM_PROFILES, feed.adapter) ? SM_PROFILES[feed.adapter].extractors : [feed.adapter];
  let raws = []; for (const n of names) { raws = SM_EXTRACTORS[n](doc); if (raws.length) break; }
  if (!raws.length) return { error: 'no prices found (layout not recognised)', entries: [] };
  const entries = [];
  if (raws.length > SM_MAX_ITEMS) rejected['over-item-limit'] = (rejected['over-item-limit'] || 0) + raws.length - SM_MAX_ITEMS;
  for (const raw of raws.slice(0, SM_MAX_ITEMS)) {
    raw.name = smText(raw.name, 120);
    if (!raw.name || !(raw.price > 0)) { no('no-name-or-price'); continue; }
    const c = SM_ADAPTERS[page.category](raw);
    if (c.reject) { no(c.reject); continue; }
    let productUrl = ''; try { productUrl = new URL(raw.url || page.url, page.url).href; } catch (e) { /* keep empty */ }
    entries.push({ published, it: { category: page.category, model: raw.name, brand: smBrand(raw), spec: c.spec, unit: c.unit, price: raw.price, priceMax: raw.priceMax,
      gst: raw.gst || smGstFrom(raw.name) || smGst(feed.gst), available: raw.available, productUrl } });
  }
  return { entries };
}
// '*' matches any run of characters, a final '$' anchors the end. No RegExp: a rule with many '*' must not backtrack and stall the cron.
function smRuleMatches(rule, path) {
  const end = rule.endsWith('$'), parts = (end ? rule.slice(0, -1) : rule).split('*'), last = parts.length - 1;
  if (!path.startsWith(parts[0])) return false;
  let at = parts[0].length;
  for (let i = 1; i < (end ? last : last + 1); i++) { const j = path.indexOf(parts[i], at); if (j < 0) return false; at = j + parts[i].length; }
  if (!end) return true;
  return last === 0 ? path.length === at : path.length - parts[last].length >= at && path.endsWith(parts[last]);
}
// robots.txt: longest matching rule wins; our own group if present, otherwise "*".
function smRobotsAllows(txt, path) {
  const groups = []; let cur = null, inRules = true, count = 0;
  for (const line of String(txt).split(/\r?\n/)) {
    const m = /^\s*(user-agent|allow|disallow)\s*:\s*([^#]*)/i.exec(line); if (!m) continue;
    if (++count > SM_MAX_ROBOTS_RULES) return false;   // too complex to judge: treat as not allowed
    const key = m[1].toLowerCase(), val = m[2].trim();
    if (key === 'user-agent') { if (inRules) { cur = { agents: [], rules: [] }; groups.push(cur); inRules = false; } cur.agents.push(val.toLowerCase()); }
    else if (cur) { inRules = true; if (val) cur.rules.push([key === 'allow', val]); }
  }
  const own = groups.filter(g => g.agents.some(a => a !== '*' && a && 'outreachnest-market'.startsWith(a))), use = own.length ? own : groups.filter(g => g.agents.includes('*'));
  let best = [true, -1];
  for (const [allow, rule] of use.flatMap(g => g.rules)) {
    if (smRuleMatches(rule, path) && (rule.length > best[1] || (rule.length === best[1] && allow))) best = [allow, rule.length];
  }
  return best[0];
}
// Reads a response body up to a byte limit and stops the download as soon as it is exceeded. Returns null when too large.
async function smReadText(res, max, run) {
  const drop = async () => { try { if (res.body) await res.body.cancel(); } catch (e) { /* already closed */ } return null; };
  if (Number(res.headers.get('content-length')) > max) return drop();
  if (!res.body) return '';
  const reader = res.body.getReader(), decoder = new TextDecoder(), parts = []; let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max || run.bytes + size > SM_MAX_RUN_BYTES) { try { await reader.cancel(); } catch (e) { /* ignore */ } return null; }
    parts.push(decoder.decode(value, { stream: true }));
  }
  run.bytes += size;
  parts.push(decoder.decode());
  return parts.join('');
}
async function solarMarketFetchSource(feed, fetchFn, nowMs, run = { bytes: 0 }) {
  const headers = { 'User-Agent': BRENT_FETCH_UA };
  // Redirects are never followed: a permission covers the listed addresses only.
  const get = url => fetchFn(url, { headers, redirect: 'manual', signal: AbortSignal.timeout(10000) });
  if (feed.type !== 'html') {
    const res = await get(feed.url);
    if (!res.ok) return { error: 'HTTP ' + res.status, rejected: {} };
    const body = await smReadText(res, SM_MAX_JSON, run);
    return body === null ? { error: 'feed too large', rejected: {} } : solarMarketParse(JSON.parse(body), feed, nowMs);
  }
  const rejected = {}, entries = [], errors = [], robots = new Map();
  for (const page of feed.pages) {
    try {
      const u = new URL(page.url);
      if (!robots.has(u.origin)) { const r = await get(u.origin + '/robots.txt'); robots.set(u.origin, r.ok ? await smReadText(r, SM_MAX_ROBOTS, run) : r.status === 404 || r.status === 410 ? '' : null); }
      const rules = robots.get(u.origin);
      if (rules === null) { errors.push(page.category + ': robots.txt unavailable'); continue; }
      if (!smRobotsAllows(rules, u.pathname + u.search)) { errors.push(page.category + ': blocked by robots.txt'); continue; }
      const res = await get(page.url);
      if (!res.ok) { errors.push(page.category + ': HTTP ' + res.status); continue; }
      const html = await smReadText(res, SM_MAX_HTML, run);
      if (html === null) { errors.push(page.category + ': page too large'); continue; }
      const got = solarMarketPage(html, feed, page, nowMs, rejected);
      if (got.error) errors.push(page.category + ': ' + got.error);
      entries.push(...got.entries);
    } catch (e) { errors.push(page.category + ': ' + String(e && e.message || e).slice(0, 80)); }
  }
  const rows = smCollect(entries, feed, nowMs, rejected), error = errors.join('; ');
  return rows.length ? { rows, rejected, partial: error } : { error: error || 'no valid prices', rejected };
}
// New observations only (an unchanged publication date is never a new observation); implausible jumps and disagreeing sources are held back.
function solarMarketSelect(candidates, sheetRows) {
  const known = new Map(sheetRows.map(r => [smObsId(r), r])), latest = new Map();
  for (const r of sheetRows) { const k = smIdentity(r) + '|' + r.source.toLowerCase(), had = latest.get(k); if (!had || had.published < r.published) latest.set(k, r); }
  const held = [], fresh = [], changes = [], peers = new Map();
  for (const c of candidates) { const k = smIdentity(c); if (!peers.has(k)) peers.set(k, []); peers.get(k).push(c); }
  for (const c of candidates) {
    const same = known.get(smObsId(c));
    if (same) { if (!smSame(same, c)) held.push({ id: smObsId(c), reason: 'changed-without-new-date', was: same.price, now: c.price }); continue; }
    const prev = latest.get(smIdentity(c) + '|' + c.source.toLowerCase());
    if (prev && prev.published > c.published) continue;
    if (prev && (smFar(prev.price, c.price) || smFar(smHigh(prev), smHigh(c)))) held.push({ id: smObsId(c), reason: 'jump', was: prev.price, now: c.price });
    else if (peers.get(smIdentity(c)).some(o => o !== c && o.source !== c.source && smFar(o.price, c.price))) held.push({ id: smObsId(c), reason: 'sources-disagree', now: c.price });
    else { fresh.push(c); if (prev && !smSame(prev, c)) changes.push({ id: smObsId(c), was: prev.price, now: c.price }); }
  }
  return { fresh, held, changes };
}
function solarMarketSnapshot(sheetRows) {
  const latest = new Map();
  for (const r of sheetRows) {
    const lim = (SM_UNITS[r.category] || {})[r.unit]; if (!lim || !pxIsoDate(r.published) || !(r.price >= lim[0] && r.price <= lim[1])) continue;
    const k = smIdentity(r) + '|' + r.source.toLowerCase(), had = latest.get(k);
    if (!had || had.published < r.published) latest.set(k, r);
  }
  return [...latest.values()].sort((a, b) => smObsId(a) < smObsId(b) ? -1 : 1)
    .map(r => ({ category: r.category, model: r.model, brand: r.brand || '', spec: r.spec, unit: r.unit, price: r.price, priceMax: smHigh(r) > r.price ? smHigh(r) : '', gst: smGst(r.gst), city: r.city,
      source: r.source, url: r.url, productUrl: r.productUrl || '', published: r.published, collected: String(r.fetchedAt || '').slice(0, 10) }));
}
// ── Run lock (Run Now vs cron) ── lives in a Durable Object: one instance, strongly consistent storage. KV is never used for it.
// token: rises with every acquisition (fencing). A run may change status, snapshot or the Sheet only while it holds the latest token.
const SM_RUN_NAME = 'solar-market-run-v1', SM_RUN_TTL_MS = 5 * 60000, SM_RUN_TIMEOUT_MS = 10000;
async function smRunOp(state, env, op, b) {
  const json = (o) => new Response(JSON.stringify(o), { headers: { 'Content-Type': 'application/json' } });
  if (!b || (op !== 'status' && (typeof b.runId !== 'string' || !b.runId || b.runId.length > 64))) return new Response('bad', { status: 400 });
  if (!['begin', 'beat', 'publish', 'end', 'status'].includes(op)) return new Response('bad', { status: 404 });
  return state.blockConcurrencyWhile(async () => {
    const st = state.storage, now = Date.now(), cur = await st.get('smrun:lock'), live = !!(cur && cur.exp > now);
    if (op === 'status') return json({ ok: true, running: live, status: (await st.get('smrun:status')) || {} });
    if (op === 'begin') {
      if (live) return json({ ok: false, running: true });
      const token = Math.max(((await st.get('smrun:token')) || 0) + 1, now);   // clock floor: still rising if storage is ever reset
      await st.put('smrun:token', token);
      await st.put('smrun:lock', { runId: b.runId, token, exp: now + SM_RUN_TTL_MS });
      return json({ ok: true, token, status: (await st.get('smrun:status')) || {} });
    }
    if (!(live && cur.runId === b.runId && cur.token === b.token)) return json({ ok: false, lost: true });
    if (op === 'publish') {   // inside the DO, so no newer run can start between the ownership check and the KV write
      try { if (b.snapshot !== await env.LICENSE_KV.get('solar_market')) await env.LICENSE_KV.put('solar_market', b.snapshot); }
      catch (e) { return json({ ok: false, error: 'snapshot write failed' }); }   // caught: a throw here would reset the object
    }
    if (b.status) await st.put('smrun:status', b.status);
    if (op === 'end') await st.delete('smrun:lock'); else await st.put('smrun:lock', { runId: cur.runId, token: cur.token, exp: Date.now() + SM_RUN_TTL_MS });
    return json({ ok: true });
  });
}
async function smRunCall(env, op, body) {
  const ns = env.SV_LIMITER;
  if (!ns) throw new Error('run lock unavailable');
  const stub = ns.get(ns.idFromName(SM_RUN_NAME));
  let timer;
  try {
    const res = await Promise.race([stub.fetch('https://sv-limiter/run-' + op, { method: 'POST', body: JSON.stringify(body || {}) }),
      new Promise((_, rej) => { timer = setTimeout(() => rej(new Error('run lock unavailable')), SM_RUN_TIMEOUT_MS); })]);
    if (!res.ok) throw new Error('run lock unavailable');
    return await res.json();
  } finally { clearTimeout(timer); }
}
// ── Where the collection runs ── Inside its own SvLimiter instance, so page parsing uses the Durable Object's CPU allowance, not the
// Worker's (10 ms on Workers Free). Separate from the lock instance, which it calls. Edge CPU for this has to be measured after deploy.
const SM_EXEC_NAME = 'solar-market-exec-v1';
async function smExecOp(env, b) {
  const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'Content-Type': 'application/json' } });
  try { return json({ ok: true, result: await runSolarAuto(env, { force: !!(b && b.force) }) }); }
  catch (e) { return json({ ok: false, error: String(e && e.message || e).slice(0, 150) }, 500); }
}
async function smExec(env, opts) {
  const ns = env.SV_LIMITER;
  if (!ns) return { skipped: 'lock-unavailable' };
  let res;
  try { res = await ns.get(ns.idFromName(SM_EXEC_NAME)).fetch('https://sv-limiter/run-exec', { method: 'POST', body: JSON.stringify({ force: !!(opts && opts.force) }) }); }
  catch (e) { throw new Error('collector object failed: ' + String(e && e.message || e).slice(0, 80)); }
  const out = await res.json();
  if (!out.ok) throw new Error(out.error || 'collector failed');
  return out.result;
}
async function solarMarketSheet(env, fetchFn, body) {
  const res = await fetchFn(env.APPS_SCRIPT_URL, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(Object.assign({ secret: env.FUEL_API_SECRET }, body)), signal: AbortSignal.timeout(30000) });
  const j = await res.json();
  if (!j || !j.ok || j.action !== body.action) throw new Error(String((j && j.error) || 'unexpected Sheet reply').slice(0, 120));
  return j;
}
// Sources that failed earlier today are due again (at most SM_MAX_RETRIES times, about 6 h apart).
const smRetryDue = (status, nowMs) => !status.error && (status.retry || []).length > 0 && (status.retries || 0) < SM_MAX_RETRIES && smPktDay(status.lastAttempt) === smPktDay(nowMs) && nowMs - status.lastAttempt >= SM_RETRY_MS;
async function refreshSolarMarket(env, opts) {
  const o = opts || {}, fetchFn = o.fetchFn || fetch, nowMs = o.nowMs || Date.now(), all = solarMarketFeeds(env);
  if (!all.length || !env.APPS_SCRIPT_URL || !env.FUEL_API_SECRET) return { skipped: 'not-configured' };
  const runId = crypto.randomUUID();
  let lock;
  try { lock = await smRunCall(env, 'begin', { runId }); }
  catch (e) { console.error('[solar-market] run lock unavailable; nothing done'); return { skipped: 'lock-unavailable' }; }   // fail closed
  if (!lock.ok) return { skipped: 'already-running' };   // the active run's status is not touched
  const held = { runId, token: lock.token };
  let ended = false;
  // Every write goes through here: a run that expired or was superseded stops instead of writing.
  const owned = async (op, extra) => {
    const r = await smRunCall(env, op, Object.assign({}, held, extra));
    if (r.lost) throw Object.assign(new Error('run lock lost'), { lost: true });
    if (!r.ok) throw new Error(r.error || 'run lock unavailable');
    if (op === 'end') ended = true;
  };
  try {
  const status = lock.status;   // read in the same atomic step as the acquisition
  let feeds = all, isRetry = false;
  if (!o.force && status.lastAttempt && (status.error ? nowMs - status.lastAttempt < SM_RETRY_MS : smPktDay(status.lastAttempt) === smPktDay(nowMs))) {
    if (!smRetryDue(status, nowMs)) return { skipped: 'throttled' };
    feeds = all.filter(f => status.retry.includes(smText(f.name, 60)));
    status.retries = (status.retries || 0) + 1; isRetry = true;
  } else { status.retries = 0; status.sources = {}; status.held = []; status.changes = []; }
  status.lastAttempt = nowMs; status.error = null; status.retry = []; status.sources = status.sources || {};
  // Recorded BEFORE the work: a run stopped by the CPU limit cannot report itself, and must not be repeated every hour.
  await owned('beat', { status: Object.assign({}, status, { error: 'last run did not finish (CPU or time limit)' }) });
  const candidates = [], run = { bytes: 0 };
  for (const f of feeds) {
    await owned('beat');
    let p;
    try { p = await solarMarketFetchSource(f, fetchFn, nowMs, run); }
    catch (e) { p = { error: String(e && e.message || e).slice(0, 100), rejected: {} }; }
    const skipped = Object.entries(p.rejected).map(([k, n]) => k + ' ' + n).join(', ');
    status.sources[f.name] = ((p.error || (p.rows.length + ' rows, published ' + p.rows.map(r => r.published).sort().pop())) + (p.partial ? '; ' + p.partial : '') + (skipped ? '; rejected: ' + skipped : '')).slice(0, 300);
    if (p.error || p.partial) status.retry.push(smText(f.name, 60));
    if (p.rows) candidates.push(...p.rows);
  }
  try {
    if (!candidates.length) {
      if (!isRetry) throw new Error('no source available');
      await owned('end', { status });   // a failed retry stays inside the retry limit
      return { ok: false, held: 0 };
    }
    // The Sheet is fenced too: Code.gs remembers the highest token and refuses older ones. The first read registers this run's token.
    const sheet = async (body) => {
      await owned('beat');
      const j = await solarMarketSheet(env, fetchFn, Object.assign({ fence: held.token }, body));
      if (j.fence !== held.token) throw new Error('Sheet script does not support fencing; update Code.gs');
      return j;
    };
    const read = async () => (await sheet({ action: 'solar-market-read' })).rows;
    const pick = solarMarketSelect(candidates, await read());
    status.held = pick.held.slice(0, 30); status.changes = pick.changes.slice(0, 30);
    const fetchedAt = new Date(nowMs).toISOString();
    for (let i = 0; i < pick.fresh.length; i += 100) await sheet({ action: 'solar-market-upsert', rows: pick.fresh.slice(i, i + 100).map(r => Object.assign({ fetchedAt }, r)) });
    const back = await read(), confirmed = new Map(back.map(r => [smObsId(r), r]));
    if (pick.fresh.some(r => !confirmed.has(smObsId(r)) || !smSame(confirmed.get(smObsId(r)), r) || (r.productUrl && confirmed.get(smObsId(r)).productUrl !== r.productUrl))) throw new Error('read-back did not confirm every row');
    await owned('publish', { snapshot: JSON.stringify(solarMarketSnapshot(back)) });
    status.lastSuccess = nowMs;
  } catch (e) { if (e.lost) throw e; status.error = String(e && e.message || e).slice(0, 150); console.error('[solar-market]', status.error); }
  status.history = [{ at: new Date(nowMs).toISOString(), ok: !status.error, error: status.error, held: status.held.length, changed: status.changes.length, sources: status.sources }].concat(status.history || []).slice(0, 20);
  await owned('end', { status });
  return { ok: !status.error, held: status.held.length };
  } catch (e) {
    if (e.lost) { console.error('[solar-market] run lock lost; result discarded'); return { ok: false, superseded: true, held: 0 }; }
    throw e;
  } finally {
    if (!ended) { try { await smRunCall(env, 'end', held); } catch (e) { /* the lease expires by itself */ } }
  }
}
// ── Automation control (editor "Automatic Updates" tab). OFF unless an administrator switches it on. ──
const SM_ENABLED_KEY = 'solar_auto_enabled';
async function solarAutoEnabled(env) { try { return (await env.LICENSE_KV.get(SM_ENABLED_KEY)) === 'on'; } catch (e) { return false; } }
async function runSolarAuto(env, opts) {
  if (!(await solarAutoEnabled(env))) return { skipped: 'disabled' };
  return refreshSolarMarket(env, opts);
}
async function solarAutoStatus(env, nowMs) {
  const feeds = solarMarketFeeds(env), enabled = await solarAutoEnabled(env);
  const get = async (k, d) => { try { return JSON.parse((await env.LICENSE_KV.get(k)) || d); } catch (e) { return JSON.parse(d); } };
  let st = {}, running = false, lockError = null;
  try { const r = await smRunCall(env, 'status'); st = r.status; running = r.running; } catch (e) { lockError = 'run lock unavailable'; }
  const rows = await get('solar_market', '[]');
  const iso = (ms) => ms ? new Date(ms).toISOString() : null;
  let next = null;
  if (enabled && feeds.length) {   // the collector cron runs at :30: once per PKT day after success, about 6 h after a failure
    let t = smNextSlot(nowMs);
    for (let i = 0; st.lastAttempt && i < 48 && (st.error ? t - st.lastAttempt < SM_RETRY_MS : smPktDay(t) === smPktDay(st.lastAttempt)); i++) t += 3600000;
    if (st.lastAttempt && !st.error && (st.retry || []).length && (st.retries || 0) < SM_MAX_RETRIES) {
      const r = Math.max(smNextSlot(nowMs), smNextSlot(st.lastAttempt + SM_RETRY_MS - 1));
      if (smPktDay(r) === smPktDay(st.lastAttempt) && r < t) t = r;
    }
    next = iso(t);
  }
  const categories = {};
  for (const c of ['panel', 'inverter', 'battery']) categories[c] = rows.filter((r) => r.category === c).length;
  return { ok: true, enabled, sources: feeds.map((f) => ({ name: smText(f.name, 60), result: (st.sources || {})[f.name] || null })),   // never URLs: they may carry keys
    lastAttempt: iso(st.lastAttempt), lastSuccess: iso(st.lastSuccess), nextRun: next, error: lockError || (running ? null : st.error) || null, running, categories,
    pending: rows.slice(0, 100), changes: (st.changes || []).slice(0, 30),
    failed: (st.held || []).slice(0, 30), history: (st.history || []).slice(0, 20) };
}
// GET status: any signed-in verifier. POST run / enable / disable: administrators only (the delete permission is admin-only).
async function svHandleAuto(action, request, url, env) {
  if (action === 'status') {
    if (request.method !== 'GET') return svJson(405, { ok: false, error: 'method_not_allowed' }, { Allow: 'GET' });
    const cfg = svConfig(env); if (!cfg) return svErr(503, 'not_configured');
    const sfs = request.headers.get('Sec-Fetch-Site'); if (sfs && sfs !== 'same-origin') return svErr(403, 'forbidden');
    const o = request.headers.get('Origin'); if (o && o !== url.origin) return svErr(403, 'forbidden');
    if (!(await svVerifyToken(env, svGetCookie(request, SV_COOKIE), cfg.accounts))) return svErr(401, 'unauthenticated');
    return svJson(200, await solarAutoStatus(env, Date.now()));
  }
  if (request.method !== 'POST') return svJson(405, { ok: false, error: 'method_not_allowed' }, { Allow: 'POST' });
  const gate = await svRequireVerifier(request, url, env, 'solar:delete');
  if (gate.resp) return gate.resp;
  const rb = await svReadJson(request, 256);
  if (rb.err) return svErr(rb.err[1], rb.err[0]);
  if (!rb.body || Object.keys(rb.body).length) return svErr(400, 'unexpected_field');
  const hd = svCheckHeaders(request);
  if (hd.err) return svErr(hd.err[1], hd.err[0]);
  const idemKey = `solar_idem:${gate.verifier.id}:${await svSha256Hex(hd.key)}`;
  if (await env.LICENSE_KV.get(idemKey)) return svErr(409, 'duplicate_request');
  if (action !== 'disable' && !solarMarketFeeds(env).length) return svErr(409, 'no_authorized_sources');
  const nowIso = new Date().toISOString();
  const auditKey = `solar_audit:${nowIso.replace(/[-:.TZ]/g, '')}:auto:${svBytesToHex(crypto.getRandomValues(new Uint8Array(3)))}`;
  try {
    await svAuditPut(env, auditKey, { ts: nowIso, verifierId: gate.verifier.id, verifierName: gate.verifier.name, op: 'solar-auto-' + action });
    await env.LICENSE_KV.put(idemKey, '{"state":"done"}', { expirationTtl: 86400 });
  } catch (e) { return svErr(503, 'audit_unavailable'); }
  if (action === 'run') {
    let r;
    try { r = await smExec(env, { force: true }); }
    catch (e) { console.error('[solar-market] run now error:', e && e.message); return svErr(502, 'run_failed'); }
    if (r.skipped === 'already-running') return svErr(409, 'already_running');
    if (r.skipped === 'lock-unavailable') return svErr(503, 'run_lock_unavailable');
    if (r.skipped) return svErr(409, r.skipped === 'disabled' ? 'automation_disabled' : 'run_skipped');
    return svJson(200, { ok: true, run: r, status: await solarAutoStatus(env, Date.now()) });
  }
  await env.LICENSE_KV.put(SM_ENABLED_KEY, action === 'enable' ? 'on' : 'off');
  return svJson(200, { ok: true, status: await solarAutoStatus(env, Date.now()) });
}

function solarMarketPayload(rows, nowMs) {
  const groups = new Map();
  for (const r of rows) { const k = smIdentity(r); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(r); }
  const items = [...groups.values()].map(all => {
    const fresh = all.filter(r => smAge(r.published, nowMs) <= SM_STALE_DAYS), use = fresh.length ? fresh : all;
    return { category: use[0].category, model: use[0].model, brand: use.map(r => r.brand).find(Boolean) || '', spec: use[0].spec, unit: use[0].unit, city: use[0].city, gst: smGst(use[0].gst),
      min: Math.min(...use.map(r => r.price)), max: Math.max(...use.map(smHigh)), updated: use.map(r => r.published).sort().pop(), stale: !fresh.length,
      sources: use.map(r => ({ name: r.source, url: r.productUrl || r.url, published: r.published, collected: r.collected || '' })) };
  });
  return { ok: true, items };
}
// ==== PRICE_EXT END ====

// ── Fuel scraper — called by cron every 6h ───────────────────────────────────
// ==== FUEL_EFFECTIVE_GUARD BEGIN — official OGRA ledger + effective-date guards (added 17 Dec 2026) ====
// Incident 17 Dec 2026: the aggregator (autoones.com) returned NO effective_date, the cron stamped "today" on its still-old prices
// (311/319) and published them as the new 17 Dec price although OGRA's notification (16 Dec) set 306/315 effective 17 Dec.
// Rules enforced below:
//  1. A source record with no valid effective date is never treated as a new effective price ("inferred" date, flagged, shown as "effective date not recorded").
//  2. An undated record whose Petrol/Diesel equal the latest stored record only CONFIRMS it (keeps the stored effective date; no new row).
//  3. OGRA notifications recorded here are authoritative for Petrol/HSD: an aggregator/PSO value for the same or an older effective date never overrides them.
//  4. A record with an effective date older than the latest stored record is never written (Sheet or KV).
// Ledger entries are added ONLY from the official OGRA press release/notification (never from aggregators).
const FUEL_OGRA_NOTICES = [
  { effective: '2026-12-17', petrol: 306, diesel: 315, issued: '2026-12-16',
    ref: 'OGRA press release 16-Dec-2026', url: 'https://www.ogra.org.pk/index.php/download/19311?lang=en', verifiedAt: '2026-12-17T06:08:00Z' },
];
const FUEL_OGRA_SOURCE = 'ogra.org.pk';
function fuelPktToday(nowMs) { return new Date((nowMs === undefined ? Date.now() : nowMs) + 5 * 3600000).toISOString().slice(0, 10); }
function fuelOgraNotice(todayIso) {
  let best = null;
  for (const n of FUEL_OGRA_NOTICES.concat(FUEL_DYNAMIC_NOTICES)) if (n.effective <= todayIso && (!best || n.effective > best.effective)) best = n;
  return best;
}
function fuelNormEffective(v) {            // any ISO date or Date.toString() -> YYYY-MM-DD (PKT) or ''
  if (!v) return '';
  const t = String(v).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(t)) return t;
  const d = new Date(t);
  return isNaN(d.getTime()) ? '' : new Date(d.getTime() + 5 * 3600000).toISOString().slice(0, 10);
}
async function fuelStoredLatest(env) {
  const MON = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
  const fromRow = (h) => {
    if (!h || !(h.petrol > 0)) return null;
    let eff = fuelNormEffective(h.effective);
    if (!eff) { const dp = String(h.date || '').split(' '); const mo = MON.indexOf(dp[1]); if (dp.length === 3 && mo >= 0) eff = dp[2] + '-' + String(mo + 1).padStart(2, '0') + '-' + String(parseInt(dp[0], 10)).padStart(2, '0'); }
    return eff ? { effective: eff, petrol: +h.petrol, diesel: +h.diesel } : null;
  };
  try {
    if (env.APPS_SCRIPT_URL) {
      const r = await fetch(env.APPS_SCRIPT_URL, { method: 'GET', signal: AbortSignal.timeout(8000) });
      const d = JSON.parse(await r.text());
      if (d && d.ok && Array.isArray(d.history) && d.history.length) { const x = fromRow(d.history[0]); if (x) return x; }
    }
  } catch (e) { /* fall back to KV */ }
  try {
    const raw = await env.LICENSE_KV.get('fuel_history');
    const h = raw ? JSON.parse(raw) : [];
    if (Array.isArray(h) && h.length) return fromRow(h[0]);
  } catch (e) { /* none */ }
  return null;
}
async function fuelFlag(env, o) {
  try { await env.LICENSE_KV.put('fuel_source_flags', JSON.stringify({ at: new Date().toISOString(), ...o }), { expirationTtl: 86400 * 14 }); } catch (e) { /* diagnostic only */ }
}
// Returns the (possibly corrected) record to publish, or null = do not write anything this run.
async function fuelApplyEffectiveGuard(result, env, nowMs) {
  await ogmLoadNotices(env);
  const today = fuelPktToday(nowMs);
  const stored = await fuelStoredLatest(env);
  const eq = (a, b) => typeof a === 'number' && typeof b === 'number' && Math.abs(a - b) < 0.005;
  // Rule 2: undated source that merely repeats the stored Petrol/Diesel confirms the stored record; it must not open a new effective date.
  if (result && result.effectiveInferred && stored && eq(result.petrol, stored.petrol) && eq(result.diesel, stored.diesel) && result.effective > stored.effective) {
    await fuelFlag(env, { reason: 'undated_source_repeats_stored_prices', source: result.source, keptEffective: stored.effective });
    result.effective = stored.effective;
  }
  // Rule 3: OGRA ledger is authoritative for Petrol/HSD.
  const notice = fuelOgraNotice(today);
  if (notice) {
    if (!result) result = { petrol: notice.petrol, diesel: notice.diesel, kerosene: null, lpg: null, lpgUnit: 'PKR/kg', ldo: null, fetchedAt: nowMs === undefined ? Date.now() : nowMs };
    if (!result.effective || result.effective <= notice.effective) {
      if (!eq(result.petrol, notice.petrol) || !eq(result.diesel, notice.diesel)) {
        await fuelFlag(env, { reason: 'source_disagrees_with_ogra', source: result.source || null, sourcePetrol: result.petrol, sourceDiesel: result.diesel, ograEffective: notice.effective, ograPetrol: notice.petrol, ograDiesel: notice.diesel, ograRef: notice.ref });
      }
      Object.assign(result, { petrol: notice.petrol, diesel: notice.diesel, effective: notice.effective, source: FUEL_OGRA_SOURCE,
        petrolSource: FUEL_OGRA_SOURCE, dieselSource: FUEL_OGRA_SOURCE, petrolEffective: notice.effective, dieselEffective: notice.effective, ograRef: notice.ref });
      delete result.effectiveInferred;
    }
  }
  if (!result) return null;
  // Rule 4: never write an older effective date over a newer stored one.
  if (stored && result.effective && result.effective < stored.effective) {
    await fuelFlag(env, { reason: 'older_effective_rejected', source: result.source || null, incoming: result.effective, stored: stored.effective });
    return null;
  }
  return result;
}
// ==== FUEL_EFFECTIVE_GUARD END ====

// ==== OGRA_MONITOR BEGIN — automated detection of official OGRA petrol/HSD notifications (added 17 Dec 2026) ====
// Purpose: remove the manual code-ledger dependency. Hourly (existing cron) the Worker reads OGRA's own press-release listing, downloads
// NEW "Fuel Prices" PDFs from www.ogra.org.pk only, extracts the notice text (never executes PDF content) and validates it.
// A notice that passes EVERY check (official host, readable PDF, complete table, consistent dates, prices in range, matches the production
// price in force, strictly newer than the stored history, no duplicate/conflict) is PUBLISHED AUTOMATICALLY (see ogmAutoPublish): it joins the
// dynamic ledger and is written to the Sheet by the existing, incident-proven fuel path on its EFFECTIVE date (future dates are scheduled).
// Anything uncertain, conflicting or failed stays in needs_review/conflict and is never published without the owner. Aggregators are never used.
// Dates are kept apart: issued (dateline) / effective (table header "New (dd-Mon-yy)") / detectedAt (this Worker's clock). The current date
// is never used as an effective date. Aggregators are never consulted here.
// KV keys (all under ogm:): state, doc:<id>, notices, log. Nothing here touches Phase A, the Durable Object limiter or verifier auth.
let FUEL_DYNAMIC_NOTICES = [];
let _ogmNoticesAt = 0, _ogmNoticesKv = null;
const OGM_LISTING_URL = 'https://www.ogra.org.pk/press-releases-2';
const OGM_HOST = 'www.ogra.org.pk';
const OGM_UA = 'OutreachNest-OGRA-Monitor/1.0 (+https://getoutreachnest.com)';
const OGM_MAX_PDF = 3000000;
const OGM_LOG_MAX = 300;
const OGM_REVIEW_URL = 'https://getoutreachnest.com/ogra-monitor';
const OGM_MON = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };

// ── PDF text extraction (pure; Flate + ToUnicode only; anything unexpected => uncertain=true => manual review) ──
async function ogInflate(u8) {
  let e = u8.length; while (e > 0 && (u8[e - 1] === 10 || u8[e - 1] === 13)) e--;
  const ds = new DecompressionStream('deflate');
  const ab = await new Response(new Blob([u8.subarray(0, e)]).stream().pipeThrough(ds)).arrayBuffer();
  return new TextDecoder('latin1').decode(new Uint8Array(ab));
}
function ogHexToStr(h) {
  h = h.replace(/\s+/g, ''); if (h.length % 2) h += '0';
  let o = ''; for (let i = 0; i < h.length; i += 4) o += String.fromCharCode(parseInt(h.substr(i, 4).padEnd(4, '0'), 16));
  return o;
}
function ogParseCMap(t) {
  const map = new Map(); let m, wide = false;
  const bc = /beginbfchar([\s\S]*?)endbfchar/g;
  while ((m = bc.exec(t))) { const p = /<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g; let q; while ((q = p.exec(m[1]))) { const k = parseInt(q[1], 16); if (k > 255) wide = true; map.set(k, ogHexToStr(q[2])); } }
  const br = /beginbfrange([\s\S]*?)endbfrange/g;
  while ((m = br.exec(t))) {
    const p = /<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*(\[[^\]]*\]|<[0-9A-Fa-f]+>)/g; let q;
    while ((q = p.exec(m[1]))) {
      const lo = parseInt(q[1], 16), hi = parseInt(q[2], 16); if (hi - lo > 65535) continue; if (hi > 255) wide = true;
      if (q[3][0] === '[') { const it = [...q[3].matchAll(/<([0-9A-Fa-f]+)>/g)]; for (let i = 0; i <= hi - lo && i < it.length; i++) map.set(lo + i, ogHexToStr(it[i][1])); }
      else { const b = ogHexToStr(q[3].slice(1, -1)); for (let c = lo; c <= hi; c++) map.set(c, b.slice(0, -1) + String.fromCharCode(b.charCodeAt(b.length - 1) + (c - lo))); }
    }
  }
  map.wide = wide || /<0000>\s*<FFFF>/i.test(t);
  return map;
}
// Returns { lines:[string], uncertain:boolean, reason:string }. Lines are rebuilt from text positions (top to bottom, left to right).
// CPU-lean by design (Workers Free plan = 10 ms): the file is scanned as BYTES (never decoded whole), only the page content streams and the
// ToUnicode CMaps they need are inflated, and reading stops at the first page that yields a complete notice table.
const OG_B = (s) => Uint8Array.from(s, (c) => c.charCodeAt(0));
const OG_STREAM = OG_B('stream'), OG_ENDSTREAM = OG_B('endstream');
function ogFind(buf, pat, from, to) {
  let i = from; const f = pat[0], end = to === undefined ? buf.length : to;
  while ((i = buf.indexOf(f, i)) >= 0 && i < end) { let k = 1; while (k < pat.length && buf[i + k] === pat[k]) k++; if (k === pat.length) return i; i++; }
  return -1;
}
async function ogPdfLines(buf, limits) {
  const L = Object.assign({ maxBytes: OGM_MAX_PDF, maxStream: 400000, maxStreams: 600 }, limits || {});
  if (!buf || buf.length < 8 || buf.length > L.maxBytes) return { lines: [], uncertain: true, reason: 'size' };
  const dec = (a, b) => new TextDecoder('latin1').decode(buf.subarray(Math.max(0, a), b));
  if (dec(0, 5) !== '%PDF-') return { lines: [], uncertain: true, reason: 'not_pdf' };
  if (/\/Encrypt\b/.test(dec(buf.length - 3000, buf.length))) return { lines: [], uncertain: true, reason: 'encrypted' };
  // 1. every stream: object number, dict, data range (fonts/images are recognised by their dict and never touched)
  const streams = new Map(); let p = 0, guard = 0, uncertain = false, reason = '';
  while ((p = ogFind(buf, OG_STREAM, p)) >= 0 && guard++ < L.maxStreams) {
    if (p >= 3 && buf[p - 3] === 101 && buf[p - 2] === 110 && buf[p - 1] === 100) { p += 6; continue; }   // "endstream"
    const head = dec(p - 600, p), oi = head.lastIndexOf(' obj'); if (oi < 0) { p += 6; continue; }
    const nm = /(\d+) \d+$/.exec(head.slice(0, oi)); const dict = head.slice(oi + 4);
    let ds = p + 6; if (buf[ds] === 13) ds++; if (buf[ds] === 10) ds++;
    const lm = /\/Length\s+(\d+)(?!\s+\d+\s+R)/.exec(dict);
    let de = lm ? ds + (+lm[1]) : -1;
    if (de < 0 || ogFind(buf, OG_ENDSTREAM, de, de + 12) < 0) de = ogFind(buf, OG_ENDSTREAM, ds);
    if (de < 0) break;
    p = de;
    if (!nm || /\/Length1\b|\/Subtype\s*\/Image|\/Type\s*\/XObject|\/FontFile/.test(dict) || de - ds > L.maxStream) continue;
    streams.set(+nm[1], { ds, de, flate: /\/FlateDecode/.test(dict), other: /\/Filter/.test(dict) && !/\/FlateDecode/.test(dict) });
  }
  // 2. page content order, font resources and font -> ToUnicode links (small windows around the keywords)
  const KW = (word, fn) => { const w = OG_B(word); let q = 0, g = 0; while ((q = ogFind(buf, w, q)) >= 0 && g++ < 400) { fn(q); q += w.length; } };
  const contents = [], fontNames = new Map(), fontToU = new Map();
  KW('/Contents', (q) => { const m = /^\/Contents\s*(?:(\d+)\s+\d+\s+R|\[([^\]]*)\])/.exec(dec(q, q + 120)); if (m) { if (m[1]) contents.push(+m[1]); else for (const x of m[2].matchAll(/(\d+)\s+\d+\s+R/g)) contents.push(+x[1]); } });
  KW('/Font', (q) => { const m = /^\/Font\s*<<([^>]*)>>/.exec(dec(q, q + 300)); if (m) for (const x of m[1].matchAll(/\/(\w+)\s+(\d+)\s+\d+\s+R/g)) fontNames.set(x[1], +x[2]); });
  KW('/ToUnicode', (q) => {
    const m = /^\/ToUnicode\s+(\d+)\s+\d+\s+R/.exec(dec(q, q + 40)); if (!m) return;
    const back = dec(q - 1500, q), oi = back.lastIndexOf(' obj'); const nm = oi >= 0 ? /(\d+) \d+$/.exec(back.slice(0, oi)) : null; if (nm) fontToU.set(+nm[1], +m[1]);
  });
  // 3. inflate only the CMaps the text fonts reference, then the content streams in page order until a notice table is complete
  const cmaps = new Map();
  const inflate = async (n) => { const st = streams.get(n); if (!st) return null; if (st.other) { uncertain = true; reason = 'unsupported_filter'; return null; } try { return st.flate ? await ogInflate(buf.subarray(st.ds, st.de)) : dec(st.ds, st.de); } catch (e) { uncertain = true; reason = 'inflate_failed'; return null; } };
  for (const n of new Set(fontToU.values())) { const t = await inflate(n); if (t && t.indexOf('beginbf') >= 0) cmaps.set(n, ogParseCMap(t)); }
  const order = contents.length ? contents : [...streams.keys()].filter((n) => !cmaps.has(n));
  const runs = []; let pageNo = 0, lastLines = [];
  const tok = /\/(\w+)\s+[-\d.]+\s+Tf|([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)\s+Tm|([-\d.]+)\s+([-\d.]+)\s+T[dD]|\[((?:[^\]\\]|\\.)*)\]\s*TJ|<([0-9A-Fa-f\s]*)>\s*Tj|\(((?:[^)\\]|\\.)*)\)\s*Tj/g;
  for (const n of order) {
    const c = await inflate(n); if (!c || c.indexOf('BT') < 0) continue;
    pageNo++; let font = null, x = 0, y = 0, lx = 0, ly = 0;
    const cmM = c.slice(0, 600).match(/(?:^|\s)(-?[\d.]+) (-?[\d.]+) (-?[\d.]+) (-?[\d.]+) (-?[\d.]+) (-?[\d.]+) cm\b/);
    const sa = cmM ? Math.sign(+cmM[1]) || 1 : 1, sd = cmM ? Math.sign(+cmM[4]) || 1 : 1;
    let bp = 0;
    while ((bp = c.indexOf('BT', bp)) >= 0) {
      const ep = c.indexOf('ET', bp + 2); if (ep < 0) break;
      const seg = c.slice(bp + 2, ep); bp = ep + 2; x = lx = 0; y = ly = 0; tok.lastIndex = 0; let k;
      while ((k = tok.exec(seg))) {
        if (k[1] !== undefined) { font = k[1]; continue; }
        if (k[7] !== undefined) { x = lx = +k[6]; y = ly = +k[7]; continue; }
        if (k[8] !== undefined) { lx += +k[8]; ly += +k[9]; x = lx; y = ly; continue; }
        const cm = cmaps.get(fontToU.get(fontNames.get(font))); const w = cm && cm.wide ? 4 : 2;
        const hex = (h) => {
          h = h.replace(/\s+/g, ''); let o = '';
          for (let i = 0; i + w <= h.length; i += w) {
            const code = parseInt(h.substr(i, w), 16);
            if (cm) { const g = cm.get(code); if (g === undefined) { if (code !== 0) { uncertain = true; reason = 'unmapped_glyph'; } o += ' '; } else o += g; }
            else o += String.fromCharCode(code);
          }
          return o;
        };
        let t = '';
        if (k[10] !== undefined) { for (const q of k[10].matchAll(/<([0-9A-Fa-f\s]*)>|\(((?:[^)\\]|\\.)*)\)|(-?\d+(?:\.\d+)?)/g)) { if (q[1] !== undefined) t += hex(q[1]); else if (q[2] !== undefined) t += q[2]; else if (+q[3] < -250) t += ' '; } }
        else if (k[11] !== undefined) t = hex(k[11]);
        else if (k[12] !== undefined) t = k[12];
        if (t) runs.push({ p: pageNo, x: x * sa, y: y * sd, t });
      }
    }
    if (runs.length) {
      const sorted = runs.slice().sort((a, b) => a.p - b.p || b.y - a.y || a.x - b.x), lines = []; let cur = null;
      for (const r of sorted) { if (cur && cur.p === r.p && Math.abs(cur.y - r.y) < 2.5) cur.parts.push(r); else { cur = { p: r.p, y: r.y, parts: [r] }; lines.push(cur); } }
      lastLines = lines.map((l) => l.parts.sort((a, b) => a.x - b.x).map((q) => q.t.trim()).filter(Boolean).join(' ')).filter(Boolean);
      if (!uncertain && ogmParseNotice(lastLines).ok) break;   // complete table found: the remaining pages (e.g. the Urdu translation) are not read
    }
  }
  if (!lastLines.length) return { lines: [], uncertain: true, reason: reason || 'no_text_streams' };
  return { lines: lastLines, uncertain, reason };
}

// ── Notice parser: dates and prices come ONLY from the document text ──
function ogmIso(d, mon, y) {
  const m = OGM_MON[String(mon).slice(0, 3).toLowerCase()]; let yy = +y; if (yy < 100) yy += 2000; const dd = +d;
  if (!m || !(dd >= 1 && dd <= 31) || !(yy >= 2020 && yy <= 2100)) return null;
  const iso = yy + '-' + String(m).padStart(2, '0') + '-' + String(dd).padStart(2, '0');
  const t = new Date(iso + 'T00:00:00Z'); return (isNaN(t.getTime()) || t.getUTCDate() !== dd) ? null : iso;
}
function ogmNum(s) { const v = parseFloat(String(s).replace(/,/g, '')); return isFinite(v) ? v : null; }
function ogmParseNotice(lines) {
  const out = { ok: false, flags: [], issued: null, existingEffective: null, effective: null, existing: {}, next: {}, delta: {} };
  const text = lines.join('\n').replace(/[ \t]+/g, ' ').replace(/ ?- ?/g, '-').replace(/\( /g, '(').replace(/ \)/g, ')');
  out.hasOgra = /\bOGRA\b/i.test(text) && /ex-?depot/i.test(text);
  const dl = /Islamabad,?\s*(?:the\s*)?([A-Za-z]{3,9})\.?\s+(\d{1,2}),?\s*(\d{4})/i.exec(text);
  if (dl) out.issued = ogmIso(dl[2], dl[1], dl[3]);
  const hd = /Existing\s*\(\s*(\d{1,2})-([A-Za-z]{3,9})-(\d{2,4})\s*\)\s*New\s*\(\s*(\d{1,2})-([A-Za-z]{3,9})-(\d{2,4})\s*\)/i.exec(text);
  if (hd) { out.existingEffective = ogmIso(hd[1], hd[2], hd[3]); out.effective = ogmIso(hd[4], hd[5], hd[6]); }
  const num = '(\\d[\\d,]*(?:\\.\\d+)?)';
  const rowRe = (name) => new RegExp(name + '\\s+' + num + '\\s+' + num + '(?:\\s+(\\(?-?\\d[\\d,]*(?:\\.\\d+)?\\)?))?', 'i');
  for (const [k, re] of [['petrol', rowRe('Petrol\\s*\\(MS\\)')], ['diesel', rowRe('(?:Diesel\\s*\\(HSD\\)|High\\s*Speed\\s*Diesel(?:\\s*\\(HSD\\))?)')]]) {
    const m = re.exec(text); if (!m) continue;
    out.existing[k] = ogmNum(m[1]); out.next[k] = ogmNum(m[2]);
    if (m[3]) { const neg = /^\(/.test(m[3]); const v = ogmNum(m[3].replace(/[()]/g, '')); if (v !== null) out.delta[k] = neg ? -Math.abs(v) : Math.abs(v); }
  }
  out.ok = !!(out.effective && out.existingEffective && out.existing.petrol > 0 && out.next.petrol > 0 && out.existing.diesel > 0 && out.next.diesel > 0);
  for (const k of ['petrol', 'diesel']) if (out.delta[k] !== undefined && out.ok && Math.abs((out.next[k] - out.existing[k]) - out.delta[k]) > 0.011) out.flags.push('delta_mismatch');
  return out;
}
function ogmParseListing(html) {
  const out = []; let p = 0, g = 0;
  while (out.length < 60 && g++ < 400) {
    const i = html.indexOf('dowload-title', p); if (i < 0) break;
    const j = html.indexOf('dowload-title', i + 13); const seg = html.slice(i, j > 0 ? Math.min(j, i + 1400) : i + 1400); p = i + 13;
    const tm = /<p>\s*([^<]{3,220}?)\s*<\/p>/.exec(seg), lm = /href="(https:\/\/www\.ogra\.org\.pk\/download\/(\d{1,8})\?lang=en)"/.exec(seg);
    if (tm && lm) out.push({ id: lm[2], title: tm[1].replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim(), url: lm[1] });
  }
  return out;
}
const ogmRelevant = (title) => /fuel prices|ex-?depot prices/i.test(title || '');
function ogmTitleDate(title) {
  const m = /([A-Za-z]{3,9})\.?\s+(\d{1,2}),?\s+(\d{4})/.exec(title || ''); return m ? ogmIso(m[2], m[1], m[3]) : null;
}
const ogmEsc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
async function ogmSha256(u8) { return [...new Uint8Array(await crypto.subtle.digest('SHA-256', u8))].map((b) => b.toString(16).padStart(2, '0')).join(''); }
async function ogmGet(env, key) { try { const r = await env.LICENSE_KV.get(key); return r ? JSON.parse(r) : null; } catch (e) { return null; } }
async function ogmPut(env, key, v) { await env.LICENSE_KV.put(key, JSON.stringify(v)); }
function ogmNoticeOk(n) {
  return !!n && /^\d{4}-\d{2}-\d{2}$/.test(n.effective) && n.petrol >= 50 && n.petrol <= 2000 && n.diesel >= 50 && n.diesel <= 2000 && typeof n.ref === 'string';
}
async function ogmLoadNotices(env) {
  try {
    if (_ogmNoticesKv === env.LICENSE_KV && Date.now() - _ogmNoticesAt < 30000) return FUEL_DYNAMIC_NOTICES;
    const arr = await ogmGet(env, 'ogm:notices');
    FUEL_DYNAMIC_NOTICES = Array.isArray(arr) ? arr.filter(ogmNoticeOk) : [];
    _ogmNoticesAt = Date.now(); _ogmNoticesKv = env.LICENSE_KV;
  } catch (e) { /* keep what we had */ }
  return FUEL_DYNAMIC_NOTICES;
}
// Production history (Sheet first, KV fallback) as [{effective, petrol, diesel}] newest first.
async function ogmHistory(env) {
  const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const norm = (h) => {
    if (!h || !(h.petrol > 0)) return null;
    let eff = fuelNormEffective(h.effective);
    if (!eff) { const d = String(h.date || '').split(' '), mo = MON.indexOf(d[1]); if (d.length === 3 && mo >= 0) eff = d[2] + '-' + String(mo + 1).padStart(2, '0') + '-' + String(parseInt(d[0], 10)).padStart(2, '0'); }
    return eff ? { effective: eff, petrol: +h.petrol, diesel: +h.diesel } : null;
  };
  try {
    if (env.APPS_SCRIPT_URL) {
      const r = await fetch(env.APPS_SCRIPT_URL, { method: 'GET', signal: AbortSignal.timeout(8000) });
      const d = JSON.parse(await r.text());
      if (d && d.ok && Array.isArray(d.history) && d.history.length) { const rows = d.history.map(norm).filter(Boolean); if (rows.length) return rows; }
    }
  } catch (e) { /* fall through */ }
  try { const h = JSON.parse((await env.LICENSE_KV.get('fuel_history')) || '[]'); return Array.isArray(h) ? h.map(norm).filter(Boolean) : []; } catch (e) { return []; }
}
const ogmEq = (a, b) => typeof a === 'number' && typeof b === 'number' && Math.abs(a - b) < 0.005;

// Classify a parsed notice. Returns { status, flags[] }. Statuses: awaiting_approval | needs_review | rejected_auto | matches_production | historical | duplicate | conflict
function ogmClassify(doc, parsed, ex, hist, others, nowMs) {
  const flags = [...(parsed.flags || [])];
  const today = fuelPktToday(nowMs);
  if (ex.uncertain) flags.push('extraction_uncertain:' + (ex.reason || '?'));
  if (!parsed.ok) { flags.push('unparseable_notice'); return { status: 'needs_review', flags }; }
  if (!parsed.hasOgra) flags.push('ogra_text_not_found');
  if (!(parsed.effective > parsed.existingEffective)) return { status: 'rejected_auto', flags: flags.concat('effective_not_after_existing') };
  for (const k of ['petrol', 'diesel']) if (!(parsed.next[k] >= 50 && parsed.next[k] <= 2000 && parsed.existing[k] >= 50 && parsed.existing[k] <= 2000)) return { status: 'rejected_auto', flags: flags.concat('price_out_of_range') };
  const td = ogmTitleDate(doc.title);
  if (td && td !== parsed.effective && td !== parsed.issued) flags.push('title_date_mismatch');
  if (!parsed.issued) flags.push('issue_date_missing');
  else {
    if (parsed.effective < parsed.issued) flags.push('effective_before_issue');
    if (Date.parse(parsed.effective) - Date.parse(parsed.issued) > 10 * 86400000) flags.push('effective_far_after_issue');
  }
  for (const k of ['petrol', 'diesel']) if (Math.abs(parsed.next[k] - parsed.existing[k]) / parsed.existing[k] > 0.15) flags.push('change_over_15pct');
  // Comparison with production
  const byEff = (iso) => hist.find((h) => h.effective === iso);
  const inForce = hist.find((h) => h.effective <= parsed.existingEffective);
  if (inForce && (!ogmEq(inForce.petrol, parsed.existing.petrol) || !ogmEq(inForce.diesel, parsed.existing.diesel))) flags.push('existing_differs_from_production');
  const latest = hist[0];
  const same = byEff(parsed.effective);
  const isSameVals = (a) => ogmEq(a.petrol, parsed.next.petrol) && ogmEq(a.diesel, parsed.next.diesel);
  // duplicates / conflicts among already-seen documents
  for (const o of others) {
    if (!o || o.id === doc.id || !o.parsed || !o.parsed.next || o.parsed.effective !== parsed.effective || ['rejected_auto', 'rejected_owner', 'withdrawn'].includes(o.status)) continue;
    const ov = o.parsed.next;
    if (ogmEq(ov.petrol, parsed.next.petrol) && ogmEq(ov.diesel, parsed.next.diesel)) return { status: 'duplicate', flags: flags.concat('duplicate_of:' + o.id) };
    return { status: 'conflict', flags: flags.concat('conflicts_with:' + o.id) };
  }
  if (latest && parsed.effective < latest.effective) {   // older than the newest stored record: history is preserved, never rewritten
    if (same && isSameVals(same)) return { status: 'matches_production', flags };
    if (same) flags.push('historical_differs_from_production');
    return { status: same ? 'needs_review' : 'historical', flags };
  }
  if (same && isSameVals(same)) return { status: 'matches_production', flags };
  if (same && !isSameVals(same)) flags.push('production_row_differs_for_effective_date');
  const soft = flags.filter((f) => f !== 'production_row_differs_for_effective_date');
  return { status: soft.length ? 'needs_review' : 'awaiting_approval', flags };
}

// Automatic publication of a fully verified official notice. Returns { published, status, reason }.
// Every check below must pass; otherwise the notice is NOT published (reason is recorded and it goes to needs_review).
async function ogmAutoPublish(env, doc, parsed, ex, hist, nowMs) {
  const today = fuelPktToday(nowMs), nowIso = new Date(nowMs).toISOString();
  const no = (reason) => ({ published: false, reason });
  if ((doc.flags || []).length) return no('flags_present');
  if (ex && ex.uncertain) return no('extraction_uncertain');
  if (!parsed.ok || !parsed.hasOgra || !parsed.issued || !parsed.effective) return no('incomplete_notice');
  if (!/^https:\/\/www\.ogra\.org\.pk\/download\/\d{1,8}\?lang=en$/.test(doc.url || '')) return no('source_not_official_ogra_url');
  if (!doc.evidence || !doc.evidence.sha256) return no('no_evidence');
  if (!hist[0]) return no('production_history_unavailable');
  if (!(parsed.effective > hist[0].effective)) return no('not_newer_than_stored_history');
  if (Date.parse(parsed.effective) > Date.parse(today) + 14 * 86400000) return no('effective_too_far_ahead');
  if (Date.parse(parsed.issued) > Date.parse(today) + 86400000) return no('issue_date_in_future');
  const notices = (await ogmGet(env, 'ogm:notices')) || [];
  const clash = notices.concat(FUEL_OGRA_NOTICES).find((x) => x.effective === parsed.effective && (!ogmEq(x.petrol, parsed.next.petrol) || !ogmEq(x.diesel, parsed.next.diesel)));
  if (clash) return no('conflicting_notice_for_effective_date');
  const future = parsed.effective > today;
  const rec = { effective: parsed.effective, petrol: parsed.next.petrol, diesel: parsed.next.diesel, issued: parsed.issued, ref: 'OGRA ' + (doc.title || 'notification') + ' (doc #' + doc.id + ')', url: doc.url, verifiedAt: doc.evidence.fetchedAt || nowIso, docId: doc.id, approvedBy: 'automatic: validated official OGRA notice', approvedAt: nowIso, auto: true };
  await ogmPut(env, 'ogm:notices', notices.filter((x) => x.effective !== rec.effective).concat(rec).sort((a, b) => a.effective < b.effective ? -1 : 1).slice(-60));
  _ogmNoticesAt = 0;
  doc.decision = { action: 'auto_publish', by: rec.approvedBy, at: nowIso, effective: rec.effective, petrol: rec.petrol, diesel: rec.diesel, sha256: doc.evidence.sha256 };
  return { published: true, status: future ? 'scheduled' : 'approved' };
}

async function ogmSendAlert(env, doc, kind) {
  const key = env.RESEND_API_KEY, to = env.RECOVERY_EMAIL;
  if (!key || !to) return { sent: false, channel: 'none' };
  const p = doc.parsed || {}, cur = doc.production || {};
  const label = kind === 'auto_published' ? 'AUTO-PUBLISHED (verified official OGRA notice)' : kind === 'awaiting_approval' ? 'PENDING OWNER APPROVAL' : kind === 'conflict' ? 'CONFLICTING OGRA NOTIFICATIONS — MANUAL REVIEW' : kind === 'stalled' ? 'PUBLICATION STALLED' : 'NEEDS MANUAL REVIEW';
  const row = (a, b) => '<tr><td style="padding:4px 10px;border:1px solid #ccc"><b>' + ogmEsc(a) + '</b></td><td style="padding:4px 10px;border:1px solid #ccc">' + ogmEsc(b) + '</td></tr>';
  const html = '<h2 style="margin:0 0 8px">' + ogmEsc(label) + '</h2><table style="border-collapse:collapse;font-family:Arial,sans-serif;font-size:14px">'
    + row('Notification', doc.title + ' (OGRA document #' + doc.id + ')')
    + row('Publication (issue) date', p.issued || 'not stated')
    + row('Effective date', p.effective || 'not extracted')
    + row('Current Petrol / HSD (production)', cur.petrol ? cur.petrol + ' / ' + cur.diesel + ' (effective ' + cur.effective + ')' : 'unknown')
    + row('Proposed Petrol / HSD', p.next && p.next.petrol ? p.next.petrol + ' / ' + p.next.diesel : 'not extracted')
    + row('Verification status', label + (doc.flags && doc.flags.length ? ' — flags: ' + doc.flags.join(', ') : ' — no validation flags'))
    + row('Source document', doc.url) + '</table>'
    + '<p>' + (kind === 'auto_published' ? 'Audit trail' : 'Review, open the original OGRA document and approve or reject here') + ': <a href="' + OGM_REVIEW_URL + '">' + OGM_REVIEW_URL + '</a></p>'
    + '<p style="color:#666;font-size:12px">' + (kind === 'auto_published' ? 'Published automatically after all validation checks passed; no action needed. Audit trail: ' : 'Not published; needs your review. ') + 'Sent by the OGRA notification monitor.</p>';
  try {
    const r = await fetch('https://api.resend.com/emails', { method: 'POST', headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: 'OutreachNest <noreply@getoutreachnest.com>', to: [to], subject: label + ' — OGRA fuel prices effective ' + (p.effective || doc.title), html }), signal: AbortSignal.timeout(10000) });
    return { sent: r.ok, channel: 'email', status: r.status };
  } catch (e) { return { sent: false, channel: 'email', error: String(e && e.message || e).slice(0, 80) }; }
}

// Fetch + extract + validate ONE new document. Never throws; always returns a doc record.
async function ogmProcessDoc(env, st, entry, log, hist, nowMs) {
  const key = 'ogm:doc:' + entry.id, nowIso = new Date(nowMs).toISOString();
  let doc = (await ogmGet(env, key)) || { id: entry.id, title: entry.title, url: entry.url, discoveredAt: nowIso, attempts: 0 };
  if (doc.status && doc.status !== 'processing') return doc;
  doc.attempts = (doc.attempts || 0) + 1;
  if (doc.attempts > 3) { doc.status = 'needs_review'; doc.flags = ['extraction_crashed_or_repeatedly_failed']; log.push({ type: 'extract_failed', id: doc.id, detail: 'attempts exceeded' }); return doc; }
  doc.status = 'processing'; await ogmPut(env, key, doc);
  log.push({ type: 'discovered', id: doc.id, detail: doc.title });
  try {
    const res = await fetch(doc.url, { headers: { 'User-Agent': OGM_UA, Accept: 'application/pdf' }, signal: AbortSignal.timeout(20000) });
    const finalUrl = res.url || doc.url;
    if (new URL(finalUrl).hostname !== OGM_HOST) { doc.status = 'rejected_auto'; doc.flags = ['redirected_off_ogra']; }
    else if (!res.ok) { doc.status = 'processing'; doc.flags = ['http_' + res.status]; log.push({ type: 'extract_failed', id: doc.id, detail: 'http ' + res.status }); return doc; }
    else if (!/application\/pdf/i.test(res.headers.get('content-type') || '')) { doc.status = 'rejected_auto'; doc.flags = ['not_pdf_content_type']; }
    else if ((+res.headers.get('content-length') || 0) > OGM_MAX_PDF) { doc.status = 'rejected_auto'; doc.flags = ['too_large']; }
    if (doc.status === 'rejected_auto') { log.push({ type: 'rejected', id: doc.id, detail: doc.flags[0] }); return doc; }
    const buf = new Uint8Array(await res.arrayBuffer());
    if (buf.length > OGM_MAX_PDF) { doc.status = 'rejected_auto'; doc.flags = ['too_large']; log.push({ type: 'rejected', id: doc.id, detail: 'too_large' }); return doc; }
    const ex = await ogPdfLines(buf);
    doc.evidence = { sha256: await ogmSha256(buf), bytes: buf.length, contentType: 'application/pdf', fetchedAt: nowIso, uncertain: !!ex.uncertain, reason: ex.reason || '', lines: ex.lines.slice(0, 14).map((l) => l.slice(0, 160)) };
    const parsed = ogmParseNotice(ex.lines);
    doc.parsed = parsed.ok ? parsed : { ok: false, issued: parsed.issued, effective: parsed.effective };
    doc.production = hist[0] || null;
    const others = [];
    for (const id of Object.keys(st.idx || {})) { if (id !== doc.id && st.idx[id].e === parsed.effective && parsed.effective) { const o = await ogmGet(env, 'ogm:doc:' + id); if (o) others.push(o); } }
    const c = ogmClassify(doc, parsed, ex, hist, others, nowMs);
    doc.status = c.status; doc.flags = c.flags; doc.classifiedAt = nowIso;
    if (c.status === 'awaiting_approval') {   // all classification checks passed: publish automatically, or block with a recorded reason
      const ap = await ogmAutoPublish(env, doc, parsed, ex, hist, nowMs);
      if (ap.published) { doc.status = ap.status; doc.autoPublished = true; c.status = ap.status; log.push({ type: 'auto_published', id: doc.id, detail: ap.status + ' effective ' + doc.decision.effective + ' ' + doc.decision.petrol + '/' + doc.decision.diesel }); }
      else { doc.status = 'needs_review'; doc.flags = c.flags.concat('auto_publish_blocked:' + ap.reason); c.status = 'needs_review'; c.flags = doc.flags; }
    }
    log.push({ type: c.status === 'rejected_auto' ? 'rejected' : c.status === 'conflict' ? 'conflict' : c.status === 'awaiting_approval' ? 'awaiting_approval' : c.status === 'needs_review' ? 'needs_review' : 'classified', id: doc.id, detail: c.status + (c.flags.length ? ' [' + c.flags.join(',') + ']' : '') });
    if (['needs_review', 'conflict'].includes(c.status) || doc.autoPublished) {
      if (doc.alertedAt) return doc;
      const a = await ogmSendAlert(env, doc, doc.autoPublished ? 'auto_published' : c.status);
      doc.alert = a; if (a.sent) doc.alertedAt = nowIso;
      log.push({ type: 'alert', id: doc.id, detail: a.channel + (a.sent ? ' sent' : ' not sent') });
    }
  } catch (e) {
    doc.status = 'processing'; doc.flags = ['fetch_or_extract_error'];
    log.push({ type: 'extract_failed', id: doc.id, detail: String(e && e.message || e).slice(0, 100) });
  }
  return doc;
}

// One monitoring pass (called from scheduled()). Writes ogm:* keys; a fully verified official notice is added to the ledger (auto-publish) and the existing fuel path writes the Sheet.
async function ogmRun(env, opts) {
  opts = opts || {};
  const nowMs = Date.now(), nowIso = new Date(nowMs).toISOString(), log = [];
  let st = (await ogmGet(env, 'ogm:state')) || { v: 1, idx: {}, fails: 0 };
  const before = JSON.stringify(st);
  if (!opts.force && st.lastRunAt && nowMs - Date.parse(st.lastRunAt) < 25 * 60000) return { skipped: true };
  st.lastRunAt = nowIso;
  try {
    const res = await fetch(OGM_LISTING_URL, { headers: Object.assign({ 'User-Agent': OGM_UA, Accept: 'text/html' }, st.etag ? { 'If-None-Match': st.etag } : {}), signal: AbortSignal.timeout(15000) });
    if (res.url && new URL(res.url).hostname !== OGM_HOST) throw new Error('listing_redirected_off_ogra');
    let entries = null;
    if (res.status === 304) { st.lastOkAt = nowIso; }
    else {
      if (!res.ok) throw new Error('listing_http_' + res.status);
      const html = await res.text();
      entries = ogmParseListing(html);
      if (!entries.length) throw new Error('listing_format_changed');
      st.etag = res.headers.get('etag') || undefined; st.lastOkAt = nowIso;
    }
    if (st.fails) { log.push({ type: 'monitor_recovered', id: '', detail: 'after ' + st.fails + ' failed run(s)' }); }
    st.fails = 0; st.lastError = undefined;
    if (entries) {
      const rel = entries.filter((e) => ogmRelevant(e.title));
      if (!st.boot) { // first run: only the 3 newest fuel notices are examined; everything older is a recorded baseline
        const keep = new Set(rel.slice(0, 3).map((e) => e.id));
        for (const e of entries) if (!keep.has(e.id) && !st.idx[e.id]) st.idx[e.id] = { s: 'baseline', t: e.title.slice(0, 90), at: nowIso };
        st.boot = nowIso; log.push({ type: 'baseline', id: '', detail: 'listing baseline recorded (' + entries.length + ' entries)' });
      }
      for (const e of entries) if (!ogmRelevant(e.title) && !st.idx[e.id]) st.idx[e.id] = { s: 'ignored', t: e.title.slice(0, 90), at: nowIso };
      const unseen = rel.filter((e) => !st.idx[e.id] || ['processing'].includes(st.idx[e.id].s)).reverse();
      if (unseen.length > 5) for (const e of unseen.slice(0, unseen.length - 5)) st.idx[e.id] = { s: 'baseline', t: e.title.slice(0, 90), at: nowIso };
      let todo = unseen.filter((e) => !st.idx[e.id] || st.idx[e.id].s === 'processing');
      // Notices left in the retired owner-approval state are re-verified against the original PDF by the automatic pipeline (one per run).
      if (!todo.length) { const aw = Object.keys(st.idx).find((i) => st.idx[i].s === 'awaiting_approval'); if (aw) { const d0 = await ogmGet(env, 'ogm:doc:' + aw); if (d0 && d0.status === 'awaiting_approval') { d0.status = 'processing'; d0.attempts = 0; delete d0.alertedAt; await ogmPut(env, 'ogm:doc:' + aw, d0); todo = [{ id: aw, title: d0.title, url: d0.url }]; log.push({ type: 'reverify', id: aw, detail: 'retired awaiting_approval state: re-verifying against the original OGRA PDF' }); } } }
      if (todo.length) { // at most ONE document per run: keeps CPU/subrequests small; the rest follow on the next hourly runs
        const hist = await ogmHistory(env);
        const doc = await ogmProcessDoc(env, st, todo[0], log, hist, nowMs);
        await ogmPut(env, 'ogm:doc:' + doc.id, doc);
        st.idx[doc.id] = { s: doc.status, t: doc.title.slice(0, 90), at: doc.discoveredAt, e: (doc.parsed && doc.parsed.effective) || null };
        if (doc.autoPublished && doc.status === 'approved') { try { await fetchAndSaveFuelRates(env); } catch (e) { log.push({ type: 'publish_run_failed', id: doc.id, detail: String(e && e.message || e).slice(0, 80) }); } }
      }
    }
    await ogmVerifyPublication(env, st, log, nowMs);
  } catch (e) {
    st.fails = (st.fails || 0) + 1; st.lastError = String(e && e.message || e).slice(0, 120); st.lastFailAt = nowIso;
    if (st.fails === 1 || st.fails % 6 === 0) log.push({ type: 'monitor_failure', id: '', detail: st.lastError + ' (consecutive ' + st.fails + '); last verified price kept, retry next hour' });
    if (st.fails === 6 && env.RESEND_API_KEY && env.RECOVERY_EMAIL) { try { await ogmSendAlert(env, { id: '-', title: 'OGRA monitor cannot reach the OGRA listing (6 consecutive hourly failures)', url: OGM_LISTING_URL, flags: [st.lastError] }, 'review'); } catch (e2) { /* alert is best effort */ } }
  }
  const hb = !st.savedAt || nowMs - Date.parse(st.savedAt) > 6 * 3600000;
  if (log.length || hb || JSON.stringify(st) !== before) {
    const idx = st.idx; const ids = Object.keys(idx); if (ids.length > 300) { ids.sort((a, b) => +b - +a); st.idx = {}; for (const i of ids.slice(0, 300)) st.idx[i] = idx[i]; }
    st.savedAt = nowIso; await ogmPut(env, 'ogm:state', st);
  }
  if (log.length) await ogmAppendLog(env, log, nowIso);
  return { ok: !st.fails, fails: st.fails, events: log.length };
}
async function ogmAppendLog(env, entries, nowIso) {
  const cur = (await ogmGet(env, 'ogm:log')) || [];
  for (const e of entries) cur.push(Object.assign({ at: nowIso }, e));
  await ogmPut(env, 'ogm:log', cur.slice(-OGM_LOG_MAX));
}
// Approved notices: confirm publication through the production history; flag if it does not appear.
async function ogmVerifyPublication(env, st, log, nowMs) {
  const notices = (await ogmGet(env, 'ogm:notices')) || []; if (!notices.length) return;
  const today = fuelPktToday(nowMs); let hist = null;
  for (const n of notices) {
    if (!n.docId) continue; const doc = await ogmGet(env, 'ogm:doc:' + n.docId); if (!doc || !['approved', 'scheduled'].includes(doc.status)) continue;
    if (n.effective > today) { if (doc.status !== 'scheduled') { doc.status = 'scheduled'; await ogmPut(env, 'ogm:doc:' + doc.id, doc); st.idx[doc.id] = Object.assign(st.idx[doc.id] || {}, { s: 'scheduled' }); } continue; }
    hist = hist || await ogmHistory(env);
    const row = hist.find((h) => h.effective === n.effective);
    if (row && ogmEq(row.petrol, n.petrol) && ogmEq(row.diesel, n.diesel)) {
      doc.status = 'published'; doc.publishedAt = new Date(nowMs).toISOString(); await ogmPut(env, 'ogm:doc:' + doc.id, doc);
      st.idx[doc.id] = Object.assign(st.idx[doc.id] || {}, { s: 'published' }); log.push({ type: 'published', id: doc.id, detail: 'effective ' + n.effective + ' ' + n.petrol + '/' + n.diesel + ' confirmed in production history' });
    } else {
      doc.publishChecks = (doc.publishChecks || 0) + 1; doc.status = 'approved'; await ogmPut(env, 'ogm:doc:' + doc.id, doc);
      if (doc.publishChecks === 3) { log.push({ type: 'publication_stalled', id: doc.id, detail: 'approved notice not yet in production history after 3 runs' }); if (env.RESEND_API_KEY && env.RECOVERY_EMAIL) await ogmSendAlert(env, Object.assign({}, doc, { flags: ['publication_stalled'] }), 'stalled'); }
    }
  }
}

// ── HTTP surface (hooked into fetch() with one line) ──
const ogmJson = (obj, status) => new Response(JSON.stringify(obj), { status: status || 200, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } });
async function ogmRoute(request, url, env, ctx) {
  const p = url.pathname;
  if (p === '/ogra-monitor' && request.method === 'GET') {
    const u = new URL(request.url); u.pathname = '/ogra-monitor.html'; u.search = '';
    const r = await env.ASSETS.fetch(new Request(u.toString(), { method: 'GET' }));
    if (!r.ok) return new Response('Not found', { status: 404 });
    const h = new Headers(r.headers); h.set('X-Robots-Tag', 'noindex, nofollow'); h.set('Cache-Control', 'no-store'); h.set('Referrer-Policy', 'same-origin'); h.set('X-Content-Type-Options', 'nosniff');
    return new Response(r.body, { status: r.status, headers: h });
  }
  if (p === '/api/ogra-monitor-status' && request.method === 'GET') {
    const st = (await ogmGet(env, 'ogm:state')) || {}; const counts = {};
    for (const k of Object.keys(st.idx || {})) { const s = st.idx[k].s; counts[s] = (counts[s] || 0) + 1; }
    const ids = Object.keys(st.idx || {}).filter((i) => !['baseline', 'ignored'].includes(st.idx[i].s)).sort((a, b) => +b - +a);
    const latest = ids.length ? { id: ids[0], title: st.idx[ids[0]].t, status: st.idx[ids[0]].s } : null;
    return ogmJson({ ok: true, source: OGM_LISTING_URL, schedule: 'hourly (existing cron 0 * * * *)', lastRunAt: st.lastRunAt || null, lastOkAt: st.lastOkAt || null, consecutiveFailures: st.fails || 0, lastError: st.lastError || null,
      counts, pending: (counts.awaiting_approval || 0) + (counts.needs_review || 0) + (counts.conflict || 0), latest });
  }
  if (p === '/api/ogra-monitor' && request.method === 'GET') {
    const deny = await requireFuelAdmin(request, url); if (deny) return deny;
    const st = (await ogmGet(env, 'ogm:state')) || {}; const ids = Object.keys(st.idx || {}).filter((i) => !['baseline', 'ignored'].includes(st.idx[i].s)).sort((a, b) => +b - +a).slice(0, 25);
    const docs = (await Promise.all(ids.map((i) => ogmGet(env, 'ogm:doc:' + i)))).filter(Boolean);
    return ogmJson({ ok: true, state: { lastRunAt: st.lastRunAt || null, lastOkAt: st.lastOkAt || null, fails: st.fails || 0, lastError: st.lastError || null, boot: st.boot || null }, docs,
      notices: (await ogmGet(env, 'ogm:notices')) || [], log: ((await ogmGet(env, 'ogm:log')) || []).slice(-120).reverse(), emailConfigured: !!(env.RESEND_API_KEY && env.RECOVERY_EMAIL), today: fuelPktToday() });
  }
  if (p === '/api/ogra-monitor-action' && request.method === 'POST') return ogmAction(request, url, env, ctx);
  return null;
}
async function ogmAction(request, url, env, ctx) {
  const deny = await requireFuelAdmin(request, url); if (deny) return deny;
  if (request.headers.get('X-OGM-Action') !== '1') return ogmJson({ ok: false, error: 'forbidden' }, 403);
  let body; try { const raw = await request.text(); if (raw.length > 4000) return ogmJson({ ok: false, error: 'too_large' }, 413); body = JSON.parse(raw); } catch (e) { return ogmJson({ ok: false, error: 'bad_json' }, 400); }
  const id = String(body.id || ''), action = String(body.action || '');
  if (!/^\d{1,8}$/.test(id) || !['approve', 'reject', 'withdraw'].includes(action)) return ogmJson({ ok: false, error: 'bad_request' }, 400);
  const doc = await ogmGet(env, 'ogm:doc:' + id); if (!doc) return ogmJson({ ok: false, error: 'unknown_document' }, 404);
  const nowIso = new Date().toISOString(), today = fuelPktToday();
  const note = String(body.note || '').replace(/[\u0000-\u001f]/g, ' ').slice(0, 200);
  const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
  const by = { by: 'fuel-admin session (/admin)', at: nowIso, ipHash: (await ogmSha256(new TextEncoder().encode(ip + ':' + id))).slice(0, 12), note };
  const st = (await ogmGet(env, 'ogm:state')) || { idx: {} }; st.idx = st.idx || {};
  const finish = async (status, ev, extra) => {
    doc.status = status; doc.decision = Object.assign({ action }, by, extra || {}); await ogmPut(env, 'ogm:doc:' + id, doc);
    st.idx[id] = Object.assign(st.idx[id] || { t: (doc.title || '').slice(0, 90), at: doc.discoveredAt }, { s: status, e: (doc.parsed && doc.parsed.effective) || (extra && extra.effective) || null }); await ogmPut(env, 'ogm:state', st);
    await ogmAppendLog(env, [Object.assign({ type: ev, id, detail: status + (note ? ' — ' + note : '') }, { by: by.by })], nowIso);
  };
  if (action === 'reject') {
    if (!['awaiting_approval', 'needs_review', 'conflict', 'matches_production', 'historical', 'duplicate'].includes(doc.status)) return ogmJson({ ok: false, error: 'not_rejectable', status: doc.status }, 409);
    await finish('rejected_owner', 'owner_rejected'); return ogmJson({ ok: true, status: 'rejected_owner' });
  }
  const notices = (await ogmGet(env, 'ogm:notices')) || [];
  if (action === 'withdraw') {
    if (!['approved', 'scheduled'].includes(doc.status)) return ogmJson({ ok: false, error: 'not_withdrawable', status: doc.status }, 409);
    const n = notices.find((x) => x.docId === id);
    const hist = await ogmHistory(env);
    if (n && n.effective <= today && hist.some((h) => h.effective === n.effective && ogmEq(h.petrol, n.petrol))) return ogmJson({ ok: false, error: 'already_published_history_preserved' }, 409);
    await ogmPut(env, 'ogm:notices', notices.filter((x) => x.docId !== id)); _ogmNoticesAt = 0;
    await finish('withdrawn', 'owner_withdrawn'); return ogmJson({ ok: true, status: 'withdrawn' });
  }
  // approve
  if (!['awaiting_approval', 'needs_review', 'conflict', 'matches_production'].includes(doc.status)) return ogmJson({ ok: false, error: 'not_approvable', status: doc.status }, 409);
  const petrol = ogmNum(body.petrol), diesel = ogmNum(body.diesel), eff = String(body.effective || '');
  if (!(petrol >= 50 && petrol <= 2000 && diesel >= 50 && diesel <= 2000) || !/^\d{4}-\d{2}-\d{2}$/.test(eff) || isNaN(Date.parse(eff))) return ogmJson({ ok: false, error: 'invalid_values' }, 400);
  if (Date.parse(eff) > Date.parse(today) + 14 * 86400000) return ogmJson({ ok: false, error: 'effective_too_far_ahead' }, 400);
  const hist = await ogmHistory(env);
  if (hist[0] && eff < hist[0].effective) return ogmJson({ ok: false, error: 'older_than_stored_record_history_preserved', latestStored: hist[0].effective }, 409);
  const clash = notices.concat(FUEL_OGRA_NOTICES).find((x) => x.effective === eff && (!ogmEq(x.petrol, petrol) || !ogmEq(x.diesel, diesel)));
  if (clash && body.supersede !== true) return ogmJson({ ok: false, error: 'conflicting_notice_for_effective_date', existing: { petrol: clash.petrol, diesel: clash.diesel } }, 409);
  const p = doc.parsed || {}; const overrode = !(p.ok && p.effective === eff && ogmEq(p.next && p.next.petrol, petrol) && ogmEq(p.next && p.next.diesel, diesel));
  const rec = { effective: eff, petrol, diesel, issued: p.issued || null, ref: 'OGRA ' + (doc.title || 'notification') + ' (doc #' + id + ')', url: doc.url, verifiedAt: (doc.evidence && doc.evidence.fetchedAt) || nowIso, docId: id, approvedBy: by.by, approvedAt: nowIso };
  await ogmPut(env, 'ogm:notices', notices.filter((x) => !(x.effective === eff)).concat(rec).sort((a, b) => a.effective < b.effective ? -1 : 1).slice(-60));
  _ogmNoticesAt = 0;
  const future = eff > today;
  await finish(future ? 'scheduled' : 'approved', 'owner_approved', { effective: eff, petrol, diesel, ownerOverrodeExtraction: overrode });
  if (!future && ctx && ctx.waitUntil) ctx.waitUntil(fetchAndSaveFuelRates(env).catch((e) => console.error('[ogm] publish run failed:', e && e.message)));
  return ogmJson({ ok: true, status: future ? 'scheduled' : 'approved', publishing: !future, effective: eff, ownerOverrodeExtraction: overrode });
}
// ==== OGRA_MONITOR END ====


async function fetchAndSaveFuelRates(env) {

  // Helper: parse PSO HTML (production parser as deployed in Worker version 8c95b900;
  // reconstructed from the deployed bundle, comments of the original source are not recoverable)
  function parsePsoHtml(html) {
    const FUEL_MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
    function fuelParseDate(raw) {
      if (!raw) return null;
      raw = String(raw).trim();
      let m = raw.match(/^(\d{4})-(\d{2})-(\d{2})$/);
      if (m) return raw;
      m = raw.match(/([A-Za-z]{3,9})\.?\s+(\d{1,2}),?\s+(\d{4})/);
      if (m) {
        const i = FUEL_MONTHS.indexOf(m[1].slice(0, 3).toLowerCase());
        if (i >= 0) return m[3] + "-" + String(i + 1).padStart(2, "0") + "-" + String(m[2]).padStart(2, "0");
      }
      m = raw.match(/(\d{1,2})\s+([A-Za-z]{3,9})\.?,?\s+(\d{4})/);
      if (m) {
        const i = FUEL_MONTHS.indexOf(m[2].slice(0, 3).toLowerCase());
        if (i >= 0) return m[3] + "-" + String(i + 1).padStart(2, "0") + "-" + String(m[1]).padStart(2, "0");
      }
      return null;
    }
    function fuelHtmlToText(html2) {
      return String(html2 || "").replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ").replace(/<\/(td|th|p|span|div|li)>/gi, " | ").replace(/<\/(tr|h\d|table|section)>/gi, "\n").replace(/<br\s*\/?>/gi, "\n").replace(/<[^>]+>/g, " ").replace(/&nbsp;|&#160;/gi, " ").replace(/&amp;/gi, "&").replace(/[ \t\r\f\v]+/g, " ");
    }
    function fuelRowPrice(text, labelRe, lo, hi) {
      const re = new RegExp(labelRe.source, "ig");
      let m, sawLabel = false, bad = null;
      while (m = re.exec(text)) {
        sawLabel = true;
        const after = text.slice(m.index + m[0].length, m.index + m[0].length + 70);
        const pm = after.match(/^[\s|:\-–]*Rs\.?\s*([\d,]+(?:\.\d+)?)\s*(?:\/\s*(?:Ltr|Litre|Liter|L|kg|Kg))?/i);
        if (!pm) continue;
        const v = parseFloat(pm[1].replace(/,/g, ""));
        if (v > lo && v < hi) return { value: v };
        bad = v;
      }
      return bad !== null ? { value: null, reason: "out-of-range:" + bad } : { value: null, reason: sawLabel ? "no-price" : "not-found" };
    }
    function parsePsoArchive(html2) {
      const text = fuelHtmlToText(html2);
      const parts = text.split(/Effective\s+From/i);
      const out = [];
      for (let i = 1; i < parts.length; i++) {
        const seg = parts[i];
        const dm = seg.match(/^[\s|:]*([A-Za-z]{3,9}\.?\s+\d{1,2},?\s+\d{4}|\d{1,2}\s+[A-Za-z]{3,9}\.?,?\s+\d{4}|\d{4}-\d{2}-\d{2})/);
        const effective = dm ? fuelParseDate(dm[1]) : null;
        if (!effective) continue;
        const pr = fuelRowPrice(seg, /PREMIER(?:\s+EURO\s*5)?/, 200, 500), di = fuelRowPrice(seg, /(?:HI-?\s?CETANE|HIGH[\s.-]*SPEED[\s.-]*DIESEL)(?:\s+DIESEL)?(?:\s+EURO\s*5)?(?:\s*\(HSD\))?/, 200, 500);
        const ld = fuelRowPrice(seg, /\bLDO\b/, 150, 600), sk = fuelRowPrice(seg, /\bSKO\b/, 100, 700);
        out.push({
          effective,
          petrol: pr.value,
          diesel: di.value,
          ldo: ld.value,
          kerosene: sk.value,
          diag: { petrol: pr.reason || "ok", diesel: di.reason || "ok", ldo: ld.reason || "ok", kerosene: sk.reason || "ok" }
        });
      }
      return out;
    }
    function parsePsoArchiveLatest(html2) {
      const entries = parsePsoArchive(html2);
      if (!entries.length) return null;
      const latest = entries.reduce((a, e) => e.effective > a ? e.effective : a, "");
      const same = entries.filter((e) => e.effective === latest);
      const res = { effective: latest, entries: entries.length, diag: {} };
      for (const f of ["petrol", "diesel", "ldo", "kerosene"]) {
        const vals = [...new Set(same.map((e) => e[f]).filter((v) => v !== null))];
        res[f] = vals.length === 1 ? vals[0] : null;
        res.diag[f] = vals.length === 1 ? "ok" : vals.length > 1 ? "conflict:" + vals.join("/") : "missing";
      }
      return res;
    }
    function parsePsoPrices(html2) {
      const entries = parsePsoArchive(html2);
      let e = entries.find((x) => x.petrol && x.diesel);
      if (e) return { petrol: e.petrol, diesel: e.diesel, ldo: e.ldo, kerosene: e.kerosene, lpg: null, effective: e.effective, source: "psopk.com", diag: e.diag };
      e = entries.find((x) => x.ldo || x.kerosene);
      if (e) return { petrol: null, diesel: null, ldo: e.ldo, kerosene: e.kerosene, lpg: null, effective: e.effective, source: "psopk.com", partial: true, diag: e.diag };
      const text = fuelHtmlToText(html2);
      const dm = text.match(/Effective\s+From[\s|:]*([A-Za-z]{3,9}\.?\s+\d{1,2},?\s+\d{4}|\d{1,2}\s+[A-Za-z]{3,9}\.?,?\s+\d{4}|\d{4}-\d{2}-\d{2})/i) || text.match(/Last\s+Updated\s+on[\s|:]*(\d{1,2}\s+[A-Za-z]+\s+\d{4})/i);
      const effective = dm ? fuelParseDate(dm[1]) : null;
      if (!effective) return null;
      const pr = fuelRowPrice(text, /PREMIER(?:\s+EURO\s*5)?/, 200, 500), di = fuelRowPrice(text, /(?:HI-?\s?CETANE|HIGH[\s.-]*SPEED[\s.-]*DIESEL)(?:\s+DIESEL)?(?:\s+EURO\s*5)?(?:\s*\(HSD\))?/, 200, 500);
      const ld = fuelRowPrice(text, /\bLDO\b/, 150, 600), sk = fuelRowPrice(text, /\bSKO\b/, 100, 700);
      const diag = { petrol: pr.reason || "ok", diesel: di.reason || "ok", ldo: ld.reason || "ok", kerosene: sk.reason || "ok" };
      if (pr.value && di.value) return { petrol: pr.value, diesel: di.value, ldo: ld.value, kerosene: sk.value, lpg: null, effective, source: "psopk.com", diag };
      if (ld.value || sk.value) return { petrol: null, diesel: null, ldo: ld.value, kerosene: sk.value, lpg: null, effective, source: "psopk.com", partial: true, diag };
      return null;
    }
    return arguments[1] === "archive-latest" ? parsePsoArchiveLatest(html) : parsePsoPrices(html);
  }

  // Helper: convert ISO date "YYYY-MM-DD" to "D Mon YYYY" for Sheets (matches manual entry format)
  function isoToHumanDate(iso) {
    const MONTHS = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
    const parts = iso.split('-');
    if (parts.length !== 3) return iso;
    const mon = MONTHS[parseInt(parts[1], 10) - 1] || '';
    return parseInt(parts[2], 10) + ' ' + mon + ' ' + parts[0];
  }

  // ── Sheets-first write + verify (Gap 4) ──────────────────────────────────────
  // Writes scraped result to Google Sheets, verifies the read-back, then publishes to KV.
  // Returns: { ok: true } on success, { ok: false, error } on failure.
  // NEVER publishes to KV if Sheets write or verify fails.
  // cronSync=true (cron-initiated): written fields are REQUIRED — missing any → verification failure.
  // cronSync=false (admin/manual): lenient — accept ok:true without written fields (backward compat).
  async function sheetsWriteAndVerify(result, env, { cronSync = false, sheetValues = null } = {}) {
    // sv = what the SHEET receives/expects. Policy: the Sheet only ever gets values that were
    // freshly fetched this run. Last-known (stale) values carried forward for KV are NOT written
    // to a new date's row, so an old price is never presented as newly fetched. For an existing
    // date, Apps Script itself keeps the Sheet's valid values when we send none (see `preserved`).
    const nzv = (v) => (typeof v === 'number' && isFinite(v) && v > 0) ? v : null;
    // LPG policy: send LPG to the Sheet ONLY if this record is explicitly the OGRA producer price.
    const lpgOk = (v) => (result && result.lpgSource === FUEL_OGRA_LPG_SOURCE && (result.lpgEffective || result.lpgRef)) ? nzv(v) : null; // OGRA + documented only
    const sv = sheetValues
      ? { ldo: nzv(sheetValues.ldo), kerosene: nzv(sheetValues.kerosene), lpg: lpgOk(sheetValues.lpg),
          ldoPricingBasis: sheetValues.ldoPricingBasis || '', ldoStale: sheetValues.ldoStale === true }
      : { ldo: nzv(result.ldo), kerosene: nzv(result.kerosene), lpg: lpgOk(result.lpg),
          ldoPricingBasis: result.ldoPricingBasis || '', ldoStale: result.ldoStale === true };
    const appsScriptUrl = env.APPS_SCRIPT_URL;
    const fuelSecret    = env.FUEL_API_SECRET;
    if (!appsScriptUrl || !fuelSecret) {
      return { ok: false, error: 'APPS_SCRIPT_URL or FUEL_API_SECRET not configured' };
    }

    const humanDate = isoToHumanDate(result.effective);

    // Step 1: Write to Sheets
    // Build metadata to send — these values are what we expect the Sheet to store and read back.
    // fetchedAt: Apps Script generates its own ISO timestamp at write time (server-side).
    //   We do NOT send ours and do NOT compare timestamps — we only verify the field is non-empty.
    // ldoPricingBasis: LDO-specific pricing note (e.g. 'supply-point (excl. freight)') or '' if LDO unavailable.
    //   This field describes only the LDO price origin; it does NOT apply to petrol, diesel, kerosene or LPG.
    // ldoStale: boolean on Worker side; Sheet stores as the string 'true'/'false'/''.
    const metaSource          = String(result.source || '').trim();
    const metaLpgUnit         = 'PKR/kg';  // Gap 7: always fixed for cron writes
    const metaLdoPricingBasis = String(sv.ldoPricingBasis || '').trim();
    const metaLdoStale        = sv.ldoStale === true;  // normalize to boolean

    let writeResp;
    const diagT0 = Date.now();
    const diag = async (o) => { try { await env.LICENSE_KV.put('fuel_sync_diag', JSON.stringify({ at: new Date().toISOString(), ms: Date.now() - diagT0, effective: result.effective, ...o }), { expirationTtl: 86400 * 7 }); } catch(_) {} };
    try {
      const r = await fetch(appsScriptUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          secret:       fuelSecret,
          date:         humanDate,
          petrol:       result.petrol,
          diesel:       result.diesel,
          ldo:          sv.ldo,
          kerosene:     sv.kerosene,
          lpg:          sv.lpg,
          lpgSource:    sv.lpg ? FUEL_OGRA_LPG_SOURCE : '',   // Apps Script V33 accepts LPG only with this + a date/reference
          ...(sv.lpg ? { lpgEffective: result.lpgEffective || '', lpgRef: result.lpgRef || '' } : {}),
          lpgUnit:          metaLpgUnit,
          source:           metaSource,
          ldoPricingBasis:  metaLdoPricingBasis,
          ldoStale:         metaLdoStale,
          // fetchedAt: NOT sent — Apps Script generates this server-side at write time
          cronSync:     true,  // flag: written by automated cron, not admin
          meta:         buildSheetMeta(result, sv),   // v36 per-fuel source + effective date
        }),
        signal: AbortSignal.timeout(FUEL_APPS_SCRIPT_TIMEOUT_MS)
      });
      const txt = await r.text();
      try { writeResp = JSON.parse(txt); }
      catch { await diag({ http: r.status, nonJson: txt.slice(0, 300) }); return { ok: false, error: 'Apps Script non-JSON: ' + txt.slice(0, 200) }; }
      await diag({ http: r.status, ok: writeResp && writeResp.ok === true, error: writeResp && writeResp.error ? String(writeResp.error).slice(0, 300) : null,
                   action: writeResp && writeResp.action, timingMs: writeResp && writeResp.timingMs });
    } catch(e) {
      await diag({ fetchError: String((e && e.name) || '') + ': ' + String((e && e.message) || '').slice(0, 200) });
      // A timeout/abort is AMBIGUOUS (the write may still complete in Apps Script and holds its lock meanwhile):
      // mark busy so the caller does not pile a second write on top of it in the same run.
      return { ok: false, busy: /timeout|abort/i.test(String((e && e.name) || '') + ' ' + String((e && e.message) || '')), error: 'Apps Script fetch failed: ' + e.message };
    }

    if (!writeResp || writeResp.ok !== true) {
      return { ok: false, busy: /lock timeout|server busy/i.test(String(writeResp?.error || '')), error: 'Apps Script write rejected: ' + (writeResp?.error || 'unknown') };
    }

    // Step 2: Verify — read the row back from Sheets and confirm all written values match.
    // Apps Script returns the saved row in writeResp.written: { date, petrol, diesel, kerosene, lpg, ldo }.
    // Schema note: lpgUnit and source have no Sheet columns — they are Workers-layer conventions only.
    //   lpgUnit is enforced at the KV publish step (always set to 'PKR/kg').
    //   source is stored in KV but not persisted to Sheets.
    const written = writeResp.written || {};

    // ── cronSync=true: explicit presence check for all required keys ─────────────
    // Price fields (6) + metadata fields (5) must all be present in written.
    // Missing any key → verification failure. An explicit null/'' is acceptable only when
    // the expected value is also null/'' (validated below). Runs BEFORE value comparison.
    if (cronSync) {
      const REQUIRED_KEYS = ['date', 'petrol', 'diesel', 'kerosene', 'lpg', 'ldo',
                             'source', 'lpgUnit', 'ldoPricingBasis', 'fetchedAt', 'ldoStale'];
      const missingKeys = REQUIRED_KEYS.filter(k => !Object.prototype.hasOwnProperty.call(written, k));
      if (missingKeys.length > 0) {
        return { ok: false, error: `Apps Script written response missing required keys: ${missingKeys.join(', ')} — cron requires read-back verification of all 11 fields` };
      }
    } else if (!Object.prototype.hasOwnProperty.call(written, 'petrol')) {
      // Admin/manual + no written fields: lenient acceptance for backward compat with older
      // Apps Script deployments that do not return written values.
      return { ok: true, action: writeResp.action, sheetRow: writeResp.sheetRow };
    }

    // ── Helper: strict numeric parsing ──────────────────────────────────────────
    // parseFloat('310abc') === 310 — that is WRONG for Sheet verification.
    // We only accept: actual JS numbers, or strings whose entire value is a valid finite number.
    const strictParseNum = (v) => {
      if (typeof v === 'number') return isFinite(v) ? v : NaN;
      if (typeof v === 'string') {
        const s = v.trim();
        if (s === '') return NaN;
        // /^[+-]?\d+(\.\d+)?([eE][+-]?\d+)?$/ — only pure numeric representations
        if (!/^[+-]?\d+(\.\d+)?([eE][+-]?\d+)?$/.test(s)) return NaN;
        return parseFloat(s);
      }
      return NaN; // null, undefined, object, etc.
    };

    // ── Helper: verify one numeric field ────────────────────────────────────────
    // Rules:
    //   • Required numeric (petrol, diesel): expected never null; Sheet must be strictly
    //     numeric (no "310abc", "N/A", etc.) and within ±0.01.
    //   • Optional numeric (kerosene, lpg, ldo):
    //       - expected null  → written must be strictly null/undefined/'' — nothing else.
    //       - expected value → Sheet must be strictly numeric and within ±0.01.
    //   • Never treat null as 0.
    const verifyNum = (field, expected, written_val) => {
      if (expected === null || expected === undefined) {
        // Expected absent — Sheet must be strictly null, undefined, or '' (empty string).
        // Any other value — including non-numeric strings like "N/A" or "error" — is a mismatch.
        if (written_val !== null && written_val !== undefined && written_val !== '') {
          return `Sheet verify mismatch: ${field} expected null/empty but Sheet has "${written_val}"`;
        }
      } else {
        // Expected present — Sheet value must be strictly numeric (no "310abc") and within ±0.01
        const sheetVal = strictParseNum(written_val);
        if (isNaN(sheetVal)) {
          return `Sheet verify mismatch: ${field} expected ${expected} but Sheet returned non-numeric "${written_val}"`;
        }
        if (Math.abs(sheetVal - expected) > 0.01) {
          return `Sheet verify mismatch: ${field} written=${written_val} expected=${expected}`;
        }
      }
      return null; // ok
    };

    // ── Helper: verify one string metadata field (exact match) ───────────────────
    const verifyStr = (field, expected, written_val) => {
      const got = String(written_val ?? '').trim();
      const exp = String(expected ?? '').trim();
      if (got !== exp) {
        return `Sheet verify mismatch: ${field} expected "${exp}" but Sheet has "${got}"`;
      }
      return null;
    };

    // ── Verify effective date ────────────────────────────────────────────────────
    const sheetDate = (written.date || '').trim();
    if (sheetDate !== humanDate) {
      return { ok: false, error: `Sheet verify mismatch: date written="${sheetDate}" expected="${humanDate}"` };
    }

    // ── Verify required numeric fields ──────────────────────────────────────────
    let err;
    err = verifyNum('petrol',   result.petrol,          written.petrol);   if (err) return { ok: false, error: err };
    err = verifyNum('diesel',   result.diesel,          written.diesel);   if (err) return { ok: false, error: err };

    // ── Sheet-side preservation (Apps Script defence-in-depth) ───────────────────
    // If we sent NO value for a secondary fuel on an existing date, Apps Script keeps the
    // Sheet's existing valid value instead of blanking it and lists the field in
    // writeResp.preserved. Accept that only for fields we really sent as missing, and only
    // when the Sheet still holds a strictly positive number. Everything else is verified
    // exactly as before.
    const preservedFields = (Array.isArray(writeResp.preserved) ? writeResp.preserved : [])
      .filter(f => (f === 'ldo' || f === 'kerosene' || f === 'lpg') &&
                   sv[f] === null);
    const isPres = (f) => preservedFields.includes(f);
    const verifyPreserved = (field, w) => {
      const n = strictParseNum(w);
      return (!isNaN(n) && n > 0) ? null
        : `Sheet verify mismatch: ${field} reported preserved but Sheet has "${w}"`;
    };

    // ── Verify optional numeric fields (null-safe) ───────────────────────────────
    err = isPres('kerosene') ? verifyPreserved('kerosene', written.kerosene) : verifyNum('kerosene', sv.kerosene, written.kerosene); if (err) return { ok: false, error: err };
    err = isPres('lpg')      ? verifyPreserved('lpg',      written.lpg)      : verifyNum('lpg',      sv.lpg,      written.lpg);      if (err) return { ok: false, error: err };
    err = isPres('ldo')      ? verifyPreserved('ldo',      written.ldo)      : verifyNum('ldo',      sv.ldo,      written.ldo);      if (err) return { ok: false, error: err };

    // ── Verify metadata fields ────────────────────────────────────────────────────
    // source: exact string match.
    err = verifyStr('source', metaSource, written.source);           if (err) return { ok: false, error: err };
    // lpgUnit: exact string match — always 'PKR/kg' for cron writes (skipped only when the
    // Sheet preserved an existing LPG value together with its own unit).
    if (!isPres('lpg')) { err = verifyStr('lpgUnit', metaLpgUnit, written.lpgUnit); if (err) return { ok: false, error: err }; }
    // ldoPricingBasis: exact string match — describes LDO origin only; '' valid when LDO absent.
    // Skipped when the Sheet preserved the existing LDO (basis travels with that LDO value).
    if (!isPres('ldo')) { err = verifyStr('ldoPricingBasis', metaLdoPricingBasis, written.ldoPricingBasis); if (err) return { ok: false, error: err }; }
    // fetchedAt: Apps Script generates this via new Date().toISOString() at write time.
    //   We cannot predict the exact value, but we CAN verify it is a valid ISO 8601 timestamp.
    //   Policy: reject empty, reject non-ISO garbage ("hello", "unknown"), reject impossible
    //   calendar dates (Feb 31, Feb 29 in non-leap years, Apr 31, day 00, month 13, etc.).
    //   Accept: full ISO 8601 with time+Z or ±HH:MM offset (e.g. "2026-12-07T04:34:00.000Z").
    //   NOTE: new Date(str).getTime() is NOT sufficient — V8 normalises "2026-02-31" to Mar 3
    //   instead of returning NaN. We validate calendar components strictly from the string itself.
    const sheetFetchedAt = String(written.fetchedAt ?? '').trim();
    if (!sheetFetchedAt) {
      return { ok: false, error: 'Sheet verify mismatch: fetchedAt expected ISO 8601 timestamp but Sheet has empty value' };
    }
    // Step 1: structural regex — reject non-ISO format outright.
    // Accepts: YYYY-MM-DDTHH:MM:SS[.fractional](Z | ±HH:MM)
    const ISO_8601_RE = /^\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/;
    if (!ISO_8601_RE.test(sheetFetchedAt)) {
      return { ok: false, error: `Sheet verify mismatch: fetchedAt "${sheetFetchedAt}" is not a valid ISO 8601 timestamp` };
    }
    // Step 2: strict calendar-component validation — catches impossible dates the regex allows.
    // Extract year, month, day from the fixed-position date portion (before 'T').
    const isoY = parseInt(sheetFetchedAt.slice(0, 4), 10);
    const isoM = parseInt(sheetFetchedAt.slice(5, 7), 10); // 1-based
    const isoD = parseInt(sheetFetchedAt.slice(8, 10), 10);
    const isLeap = (isoY % 4 === 0 && isoY % 100 !== 0) || (isoY % 400 === 0);
    const daysInMonth = [0, 31, isLeap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
    if (isoD > daysInMonth[isoM]) {
      return { ok: false, error: `Sheet verify mismatch: fetchedAt "${sheetFetchedAt}" has an impossible calendar date (month ${isoM} has at most ${daysInMonth[isoM]} days)` };
    }
    // ldoStale: Worker sends boolean; Sheet stores as string 'true'/'false'/''.
    //   Normalize both sides to string for comparison.
    const expectedLdoStaleStr = metaLdoStale ? 'true' : 'false';
    const sheetLdoStaleStr    = String(written.ldoStale ?? '').trim();
    // Allow '' on Sheet to equal 'false' (older rows before this field was added)
    const sheetLdoStaleBool   = sheetLdoStaleStr === 'true';
    if (!isPres('ldo') && sheetLdoStaleBool !== metaLdoStale) {
      return { ok: false, error: `Sheet verify mismatch: ldoStale expected "${expectedLdoStaleStr}" but Sheet has "${sheetLdoStaleStr}"` };
    }

    // Report what the Sheet preserved so the caller can publish the SAME values to KV
    // (never null) and flag them stale.
    const preserved = {};
    for (const f of preservedFields) preserved[f] = strictParseNum(written[f]);
    const preservedMeta = isPres('ldo') ? { ldoPricingBasis: String(written.ldoPricingBasis ?? '').trim() } : {};
    return { ok: true, action: writeResp.action, sheetRow: writeResp.sheetRow, preserved, preservedMeta };
  }

  // ── Retry pending syncs (Gap 4 — retry queue) ────────────────────────────────
  // On each cron run, attempt to re-sync any records that failed in a previous run.
  // Idempotent: same effective date + source → Apps Script upserts (no duplicate rows).
  // ── Stale carry-forward (KV / API only) ─────────────────────────────────────────
  // If a secondary price (kerosene / lpg / ldo) is missing from `result`, keep the last valid value
  // from the current fuel_rates record, flagged `<field>Stale=true`. Used by the main cron path AND
  // by the pending-queue retry, so a replayed older record with null secondaries can never
  // overwrite valid stale values.
  // Date policy: `<field>Effective` is copied ONLY when the stored record really has one. It is
  // never filled from the record-level `effective` (that would present today's date as the date
  // the old price took effect). `<field>FirstSeen` (earliest date the value appears in history)
  // is carried unchanged when present and is informational only — not an official effective date.
  // Bounded, idempotent retry queue.
  //  - Every attempt is an upsert-by-date in Apps Script, so replays can never duplicate a row.
  //  - If Apps Script is busy / timed out, stop immediately (no further writes this run) and keep the items.
  //  - `attempts` is counted per item; after FUEL_RETRY_MAX_ATTEMPTS the item moves to `fuel_sync_failed`
  //    (kept 30 days, never silently dropped) so the queue cannot retry endlessly.
  //  - Returns { busy, cleared } so the caller can skip a redundant identical write in the same run.
  const FUEL_RETRY_MAX_ATTEMPTS = 48;
  async function retryPendingSyncs(env) {
    const out = { busy: false, cleared: [] };
    try {
      const pendingRaw = await env.LICENSE_KV.get('fuel_sync_pending');
      if (!pendingRaw) return out;
      const pending = JSON.parse(pendingRaw);
      if (!Array.isArray(pending) || pending.length === 0) return out;

      const stillPending = [];
      const failed = [];
      for (let i = 0; i < pending.length; i++) {
        let item = pending[i];
        if (out.busy) { stillPending.push(item); continue; }   // do not hammer a busy Apps Script
        item = await fuelApplyEffectiveGuard(item, env);       // a queued record that is now stale/superseded is corrected or dropped, never replayed as-is
        if (!item) continue;
        const r = await sheetsWriteAndVerify(item, env, { cronSync: true, sheetValues: item.sheetValues || null });
        if (r.ok) {
          // Sheet write succeeded — now safe to publish to KV. Re-apply stale carry-forward first:
          // the queued record was captured when secondaries were unavailable and must not wipe
          // valid last-known values that have since been restored or are still current.
          await carryForwardStale(item, env);
          await publishToKv(item, env);
          out.cleared.push(item);
        } else {
          if (r.busy) out.busy = true;
          const attempts = (item.attempts || 0) + 1;
          const next = { ...item, attempts, lastAttemptAt: Date.now(), sheetError: r.error || item.sheetError };
          if (attempts >= FUEL_RETRY_MAX_ATTEMPTS) failed.push({ ...next, gaveUpAt: Date.now() });
          else stillPending.push(next);   // keep for next retry
        }
      }

      if (stillPending.length === 0) {
        await env.LICENSE_KV.delete('fuel_sync_pending');
      } else {
        await env.LICENSE_KV.put('fuel_sync_pending', JSON.stringify(stillPending), { expirationTtl: 86400 * 7 });
      }
      if (failed.length) {
        try {
          const fr = await env.LICENSE_KV.get('fuel_sync_failed');
          const prev = fr ? JSON.parse(fr) : [];
          await env.LICENSE_KV.put('fuel_sync_failed', JSON.stringify([...failed, ...prev].slice(0, 10)), { expirationTtl: 86400 * 30 });
        } catch(_) {}
      }
    } catch(e) {}
    return out;
  }

  // ── KV publish (Gap 4 + Gap 5 — same-date correction) ───────────────────────
  // Publishes a verified result to KV. Handles same-date correction:
  //   - Price unchanged for same date → skip (no-op)
  //   - Corrected price for same date → replace (audit trail preserved in history)
  //   - Older effective date → reject (never overwrite newer)
  //   - manualUpdate flag set → never overwrite
  async function publishToKv(result, env) {
    try {
      const existingRaw = await env.LICENSE_KV.get('fuel_rates');
      if (existingRaw) {
        const ex = JSON.parse(existingRaw);
        // Guard 1: a manual admin update is never overwritten by a same-or-older cron record.
        //   - cron record NEWER by effective date  -> proceeds (a verified newer record supersedes the manual one)
        //   - same effective date                  -> petrol/diesel untouched; only LDO/kerosene that are
        //                                             missing/stale in the manual record are filled from FRESH
        //                                             cron values (repair), keeping manualUpdate
        //   - older / undated                      -> skipped
        if (ex.manualUpdate) {
          const newer = !!(ex.effective && result.effective && result.effective > ex.effective);
          if (!newer) {
            if (ex.effective && result.effective && result.effective === ex.effective) {
              let repaired = false;
              const merged = { ...ex };
              for (const f of ['ldo', 'kerosene']) {
                const fresh = result[f] > 0 && !result[f + 'Stale'];
                const exMissing = !(ex[f] > 0) || ex[f + 'Stale'] === true;
                if (fresh && exMissing) {
                  merged[f] = result[f];
                  delete merged[f + 'Stale']; delete merged[f + 'FirstSeen'];
                  for (const m of ['Effective', 'Source']) { if (result[f + m]) merged[f + m] = result[f + m]; else delete merged[f + m]; }
                  if (f === 'ldo' && result.ldoPricingBasis) merged.ldoPricingBasis = result.ldoPricingBasis;
                  repaired = true;
                }
              }
              if (repaired) {
                merged.repairedAt = Date.now();
                try { await env.LICENSE_KV.put('fuel_rates', JSON.stringify(merged), { expirationTtl: 86400 * 15 }); }
                catch(e) { return { error: 'KV put failed: ' + e.message }; }
                return { merged: 'manualUpdate-repair' };
              }
            }
            return { skipped: 'manualUpdate' };
          }
        }
        // Guard 2: never overwrite a newer effective date with an older one
        if (ex.effective && result.effective && result.effective < ex.effective) {
          return { skipped: 'olderDate', existing: ex.effective, incoming: result.effective };
        }
        // Gap 5 — same-date correction logic:
        if (ex.effective && result.effective && ex.effective === result.effective) {
          // Determine if prices actually changed.
          // IMPORTANT: use explicit null checks — do NOT use `|| 0` coercion.
          // `null || 0` and `0 || 0` both equal 0, so a null incoming value would
          // appear "unchanged" vs a valid existing value (e.g. kerosene 257.67 ≥ 0.01)
          // causing the guard to skip and null would overwrite the valid value.
          // A null incoming value is NEVER "unchanged" vs a valid existing value.
          function numEq(a, b) {
            if (a === null || a === undefined || b === null || b === undefined) {
              return a === b; // both null/undefined → equal; one null, one value → NOT equal
            }
            return Math.abs(a - b) < 0.01;
          }
          const unchanged = (
            numEq(ex.petrol,   result.petrol)   &&
            numEq(ex.diesel,   result.diesel)   &&
            numEq(ex.kerosene, result.kerosene) &&
            numEq(ex.lpg,      result.lpg)      &&
            numEq(ex.ldo,      result.ldo)
          );
          if (unchanged) return { skipped: 'sameDateUnchanged', effective: result.effective };
          // Prices differ — this is a correction; replace (fall through to save below)
          result = { ...result, correctedAt: Date.now(), previousPetrol: ex.petrol, previousDiesel: ex.diesel };
        }
      }
    } catch(e) {}

    // Gap 7: always include lpgUnit in KV record
    const toSave = {
      ...result,
      savedAt:  Date.now(),
      lpgUnit:  'PKR/kg',          // explicit unit — LPG price always PKR per kg
      kerosene: result.kerosene || null,
      lpg:      result.lpg      || null,
      ldo:      result.ldo      || null,
    };
    try {
      await env.LICENSE_KV.put('fuel_rates', JSON.stringify(toSave), { expirationTtl: 86400 * 15 });
    } catch(e) { return { error: 'KV put failed: ' + e.message }; }

    // Gap 5 — history: same-date correction replaces existing entry (no duplicate), others prepend
    try {
      const histRaw = await env.LICENSE_KV.get('fuel_history');
      const hist = histRaw ? JSON.parse(histRaw) : [];
      // Remove any existing entry with same effective date (handles correction case)
      const filtered = hist.filter(h => h.effective !== toSave.effective);
      filtered.unshift(toSave);
      // Keep at most 24 history records (2 weeks of daily updates + buffer)
      await env.LICENSE_KV.put('fuel_history', JSON.stringify(filtered.slice(0, 24)));
    } catch(e2) {}

    return { ok: true };
  }

  // ── Step 0: Retry any previously failed Sheets syncs ─────────────────────────
  const retryOutcome = await retryPendingSyncs(env);

  let result = null;

  // ── Cron source A: autoones.com JSON API — OGRA-notified Petrol/Diesel/SKO/LPG
  try {
    const aResp = await fetch('https://api2.autoones.com/api/fuel-prices', {
      headers: {
        'Accept': 'application/json',
        'User-Agent': 'OutreachNest-Market/1.0 (getoutreachnest.com)',
      },
      signal: AbortSignal.timeout(8000)
    });
    if (aResp.ok) {
      const aData = await aResp.json();
      const prices = aData.prices || [];
      const petrolRow  = prices.find(r => /petrol/i.test(r.fuel || r.slug || ''));
      const dieselRow  = prices.find(r => /diesel/i.test(r.fuel || r.slug || ''));
      const keroRow    = prices.find(r => /kerosene|SKO/i.test(r.fuel || r.slug || ''));
      const lpgRow     = prices.find(r => /\bLPG\b|liquefied\s*petroleum/i.test(r.fuel || r.slug || ''));
      const petrol     = petrolRow ? parseFloat(petrolRow.price_pkr) : null;
      const diesel     = dieselRow ? parseFloat(dieselRow.price_pkr) : null;
      const kerosene   = keroRow   ? parseFloat(keroRow.price_pkr)   : null;
      const lpg        = lpgRow    ? parseFloat(lpgRow.price_pkr)    : null;
      // No invented date: a missing/invalid effective_date is flagged (effectiveInferred) and handled by fuelApplyEffectiveGuard.
      const srcEff     = (petrolRow && petrolRow.effective_date) ? pxIsoDate(String(petrolRow.effective_date).slice(0, 10)) : null;
      const effective  = srcEff || fuelPktToday();
      if (petrol && petrol > 200 && petrol < 500 && diesel && diesel > 200) {
        result = {
          petrol, diesel,
          kerosene: kerosene || null,
          lpg: null,          // OGRA-only LPG design: aggregator LPG is not the authoritative producer price
          lpgUnit: 'PKR/kg',
          ldo: null,          // fetched separately from PSO below
          effective,
          ...(srcEff ? {} : { effectiveInferred: true }),
          fetchedAt: Date.now(),
          source: 'autoones.com',
        };
      } else {
        console.warn('[fuel] autoones.com data rejected: petrol/diesel missing or out of range');
      }
    } else {
      console.warn('[fuel] autoones.com HTTP ' + aResp.status);
    }
  } catch(e) { console.error('[fuel] autoones.com failed:', e && e.message); }

  // ── Cron source B: psopk.com — PSO supply-point prices (all products including LDO)
  //    If autoones.com succeeded, only extract LDO from PSO.
  //    If autoones.com failed, extract all available products from PSO as fallback.
  const psoAgents = [
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15',
  ];
  for (const agent of psoAgents) {
    try {
      const pResp = await fetch('https://www.psopk.com/en/fuels/fuel-prices', {
        headers: {
          'User-Agent': agent,
          'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'en-US,en;q=0.9',
          'Referer': 'https://www.google.com/',
          'Cache-Control': 'no-cache',
        },
        signal: AbortSignal.timeout(15000),
      });
      if (pResp.ok) {
        const html = await pResp.text();
        try {
          const li = html.search(/>\s*LDO\s*</i);
          await env.LICENSE_KV.put('fuel_pso_diag', JSON.stringify({
            at: new Date().toISOString(), status: pResp.status, bytes: html.length,
            hasLdoCell: li >= 0, hasEffective: /Effective\s+From/i.test(html),
            ldoSnippet: li >= 0 ? html.slice(Math.max(0, li - 20), li + 70).replace(/\s+/g, ' ') : null,
            head: li < 0 ? html.slice(0, 200).replace(/\s+/g, ' ') : null
          }), { expirationTtl: 86400 * 7 });
        } catch(_) {}
        if (html.length <= 1000) {
          console.warn('[fuel] PSO page too short (' + html.length + ' bytes) — likely blocked or error page');
        } else {
          const psoData = parsePsoHtml(html);
          try {
            const li2 = html.search(/>\s*LDO\s*</i), ei = html.search(/Effective\s+From/i), ui = html.search(/Last\s+Updated/i);
            const cut = (i, n) => (i >= 0 ? html.slice(i, i + n).replace(/\s+/g, ' ') : null);
            await env.LICENSE_KV.put('fuel_pso_parse', JSON.stringify({
              at: new Date().toISOString(),
              parsed: psoData ? { petrol: psoData.petrol, diesel: psoData.diesel, ldo: psoData.ldo, kerosene: psoData.kerosene, effective: psoData.effective, partial: !!psoData.partial } : null,
              ldoRow: (cut(li2 - 5, 110) || '').split(/<\/tr>/i)[0] || null, effectiveHtml: cut(ei, 140), updatedHtml: cut(ui, 120)
            }), { expirationTtl: 86400 * 7 });
          } catch(_) {}
          if (!psoData) console.warn('[fuel] PSO page fetched (' + html.length + ' bytes) but parsePsoHtml returned null (layout change or missing PREMIER/HI-CETANE/Effective date)');
          if (psoData) {
            if (result) {
              // autoones.com succeeded — merge kerosene, LPG and LDO from PSO
              // autoones.com only provides petrol + diesel; all secondary products come from PSO.
              // Store product-specific effective dates: PSO prices may differ in date from autoones.
              if (psoData.kerosene) {
                result.kerosene = psoData.kerosene;
                result.keroseneEffective = psoData.effective;
                result.keroseneSource = 'psopk.com';
              }
              if (psoData.ldo) {
                result.ldo = psoData.ldo;
                result.ldoSource = 'psopk.com';
                result.ldoPricingBasis = 'supply-point (excl. freight)';
                result.ldoEffective = psoData.effective;
              }
            } else if (psoData.partial) {
              console.warn('[fuel] PSO partial (LDO/SKO only) and no primary source — not usable as a standalone record');
              continue;
            } else {
              // autoones.com failed — use full PSO result with lpgUnit.
              // If PSO returned LDO, its pricing basis is always supply-point regardless
              // of whether PSO is the primary or fallback source.
              result = {
                ...psoData,
                fetchedAt: Date.now(),
                lpgUnit: 'PKR/kg',
                ...(psoData.ldo ? { ldoPricingBasis: 'supply-point (excl. freight)' } : {}),
              };
            }
            break; // PSO succeeded — no need to retry with another agent
          }
        }
      } else {
        console.warn('[fuel] PSO HTTP ' + pResp.status);
        try { await env.LICENSE_KV.put('fuel_pso_diag', JSON.stringify({ at: new Date().toISOString(), status: pResp.status, bytes: 0, note: 'non-2xx from Worker egress' }), { expirationTtl: 86400 * 7 }); } catch(_) {}
      }
    } catch(e) { console.error('[fuel] PSO fetch failed:', e && e.message);
      try { await env.LICENSE_KV.put('fuel_pso_diag', JSON.stringify({ at: new Date().toISOString(), error: String(e && e.message).slice(0, 200) }), { expirationTtl: 86400 * 7 }); } catch(_) {} }
  }
  if (result && result.source === 'autoones.com' && !result.ldo) {
    console.warn('[fuel] LDO unavailable this run (PSO not parsed) — LDO/kerosene will be carried forward as stale if a last-known value exists');
  }

  // ── Effective-date guard + OGRA authority (see FUEL_EFFECTIVE_GUARD). null = nothing safe to write this run. ──
  result = await fuelApplyEffectiveGuard(result, env);
  if (!result) return;   // both sources failed or the record is older than the stored one — keep existing records intact

  // Snapshot of what was FRESHLY fetched this run. This (not the stale-carried values below) is
  // what the Sheet receives: unavailable secondary prices stay blank on a new date.
  const sheetValues = {
    ldo: result.ldo || null, kerosene: result.kerosene || null, lpg: result.lpg || null,
    ldoPricingBasis: result.ldoPricingBasis || '', ldoStale: result.ldoStale === true,
  };

  // ── Missing-price stale preservation (KV / API only — never written to a new Sheet row) ──
  await carryForwardStale(result, env);

  // ── Gap 4: Sheets-first publishing ───────────────────────────────────────────
  // Write to Sheets → verify → only then publish to KV.
  // If Sheets fails: queue for retry, preserve existing KV (do NOT publish).
  const sameNum = (a, b) => (a == null && b == null) || (typeof a === 'number' && typeof b === 'number' && Math.abs(a - b) < 0.005);
  const dupOfCleared = (retryOutcome.cleared || []).some(c => c.effective === result.effective && c.source === result.source &&
    sameNum(c.petrol, result.petrol) && sameNum(c.diesel, result.diesel) &&
    sameNum(c.sheetValues && c.sheetValues.ldo, sheetValues.ldo) && sameNum(c.sheetValues && c.sheetValues.kerosene, sheetValues.kerosene));
  if (dupOfCleared) {
    // The retry just wrote this exact record: the Sheet already holds it — skip a redundant second write
    // (it would only re-take the Apps Script lock) and let the retry's KV publish stand.
    return;
  }
  const sheetResult = retryOutcome.busy
    ? { ok: false, busy: true, error: 'deferred: Apps Script busy during retry this run' }
    : await sheetsWriteAndVerify(result, env, { cronSync: true, sheetValues });
  if (!sheetResult.ok) {
    // Sheets write or verify failed — queue for retry on next cron run
    try {
      const pendingRaw = await env.LICENSE_KV.get('fuel_sync_pending');
      const pending = pendingRaw ? JSON.parse(pendingRaw) : [];
      // Idempotent: replace any existing pending entry for the same effective date, but keep its
      // original pendingSince / attempt count so age and retry bounds are not reset by re-queueing.
      const prior = pending.find(p => p.effective === result.effective && p.source === result.source);
      const filtered = pending.filter(p => p.effective !== result.effective || p.source !== result.source);
      filtered.unshift({ ...result, sheetValues, pendingSince: (prior && prior.pendingSince) || Date.now(),
                         attempts: (prior && prior.attempts) || 0, sheetError: sheetResult.error });
      await env.LICENSE_KV.put('fuel_sync_pending', JSON.stringify(filtered.slice(0, 10)), { expirationTtl: 86400 * 7 });
    } catch(e) {}
    // Do NOT publish to KV — existing record preserved
    return;
  }

  // Sheets write verified. If Apps Script preserved existing Sheet values for fields we had
  // no value for, adopt those exact values (flagged stale) so KV can never receive null.
  if (sheetResult.preserved) {
    for (const [f, v] of Object.entries(sheetResult.preserved)) {
      // Prefer the KV-preserved value (it carries its original effective date); only fall back
      // to the Sheet's value when KV had nothing for this field.
      const have = (typeof result[f] === 'number' && result[f] > 0);
      if (!have && typeof v === 'number' && v > 0) {
        result[f] = v;
        result[`${f}Stale`] = true;
      }
    }
    if (sheetResult.preservedMeta && sheetResult.preservedMeta.ldoPricingBasis && !result.ldoPricingBasis) {
      result.ldoPricingBasis = sheetResult.preservedMeta.ldoPricingBasis;
    }
  }

  // Sheets write verified — now safe to publish to KV
  await publishToKv(result, env);
}

// ── Solar Prices scraper — called by cron every 6h ───────────────────────────
// Sources: phoneworld.com.pk (panels), maxpower.com.pk (inverters/batteries)
// KV TTL: 7 days (we update weekly; fallback to existing data if scrape fails)
async function fetchAndSaveSolarPrices(env) {
  // Check if we already have fresh data (< 6 days old) to avoid unnecessary scraping
  try {
    const existing = await env.LICENSE_KV.get('solar_prices');
    if (existing) {
      const ex = JSON.parse(existing);
      if (ex.savedAt && (Date.now() - ex.savedAt) < 86400000 * 6) {
        return; // data is < 6 days old — skip scrape
      }
      if (ex.source === 'google-sheet') return; // scraped prices carry no evidence; never replace the verified Sheet copy with them
    }
  } catch(e) {}

  // Helper: parse PKR price from text like "Rs. 38,500" or "PKR 41,000" or "38500"
  function parsePkrPrice(text) {
    const m = text.replace(/,/g, '').match(/(?:Rs\.?|PKR)?\s*(\d{4,7})/i);
    return m ? parseInt(m[1]) : null;
  }

  // ── Scrape phoneworld.com.pk for solar panel prices ──────────────────────
  let panels = [];
  try {
    const r = await fetch('https://www.phoneworld.com.pk/solar-panel-price-in-pakistan/', {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'en-US,en;q=0.9',
      },
      signal: AbortSignal.timeout(15000)
    });
    if (r.ok) {
      const html = await r.text();
      // Look for table rows with panel names and prices
      // Typical pattern: <td>Longi 550W</td><td>Rs. 38,500</td>
      const tableMatch = html.match(/<table[\s\S]*?<\/table>/gi) || [];
      for (const table of tableMatch) {
        const rows = table.match(/<tr[\s\S]*?<\/tr>/gi) || [];
        for (const row of rows) {
          const cells = row.match(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/gi) || [];
          if (cells.length < 2) continue;
          const nameCell = cells[0].replace(/<[^>]+>/g, '').trim();
          const priceCell = cells[cells.length - 1].replace(/<[^>]+>/g, '').trim();
          const price = parsePkrPrice(priceCell);
          // Panel prices are typically 15,000–80,000 PKR each
          if (price && price >= 10000 && price <= 100000 && nameCell.length > 3 && nameCell.length < 60) {
            const unit = /\d+W/i.test(nameCell) ? 'per panel' : 'per piece';
            panels.push({ name: nameCell, price, unit });
          }
        }
      }
      // De-duplicate by name, keep up to 6 panels
      const seen = new Set();
      panels = panels.filter(p => { if (seen.has(p.name)) return false; seen.add(p.name); return true; }).slice(0, 6);
    }
  } catch(e) {}

  // ── Scrape for inverter prices (try multiple sources) ───────────────────
  let inverters = [];
  const inverterSources = [
    'https://www.phoneworld.com.pk/solar-inverter-price-in-pakistan/',
    'https://www.maxpower.com.pk/inverters/',
  ];
  for (const src of inverterSources) {
    if (inverters.length >= 3) break;
    try {
      const r = await fetch(src, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
          'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        },
        signal: AbortSignal.timeout(12000)
      });
      if (r.ok) {
        const html = await r.text();
        const tableMatch = html.match(/<table[\s\S]*?<\/table>/gi) || [];
        for (const table of tableMatch) {
          const rows = table.match(/<tr[\s\S]*?<\/tr>/gi) || [];
          for (const row of rows) {
            const cells = row.match(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/gi) || [];
            if (cells.length < 2) continue;
            const nameCell = cells[0].replace(/<[^>]+>/g, '').trim();
            const priceCell = cells[cells.length - 1].replace(/<[^>]+>/g, '').trim();
            const price = parsePkrPrice(priceCell);
            // Inverter prices are typically 50,000–400,000 PKR
            if (price && price >= 40000 && price <= 500000 && nameCell.length > 3 && nameCell.length < 60
                && /kw|kva|inverter|hybrid|solar/i.test(nameCell)) {
              inverters.push({ name: nameCell, price, unit: 'per unit' });
            }
          }
        }
      }
    } catch(e) {}
  }
  // De-duplicate, keep up to 5 inverters
  { const seen = new Set(); inverters = inverters.filter(p => { if (seen.has(p.name)) return false; seen.add(p.name); return true; }).slice(0, 5); }

  // ── Scrape for battery prices ────────────────────────────────────────────
  let batteries = [];
  const batterySources = [
    'https://www.phoneworld.com.pk/solar-battery-price-in-pakistan/',
    'https://www.maxpower.com.pk/batteries/',
  ];
  for (const src of batterySources) {
    if (batteries.length >= 4) break;
    try {
      const r = await fetch(src, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
          'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        },
        signal: AbortSignal.timeout(12000)
      });
      if (r.ok) {
        const html = await r.text();
        const tableMatch = html.match(/<table[\s\S]*?<\/table>/gi) || [];
        for (const table of tableMatch) {
          const rows = table.match(/<tr[\s\S]*?<\/tr>/gi) || [];
          for (const row of rows) {
            const cells = row.match(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/gi) || [];
            if (cells.length < 2) continue;
            const nameCell = cells[0].replace(/<[^>]+>/g, '').trim();
            const priceCell = cells[cells.length - 1].replace(/<[^>]+>/g, '').trim();
            const price = parsePkrPrice(priceCell);
            // Battery prices: 40,000–500,000 PKR
            if (price && price >= 30000 && price <= 600000 && nameCell.length > 3 && nameCell.length < 60
                && /ah|kwh|battery|tubular|lithium|lifepo/i.test(nameCell)) {
              const unit = /kwh/i.test(nameCell) ? 'per unit' : 'per battery';
              batteries.push({ name: nameCell, price, unit });
            }
          }
        }
      }
    } catch(e) {}
  }
  { const seen = new Set(); batteries = batteries.filter(p => { if (seen.has(p.name)) return false; seen.add(p.name); return true; }).slice(0, 6); }

  // Only save if we got at least panels OR at least one other category
  if (panels.length === 0 && inverters.length === 0 && batteries.length === 0) {
    return; // scrape failed — keep existing KV data
  }

  // Only what was actually scraped is saved (no hard-coded default prices are ever mixed in). Scraped rows carry no brand/model/spec/source evidence,
  // so the Market page lists them as Unverified at most.
  const toSave = {
    panels:    panels,
    inverters: inverters,
    batteries: batteries,
    source:    [panels.length > 0 ? 'phoneworld.com.pk' : null,
                inverters.length > 0 ? 'phoneworld.com.pk/maxpower.com.pk' : null]
               .filter(Boolean).join(', ') || 'scrape',
    savedAt:   Date.now(),
    updatedAt: new Date().toISOString().slice(0, 10)
  };

  try {
    // TTL: 8 days — cron runs every 6h so it will refresh before expiry
    const current = await env.LICENSE_KV.get('solar_prices');   // the Sheet copy may have arrived while the scrape ran
    if (current && JSON.parse(current).source === 'google-sheet') return;
    await env.LICENSE_KV.put('solar_prices', JSON.stringify(toSave), { expirationTtl: 86400 * 8 });
  } catch(e) {}
}

// ==== SOLAR_IRR BEGIN — observed daily Global Horizontal Irradiation (NASA POWER). Separate from fuel, Brent and LPG. ====
// Data is OBSERVED (satellite-derived, ~5-7 days behind real time). It is never a forecast and never solar-panel output.
// NASA POWER needs no API key. Request: one call per city per refresh (4 calls / 6h). Visitors only ever read KV.
const SOLAR_IRR_CITIES = [
  { id: 'lahore',    name: 'Lahore',    lat: 31.5204, lon: 74.3587 },
  { id: 'karachi',   name: 'Karachi',   lat: 24.8607, lon: 67.0011 },
  { id: 'islamabad', name: 'Islamabad', lat: 33.6844, lon: 73.0479 },
  { id: 'multan',    name: 'Multan',    lat: 30.1575, lon: 71.5249 },
];
const SOLAR_IRR_PARAM = 'ALLSKY_SFC_SW_DWN';
const SOLAR_IRR_BASE = 'https://power.larc.nasa.gov/api/temporal/daily/point';
const SOLAR_IRR_WINDOW_DAYS = 21;                 // request window; NASA fills the newest ~5-7 days with -999
const SOLAR_IRR_KEEP = 14;                        // valid daily observations kept per city
const SOLAR_IRR_STALE_AFTER_DAYS = 10;            // normal latency is 5-7 days; beyond 10 the data is flagged stale
const SOLAR_IRR_THROTTLE_MS = 6 * 3600 * 1000;    // after success: one refresh per 6h (data changes once a day)
const SOLAR_IRR_RETRY_MS = 50 * 60 * 1000;        // after a failure (any city): retry on the next hourly cron
const SOLAR_IRR_TIMEOUT_MS = 12000;
const SOLAR_IRR_MAX_KWH = 12;                     // physical sanity ceiling for daily GHI at Pakistan latitudes (kWh/m2/day)
function solarIrrYmd(ms) { return new Date(ms).toISOString().slice(0, 10).replace(/-/g, ''); }
function solarIrrUrl(city, nowMs) {
  const q = new URLSearchParams({ parameters: SOLAR_IRR_PARAM, community: 'RE', longitude: String(city.lon), latitude: String(city.lat),
    start: solarIrrYmd(nowMs - SOLAR_IRR_WINDOW_DAYS * 86400000), end: solarIrrYmd(nowMs), format: 'JSON' });
  return SOLAR_IRR_BASE + '?' + q.toString();
}
// Parse + validate one NASA POWER daily response. Returns { ok, obs:[{date,ghi}] newest first } or { ok:false, error }.
// Rejects: wrong parameter/units, fill values (-999), non-numeric, negative, implausibly large, malformed or future dates.
function parseSolarIrrResponse(json, nowMs) {
  try {
    const series = json && json.properties && json.properties.parameter && json.properties.parameter[SOLAR_IRR_PARAM];
    if (!series || typeof series !== 'object') return { ok: false, error: 'missing ' + SOLAR_IRR_PARAM + ' series' };
    const units = json.parameters && json.parameters[SOLAR_IRR_PARAM] && json.parameters[SOLAR_IRR_PARAM].units;
    if (typeof units !== 'string' || !/^kw-?hr\s*\/\s*m\^?2\s*\/\s*day$/i.test(units.trim())) return { ok: false, error: 'unexpected units: ' + String(units).slice(0, 30) };
    const fill = json.header && typeof json.header.fill_value === 'number' ? json.header.fill_value : -999;
    const todayYmd = solarIrrYmd(nowMs);
    const obs = [];
    for (const [k, v] of Object.entries(series)) {
      if (!/^\d{8}$/.test(k) || k > todayYmd) continue;
      const iso = k.slice(0, 4) + '-' + k.slice(4, 6) + '-' + k.slice(6, 8);
      if (!pxIsoDate(iso)) continue;
      if (typeof v !== 'number' || !isFinite(v) || v === fill || v <= -900) continue;    // missing day: never invented
      if (v < 0 || v > SOLAR_IRR_MAX_KWH) continue;
      obs.push({ date: iso, ghi: Math.round(v * 1000) / 1000 });
    }
    obs.sort((a, b) => (a.date < b.date ? 1 : -1));
    if (!obs.length) return { ok: false, error: 'no valid observations in window' };
    return { ok: true, obs };
  } catch (e) { return { ok: false, error: 'unparseable response' }; }
}
function solarIrrFreshness(dateIso, nowMs) {
  if (!pxIsoDate(dateIso)) return { ageDays: null, stale: true };
  const age = Math.floor((nowMs - Date.parse(dateIso + 'T00:00:00Z')) / 86400000);
  return { ageDays: age, stale: age > SOLAR_IRR_STALE_AFTER_DAYS };
}
async function solarIrrFetchCity(fetchFn, city, nowMs, sleepFn) {
  const sleep = sleepFn || (ms => new Promise(r => setTimeout(r, ms)));
  let lastErr = 'unknown';
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const r = await fetchFn(solarIrrUrl(city, nowMs), { headers: { 'Accept': 'application/json', 'User-Agent': 'OutreachNest-Market/1.0 (getoutreachnest.com)' }, signal: AbortSignal.timeout(SOLAR_IRR_TIMEOUT_MS) });
      if (!r.ok) { lastErr = 'HTTP ' + r.status; if (brentIsTransientStatus(r.status) && attempt === 1) { await sleep(1500); continue; } return { ok: false, error: lastErr }; }
      const parsed = parseSolarIrrResponse(await r.json(), nowMs);
      return parsed;                                              // a parsed-but-empty/invalid body is not retried
    } catch (e) { lastErr = String(e && e.message || e).slice(0, 100); if (attempt === 1) { await sleep(1500); continue; } }
  }
  return { ok: false, error: lastErr };
}
// Merge newly fetched observations into the stored ones: one record per date, new value wins only for the same date
// (NASA may revise FLASHFlux -> CERES values), newest first, capped. Stored valid data is never dropped on failure.
function mergeSolarIrrObs(stored, fresh) {
  const m = new Map((stored || []).map(o => [o.date, o]));
  for (const o of (fresh || [])) m.set(o.date, o);
  return [...m.values()].sort((a, b) => (a.date < b.date ? 1 : -1)).slice(0, SOLAR_IRR_KEEP);
}
async function refreshSolarIrr(env, opts) {
  const o = opts || {}, fetchFn = o.fetchFn || fetch, nowMs = o.nowMs || Date.now(), kv = env.LICENSE_KV;
  const state = JSON.parse((await kv.get('solar_irr')) || '{}');
  state.cities = state.cities || {}; state.status = state.status || {};
  const st = state.status;
  const minGap = st.error ? SOLAR_IRR_RETRY_MS : SOLAR_IRR_THROTTLE_MS;
  if (!o.force && st.lastAttempt && nowMs - st.lastAttempt < minGap) return { skipped: 'throttled' };
  st.lastAttempt = nowMs;
  let okCount = 0; const errors = [];
  for (const c of SOLAR_IRR_CITIES) {
    const rec = state.cities[c.id] || { obs: [] };
    const res = await solarIrrFetchCity(fetchFn, c, nowMs, o.sleepFn);
    if (res.ok) {
      rec.obs = mergeSolarIrrObs(rec.obs, res.obs); rec.fetchedAt = new Date(nowMs).toISOString(); rec.lastSuccess = nowMs; rec.error = null; okCount++;
    } else { rec.error = res.error; errors.push(c.id + ': ' + res.error); }      // previous valid observations are preserved
    state.cities[c.id] = rec;
  }
  if (okCount === SOLAR_IRR_CITIES.length) { st.lastSuccess = nowMs; st.error = null; }
  else { st.error = errors.join('; ').slice(0, 300); if (okCount) st.lastPartial = nowMs; console.error('[solar-irr] refresh problems:', st.error); }
  await kv.put('solar_irr', JSON.stringify(state), { expirationTtl: 86400 * 60 });
  return { ok: okCount === SOLAR_IRR_CITIES.length, okCount, errors };
}
function solarIrrApiPayload(state, nowMs) {
  const cities = (state && state.cities) || {}, st = (state && state.status) || {};
  return {
    ok: true,
    metric: 'Observed daily Global Horizontal Irradiation (GHI)', unit: 'kWh/m²/day',
    kind: 'observed',
    notice: 'Observed historical satellite-derived irradiation for each city (NASA POWER), usually 5–7 days behind real time. It is not a forecast, not a national figure and not solar-panel electricity output.',
    source: 'NASA POWER (ALLSKY_SFC_SW_DWN)',
    cities: SOLAR_IRR_CITIES.map(c => {
      const rec = cities[c.id], obs = rec && Array.isArray(rec.obs) ? rec.obs : [];
      const l = obs[0] || null, fr = l ? solarIrrFreshness(l.date, nowMs) : null;
      return { id: c.id, name: c.name, lat: c.lat, lon: c.lon,
        latest: l ? { date: l.date, ghi: l.ghi, unit: 'kWh/m²/day', ageDays: fr.ageDays, stale: fr.stale, fetchedAt: rec.fetchedAt || null } : null,
        recent: obs.slice(0, 7).map(x => ({ date: x.date, ghi: x.ghi })) };
    }),
    // generic public status; per-city error text stays in protected KV
    status: { lastSuccess: st.lastSuccess || null, lastAttempt: st.lastAttempt || null, sourceError: st.error ? 'source temporarily unavailable' : null }
  };
}
// ==== SOLAR_IRR END ====

// ==== PSX_SESSION BEGIN — KSE-100 session persistence + exchange open/closed status. Separate from fuel, Brent, LPG and solar. ====
// Principles: results are keyed by the EXCHANGE trading date (the "As of" date PSX prints), never by the calendar date; the last valid
// session is kept until a real new session (volume > 0) is accepted; status comes from the official schedule + PSX's own market state,
// never from "midnight". Source of truth for hours: https://www.psx.com.pk/psx/exchange/general/trading-hours (Designated Time Schedule).
const PSX_TZ = 'Asia/Karachi';
const PSX_REFRESH_OPEN_MS = 60 * 1000;            // while open: at most one PSX request per minute (data is 5-minute delayed anyway)
const PSX_REFRESH_CLOSED_MS = 15 * 60 * 1000;     // while closed: one request per 15 minutes (captures the final print + PSX state)
const PSX_STATE_FRESH_MS = 20 * 60 * 1000;        // PSX market state older than this is ignored in favour of the schedule
const PSX_HISTORY_MAX = 90;
const PSX_INDEX_MIN = 50000, PSX_INDEX_MAX = 400000, PSX_MAX_DAILY_MOVE = 0.2;
// Regular-market windows in minutes after midnight PKT: [from, to, phase]. Mon–Thu: pre-open 09:15, matching 09:30, open 09:32–15:30.
// Friday: two sessions, 09:17–12:00 and 14:32–16:30.
const PSX_DAY_WINDOWS = {
  monThu: [[555, 570, 'pre-open'], [570, 572, 'matching'], [572, 930, 'open']],
  fri:    [[540, 555, 'pre-open'], [555, 557, 'matching'], [557, 720, 'open'], [855, 870, 'pre-open'], [870, 872, 'matching'], [872, 990, 'open']],
};
// Fixed-date national holidays (same date every year) + dates confirmed by PSX notices. Islamic-calendar holidays move every year and are
// NOT guessed: they come from PSX notices through the KV override key `psx_overrides` and from PSX's own live market state.
const PSX_FIXED_HOLIDAYS = ['02-05', '03-23', '05-01', '08-14', '11-09', '12-25'];
const PSX_NOTICED_CLOSED = ['2026-06-25', '2026-06-26', '2026-08-26'];
function psxPkt(ms) {
  const f = new Intl.DateTimeFormat('en-GB', { timeZone: PSX_TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', weekday: 'short', hourCycle: 'h23' });
  const o = {}; for (const p of f.formatToParts(new Date(ms))) o[p.type] = p.value;
  const dow = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 }[o.weekday];
  return { date: o.year + '-' + o.month + '-' + o.day, dow, min: (+o.hour) * 60 + (+o.minute), time: o.hour + ':' + o.minute };
}
function psxDateDow(d) { return new Date(d + 'T00:00:00Z').getUTCDay(); }
function psxAddDays(d, n) { return new Date(Date.parse(d + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10); }
function psxHm(t) { const m = /^(\d{1,2}):(\d{2})$/.exec(String(t)); return m && +m[1] < 24 && +m[2] < 60 ? (+m[1]) * 60 + (+m[2]) : null; }
const psxMinToHm = m => String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');
// overrides (KV `psx_overrides`): { closedDates:[YYYY-MM-DD], openDates:[YYYY-MM-DD], hours:[{ from, to, monThu:["HH:MM-HH:MM"], fri:["HH:MM-HH:MM","HH:MM-HH:MM"], note }] }
function psxCleanOverrides(raw) {
  const o = { closedDates: [], openDates: [], hours: [] };
  if (!raw || typeof raw !== 'object') return o;
  const dt = x => typeof x === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(x);
  if (Array.isArray(raw.closedDates)) o.closedDates = raw.closedDates.filter(dt);
  if (Array.isArray(raw.openDates)) o.openDates = raw.openDates.filter(dt);
  const win = arr => { const r = []; for (const w of (Array.isArray(arr) ? arr : [])) { const m = /^(\d{1,2}:\d{2})-(\d{1,2}:\d{2})$/.exec(String(w)); const a = m && psxHm(m[1]), b = m && psxHm(m[2]); if (m && a !== null && b !== null && a < b) r.push([a, b, 'open']); else return null; } return r.length ? r : null; };
  if (Array.isArray(raw.hours)) for (const h of raw.hours) {
    if (!h || !dt(h.from) || !dt(h.to) || h.from > h.to) continue;
    const mt = win(h.monThu), fr = win(h.fri);
    if (mt && fr) o.hours.push({ from: h.from, to: h.to, monThu: mt, fri: fr, note: String(h.note || '').slice(0, 80) });
  }
  return o;
}
async function psxLoadOverrides(env) { try { return psxCleanOverrides(JSON.parse((await env.LICENSE_KV.get('psx_overrides')) || 'null')); } catch (e) { return psxCleanOverrides(null); } }
function psxIsTradingDay(date, ov) {
  ov = ov || psxCleanOverrides(null);
  if (ov.openDates.includes(date)) return true;
  const dow = psxDateDow(date);
  if (dow === 0 || dow === 6) return false;
  if (ov.closedDates.includes(date) || PSX_NOTICED_CLOSED.includes(date) || PSX_FIXED_HOLIDAYS.includes(date.slice(5))) return false;
  return true;
}
function psxWindowsFor(date, ov) {
  ov = ov || psxCleanOverrides(null);
  const fri = psxDateDow(date) === 5;
  const h = ov.hours.find(x => date >= x.from && date <= x.to);
  if (h) return { windows: fri ? h.fri : h.monThu, note: h.note || 'special schedule' };
  return { windows: PSX_DAY_WINDOWS[fri ? 'fri' : 'monThu'], note: null };
}
const psxOpenWins = w => w.filter(x => x[2] === 'open');
// Pure schedule status for an instant. state is OPEN only inside an "open" window of a trading day.
function psxScheduleStatus(nowMs, ov) {
  const k = psxPkt(nowMs), trading = psxIsTradingDay(k.date, ov);
  const out = { state: 'CLOSED', phase: null, pktDate: k.date, pktTime: k.time, tradingDay: trading, special: null, nextChangeIso: null };
  const next = psxNextOpen(nowMs, ov);
  if (!trading) {
    out.phase = (k.dow === 0 || k.dow === 6) ? 'weekend' : 'holiday';
    out.nextChangeIso = next ? next.iso : null; out.next = next; return out;
  }
  const { windows, note } = psxWindowsFor(k.date, ov); out.special = note;
  const opens = psxOpenWins(windows), last = opens[opens.length - 1][1];
  const w = windows.find(x => k.min >= x[0] && k.min < x[1]);
  if (w && w[2] === 'open') { out.state = 'OPEN'; out.phase = 'open'; out.nextChangeIso = k.date + 'T' + psxMinToHm(w[1]) + ':00+05:00'; return out; }
  if (w) out.phase = w[2]; else if (k.min < windows[0][0]) out.phase = 'before-open'; else if (k.min >= last) out.phase = 'after-close'; else out.phase = 'between-sessions';
  out.next = next; out.nextChangeIso = next ? next.iso : null; return out;
}
function psxNextOpen(nowMs, ov) {
  const k = psxPkt(nowMs);
  for (let i = 0; i < 21; i++) {
    const d = psxAddDays(k.date, i);
    if (!psxIsTradingDay(d, ov)) continue;
    for (const w of psxOpenWins(psxWindowsFor(d, ov).windows)) if (i > 0 || w[0] > k.min) return { date: d, time: psxMinToHm(w[0]), iso: d + 'T' + psxMinToHm(w[0]) + ':00+05:00' };
  }
  return null;
}
// Final session minute of a trading date (for "has this session ended" decisions).
function psxLastCloseMin(date, ov) { const o = psxOpenWins(psxWindowsFor(date, ov).windows); return o[o.length - 1][1]; }
function psxFirstOpenMin(date, ov) { return psxOpenWins(psxWindowsFor(date, ov).windows)[0][0]; }
// Effective status = schedule, corrected by PSX's own regular-market state when that reading is fresh (special notices, halts, unannounced closures).
function psxEffectiveStatus(nowMs, ov, pstate) {
  const sch = psxScheduleStatus(nowMs, ov);
  let state = sch.state, phase = sch.phase, source = 'schedule';
  if (pstate && pstate.at && nowMs - pstate.at >= 0 && nowMs - pstate.at <= PSX_STATE_FRESH_MS && typeof pstate.value === 'string') {
    const v = pstate.value.trim().toUpperCase();
    if (v === 'OPEN') { if (state !== 'OPEN') { state = 'OPEN'; phase = 'open'; } source = 'psx-state'; }
    else if (/CLOS/.test(v)) { if (state === 'OPEN') { state = 'CLOSED'; phase = 'halted-or-closed'; } source = 'psx-state'; }
    else if (state === 'OPEN') { state = 'CLOSED'; phase = /PRE/.test(v) ? 'pre-open' : 'not-open'; source = 'psx-state'; }
  }
  return { state, phase, source, schedule: sch, pktDate: sch.pktDate, pktTime: sch.pktTime, special: sch.special, nextChangeIso: sch.nextChangeIso, next: sch.next || null };
}
// ── PSX page parsing (text based, independent of CSS class names) ──
function psxHtmlToText(html) {
  return String(html || '').replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, '\n')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&#?\w+;/g, ' ').replace(/[ \t\r\f]+/g, ' ').replace(/\n\s*/g, '\n').trim();
}
const psxNum = x => { const n = Number(String(x).replace(/,/g, '')); return isFinite(n) ? n : null; };
const PSX_MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
// Direction of the KSE100 move from the page's own header ticker markup (icon class), used only when the table text carries no sign.
function psxDirFromHtml(html) {
  const h = String(html || ''), i = h.indexOf('topIndices__item__name">KSE100<');
  if (i < 0) return null;
  let seg = h.slice(i, i + 600); const e = seg.indexOf('topIndices__item__name', 40); if (e > 0) seg = seg.slice(0, e);
  if (/down/i.test(seg)) return -1;
  if (/\bup\b|up-dir/i.test(seg)) return 1;
  return null;
}
function psxAsOf(txt) {
  const m = /As of\s+([A-Za-z]{3,9})\s+(\d{1,2}),\s+(\d{4})\s+(\d{1,2}):(\d{2})\s*(AM|PM)/.exec(txt);
  if (!m) return null;
  const mon = PSX_MONTHS[m[1].slice(0, 3).toLowerCase()]; if (!mon) return null;
  return { date: m[3] + '-' + String(mon).padStart(2, '0') + '-' + String(+m[2]).padStart(2, '0'), asOfMin: ((+m[4]) % 12 + (m[6].toUpperCase() === 'PM' ? 12 : 0)) * 60 + (+m[5]) };
}
// Two page layouts are understood; the first that yields a complete, KSE100-specific snapshot wins:
//  (a) home-page detail block: price, change, "As of", HIGH, LOW, VOLUME, PREVIOUS CLOSE (richer, has volume)
//  (b) /indices table row:     KSE100 | High | Low | Current | Change | % Change, with "As of" printed above the table (no volume; previous close = current - change)
function psxParsePage(html) {
  const t = psxHtmlToText(html);
  const out = { ok: false, error: null, state: null, snapshot: null, mode: null };
  const sm = /REGULAR\s+STATE\s+([A-Za-z][A-Za-z -]{1,14}?)\s+TRADES/.exec(t);
  if (sm) out.state = sm[1].trim().toUpperCase();
  const top = /KSE100\s+([\d,]+\.\d+)\s+[-+−▲▼]?\s*([\d,]+\.\d+)\s+\(\s*[-+−]?[\d.]+%\s*\)/.exec(t);
  const d = /([\d,]+\.\d+)\s+[-+−▲▼]?\s*([\d,]+\.\d+)\s+\(\s*[-+−]?([\d.]+)%\s*\)\s+As of\s+([A-Za-z]{3,9})\s+(\d{1,2}),\s+(\d{4})\s+(\d{1,2}):(\d{2})\s*(AM|PM)\s+HIGH\s+([\d,]+\.\d+)\s+LOW\s+([\d,]+\.\d+)\s+VOLUME\s+([\d,]+)\s+(?:1-YEAR CHANGE\s+[-+−]?[\d.]+%\s+YTD CHANGE\s+[-+−]?[\d.]+%\s+)?PREVIOUS CLOSE\s+([\d,]+\.\d+)/.exec(t);
  if (d && top) {
    const price = psxNum(d[1]);
    if (Math.abs(price - psxNum(top[1])) > 0.011) { out.error = 'detail-is-not-kse100'; return out; }   // the detail block must belong to KSE100
    const ao = psxAsOf('As of ' + d[4] + ' ' + d[5] + ', ' + d[6] + ' ' + d[7] + ':' + d[8] + ' ' + d[9]);
    if (!ao) { out.error = 'bad-date'; return out; }
    const wk = /52-WEEK RANGE\s+([\d,]+\.\d+)\s*[—–-]\s*([\d,]+\.\d+)/.exec(t);
    out.snapshot = { date: ao.date, asOfMin: ao.asOfMin, price, prev: psxNum(d[13]), printedChange: psxNum(d[2]), high: psxNum(d[10]), low: psxNum(d[11]), volume: psxNum(d[12]), wk52: wk ? [psxNum(wk[1]), psxNum(wk[2])] : null };
    out.ok = true; out.mode = 'detail'; return out;
  }
  const hdr = /Index\s+High\s+Low\s+Current\s+Change\s+%\s*Change/.exec(t);
  if (hdr) {
    const around = t.slice(Math.max(0, hdr.index - 400), hdr.index + 80);
    const ao = psxAsOf(around);
    const row = /KSE100\s+([\d,]+\.\d+)\s+([\d,]+\.\d+)\s+([\d,]+\.\d+)\s+([-+−▲▼]?)\s*([\d,]+\.\d+)\s+[-+−]?[\d.]+%/.exec(t.slice(hdr.index));
    if (!ao) { out.error = 'asof-not-found'; return out; }
    if (!row) { out.error = 'row-not-found'; return out; }
    let dir = /^[-−▼]$/.test(row[4]) ? -1 : /^[+▲]$/.test(row[4]) ? 1 : psxDirFromHtml(html);
    if (dir === null) { out.error = 'direction-unknown'; return out; }
    const price = psxNum(row[3]), mag = psxNum(row[5]);
    out.snapshot = { date: ao.date, asOfMin: ao.asOfMin, price, prev: Math.round((price - dir * mag) * 100) / 100, printedChange: mag, high: psxNum(row[1]), low: psxNum(row[2]), volume: null, wk52: null };
    out.ok = true; out.mode = 'table'; return out;
  }
  out.error = top ? 'detail-not-found' : 'index-not-found';
  return out;
}
// Strict validation: a snapshot that fails is never stored and never replaces valid data.
function psxValidateSnapshot(s, nowMs) {
  if (!s || typeof s !== 'object') return { ok: false, error: 'no-snapshot' };
  const inr = v => typeof v === 'number' && isFinite(v) && v >= PSX_INDEX_MIN && v <= PSX_INDEX_MAX;
  if (!inr(s.price) || !inr(s.prev)) return { ok: false, error: 'index-out-of-range' };
  if (Math.abs(s.price / s.prev - 1) > PSX_MAX_DAILY_MOVE) return { ok: false, error: 'implausible-move' };
  if (Math.abs(Math.abs(s.price - s.prev) - Math.abs(s.printedChange == null ? s.price - s.prev : s.printedChange)) > 0.06) return { ok: false, error: 'change-inconsistent' };
  if (!(typeof s.high === 'number' && typeof s.low === 'number' && s.high >= s.low && inr(s.high) && inr(s.low))) return { ok: false, error: 'bad-high-low' };
  if (s.price > s.high + 0.5 || s.price < s.low - 0.5) return { ok: false, error: 'price-outside-range' };
  if (!(s.volume === null || (typeof s.volume === 'number' && isFinite(s.volume) && s.volume >= 0 && s.volume < 1e12))) return { ok: false, error: 'bad-volume' };   // null = this PSX page does not publish volume
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s.date || '') || !(s.asOfMin >= 0 && s.asOfMin < 1440)) return { ok: false, error: 'bad-date' };
  const today = psxPkt(nowMs).date;
  if (s.date > today) return { ok: false, error: 'future-date' };
  if (s.date < psxAddDays(today, -400)) return { ok: false, error: 'ancient-date' };
  return { ok: true };
}
// ── merge: decides whether a validated snapshot becomes the stored session. Calendar rollover alone never changes anything. ──
function psxMergeSnapshot(state, snap, nowMs, ov, pstate) {
  const st = JSON.parse(JSON.stringify(state || {})); st.history = st.history || [];
  const latest = st.latest || null, k = psxPkt(nowMs);
  const eff = psxEffectiveStatus(nowMs, ov, pstate);
  const change = Math.round((snap.price - snap.prev) * 100) / 100;
  const sessionOver = snap.date < k.date || (snap.date === k.date && eff.state !== 'OPEN' && k.min >= psxLastCloseMin(snap.date, ov) && snap.asOfMin >= psxLastCloseMin(snap.date, ov) - 10);
  const rec = { date: snap.date, final: !!sessionOver && !(eff.state === 'OPEN' && snap.date === k.date), asOf: snap.date + 'T' + psxMinToHm(snap.asOfMin) + ':00+05:00',
    price: snap.price, change, changePct: Math.round(change / snap.prev * 10000) / 100, prev: snap.prev, high: snap.high, low: snap.low, volume: snap.volume === null || snap.volume === undefined ? null : Math.round(snap.volume),
    wk52: snap.wk52 || null, fetchedAt: new Date(nowMs).toISOString() };
  if (latest && snap.date < latest.date) return { state: st, action: 'ignored:older-trading-date' };
  if (!latest || snap.date > latest.date) {
    const traded = snap.volume > 0 || (snap.volume == null && (change !== 0 || snap.high !== snap.low));
    if (!traded) return { state: st, action: 'ignored:no-trading-yet' };      // a new date with no volume/movement is not a trading session
    if (latest) { st.history = [latest].concat(st.history.filter(h => h.date !== latest.date)).slice(0, PSX_HISTORY_MAX); }
    st.latest = rec; return { state: st, action: 'stored:new-trading-date' };
  }
  if (latest.final && !rec.final) return { state: st, action: 'ignored:keep-final' };
  if (rec.asOf < latest.asOf) return { state: st, action: 'ignored:not-newer' };
  if (rec.volume !== null && latest.volume !== null && rec.volume < latest.volume) return { state: st, action: 'ignored:volume-regressed' };
  if (rec.asOf === latest.asOf && rec.final === latest.final) return { state: st, action: 'unchanged' };
  st.latest = rec; return { state: st, action: rec.final && !latest.final ? 'stored:finalised' : 'stored:updated' };
}
async function psxFetchPage(fetchFn) {
  const H = { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    'Accept': 'text/html,application/xhtml+xml', 'Accept-Language': 'en-US,en;q=0.5', 'Referer': 'https://dps.psx.com.pk/', 'Cache-Control': 'no-cache' };
  let last = 'fetch', state = null;
  for (const u of ['https://dps.psx.com.pk/', 'https://dps.psx.com.pk/indices']) {
    try {
      const r = await fetchFn(u, { headers: H, signal: AbortSignal.timeout(8000) });
      if (!r.ok) { last = 'http-' + r.status; continue; }
      const p = psxParsePage(await r.text());
      if (p.state && !state) state = p.state;
      if (p.ok) { p.state = p.state || state; return p; }
      last = p.error || 'parse';
    } catch (e) { last = 'network'; }
  }
  return { ok: false, error: last, state, snapshot: null };
}
async function psxRefresh(env, opts) {
  const o = opts || {}, fetchFn = o.fetchFn || fetch, nowMs = o.nowMs || Date.now(), kv = env.LICENSE_KV;
  const ov = o.overrides || await psxLoadOverrides(env);
  let st = JSON.parse((await kv.get('psx_session')) || '{}'); st.status = st.status || {};
  const eff0 = psxEffectiveStatus(nowMs, ov, st.pstate), gap = eff0.state === 'OPEN' ? PSX_REFRESH_OPEN_MS : PSX_REFRESH_CLOSED_MS;
  if (!o.force && st.status.lastAttempt && nowMs - st.status.lastAttempt < gap) return { skipped: 'throttled' };
  st.status.lastAttempt = nowMs;
  const page = await psxFetchPage(fetchFn);
  let result = { ok: false, action: null };
  if (page.ok) {
    if (page.state) st.pstate = { value: page.state, at: nowMs };
    const v = psxValidateSnapshot(page.snapshot, nowMs);
    if (v.ok) {
      const m = psxMergeSnapshot(st, page.snapshot, nowMs, ov, st.pstate);
      st.latest = m.state.latest; st.history = m.state.history; st.status.lastSuccess = nowMs; st.status.error = null; st.status.failures = 0; st.status.lastAction = m.action;
      result = { ok: true, action: m.action };
    } else { st.status.error = 'invalid:' + v.error; st.status.failures = (st.status.failures || 0) + 1; result = { ok: false, error: v.error }; }
  } else { if (page.state) st.pstate = { value: page.state, at: nowMs }; st.status.error = page.error || 'fetch'; st.status.failures = (st.status.failures || 0) + 1; result = { ok: false, error: st.status.error }; }
  await kv.put('psx_session', JSON.stringify(st), { expirationTtl: 86400 * 400 });   // only valid data was merged; failure never clears stored sessions
  return result;
}
// Public, fixed-vocabulary error classification (no URLs, status numbers or exception text).
function psxErrorKind(e) {
  e = String(e || '');
  if (/^http-4/.test(e)) return 'http-4xx'; if (/^http-5/.test(e)) return 'http-5xx'; if (/^http/.test(e)) return 'http';
  if (e === 'network') return 'network'; if (/^invalid:/.test(e)) return 'invalid-data';
  if (/^(index-not-found|detail-not-found|detail-is-not-kse100|asof-not-found|row-not-found|direction-unknown|bad-date)$/.test(e)) return 'parse:' + e;
  return 'other';
}
function psxSessionPayload(st, nowMs, ov) {
  st = st || {};
  const eff = psxEffectiveStatus(nowMs, ov, st.pstate), l = st.latest || null, k = psxPkt(nowMs);
  const live = !!(l && eff.state === 'OPEN' && l.date === k.date && !l.final);
  const label = eff.state === 'OPEN' ? 'MARKET OPEN' : 'MARKET CLOSED';
  const phaseText = { open: 'Trading session in progress', 'pre-open': 'Pre-open (no matching yet)', matching: 'Order matching break', 'before-open': 'Before the session opens', 'after-close': 'Session ended', 'between-sessions': 'Between Friday sessions', weekend: 'Weekend', holiday: 'Exchange holiday', 'halted-or-closed': 'Closed per PSX market state', 'not-open': 'Not open' }[eff.phase] || '';
  return {
    ok: true, symbol: 'KSE100', unit: 'index points',
    status: { state: eff.state, label, phase: eff.phase, phaseText, source: eff.source, special: eff.special, pktDate: k.date, pktTime: k.time, timezone: PSX_TZ,
      nextChangeAt: eff.nextChangeIso, nextOpen: eff.next ? { date: eff.next.date, time: eff.next.time } : null },
    display: l ? { kind: live ? 'live' : 'last-session', tradingDate: l.date, final: !!l.final, asOf: l.asOf, price: l.price, change: l.change, changePct: l.changePct, prev: l.prev,
      high: l.high, low: l.low, volume: l.volume, wk52: l.wk52 || null, fetchedAt: l.fetchedAt } : null,
    history: (st.history || []).slice(0, 5).map(h => ({ tradingDate: h.date, final: !!h.final, price: h.price, change: h.change, changePct: h.changePct, high: h.high, low: h.low, volume: h.volume })),
    notice: 'KSE-100 results are keyed by the exchange trading date. When the market is closed the last completed session is shown unchanged; it is never reset at midnight and never labelled live. PSX data is delayed by about 5 minutes.',
    source: 'Pakistan Stock Exchange data portal (dps.psx.com.pk); hours from the PSX Designated Time Schedule',
    health: { lastSuccess: (st.status && st.status.lastSuccess) || null, lastAttempt: (st.status && st.status.lastAttempt) || null, sourceError: st.status && st.status.error ? 'source temporarily unavailable' : null,
      errorKind: st.status && st.status.error ? psxErrorKind(st.status.error) : null, lastAction: (st.status && st.status.lastAction) || null }
  };
}
// ==== PSX_SESSION END ====

// ==== KSE30_SESSION BEGIN — KSE-30 session persistence. Reuses the KSE-100 merge/status helpers read-only; own KV key, own parser, own range check. ====
// Source: the same PSX /indices table row (KSE30 | High | Low | Current | Change | % Change). The table prints no volume and no previous close, so
// previous close = current - signed change (the direction must be explicit; it is never guessed). KSE-100 values are never substituted.
const KSE30_INDEX_MIN = 10000, KSE30_INDEX_MAX = 120000;   // well below the KSE-100 level, so a KSE-100 value can never pass as KSE-30
function kse30DirFromHtml(html) {
  const h = String(html || ''), i = h.indexOf('topIndices__item__name">KSE30<');
  if (i < 0) return null;
  let seg = h.slice(i, i + 600); const e = seg.indexOf('topIndices__item__name', 40); if (e > 0) seg = seg.slice(0, e);
  if (/down/i.test(seg)) return -1;
  if (/\bup\b|up-dir/i.test(seg)) return 1;
  return null;
}
function kse30ParsePage(html) {
  const t = psxHtmlToText(html);
  const out = { ok: false, error: null, snapshot: null };
  const hdr = /Index\s+High\s+Low\s+Current\s+Change\s+%\s*Change/.exec(t);
  if (!hdr) { out.error = 'index-not-found'; return out; }
  const ao = psxAsOf(t.slice(Math.max(0, hdr.index - 400), hdr.index + 80));
  if (!ao) { out.error = 'asof-not-found'; return out; }
  const row = /(?:^|\s)KSE30\s+([\d,]+\.\d+)\s+([\d,]+\.\d+)\s+([\d,]+\.\d+)\s+([-+−▲▼]?)\s*([\d,]+\.\d+)\s+([-+−▲▼]?)\s*([\d.]+)%/.exec(t.slice(hdr.index));
  if (!row) { out.error = 'row-not-found'; return out; }
  const price = psxNum(row[3]), mag = psxNum(row[5]), pct = psxNum(row[7]);
  const neg = /^[-−▼]$/.test(row[4]) || /^[-−▼]$/.test(row[6]), pos = /^[+▲]$/.test(row[4]) || /^[+▲]$/.test(row[6]);
  let dir = neg ? -1 : pos ? 1 : (mag === 0 ? 0 : kse30DirFromHtml(html));
  if (dir === null) { out.error = 'direction-unknown'; return out; }
  out.snapshot = { date: ao.date, asOfMin: ao.asOfMin, price, prev: Math.round((price - dir * mag) * 100) / 100, printedChange: mag, printedPct: pct, high: psxNum(row[1]), low: psxNum(row[2]), volume: null, wk52: null };
  out.ok = true; return out;
}
function kse30ValidateSnapshot(s, nowMs) {
  if (!s || typeof s !== 'object') return { ok: false, error: 'no-snapshot' };
  const inr = v => typeof v === 'number' && isFinite(v) && v >= KSE30_INDEX_MIN && v <= KSE30_INDEX_MAX;
  if (!inr(s.price) || !inr(s.prev)) return { ok: false, error: 'index-out-of-range' };
  if (Math.abs(s.price / s.prev - 1) > PSX_MAX_DAILY_MOVE) return { ok: false, error: 'implausible-move' };
  if (Math.abs(Math.abs(s.price - s.prev) - s.printedChange) > 0.06) return { ok: false, error: 'change-inconsistent' };
  if (typeof s.printedPct === 'number' && Math.abs(Math.abs(s.price - s.prev) / s.prev * 100 - s.printedPct) > 0.02) return { ok: false, error: 'pct-inconsistent' };
  if (!(typeof s.high === 'number' && typeof s.low === 'number' && s.high >= s.low && inr(s.high) && inr(s.low))) return { ok: false, error: 'bad-high-low' };
  if (s.price > s.high + 0.5 || s.price < s.low - 0.5) return { ok: false, error: 'price-outside-range' };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s.date || '') || !(s.asOfMin >= 0 && s.asOfMin < 1440)) return { ok: false, error: 'bad-date' };
  const today = psxPkt(nowMs).date;
  if (s.date > today) return { ok: false, error: 'future-date' };
  if (s.date < psxAddDays(today, -400)) return { ok: false, error: 'ancient-date' };
  return { ok: true };
}
async function kse30Refresh(env, opts) {
  const o = opts || {}, fetchFn = o.fetchFn || fetch, nowMs = o.nowMs || Date.now(), kv = env.LICENSE_KV;
  const ov = o.overrides || await psxLoadOverrides(env);
  let main = {}; try { main = JSON.parse((await kv.get('psx_session')) || '{}'); } catch (e) { main = {}; }       // read-only: market state only
  let st = JSON.parse((await kv.get('psx_kse30')) || '{}'); st.status = st.status || {};
  const eff0 = psxEffectiveStatus(nowMs, ov, main.pstate), gap = eff0.state === 'OPEN' ? PSX_REFRESH_OPEN_MS : PSX_REFRESH_CLOSED_MS;
  if (!o.force && st.status.lastAttempt && nowMs - st.status.lastAttempt < gap) return { skipped: 'throttled' };
  st.status.lastAttempt = nowMs;
  let page = { ok: false, error: 'fetch' };
  try {
    const r = await fetchFn('https://dps.psx.com.pk/indices', { headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36', 'Accept': 'text/html,application/xhtml+xml', 'Accept-Language': 'en-US,en;q=0.5', 'Referer': 'https://dps.psx.com.pk/', 'Cache-Control': 'no-cache' }, signal: AbortSignal.timeout(8000) });
    page = r.ok ? kse30ParsePage(await r.text()) : { ok: false, error: 'http-' + r.status };
  } catch (e) { page = { ok: false, error: 'network' }; }
  let result = { ok: false, action: null };
  if (page.ok) {
    const v = kse30ValidateSnapshot(page.snapshot, nowMs);
    if (v.ok) {
      const m = psxMergeSnapshot(st, page.snapshot, nowMs, ov, main.pstate);
      st.latest = m.state.latest; st.history = m.state.history; st.status.lastSuccess = nowMs; st.status.error = null; st.status.failures = 0; st.status.lastAction = m.action;
      result = { ok: true, action: m.action };
    } else { st.status.error = 'invalid:' + v.error; st.status.failures = (st.status.failures || 0) + 1; result = { ok: false, error: v.error }; }
  } else { st.status.error = page.error || 'fetch'; st.status.failures = (st.status.failures || 0) + 1; result = { ok: false, error: st.status.error }; }
  await kv.put('psx_kse30', JSON.stringify(st), { expirationTtl: 86400 * 400 });   // failures never clear stored sessions
  return result;
}
function kse30SessionPayload(st, nowMs, ov, pstate) {
  const p = psxSessionPayload(Object.assign({}, st || {}, { pstate: pstate }), nowMs, ov);
  p.symbol = 'KSE30';
  if (p.display) p.display.volume = null;
  p.history = (p.history || []).map(h => Object.assign({}, h, { volume: null }));
  p.notice = 'KSE-30 results come from the same PSX indices table as KSE-100, keyed by the exchange trading date. Previous close = current index minus the printed signed change. The table publishes no volume. Market OPEN/CLOSED status is reported separately.';
  return p;
}
// ==== KSE30_SESSION END ====

// ==== DATABANK_DATA BEGIN ====
const DB_SHEET_ID = '1K6fgKlTO3gxrc6G1id9OVQv8MCglgbiQ2vIxCnIEYZo';
const DB_TABS = ['Solar Sites', 'Electrical Contractors', 'Industrial Automation', 'Electronics Repair'];
function dbParseCsv(t) {
  const rows = []; let row = [], f = '', q = false;
  for (let i = 0, n = t.length; i < n; i++) {
    const c = t.charCodeAt(i);
    if (q) { if (c === 34) { if (t.charCodeAt(i + 1) === 34) { f += '"'; i++; } else q = false; } else f += t[i]; }
    else if (c === 34) q = true;
    else if (c === 44) { row.push(f); f = ''; }
    else if (c === 10) { row.push(f); rows.push(row); row = []; f = ''; }
    else if (c !== 13) f += t[i];
  }
  if (f !== '' || row.length) { row.push(f); rows.push(row); }
  return rows;
}
function dbRowsToObjects(csv) {
  const rows = dbParseCsv(csv); if (!rows.length) return [];
  const head = rows[0].map((h) => String(h).trim()), out = [];
  for (let r = 1; r < rows.length; r++) {
    const o = {}; let any = false;
    for (let c = 0; c < head.length; c++) { if (!head[c]) continue; const v = rows[r][c] === undefined ? '' : rows[r][c]; if (v !== '') any = true; o[head[c]] = v; }
    if (any) out.push(o);
  }
  return out;
}
async function databankData(request, ctx) {
  const H = { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=60', 'Access-Control-Allow-Origin': '*' };
  const key = new Request('https://getoutreachnest.com/__cache/databank-data-v1');
  try { const hit = await caches.default.match(key); if (hit) return hit; } catch (e) {}
  try {
    const parts = await Promise.all(DB_TABS.map(async (tab) => {
      const r = await fetch('https://docs.google.com/spreadsheets/d/' + DB_SHEET_ID + '/gviz/tq?tqx=out:csv&sheet=' + encodeURIComponent(tab), { headers: { 'Accept': 'text/csv' } });
      if (!r.ok) throw new Error(tab + ': HTTP ' + r.status);
      const t = await r.text();
      if (/^\s*<(!doctype|html)/i.test(t)) throw new Error(tab + ': not CSV');
      return [tab, dbRowsToObjects(t)];
    }));
    const body = {}; for (const [tab, rows] of parts) body[tab] = rows;
    const resp = new Response(JSON.stringify(body), { status: 200, headers: Object.assign({}, H, { 'Cache-Control': 'public, max-age=300' }) });
    try { ctx.waitUntil(caches.default.put(key, resp.clone())); } catch (e) {}
    return resp;
  } catch (e) {
    return new Response(JSON.stringify({ error: 'Data Bank source unavailable', detail: String(e && e.message || e).slice(0, 120) }), { status: 502, headers: Object.assign({}, H, { 'Cache-Control': 'no-store' }) });
  }
}
// ==== DATABANK_DATA END ====

// ==== APP_SETTINGS BEGIN ====
// GET /api/app-settings — read-only feed for the OutreachNest Finder Windows app (replaces its direct raw-GitHub read of the PRIVATE settings repo).
// SECURITY: explicit allowlist only. The settings file is never returned whole; admin_password_hash, any credential, token or unknown key is dropped.
// The private repo is read server-side with the read-only Worker secret SETTINGS_GITHUB_TOKEN, which never leaves the Worker.
const APP_SETTINGS_PLAN_CODES = ["trial7", "monthly", "halfyear", "annual"];
const APP_SETTINGS_PLAN_FIELDS = { name: "s", duration: "s", price: "s", days: "i" };
const APP_SETTINGS_PAYMENT_FIELDS = ["account_title", "bank_name", "iban", "account_no", "branch_code", "jazzcash_number", "jazzcash_name", "whatsapp", "email", "website"];
const APP_SETTINGS_RL_MAX_PER_HOUR = 30;
const APP_SETTINGS_CACHE_SECONDS = 300;
function appSettingsStr(v, max) {
  if (typeof v !== "string") return null;
  const s = v.trim();
  return s.length > 0 && s.length <= max ? s : null;
}
// Pure: raw settings object -> allowlisted public object, or null when nothing valid remains.
function appSettingsSanitize(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const out = { schema: 1 };
  const plans = {};
  const rp = raw.plans && typeof raw.plans === "object" && !Array.isArray(raw.plans) ? raw.plans : {};
  for (const code of APP_SETTINGS_PLAN_CODES) {
    const p = rp[code];
    if (!p || typeof p !== "object" || Array.isArray(p)) continue;
    const o = {};
    for (const f of Object.keys(APP_SETTINGS_PLAN_FIELDS)) {
      if (APP_SETTINGS_PLAN_FIELDS[f] === "i") {
        const d = typeof p[f] === "number" ? p[f] : (typeof p[f] === "string" && /^\d{1,4}$/.test(p[f].trim()) ? parseInt(p[f], 10) : NaN);
        if (Number.isInteger(d) && d >= 1 && d <= 3650) o[f] = d;
      } else {
        const s = appSettingsStr(p[f], 60);
        if (s !== null) o[f] = s;
      }
    }
    if (Object.keys(o).length) plans[code] = o;
  }
  if (Object.keys(plans).length) out.plans = plans;
  const pay = {};
  const rpay = raw.payment && typeof raw.payment === "object" && !Array.isArray(raw.payment) ? raw.payment : {};
  for (const f of APP_SETTINGS_PAYMENT_FIELDS) {
    const s = appSettingsStr(rpay[f], 120);
    if (s === null) continue;
    if (f === "website" && !/^https:\/\/[A-Za-z0-9.-]+(\/[^\s]*)?$/.test(s)) continue;
    if (f === "email" && !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(s)) continue;
    pay[f] = s;
  }
  if (Object.keys(pay).length) out.payment = pay;
  const disc = appSettingsStr(raw.annual_discount_label, 40);
  if (disc !== null) out.annual_discount_label = disc;
  return (out.plans || out.payment || out.annual_discount_label) ? out : null;
}
function appSettingsJson(obj, status, extra) {
  return new Response(JSON.stringify(obj), { status: status || 200, headers: Object.assign({
    "Content-Type": "application/json; charset=UTF-8",
    "X-Content-Type-Options": "nosniff",
    "Cache-Control": status && status !== 200 ? "no-store" : "public, max-age=" + APP_SETTINGS_CACHE_SECONDS,
  }, extra || {}) });
}
async function appSettingsRoute(request, env, ctx) {
  if (request.method !== "GET") return appSettingsJson({ error: "method_not_allowed" }, 405, { "Allow": "GET" });
  // Rate limit per IP per hour (best effort; fails open if KV is unreachable).
  try {
    const ip = request.headers.get("CF-Connecting-IP") || "unknown";
    const rlKey = "rl:appsettings:" + ip + ":" + Math.floor(Date.now() / 3600000);
    const cur = parseInt((await env.LICENSE_KV.get(rlKey)) || "0", 10);
    if (cur >= APP_SETTINGS_RL_MAX_PER_HOUR) return appSettingsJson({ error: "rate_limited" }, 429, { "Retry-After": "3600" });
    await env.LICENSE_KV.put(rlKey, String(cur + 1), { expirationTtl: 3600 });
  } catch (e) { /* fail open */ }
  // Edge cache of the already-sanitized public response only.
  const cache = (typeof caches !== "undefined" && caches.default) ? caches.default : null;
  const cacheKey = new Request("https://getoutreachnest.com/api/app-settings");
  try { const hit = cache && await cache.match(cacheKey); if (hit) return hit; } catch (e) { /* ignore */ }
  if (!env.SETTINGS_GITHUB_TOKEN) return appSettingsJson({ error: "settings_unavailable" }, 503);
  let raw = null;
  try {
    const resp = await fetch(ADMIN_SETTINGS_API_URL, { headers: {
      "Authorization": "Bearer " + env.SETTINGS_GITHUB_TOKEN,
      "Accept": "application/vnd.github.raw+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "OutreachNest-Worker/1.0",
    } });
    if (resp.ok) { const txt = await resp.text(); if (txt.length <= 65536) raw = JSON.parse(txt); }
  } catch (e) { raw = null; }
  const clean = appSettingsSanitize(raw);
  if (!clean) return appSettingsJson({ error: "settings_unavailable" }, 503);
  const out = appSettingsJson(clean, 200);
  try { if (cache && ctx && ctx.waitUntil) ctx.waitUntil(cache.put(cacheKey, out.clone())); } catch (e) { /* ignore */ }
  return out;
}
// ==== APP_SETTINGS END ====

// ==== SECURITY_HEADERS BEGIN ====
// Conservative response headers added to every response that does not already set them (no CSP: pages rely on inline scripts + third-party widgets).
const SEC_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'X-Frame-Options': 'SAMEORIGIN',
  'Strict-Transport-Security': 'max-age=15552000',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=()'
};
function withSecurityHeaders(resp) {
  try {
    if (!resp || resp.status === 101 || resp.webSocket) return resp;
    const r = new Response(resp.body, resp);
    for (const k in SEC_HEADERS) if (!r.headers.has(k)) r.headers.set(k, SEC_HEADERS[k]);
    return r;
  } catch (e) { return resp; }
}
// Returns the canonical URL for a page request, or null when no redirect is needed.
function canonicalPageUrl(url, method) {
  if (method !== "GET" && method !== "HEAD") return null;
  if (url.hostname !== "getoutreachnest.com" && url.hostname !== "www.getoutreachnest.com") return null;
  // API, licensing, activation and signed-in tool pages keep their existing behaviour.
  if (/^\/+(api|activate|admin|databank|databank-admin|dashboard|ogra-monitor|outreachnest_activate_indexable)(\/|$)/.test(url.pathname)) return null;
  const PAGE_ALIASES = {
    "/index.html": "/",
    "/about.html": "/about",
    "/blog.html": "/blog",
    "/services.html": "/services",
    "/niches.html": "/niches",
    "/contact.html": "/contact",
    "/download.html": "/download",
    "/market.html": "/market",
    "/marketplace.html": "/marketplace",
    "/solar-calculator.html": "/solar-calculator",
    "/blog/electrical-contractor-lead-generation": "/blog/b2b-lead-generation-electrical-contractors",
  };
  const articlePath = (slug) =>
    "/blog/" + (Object.hasOwn(SLUG_REDIRECTS, slug) ? SLUG_REDIRECTS[slug] : slug);
  let path = url.pathname;
  let search = url.search;
  if (path !== "/") path = path.replace(/\/+$/, "") || "/";
  if (path === "/post" || path === "/post.html") {
    const slug = url.searchParams.get("p");
    // A value that is not a slug must end in a 404, never on another page.
    path = !slug ? "/blog" : /^[a-z0-9][a-z0-9-]{2,100}$/.test(slug) ? articlePath(slug) : "/blog/not-found";
    search = "";
  }
  const article = path.match(/^\/blog\/([a-z0-9][a-z0-9-]{2,100})$/);
  if (article) path = articlePath(article[1]);
  if (path === "/index.html") search = "";
  if (Object.hasOwn(PAGE_ALIASES, path)) path = PAGE_ALIASES[path];
  if (path === "/8443") { path = "/"; search = ""; }
  if (path === "/" && ["ref", "via", "utm_source"].some((k) => url.searchParams.has(k))) search = "";
  const target = new URL("https://getoutreachnest.com");
  target.pathname = path;
  target.search = search;
  const current = new URL(url.href);
  return target.href === current.href ? null : target.href;
}

export default {
  async fetch(request, env, ctx) { return withSecurityHeaders(await __siteWorker.fetch(request, env, ctx)); },
  scheduled(event, env, ctx) { return __siteWorker.scheduled(event, env, ctx); }
};
// ==== SECURITY_HEADERS END ====
