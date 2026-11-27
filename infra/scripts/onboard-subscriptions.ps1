<#
.SYNOPSIS
  Faz o onboarding de assinaturas (CSP / Azure Plan) na dashboard FinOps.

.DESCRIPTION
  Para cada assinatura:
    1. Registra o provedor Microsoft.CostManagementExports
    2. Cria o export diário "finops-focus-daily" (FOCUS 1.0, Parquet, mês corrente, diário)
    3. (Opcional) Executa backfill dos últimos N meses com um export "Custom"
    4. Concede "Reader" à Managed Identity da Function (Advisor + Resource Graph)

  Observação CSP: o parceiro precisa ter habilitado a política "Visibilidade de custos para o cliente"
  (Azure Plan / MCA via parceiro). Sem isso o Cost Management não expõe custos e o export vem vazio.

.EXAMPLE
  ./onboard-subscriptions.ps1 -DataStorageId <id do storage de dados> -FunctionPrincipalId <oid> -BackfillMonths 12
  ./onboard-subscriptions.ps1 -DataStorageId <id> -FunctionPrincipalId <oid> -SubscriptionIds sub1,sub2
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory)] [string] $DataStorageId,
    [Parameter(Mandatory)] [string] $FunctionPrincipalId,
    [string[]] $SubscriptionIds,
    [int] $BackfillMonths = 12,
    [string] $Container = 'cost-exports',
    [string] $ApiVersion = '2025-03-01',
    [string] $FocusVersion = '1.0r2'
)

$ErrorActionPreference = 'Stop'

function Invoke-Arm([string]$Method, [string]$Path, $Body = $null) {
    $azArgs = @('rest', '--method', $Method, '--uri', "https://management.azure.com$Path", '--headers', 'Content-Type=application/json')
    if ($null -ne $Body) {
        $tmp = New-TemporaryFile
        ($Body | ConvertTo-Json -Depth 20 -Compress) | Set-Content -Path $tmp -Encoding utf8
        $azArgs += @('--body', "@$tmp")
    }
    $out = az @azArgs 2>&1
    if ($LASTEXITCODE -ne 0) { throw "ARM $Method $Path falhou: $out" }
    if ($out) { try { return ($out | ConvertFrom-Json) } catch { return $out } }
}

function New-ExportBody([string]$SubId, [string]$Timeframe, $TimePeriod = $null, [bool]$Recurring = $true) {
    $definition = @{
        type      = 'FocusCost'
        timeframe = $Timeframe
        dataSet   = @{ granularity = 'Daily'; configuration = @{ dataVersion = $FocusVersion } }
    }
    if ($TimePeriod) { $definition.timePeriod = $TimePeriod }
    $schedule = if ($Recurring) {
        @{ status = 'Active'; recurrence = 'Daily'; recurrencePeriod = @{ from = (Get-Date).ToUniversalTime().AddMinutes(10).ToString('yyyy-MM-ddTHH:mm:ssZ'); to = '2036-12-31T00:00:00Z' } }
    } else { @{ status = 'Inactive' } }
    return @{
        properties = @{
            schedule              = $schedule
            format                = 'Parquet'
            compressionMode       = 'snappy'
            partitionData         = $true
            dataOverwriteBehavior = 'OverwritePreviousReport'
            deliveryInfo          = @{ destination = @{ type = 'AzureBlob'; resourceId = $DataStorageId; container = $Container; rootFolderPath = "focus/$SubId" } }
            definition            = $definition
        }
    }
}

# a assinatura do storage de destino também precisa do provedor registrado
$destSub = ($DataStorageId -split '/')[2]
Write-Host "Registrando Microsoft.CostManagementExports na assinatura do storage ($destSub)..."
az provider register --namespace Microsoft.CostManagementExports --subscription $destSub --wait | Out-Null

if (-not $SubscriptionIds) {
    $SubscriptionIds = az account list --query "[?state=='Enabled'].id" -o tsv
}

foreach ($sub in $SubscriptionIds) {
    $name = az account show --subscription $sub --query name -o tsv
    Write-Host "`n=== $name ($sub) ===" -ForegroundColor Cyan

    Write-Host '  registrando Microsoft.CostManagementExports'
    az provider register --namespace Microsoft.CostManagementExports --subscription $sub --wait | Out-Null

    Write-Host '  criando export diário finops-focus-daily'
    $scope = "/subscriptions/$sub/providers/Microsoft.CostManagement/exports"
    Invoke-Arm PUT "$scope/finops-focus-daily?api-version=$ApiVersion" (New-ExportBody $sub 'MonthToDate') | Out-Null
    Invoke-Arm POST "$scope/finops-focus-daily/run?api-version=$ApiVersion" | Out-Null

    if ($BackfillMonths -gt 0) {
        Write-Host "  backfill de $BackfillMonths meses"
        $first = (Get-Date -Day 1).Date
        for ($i = $BackfillMonths; $i -ge 1; $i--) {
            $from = $first.AddMonths(-$i)
            $to = $from.AddMonths(1).AddDays(-1)
            $tp = @{ from = $from.ToString('yyyy-MM-ddT00:00:00Z'); to = $to.ToString('yyyy-MM-ddT23:59:59Z') }
            Invoke-Arm PUT "$scope/finops-focus-backfill?api-version=$ApiVersion" (New-ExportBody $sub 'Custom' $tp $false) | Out-Null
            Invoke-Arm POST "$scope/finops-focus-backfill/run?api-version=$ApiVersion" | Out-Null
            Write-Host ("    {0:yyyy-MM} solicitado" -f $from)
            Start-Sleep -Seconds 20   # evita throttling e sobreposição da definição
        }
    }

    Write-Host '  concedendo Reader à Function (Advisor/Resource Graph)'
    az role assignment create --assignee-object-id $FunctionPrincipalId --assignee-principal-type ServicePrincipal `
        --role Reader --scope "/subscriptions/$sub" 2>$null | Out-Null
}

Write-Host "`nConcluído. Os arquivos aparecem em '$Container/focus/<assinatura>/' em até algumas horas;"
Write-Host "a Function carrega novos manifests a cada hora (ou acione 'Administração > Executar ingestão')."
