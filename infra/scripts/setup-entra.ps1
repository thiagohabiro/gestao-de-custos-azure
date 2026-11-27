<#
.SYNOPSIS
  Configuração única do Entra ID para o Azure FinOps Dashboard.

.DESCRIPTION
  Cria (ou reaproveita, se já existirem):
    1. Grupos de segurança: FinOps-Admins, FinOps-Readers, FinOps-SQL-Admins
    2. App registration da API  (escopo Dashboard.Read, app roles FinOps.Admin/FinOps.Reader, claim de grupos)
    3. App registration do SPA  (redirect SPA, permissão para a API pré-autorizada)
    4. App registration do GitHub Actions com credencial federada (OIDC, sem segredo)
    5. Atribuições: grupos -> app roles (somente usuários atribuídos podem entrar)
    6. Role "Owner" do GitHub no resource group (necessária para criar role assignments no Bicep)
  Ao final imprime (e, se o GitHub CLI estiver autenticado, grava) as variáveis do repositório.

  Requisitos: az CLI logado (az login) com Application Administrator (ou Global Admin) no Entra
  e Owner na assinatura onde ficará a dashboard.

.EXAMPLE
  ./setup-entra.ps1 -SubscriptionId <guid> -ResourceGroup rg-finops-dashboard -Location brazilsouth `
                    -Prefix nwe -GitHubRepo thiagohabiro/gestao-de-custos-azure
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory)] [string] $SubscriptionId,
    [Parameter(Mandatory)] [string] $ResourceGroup,
    [string] $Location = 'brazilsouth',
    [Parameter(Mandatory)] [ValidatePattern('^[a-z]{3,10}$')] [string] $Prefix,
    [Parameter(Mandatory)] [string] $GitHubRepo,
    [string] $GitHubBranch = 'main',
    [string] $AppDisplayName = 'Azure FinOps Dashboard',
    [switch] $SetGitHubVariables
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

function Invoke-Graph([string]$Method, [string]$Uri, $Body = $null) {
    $azArgs = @('rest', '--method', $Method, '--uri', "https://graph.microsoft.com/v1.0$Uri", '--headers', 'Content-Type=application/json')
    if ($null -ne $Body) {
        $tmp = New-TemporaryFile
        ($Body | ConvertTo-Json -Depth 20 -Compress) | Set-Content -Path $tmp -Encoding utf8
        $azArgs += @('--body', "@$tmp")
    }
    for ($attempt = 1; $attempt -le 4; $attempt++) {
        $out = az @azArgs
        if ($LASTEXITCODE -eq 0) {
            if ($out) { return ($out | ConvertFrom-Json) }
            return $null
        }
        # objetos recém-criados podem levar alguns segundos para replicar no Entra ID
        Start-Sleep -Seconds (5 * $attempt)
    }
    throw "Graph $Method $Uri falhou"
}

function Get-OrCreateGroup([string]$Name, [string]$Description) {
    $existing = (Invoke-Graph GET "/groups?`$filter=displayName eq '$Name'").value
    if ($existing) { Write-Host "  grupo existente: $Name"; return $existing[0] }
    Write-Host "  criando grupo: $Name"
    $nick = ($Name -replace '[^a-zA-Z0-9]', '').ToLower()
    return Invoke-Graph POST '/groups' @{ displayName = $Name; description = $Description; mailEnabled = $false; mailNickname = $nick; securityEnabled = $true }
}

function Get-OrCreateApp([string]$Name) {
    $existing = (Invoke-Graph GET "/applications?`$filter=displayName eq '$Name'").value
    if ($existing) { Write-Host "  app existente: $Name"; return $existing[0] }
    Write-Host "  criando app: $Name"
    return Invoke-Graph POST '/applications' @{ displayName = $Name; signInAudience = 'AzureADMyOrg' }
}

function Get-OrCreateSp([string]$AppId) {
    $existing = (Invoke-Graph GET "/servicePrincipals?`$filter=appId eq '$AppId'").value
    if ($existing) { return $existing[0] }
    return Invoke-Graph POST '/servicePrincipals' @{ appId = $AppId }
}

function Add-AppRoleAssignment($SpId, $GroupId, $RoleId) {
    $current = (Invoke-Graph GET "/servicePrincipals/$SpId/appRoleAssignedTo").value
    if (@($current) | Where-Object { $_ -and $_.principalId -eq $GroupId -and $_.appRoleId -eq $RoleId }) { return }
    Invoke-Graph POST "/servicePrincipals/$SpId/appRoleAssignedTo" @{ principalId = $GroupId; resourceId = $SpId; appRoleId = $RoleId } | Out-Null
}

az account set --subscription $SubscriptionId | Out-Null
$tenantId = az account show --query tenantId -o tsv
$me = az ad signed-in-user show --query id -o tsv

