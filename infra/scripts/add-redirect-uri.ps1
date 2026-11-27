<#
.SYNOPSIS
  Adiciona a URL do site estático (ou domínio customizado) como redirect URI do SPA.
.EXAMPLE
  ./add-redirect-uri.ps1 -SpaAppId <client-id> -Url https://stnwewebabc123.z15.web.core.windows.net/
#>
param(
    [Parameter(Mandatory)] [string] $SpaAppId,
    [Parameter(Mandatory)] [string] $Url
)
$ErrorActionPreference = 'Stop'
if (-not $Url.EndsWith('/')) { $Url += '/' }
$app = az ad app show --id $SpaAppId | ConvertFrom-Json
$uris = @($app.spa.redirectUris) + @($Url, "${Url}index.html") | Where-Object { $_ } | Select-Object -Unique
$tmp = New-TemporaryFile
(@{ spa = @{ redirectUris = $uris } } | ConvertTo-Json -Depth 5 -Compress) | Set-Content -Path $tmp -Encoding utf8
az rest --method PATCH --uri "https://graph.microsoft.com/v1.0/applications/$($app.id)" --headers 'Content-Type=application/json' --body "@$tmp" | Out-Null
Write-Host "Redirect URIs do SPA:"; $uris | ForEach-Object { Write-Host "  $_" }
