# Read-only Windows Authenticode assessment on the build machine.
param(
    [Parameter(Mandatory)] [string] $Installed,
    [Parameter(Mandatory)] [string] $Installer,
    [Parameter(Mandatory)] [string] $Report,
    [Parameter(Mandatory)] [string] $Compiler,
    [Parameter(Mandatory)] [string] $Extractor,
    [Parameter(Mandatory)] [string] $Python
)
$ErrorActionPreference = 'Stop'
$rows = [Collections.Generic.List[object]]::new()
$kit = Join-Path ${env:ProgramFiles(x86)} 'Windows Kits\10\bin'
$tool = Get-ChildItem -Path "$kit\*\x64\signtool.exe" -ErrorAction SilentlyContinue |
    Sort-Object FullName -Descending | Select-Object -First 1
function Get-CertInfo ($Cert) {
    if ($null -eq $Cert) { return $null }
    [ordered]@{
        subject = $Cert.Subject
        issuer = $Cert.Issuer
        thumbprint = $Cert.Thumbprint
        validFromUtc = $Cert.NotBefore.ToUniversalTime().ToString('o')
        validToUtc = $Cert.NotAfter.ToUniversalTime().ToString('o')
    }
}
function Add-Observation ([string]$Path, [string]$Label, [bool]$Detailed) {
    $file = Get-Item -LiteralPath $Path
    $signature = Get-AuthenticodeSignature -LiteralPath $Path
    $row = [ordered]@{
        file = $Label
        version = $file.VersionInfo.FileVersion
        sha256 = (Get-FileHash -Algorithm SHA256 -LiteralPath $Path).Hash.ToLowerInvariant()
        status = $signature.Status.ToString()
        signatureType = $signature.SignatureType.ToString()
        signer = Get-CertInfo $signature.SignerCertificate
        timestampAuthority = Get-CertInfo $signature.TimeStamperCertificate
    }
    if ($Detailed -and $tool -and $signature.SignerCertificate) {
        $result = & $tool.FullName verify /pa /all /v /tw $Path 2>&1
        $row['verifyExitCode'] = $LASTEXITCODE
        $row['verification'] = ($result | Out-String).Replace($Path, $Label)
    }
    $rows.Add($row)
}
Add-Observation $Installer 'installer' $true
Add-Observation $Compiler 'build/ISCC.exe' $true
Add-Observation $Extractor 'build/7z.exe' $true
Add-Observation $Python 'build/python.exe' $true
foreach ($file in (Get-ChildItem -LiteralPath $Installed -File -Recurse | Sort-Object FullName)) {
    if ($file.Extension -notin '.exe', '.dll', '.pyd', '.ocx') { continue }
    $label = [IO.Path]::GetRelativePath($Installed, $file.FullName).Replace('\', '/')
    Add-Observation $file.FullName $label ($file.Extension -eq '.exe')
}
ConvertTo-Json -InputObject $rows.ToArray() -Depth 6 | Set-Content -LiteralPath $Report -Encoding utf8
if ($rows.status -contains 'HashMismatch') { throw 'Authenticode digest mismatch.' }