Write-Host "`n[1/6] Grupos de segurança" -ForegroundColor Cyan
$gAdmins = Get-OrCreateGroup 'FinOps-Admins' 'Administradores do Azure FinOps Dashboard (veem todas as assinaturas e editam configurações)'
$gReaders = Get-OrCreateGroup 'FinOps-Readers' 'Leitores do Azure FinOps Dashboard (acesso por assinatura configurado na tela Administração)'
$gSql = Get-OrCreateGroup 'FinOps-SQL-Admins' 'Administradores Entra do Azure SQL do FinOps Dashboard'
foreach ($g in @($gAdmins, $gSql)) {
    try { Invoke-Graph POST "/groups/$($g.id)/members/`$ref" @{ '@odata.id' = "https://graph.microsoft.com/v1.0/directoryObjects/$me" } | Out-Null } catch { }
}

Write-Host "`n[2/6] App registration da API" -ForegroundColor Cyan
$api = Get-OrCreateApp "$AppDisplayName API"
$existingScope = @($api.api.oauth2PermissionScopes) | Where-Object { $_ -and $_.value -eq 'Dashboard.Read' } | Select-Object -First 1
$scopeId = if ($existingScope) { $existingScope.id } else { [guid]::NewGuid().ToString() }
$existingAdmin = @($api.appRoles) | Where-Object { $_ -and $_.value -eq 'FinOps.Admin' } | Select-Object -First 1
$roleAdminId = if ($existingAdmin) { $existingAdmin.id } else { [guid]::NewGuid().ToString() }
$existingReader = @($api.appRoles) | Where-Object { $_ -and $_.value -eq 'FinOps.Reader' } | Select-Object -First 1
$roleReaderId = if ($existingReader) { $existingReader.id } else { [guid]::NewGuid().ToString() }

Invoke-Graph PATCH "/applications/$($api.id)" @{
    identifierUris         = @("api://$($api.appId)")
    groupMembershipClaims  = 'ApplicationGroup'
    api                    = @{
        requestedAccessTokenVersion = 2
        oauth2PermissionScopes      = @(@{
            id = $scopeId; value = 'Dashboard.Read'; type = 'User'; isEnabled = $true
            adminConsentDisplayName = 'Ler dados da dashboard FinOps'; adminConsentDescription = 'Permite ler custos do Azure na dashboard FinOps'
            userConsentDisplayName  = 'Ler dados da dashboard FinOps'; userConsentDescription = 'Permite ler custos do Azure na dashboard FinOps'
        })
    }
    appRoles               = @(
        @{ id = $roleAdminId; value = 'FinOps.Admin'; displayName = 'FinOps Admin'; description = 'Vê todas as assinaturas e edita orçamentos, acessos e políticas'; allowedMemberTypes = @('User'); isEnabled = $true },
        @{ id = $roleReaderId; value = 'FinOps.Reader'; displayName = 'FinOps Reader'; description = 'Acesso de leitura (assinaturas definidas em sec.AccessGrant)'; allowedMemberTypes = @('User'); isEnabled = $true }
    )
    optionalClaims         = @{ accessToken = @(@{ name = 'groups'; essential = $false; additionalProperties = @() }) }
} | Out-Null
$apiSp = Get-OrCreateSp $api.appId
Invoke-Graph PATCH "/servicePrincipals/$($apiSp.id)" @{ appRoleAssignmentRequired = $true } | Out-Null

Write-Host "`n[3/6] App registration do SPA (portal HTML)" -ForegroundColor Cyan
$spa = Get-OrCreateApp "$AppDisplayName Portal"
$redirects = @('http://localhost:8080/', 'http://localhost:8080/index.html')
Invoke-Graph PATCH "/applications/$($spa.id)" @{
    spa                    = @{ redirectUris = $redirects }
    requiredResourceAccess = @(@{ resourceAppId = $api.appId; resourceAccess = @(@{ id = $scopeId; type = 'Scope' }) })
} | Out-Null
$spaSp = Get-OrCreateSp $spa.appId
Invoke-Graph PATCH "/servicePrincipals/$($spaSp.id)" @{ appRoleAssignmentRequired = $true } | Out-Null
# pré-autoriza o SPA na API (dispensa tela de consentimento)
Invoke-Graph PATCH "/applications/$($api.id)" @{
    api = @{ requestedAccessTokenVersion = 2; preAuthorizedApplications = @(@{ appId = $spa.appId; delegatedPermissionIds = @($scopeId) }) }
} | Out-Null

