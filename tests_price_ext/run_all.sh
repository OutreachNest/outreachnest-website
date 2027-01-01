#!/bin/sh
# Reproducible test run. Usage (from anywhere inside a checkout that contains the patched files):
#     sh tests_price_ext/run_all.sh
# Requires: git (with commit 3d70222 present, i.e. not a shallow clone that lacks it) and Node 18+.
# Creates its own temporary copies of the base Worker (git commit 3d70222 = production main, Worker 73f02e25) and the patched Worker; no pre-existing
# /tmp files are used. Optional override of the base commit: BASE_COMMIT=<sha> sh tests_price_ext/run_all.sh
set -eu
HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/.." && pwd)"
# HEAD_COMMIT = the last production commit before Phase A (comparison baseline for the byte-identity checks)
BASE_COMMIT="${BASE_COMMIT:-14efd61}"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT INT TERM
git -C "$ROOT" cat-file -e "$BASE_COMMIT^{commit}" 2>/dev/null || { echo "ERROR: base commit $BASE_COMMIT not found in this checkout (run: git fetch --unshallow)"; exit 2; }
git -C "$ROOT" show "$BASE_COMMIT:_worker.js" > "$TMP/base_worker.mjs"
cp "$ROOT/_worker.js" "$TMP/patched_worker.mjs"
git -C "$ROOT" show "${HEAD_COMMIT:-7cf416f}:_worker.js" > "$TMP/head_worker.mjs"
git -C "$ROOT" show "$BASE_COMMIT:market.html" > "$TMP/base_market.html"
cp "$ROOT/market.html" "$TMP/patched_market.html"
git -C "$ROOT" show "${HEAD_COMMIT:-7cf416f}:market.html" > "$TMP/head_market.html"
echo "base   : $BASE_COMMIT  _worker.js sha256 $(sha256sum "$TMP/base_worker.mjs" | cut -c1-16)..."
echo "patched: working tree _worker.js sha256 $(sha256sum "$TMP/patched_worker.mjs" | cut -c1-16)..."
export PHASEA_BASE="${HEAD_COMMIT:-7cf416f}"
export HEAD_WORKER="$TMP/head_worker.mjs" BASE_WORKER="$TMP/base_worker.mjs" PATCHED_WORKER="$TMP/patched_worker.mjs" BASE_MARKET="$TMP/base_market.html" PATCHED_MARKET="$TMP/patched_market.html" HEAD_MARKET="$TMP/head_market.html"
cd "$HERE"
node test_unit.mjs
node test_appsscript.mjs
node test_worker_integration.mjs
node test_brent_reliability.mjs
node test_brent_sheet_first.mjs
node test_solar_market.mjs
node test_brent_ui.mjs
node test_brent_history.mjs
node test_brent_display.mjs
node test_market_colors.mjs
node test_solar_irradiation.mjs
node test_psx_session.mjs
node test_kse30_ticker.mjs
node test_solar_equipment.mjs
node test_solar_admin_security.mjs
node test_solar_entry_point.mjs
node test_market_three_fixes.mjs
node test_solar_public_filter.mjs
node test_solar_delete_list_display.mjs   # real headless Chrome (SKIPPED non-zero if Playwright/Chrome missing)
node test_verifier_helper.mjs
node test_solar_editor_browser.mjs   # real headless Chrome; exits non-zero (SKIPPED) if Playwright/Chrome/openssl are missing, unless ALLOW_BROWSER_SKIP=1
node test_fuel_effective_guard.mjs
node test_ogra_monitor.mjs
node test_security_hardening.mjs
node test_databank_data.mjs
node test_solar_phase1b.mjs
node test_solar_end_to_end.mjs
node test_solar_phase1b_recovery.mjs
node test_solar_selftest_smoke.mjs
node test_solar_price_manager.mjs
node test_solar_safety.mjs
node test_solar_manager_browser.mjs   # real headless Chrome
node test_solar_delete_refresh.mjs   # real headless Chrome
node test_seo_page_schema.mjs
node test_marketplace_wording.mjs
node test_posts_single_source.mjs
node test_seo_redirects.mjs
node test_seo_soft404.mjs
node test_seo_single_hop.mjs
node test_article_cache_key.mjs
node test_cache_policy.mjs
node test_posts_cache_bust.mjs
node test_psx_refresh.mjs
echo "ALL SUITES PASSED"
