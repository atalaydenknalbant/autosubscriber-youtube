$ErrorActionPreference = "Stop"

$projectRoot = Split-Path -Parent $PSScriptRoot
$sourcePath = Join-Path $projectRoot "electron\loader\Program.cs"
$browserHostPath = Join-Path $projectRoot "electron\loader\BrowserHost.cs"
$outputPath = Join-Path $projectRoot "electron\loader\AutosubscriberLoader.exe"
$compilerCandidates = @(
    "$env:WINDIR\Microsoft.NET\Framework64\v4.0.30319\csc.exe",
    "$env:WINDIR\Microsoft.NET\Framework\v4.0.30319\csc.exe"
)
$compiler = $compilerCandidates | Where-Object { Test-Path $_ } | Select-Object -First 1

if (-not $compiler) {
    throw "The Windows C# compiler was not found."
}

& $compiler /nologo /target:winexe /optimize+ /reference:System.dll /reference:System.Drawing.dll /reference:System.Windows.Forms.dll /reference:System.Management.dll "/out:$outputPath" $sourcePath $browserHostPath
if ($LASTEXITCODE -ne 0) {
    throw "Loader compilation failed with exit code $LASTEXITCODE"
}

Write-Host "Built $outputPath"
