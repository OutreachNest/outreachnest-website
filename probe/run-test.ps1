# QA for probe/Test-EiaKey.ps1. Dummy keys only.
$ErrorActionPreference = 'Stop'
$src = (Get-Content -Raw probe/Test-EiaKey.ps1).Replace("`r`n", "`n")
$real = 'https://api.eia.gov/v2/petroleum/pri/spt/data/'
$global:dummy = 'Z' * 40
$fails = New-Object Collections.ArrayList
$lines = New-Object Collections.ArrayList
function Note($name, $ok, $info) { [void]$lines.Add("$name=$(if($ok){'ok'}else{'FAIL'}) $info"); if (-not $ok) { [void]$fails.Add($name) } }
$sha = [BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash([Text.Encoding]::UTF8.GetBytes($src))).Replace('-','').ToLower()

# static inspection
$urls = @([regex]::Matches($src, 'https?://[^''"\s)]+') | ForEach-Object { $_.Value })
Note 'static-url' ($urls.Count -eq 1 -and $urls[0] -eq $real) ($urls -join ',')
Note 'static-nowrite' ($src -notmatch 'Out-File|Set-Content|Add-Content|Export-|Start-Transcript|Invoke-WebRequest|Invoke-RestMethod|Invoke-Expression|WriteAll|> ') ''
Note 'static-output' (([regex]::Matches($src, 'Write-')).Count -eq 1) ''
Note 'static-hidden' (([regex]::Matches($src, 'Read-Host')).Count -eq 1 -and $src -match 'Read-Host -AsSecureString') ''

$log = Join-Path $env:RUNNER_TEMP 'requests.log'
Set-Content $log ''
$job = Start-Job -ArgumentList $log -ScriptBlock {
  param($log)
  $l = New-Object Net.HttpListener; $l.Prefixes.Add('http://127.0.0.1:8765/'); $l.Start()
  while ($true) {
    $c = $l.GetContext(); $u = $c.Request.RawUrl
    Add-Content $log $u
    $s = $u.Split('/')[1]; $ctl = $u.Contains('not-a-real-key')
    $st = 403; $ct = 'application/json'; $b = '{"error":{"code":"API_KEY_INVALID"}}'
    if ($s -eq 'ready') { $st = 200 }
    elseif ($s -eq 'htmlall' -or (-not $ctl -and $s -eq 'blocked')) { $ct = 'text/html'; $b = "<html>denied $u</html>" }
    elseif (-not $ctl) {
      if ($s -eq 'data') { $st = 200; $b = '{"response":{"data":[{"period":"2026-12-28","value":"88.09"}]},"request":{"params":{"api_key":"' + ('Z' * 40) + '"}}}' }
      elseif ($s -eq 'empty') { $st = 200; $b = '{"response":{"data":[]}}' }
      elseif ($s -eq 'server') { $st = 500; $b = '{"error":"x"}' }
      elseif ($s -eq 'garbage') { $st = 200; $b = "not json $u" }
      elseif ($s -eq 'ratelimit') { $st = 429; $b = '{"error":{"code":"OVER_RATE_LIMIT"}}' }
      elseif ($s -eq 'redirect') { $st = 302; $c.Response.RedirectLocation = 'http://127.0.0.1:8765/elsewhere/' }
    }
    $bytes = [Text.Encoding]::UTF8.GetBytes($b)
    $c.Response.StatusCode = $st; $c.Response.ContentType = $ct
    $c.Response.OutputStream.Write($bytes, 0, $bytes.Length); $c.Response.Close()
  }
}
$up = $false
foreach ($i in 1..60) { try { [void][Net.WebRequest]::Create('http://127.0.0.1:8765/ready/').GetResponse(); $up = $true; break } catch { Start-Sleep -Milliseconds 500 } }
if (-not $up) { throw 'listener did not start' }

$global:inputs = @(); $global:prompts = 0
function global:Read-Host { param([switch]$AsSecureString, [Parameter(Position=0)]$Prompt)
  $v = $global:inputs[[Math]::Min($global:prompts, $global:inputs.Count - 1)]; $global:prompts++
  $s = New-Object Security.SecureString; foreach ($ch in $v.ToCharArray()) { $s.AppendChar($ch) }; return $s }

