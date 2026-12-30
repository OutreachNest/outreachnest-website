# EIA key test for getoutreachnest.com (Brent). Run on your own computer.
# The key is typed at a hidden prompt. It is not saved to any file or history, and is never displayed.
# Use a personal computer and home or mobile internet (office networks can record web addresses).
# How to run: open Windows PowerShell, copy EVERYTHING in this file, paste it. Press Enter only if no prompt appears.
# Afterwards: close the PowerShell window, and clear the clipboard history (Windows key + V, Clear all).
& {
  $ErrorActionPreference = 'Stop'
  function Test-Eia([string]$Key) {
    $base = 'https://api.eia.gov/v2/petroleum/pri/spt/data/'
    $q = 'frequency=daily&data[0]=value&facets[series][]=RBRTE&sort[0][column]=period&sort[0][direction]=desc&length=5'
    $status = 0; $type = ''; $body = ''; $resp = $null
    # .NET request (not a cmdlet), so PowerShell module logging does not record the address. Redirects are not followed.
    try {
      $req = [Net.WebRequest]::Create($base + '?api_key=' + [uri]::EscapeDataString($Key) + '&' + $q)
      $req.AllowAutoRedirect = $false
      $req.Timeout = 30000
      $req.UserAgent = 'OutreachNest-Market/1.0 (getoutreachnest.com)'
      try { $resp = $req.GetResponse() }
      catch {
        # The error text is never printed: it can contain the request address.
        $e = $_.Exception
        while ($e -and -not ($e -is [Net.WebException])) { $e = $e.InnerException }
        if ($e) { $resp = $e.Response }
      }
      if ($resp) {
        $status = [int]$resp.StatusCode
        $type = [string]$resp.ContentType
        $reader = New-Object IO.StreamReader($resp.GetResponseStream())
        # EIA can echo the request, so remove the key before the reply is looked at.
        $body = $reader.ReadToEnd().Replace($Key, '')
        $reader.Close()
        $resp.Close()
      }
    } catch { return 'INCONCLUSIVE' }
    if ($type -match 'html' -or $body -match '^\s*<') { if ($status -eq 403) { return 'BLOCKED-HTML' } else { return 'INCONCLUSIVE' } }
    $json = $null
    try { $json = $body | ConvertFrom-Json } catch { return 'INCONCLUSIVE' }
    $rows = @($json.response.data | Where-Object { $_ })
    if ($status -eq 200 -and $rows.Count -gt 0 -and [string]$rows[0].period -match '^\d{4}-\d{2}-\d{2}' -and [string]$rows[0].value -match '^\d+(\.\d+)?$') { return 'DATA' }
    if (($status -eq 400 -or $status -eq 401 -or $status -eq 403) -and [string]$json.error.code -cmatch '^API_KEY_[A-Z_]+$') { return 'KEY-ERROR' }
    return 'INCONCLUSIVE'
  }
  $result = 'INCONCLUSIVE'
  $key = $null; $secure = $null
  try {
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
    $control = Test-Eia 'not-a-real-key'
    # An empty or wrong paste is asked again, so it cannot be reported as a key error.
    for ($i = 0; $i -lt 3; $i++) {
      $secure = Read-Host -AsSecureString 'Paste your EIA API key and press Enter (it stays hidden)'
      $ptr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
      try { $key = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr).Trim() }
      finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr) }
      if ($key -match '^[A-Za-z0-9]{30,64}$') { break }
      $key = $null
    }
    if ($key -and $control -eq 'KEY-ERROR') { $result = Test-Eia $key }
  } catch { $result = 'INCONCLUSIVE' }
  finally {
    $key = $null
    if ($secure) { $secure.Dispose() }
    $Error.Clear()
  }
  Write-Host ('RESULT: ' + $result)
}
