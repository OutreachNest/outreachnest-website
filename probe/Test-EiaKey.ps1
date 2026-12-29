# EIA key test for getoutreachnest.com (Brent). Run on your own computer.
# The key is typed at a hidden prompt. The script does not save it to any file or history, and never displays it.
# Use a personal computer and home or mobile internet (office networks can record web addresses).
# How to run: open Windows PowerShell, copy EVERYTHING in this file, paste it, press Enter.
# Afterwards: close the PowerShell window, and clear the clipboard history (Windows key + V, Clear all).
& {
  $ProgressPreference = 'SilentlyContinue'
  [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
  $base = 'https://api.eia.gov/v2/petroleum/pri/spt/data/'

  function Test-Eia([string]$Key, [string]$Label) {
    $q = 'frequency=daily&data[0]=value&facets[series][]=RBRTE&sort[0][column]=period&sort[0][direction]=desc&length=5'
    $status = 0; $type = ''; $body = ''
    try {
      $r = Invoke-WebRequest -Uri ($base + '?api_key=' + [uri]::EscapeDataString($Key) + '&' + $q) -UseBasicParsing -TimeoutSec 30 -UserAgent 'OutreachNest-Market/1.0 (getoutreachnest.com)'
      $status = [int]$r.StatusCode; $type = [string]$r.Headers['Content-Type']; $body = [string]$r.Content
    } catch {
      # The error text is deliberately never printed: it can contain the request address.
      $resp = $_.Exception.Response
      if ($resp) {
        $status = [int]$resp.StatusCode
        if ($resp.ContentType) { $type = [string]$resp.ContentType } elseif ($resp.Content) { $type = [string]$resp.Content.Headers.ContentType }
      }
      if ($_.ErrorDetails) { $body = [string]$_.ErrorDetails.Message }
      # Windows PowerShell 5.1 often leaves that empty; read the reply body directly.
      if (-not $body -and $resp -and ($resp | Get-Member -Name GetResponseStream)) {
        try {
          $stream = $resp.GetResponseStream()
          if ($stream.CanSeek) { $stream.Position = 0 }
          $body = (New-Object IO.StreamReader($stream)).ReadToEnd()
        } catch { }
      }
    }
    $kind = 'other'; $note = ''; $verdict = 'INCONCLUSIVE'
    $json = $null
    try { $json = $body | ConvertFrom-Json } catch { }
    if ($status -eq 0) { $kind = 'no response'; $note = 'network error or timeout' }
    elseif ($type -match 'html' -or $body -match '^\s*<') { $kind = 'HTML page'; if ($status -eq 403) { $verdict = 'BLOCKED-HTML' } }
    elseif ($json) {
      $kind = 'JSON'
      $rows = @($json.response.data | Where-Object { $_ })
      if ($status -eq 200 -and $rows.Count -gt 0 -and [string]$rows[0].period -match '^\d{4}-\d{2}-\d{2}$' -and [string]$rows[0].value -match '^\d+(\.\d+)?$') {
        $note = 'newest ' + $rows[0].period + ' = ' + $rows[0].value + ' USD/bbl (' + $rows.Count + ' rows)'; $verdict = 'DATA'
      } elseif ([string]$json.error.code -cmatch '^[A-Z_]{3,40}$') {
        $note = [string]$json.error.code; $verdict = 'KEY-ERROR'
      }
    }
    Write-Host ('{0}: HTTP {1} | {2} {3}' -f $Label, $status, $kind, $note)
    return $verdict
  }

  Write-Host ''
  $control = Test-Eia 'not-a-real-key' 'Control (dummy key)'
  $secure = Read-Host -AsSecureString 'Paste your EIA API key and press Enter (it stays hidden)'
  $ptr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
  try {
    $key = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr).Trim()
    Write-Host ('Key looks like an EIA key (40 letters/digits): ' + [bool]($key -match '^[A-Za-z0-9]{40}$'))
    $real = Test-Eia $key 'Your key'
  } finally {
    [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr)
    $key = $null; $secure = $null
    # A failed request is kept in PowerShell's error list together with its address, which holds the key.
    $Error.Clear()
  }
  if ($control -ne 'KEY-ERROR') { $real = 'INCONCLUSIVE (the dummy-key check did not behave normally on this network)' }
  Write-Host ''
  Write-Host ('SEND ONLY THIS LINE:  RESULT = ' + $real)
}
