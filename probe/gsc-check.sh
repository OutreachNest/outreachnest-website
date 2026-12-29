#!/usr/bin/env bash
# Read-only GET of the Search Console URLs: every redirect hop, final status, canonical, robots meta.
GB='Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)'
while read -r group url; do
  u=$url; chain=""; hops=0; code=000
  while :; do
    out=$(curl -sS -m 25 -A "$GB" -o /tmp/body -w '%{http_code} %{redirect_url}' "$u" 2>/dev/null) || { code=ERR; break; }
    code=${out%% *}; next=${out#* }
    chain="$chain$code>"
    [[ $code == 3* && -n $next && $hops -lt 10 ]] || break
    u=$next; hops=$((hops+1))
  done
  can=$(grep -aoiE '<link[^>]*rel="canonical"[^>]*>' /tmp/body 2>/dev/null | head -1 | sed -E 's/.*href="([^"]*)".*/\1/')
  rob=$(grep -aoiE '<meta[^>]*name="robots"[^>]*>' /tmp/body 2>/dev/null | head -1 | sed -E 's/.*content="([^"]*)".*/\1/')
  echo "ROW|$group|$url|${chain%>}|$hops|$u|$can|$rob"
  rm -f /tmp/body; sleep 1
done < probe/gsc-urls.txt
