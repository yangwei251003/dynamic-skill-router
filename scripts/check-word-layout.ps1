<#
.SYNOPSIS
Read back physical page numbers for a trusted, locally generated DOCX in desktop Word.
.DESCRIPTION
Run explicitly from a signed-in Windows session with Python 3 and pywin32. Word
opens a private copy on a separate desktop. Supply a trusted local output file.
External relationships, fields, macros and unsupported package parts return unknown.
FindText is case-sensitive literal main-body text. ExpectedTextPage requires all
its matches to be on that page. JSON status: pass (exit 0), fail (1), unknown (2).
Concurrent checks return unknown with reason word-layout-busy. A host may retry.
Microsoft limits support for unattended Office automation. Only invoke this
utility from an interactive desktop session; see https://learn.microsoft.com/en-us/office/client-developer/integration/considerations-unattended-automation-office-microsoft-365-for-unattended-rpa
.EXAMPLE
./check-word-layout.ps1 -Path notice.docx -ExpectedPages 1 -FindText "Service desk" -ExpectedTextPage 1
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)][string]$Path,
    [ValidateRange(1, 10000)][int]$ExpectedPages,
    [string]$FindText,
    [ValidateRange(1, 10000)][int]$ExpectedTextPage,
    [ValidateRange(5, 120)][int]$TimeoutSeconds = 45
)
$python = Get-Command python -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
if (-not $python) {
    Write-Output '{"status":"unknown","reason":"python-unavailable"}'
    exit 2
}
$arguments = @('-X', 'utf8', (Join-Path $PSScriptRoot 'word_layout.py'), '--timeout', $TimeoutSeconds)
if ($PSBoundParameters.ContainsKey('ExpectedPages')) { $arguments += @('--pages', $ExpectedPages) }
if ($PSBoundParameters.ContainsKey('FindText')) { $arguments += @('--text', $FindText) }
if ($PSBoundParameters.ContainsKey('ExpectedTextPage')) { $arguments += @('--text-page', $ExpectedTextPage) }
& $python.Source @arguments -- $Path
exit $LASTEXITCODE
