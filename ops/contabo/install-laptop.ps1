param(
    [Parameter(Mandatory)][string]$Project
)
$ErrorActionPreference = 'Stop'
$projectPath = (Resolve-Path -LiteralPath $Project).Path
if (!(Test-Path -LiteralPath (Join-Path $projectPath 'scripts/local_release.py')) -or
    !(Test-Path -LiteralPath (Join-Path $projectPath '.artifacts/local-release'))) {
    throw 'Select the configured Vector ERP laptop demo.'
}
$python = (Get-Command pythonw.exe -CommandType Application | Select-Object -First 1).Source
$dest = Join-Path $env:LOCALAPPDATA 'Vector ERP/Release'
$shortcut = Join-Path ([Environment]::GetFolderPath('Startup')) 'Vector ERP stage release.lnk'
$entry = Join-Path $dest 'laptop.py'
if (Test-Path -LiteralPath $shortcut) {
    $old = (New-Object -ComObject WScript.Shell).CreateShortcut($shortcut)
    if (!$old.Arguments.Contains($entry)) { throw 'Unrecognized startup shortcut' }
}
[IO.Directory]::CreateDirectory($dest) | Out-Null
foreach ($module in @('assemble.py','policy.py','laptop.py')) {
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot $module) -Destination $dest
}
$link = (New-Object -ComObject WScript.Shell).CreateShortcut($shortcut)
$link.TargetPath = $python
$link.WorkingDirectory = $dest
$link.Arguments = '"{0}" --project "{1}" --watch' -f $entry, $projectPath
$link.WindowStyle = 7
$link.Save()
if (Get-CimInstance Win32_Process -Filter "Name='pythonw.exe'" |
        Where-Object { $_.CommandLine -and $_.CommandLine.Contains($entry) }) {
    Write-Output 'Already running. Updated files will load at the next sign-in.'
} else {
    $process = Start-Process -FilePath $python -ArgumentList $link.Arguments -WorkingDirectory $dest -WindowStyle Hidden -PassThru
    Write-Output "Started background release staging, PID $($process.Id)"
}
