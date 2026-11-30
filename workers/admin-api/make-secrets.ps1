# Asks for the admin password twice, showing stars, then prints the three
# Cloudflare secrets. The password is never printed, saved, or put on the command line.
$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $here

Write-Host "Type the same admin password you chose. You will see stars, not the password."
$one = Read-Host 'Nouveau mot de passe admin' -AsSecureString
$two = Read-Host 'Retapez-le' -AsSecureString

function ConvertFrom-Secure {
  param([System.Security.SecureString]$Secret)
  $bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($Secret)
  try {
    [Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr)
  } finally {
    [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr)
  }
}

$p1 = ConvertFrom-Secure $one
$p2 = ConvertFrom-Secure $two
if (-not $p1) {
  Write-Host 'Mot de passe vide. Rien n’a été créé.'
  exit 1
}
if ($p1 -cne $p2) {
  Write-Host 'Les deux saisies sont différentes. Rien n’a été créé.'
  exit 1
}

$psi = New-Object System.Diagnostics.ProcessStartInfo
$psi.FileName = 'node'
$psi.Arguments = '"' + (Join-Path $here 'make-secrets.mjs') + '" --from-stdin'
$psi.WorkingDirectory = $here
$psi.UseShellExecute = $false
$psi.RedirectStandardInput = $true
$psi.RedirectStandardOutput = $true
$psi.RedirectStandardError = $true
$psi.CreateNoWindow = $true
$proc = [System.Diagnostics.Process]::Start($psi)
$proc.StandardInput.Write($p1)
$proc.StandardInput.Close()
$p1 = $null
$p2 = $null
$one = $null
$two = $null
$out = $proc.StandardOutput.ReadToEnd()
$err = $proc.StandardError.ReadToEnd()
$proc.WaitForExit()
if ($err) { [Console]::Error.Write($err) }
[Console]::Out.Write($out)
exit $proc.ExitCode
