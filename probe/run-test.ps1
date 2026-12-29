$src = Get-Content -Raw probe/Test-EiaKey.ps1
$dummy = 'Z' * 40
function Read-Host { param([switch]$AsSecureString, $Prompt) ConvertTo-SecureString $dummy -AsPlainText -Force }
"PSVersion $($PSVersionTable.PSVersion)"
'--- A: live EIA, dummy key (expect KEY-ERROR)'
$a = (& ([scriptblock]::Create($src)) 6>&1 | Out-String); $a
"leak: $($a.Contains($dummy) -or $a.Contains('api_key'))"
'--- B: live 403 HTML page (expect HTML page)'
$b = (& ([scriptblock]::Create($src.Replace('https://api.eia.gov/v2/petroleum/pri/spt/data/','https://www.eia.gov/dnav/pet/hist/LeafHandler.ashx'))) 6>&1 | Out-String); $b
'--- C: unreachable host (expect no response)'
$c = (& ([scriptblock]::Create($src.Replace('api.eia.gov','does-not-exist.invalid'))) 6>&1 | Out-String); $c
"leak: $($c.Contains($dummy) -or $c.Contains('api_key'))"
'--- D: mocked success (expect DATA)'
function Invoke-WebRequest { param($Uri, [switch]$UseBasicParsing, $TimeoutSec, $UserAgent)
  if ($Uri -like '*not-a-real-key*') { Microsoft.PowerShell.Utility\Invoke-WebRequest -Uri $Uri -UseBasicParsing -TimeoutSec 30 }
  else { [pscustomobject]@{ StatusCode = 200; Headers = @{ 'Content-Type' = 'application/json' }; Content = '{"response":{"data":[{"period":"2026-12-22","value":"93.05"}]},"request":{"params":{"api_key":"' + $dummy + '"}}}' } } }
$d = (& ([scriptblock]::Create($src)) 6>&1 | Out-String); $d
"leak: $($d.Contains($dummy) -or $d.Contains('api_key'))"

'--- E: failed request must not leave the key in $Error'
$dummy = 'Z' * 40
Remove-Item function:Invoke-WebRequest
function Read-Host { param([switch]$AsSecureString, $Prompt) ConvertTo-SecureString $dummy -AsPlainText -Force }
$broken = $src.Replace('api.eia.gov','does-not-exist.invalid')
function Test-Leak($code) {
  $global:Error.Clear()
  $null = (& ([scriptblock]::Create($code)) 6>&1 | Out-String)
  $seen = ($global:Error | ForEach-Object { "$_ $($_.TargetObject.RequestUri) $($_.Exception.Message) $($_.Exception.Response.ResponseUri) $($_.Exception.Response.RequestMessage.RequestUri)" } | Out-String)
  "errors kept: $($global:Error.Count); key in error list: $($seen.Contains($dummy))"
}
'without the clear:'; Test-Leak ($broken.Replace('$Error.Clear()',''))
'as shipped:'; Test-Leak $broken
