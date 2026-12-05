$ErrorActionPreference = 'Stop'
$path = Join-Path $PSScriptRoot '../.env'
if (Test-Path -LiteralPath $path) {
    Write-Output 'Using existing .env'
    return
}
function New-Secret {
    $bytes = New-Object byte[] 32
    $rng = [Security.Cryptography.RandomNumberGenerator]::Create()
    try { $rng.GetBytes($bytes) } finally { $rng.Dispose() }
    return [BitConverter]::ToString($bytes).Replace('-', '')
}
$file = [IO.File]::Open($path, [IO.FileMode]::CreateNew)
try {
    $contents = [Text.Encoding]::ASCII.GetBytes("SECRET_KEY=$(New-Secret)`nPOSTGRES_PASSWORD=$(New-Secret)`n")
    $file.Write($contents, 0, $contents.Length)
} finally { $file.Dispose() }