function Case($name, $code, $expect, $in, $wantPrompts) {
  $global:inputs = $in; $global:prompts = 0; $global:Error.Clear()
  $t = Join-Path $env:RUNNER_TEMP "$name.txt"
  Start-Transcript -Path $t | Out-Null
  $out = @(& ([scriptblock]::Create($code)) *>&1 | ForEach-Object { "$_" })
  Stop-Transcript | Out-Null
  $kept = ($global:Error | ForEach-Object { "$_ $($_.Exception.Message) $($_.TargetObject)" } | Out-String)
  $leak = ($out -join "`n").Contains($global:dummy) -or $kept.Contains($global:dummy) -or (Get-Content -Raw $t).Contains($global:dummy)
  $ok = $out.Count -eq 1 -and $out[0] -ceq "RESULT: $expect" -and -not $leak -and $global:prompts -eq $wantPrompts
  Note $name $ok "[$($out -join ' / ')] prompts=$($global:prompts) leak=$leak"
}
function Mock($s) { $src.Replace($real, "http://127.0.0.1:8765/$s/") }
$d = $global:dummy
Case 'DATA' (Mock 'data') 'DATA' @($d) 1
Case 'KEY-ERROR' (Mock 'keyerror') 'KEY-ERROR' @($d) 1
Case 'BLOCKED-HTML' (Mock 'blocked') 'BLOCKED-HTML' @($d) 1
Case 'INC-html-control' (Mock 'htmlall') 'INCONCLUSIVE' @($d) 1
Case 'INC-500' (Mock 'server') 'INCONCLUSIVE' @($d) 1
Case 'INC-429' (Mock 'ratelimit') 'INCONCLUSIVE' @($d) 1
Case 'INC-nodata' (Mock 'empty') 'INCONCLUSIVE' @($d) 1
Case 'INC-badjson' (Mock 'garbage') 'INCONCLUSIVE' @($d) 1
Case 'INC-redirect' (Mock 'redirect') 'INCONCLUSIVE' @($d) 1
Case 'INC-offline' ($src.Replace($real, 'http://127.0.0.1:9/')) 'INCONCLUSIVE' @($d) 1
Case 'empty-then-key' (Mock 'data') 'DATA' @('', $d) 2
$before = @(Get-Content $log).Count
Case 'wrong-paste' (Mock 'data') 'INCONCLUSIVE' @('', 'hello world', '& {') 3
Note 'wrong-paste-not-sent' ((@(Get-Content $log).Count - $before) -eq 1) 'control only'
Note 'redirect-not-followed' (-not (Select-String -Path $log -Pattern '/elsewhere' -Quiet)) ''
Stop-Job $job
# exact, unmodified file against the live EIA API with a dummy key
Case 'LIVE-exact-file-dummy' $src 'KEY-ERROR' @($d) 1

# line-by-line input, as when pasting into a window
$exe = (Get-Process -Id $PID).Path
$mock = "function Read-Host { param([switch]`$AsSecureString, `$Prompt) `$s = New-Object Security.SecureString; foreach (`$c in ('Z' * 40).ToCharArray()) { `$s.AppendChar(`$c) }; `$s }"
$feed = $mock + "`n" + $src + "`n`n"
$p = @($feed | & $exe -NoProfile -NonInteractive -Command - 2>&1 | ForEach-Object { "$_" })
$res = @($p | Where-Object { $_ -match 'RESULT:' })
Note 'piped-lines' ($res.Count -eq 1 -and $res[0] -match 'RESULT: KEY-ERROR$' -and -not (($p -join ' ').Contains($d))) "[$($p -join ' / ')]"

$v = "PS $($PSVersionTable.PSVersion) sha256=$sha"
$verdict = if ($fails.Count) { "FAIL: $($fails -join ',')" } else { 'PASS' }
$lines | ForEach-Object { $_ }
"$v $verdict"
Write-Output "::notice title=$v $verdict::$($lines -join ' | ')"
if ($fails.Count) { exit 1 }
