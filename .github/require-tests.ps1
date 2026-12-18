# Preserve normal discovery output. A release may not silently lose a suite.
param([Parameter(Mandatory)][scriptblock]$Suite)
$strict = $env:GITHUB_EVENT_NAME -eq 'release' -or $env:GITHUB_REF -like 'refs/tags/v*'
$ran = $false
$skipped = $false
$zero = $false
& $Suite 2>&1 | ForEach-Object {
    $line = "$_"
    Write-Output $line
    if ($line -match '^(?:Ran |[ℹ#] tests )([0-9]+)(?: tests? in|$)') {
        $ran = $true
        if ($Matches[1] -eq '0') { $zero = $true }
    }
    if ($line -match '^OK \(.*skipped=[1-9]|^[ℹ#] skipped [1-9]|\.\.\. skipped [\x27\x22]') { $skipped = $true }
}
if ($LASTEXITCODE) { throw "Test command failed ($LASTEXITCODE)" }
if ($strict -and (!$ran -or $zero -or $skipped)) {
    throw 'Release requires a nonempty suite with no skipped tests.'
}