Write-Host "`n[4/6] Atribuição de grupos aos aplicativos" -ForegroundColor Cyan
Add-AppRoleAssignment $apiSp.id $gAdmins.id $roleAdminId
Add-AppRoleAssignment $apiSp.id $gReaders.id $roleReaderId
$defaultRole = '00000000-0000-0000-0000-000000000000'
Add-AppRoleAssignment $spaSp.id $gAdmins.id $defaultRole
Add-AppRoleAssignment $spaSp.id $gReaders.id $defaultRole

Write-Host "`n[5/6] Identidade do GitHub Actions (OIDC)" -ForegroundColor Cyan
$gh = Get-OrCreateApp "$AppDisplayName GitHub Deploy"
$ghSp = Get-OrCreateSp $gh.appId
$fics = (Invoke-Graph GET "/applications/$($gh.id)/federatedIdentityCredentials").value
$subjects = @("repo:${GitHubRepo}:ref:refs/heads/$GitHubBranch", "repo:${GitHubRepo}:environment:production")
# Repositórios novos usam subject com IDs imutáveis: repo:<owner>@<ownerId>/<repo>@<repoId>:...
if (Get-Command gh -ErrorAction SilentlyContinue) {
    $ids = gh api "repos/$GitHubRepo" --jq '[.owner.login, .owner.id, .name, .id] | join(" ")' 2>$null
    if ($LASTEXITCODE -eq 0 -and $ids) {
        $o, $oid, $r, $rid = $ids -split ' '
        $subjects += @("repo:$o@$oid/$r@${rid}:ref:refs/heads/$GitHubBranch", "repo:$o@$oid/$r@${rid}:environment:production")
    }
}
foreach ($subject in $subjects) {
    if (-not (@($fics) | Where-Object { $_ -and $_.subject -eq $subject })) {
        Invoke-Graph POST "/applications/$($gh.id)/federatedIdentityCredentials" @{
            name = ($subject -replace '[^a-zA-Z0-9-]', '-').Substring(0, [Math]::Min(120, $subject.Length))
            issuer = 'https://token.actions.githubusercontent.com'; subject = $subject; audiences = @('api://AzureADTokenExchange')
        } | Out-Null
    }
}
try { Invoke-Graph POST "/groups/$($gSql.id)/members/`$ref" @{ '@odata.id' = "https://graph.microsoft.com/v1.0/directoryObjects/$($ghSp.id)" } | Out-Null } catch { }

Write-Host "`n[6/6] Resource group e permissões do GitHub" -ForegroundColor Cyan
az group create -n $ResourceGroup -l $Location --tags aplicacao=finops-dashboard | Out-Null
$rgId = az group show -n $ResourceGroup --query id -o tsv
az role assignment create --assignee-object-id $ghSp.id --assignee-principal-type ServicePrincipal --role Owner --scope $rgId | Out-Null

$vars = [ordered]@{
    AZURE_TENANT_ID       = $tenantId
    AZURE_SUBSCRIPTION_ID = $SubscriptionId
    AZURE_CLIENT_ID       = $gh.appId
    AZURE_DEPLOY_SP_ID    = $ghSp.id
    AZURE_RG              = $ResourceGroup
    AZURE_LOCATION        = $Location
    PREFIX                = $Prefix
    API_CLIENT_ID         = $api.appId
    SPA_CLIENT_ID         = $spa.appId
    SQL_ADMIN_GROUP_ID    = $gSql.id
    SQL_ADMIN_GROUP_NAME  = 'FinOps-SQL-Admins'
    FINOPS_ADMIN_GROUP_ID = $gAdmins.id
}

Write-Host "`nVariáveis do repositório GitHub (Settings > Secrets and variables > Actions > Variables):" -ForegroundColor Green
$vars.GetEnumerator() | ForEach-Object { Write-Host ("  {0,-22} {1}" -f $_.Key, $_.Value) }

if ($SetGitHubVariables -and (Get-Command gh -ErrorAction SilentlyContinue)) {
    Write-Host "`nGravando variáveis em $GitHubRepo..." -ForegroundColor Cyan
    $vars.GetEnumerator() | ForEach-Object { gh variable set $_.Key --body $_.Value --repo $GitHubRepo }
}

Write-Host "`nPróximos passos:" -ForegroundColor Yellow
Write-Host "  1. Rode o workflow 'infra' no GitHub (cria os recursos e o banco)."
Write-Host "  2. Adicione o endpoint do site estático como redirect URI do SPA:"
Write-Host "       ./add-redirect-uri.ps1 -SpaAppId $($spa.appId) -Url https://<storage>.z15.web.core.windows.net/"
Write-Host "  3. Rode ./onboard-subscriptions.ps1 para criar os exports FOCUS em cada assinatura."
Write-Host "  4. Inclua usuários nos grupos FinOps-Admins / FinOps-Readers e mapeie os grupos às assinaturas na tela Administração."
