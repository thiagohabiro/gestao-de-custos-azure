// =====================================================================
// Azure FinOps Dashboard - infraestrutura (escopo: resource group)
//   - Storage "web"  : site estático ($web) com o portal HTML
//   - Storage "data" : exports FOCUS do Cost Management + runtime da Function
//   - Function App (Flex Consumption, Python 3.11) com Managed Identity
//   - Azure SQL Database (serverless, autenticação somente Entra ID)
//   - Log Analytics + Application Insights
// =====================================================================
targetScope = 'resourceGroup'

@description('Prefixo curto (3-10 letras minúsculas) usado nos nomes dos recursos')
@minLength(3)
@maxLength(10)
param prefix string

param location string = resourceGroup().location

@description('Object ID do grupo Entra que administra o Azure SQL (inclui o service principal do GitHub)')
param sqlAdminGroupObjectId string

@description('Nome de exibição do grupo administrador do SQL')
param sqlAdminGroupName string

@description('Client ID do app registration da API (audiência do token)')
param apiClientId string

@description('Object ID do service principal do GitHub Actions (recebe permissão de publicar o site)')
param deployPrincipalId string

@description('Origens extras permitidas no CORS (ex.: domínio customizado / Front Door)')
param extraCorsOrigins array = []

@description('Domínio customizado do portal (via Azure Front Door, certificado gerenciado). Vazio = sem Front Door.')
param customDomain string = ''

@description('Ambiente: producao ou dev (vira a tag "ambiente")')
@allowed([ 'producao', 'dev' ])
param ambiente string = 'producao'

param extraTags object = {
  'centro-de-custo': 'ti-finops'
  aplicacao: 'finops-dashboard'
  owner: 'finops'
}

var tags = union(extraTags, { ambiente: ambiente, projeto: 'custos' })

var suffix = uniqueString(resourceGroup().id)
var webStorageName = toLower('st${prefix}web${take(suffix, 6)}')
var dataStorageName = toLower('st${prefix}data${take(suffix, 6)}')
var functionAppName = 'func-${prefix}-finops-${take(suffix, 6)}'
var planName = 'asp-${prefix}-finops'
var sqlServerName = 'sql-${prefix}-finops-${take(suffix, 6)}'
var sqlDatabaseName = 'finops'
var logName = 'log-${prefix}-finops'
var appiName = 'appi-${prefix}-finops'

var roleStorageBlobDataOwner = 'b7e6dc6d-f1e8-4753-8033-0f276bb0955b'
var roleStorageBlobDataContributor = 'ba92f5b4-2d11-453d-a403-e96b0029c9fe'
var roleStorageQueueDataContributor = '974c5e8b-45b9-4653-ba55-5f855dd0fb88'
var roleStorageTableDataContributor = '0a9a7e1f-b9d0-4cc4-a60d-0319b160aaa3'

// ------------------------------------------------------------------ observabilidade
resource log 'Microsoft.OperationalInsights/workspaces@2023-09-01' = {
  name: logName
  location: location
  tags: tags
  properties: {
    sku: { name: 'PerGB2018' }
    retentionInDays: 30
  }
}

resource appi 'Microsoft.Insights/components@2020-02-02' = {
  name: appiName
  location: location
  tags: tags
  kind: 'web'
  properties: {
    Application_Type: 'web'
    WorkspaceResourceId: log.id
  }
}

// ------------------------------------------------------------------ storage do site estático
resource webStorage 'Microsoft.Storage/storageAccounts@2023-05-01' = {
  name: webStorageName
  location: location
  tags: tags
  kind: 'StorageV2'
  sku: { name: 'Standard_LRS' }
  properties: {
    minimumTlsVersion: 'TLS1_2'
    supportsHttpsTrafficOnly: true
    allowBlobPublicAccess: false
    allowSharedKeyAccess: false
    defaultToOAuthAuthentication: true
  }
}

// ------------------------------------------------------------------ storage de dados (exports + runtime)
resource dataStorage 'Microsoft.Storage/storageAccounts@2023-05-01' = {
  name: dataStorageName
  location: location
  tags: tags
  kind: 'StorageV2'
  sku: { name: 'Standard_LRS' }
  properties: {
    minimumTlsVersion: 'TLS1_2'
    supportsHttpsTrafficOnly: true
    allowBlobPublicAccess: false
    // Os exports do Cost Management gravam no storage pelo provedor de recursos
    allowSharedKeyAccess: true
    accessTier: 'Hot'
  }
}

resource dataBlob 'Microsoft.Storage/storageAccounts/blobServices@2023-05-01' = {
  parent: dataStorage
  name: 'default'
  properties: {
    deleteRetentionPolicy: { enabled: true, days: 7 }
  }
}

resource exportsContainer 'Microsoft.Storage/storageAccounts/blobServices/containers@2023-05-01' = {
  parent: dataBlob
  name: 'cost-exports'
}

resource deploymentsContainer 'Microsoft.Storage/storageAccounts/blobServices/containers@2023-05-01' = {
  parent: dataBlob
  name: 'deployments'
}

resource lifecycle 'Microsoft.Storage/storageAccounts/managementPolicies@2023-05-01' = {
  parent: dataStorage
  name: 'default'
  properties: {
    policy: {
      rules: [
        {
          name: 'exports-retencao'
          enabled: true
          type: 'Lifecycle'
          definition: {
            filters: { blobTypes: [ 'blockBlob' ], prefixMatch: [ 'cost-exports/' ] }
            actions: {
              baseBlob: {
                tierToCool: { daysAfterModificationGreaterThan: 30 }
                delete: { daysAfterModificationGreaterThan: 400 }
              }
            }
          }
        }
      ]
    }
  }
}

// ------------------------------------------------------------------ Azure SQL
resource sql 'Microsoft.Sql/servers@2023-08-01-preview' = {
  name: sqlServerName
  location: location
  tags: tags
  properties: {
    minimalTlsVersion: '1.2'
    publicNetworkAccess: 'Enabled'
    administrators: {
      administratorType: 'ActiveDirectory'
      azureADOnlyAuthentication: true
      login: sqlAdminGroupName
      sid: sqlAdminGroupObjectId
      tenantId: tenant().tenantId
      principalType: 'Group'
    }
  }
}

resource sqlFwAzure 'Microsoft.Sql/servers/firewallRules@2023-08-01-preview' = {
  parent: sql
  name: 'AllowAzureServices'
  properties: {
    startIpAddress: '0.0.0.0'
    endIpAddress: '0.0.0.0'
  }
}

resource sqlDb 'Microsoft.Sql/servers/databases@2023-08-01-preview' = {
  parent: sql
  name: sqlDatabaseName
  location: location
  tags: tags
  sku: {
    name: 'GP_S_Gen5'
    tier: 'GeneralPurpose'
    family: 'Gen5'
    capacity: 2
  }
  properties: {
    autoPauseDelay: 60
    minCapacity: json('0.5')
    maxSizeBytes: 34359738368
    zoneRedundant: false
    requestedBackupStorageRedundancy: 'Local'
  }
}

// ------------------------------------------------------------------ Function App (Flex Consumption)
resource plan 'Microsoft.Web/serverfarms@2024-04-01' = {
  name: planName
  location: location
  tags: tags
  kind: 'functionapp'
  sku: {
    tier: 'FlexConsumption'
    name: 'FC1'
  }
  properties: {
    reserved: true
  }
}

resource func 'Microsoft.Web/sites@2024-04-01' = {
  name: functionAppName
  location: location
  tags: tags
  kind: 'functionapp,linux'
  identity: { type: 'SystemAssigned' }
  properties: {
    serverFarmId: plan.id
    httpsOnly: true
    siteConfig: {
      minTlsVersion: '1.2'
      ftpsState: 'Disabled'
      cors: {
        allowedOrigins: union([
          take(webStorage.properties.primaryEndpoints.web, length(webStorage.properties.primaryEndpoints.web) - 1)
          'http://localhost:8080'
        ], empty(customDomain) ? [] : ['https://${customDomain}'], extraCorsOrigins)
        supportCredentials: false
      }
      appSettings: [
        { name: 'AzureWebJobsStorage__accountName', value: dataStorage.name }
        { name: 'AzureWebJobsStorage__credential', value: 'managedidentity' }
        { name: 'APPLICATIONINSIGHTS_CONNECTION_STRING', value: appi.properties.ConnectionString }
        { name: 'AZURE_TENANT_ID', value: tenant().tenantId }
        { name: 'API_CLIENT_ID', value: apiClientId }
        { name: 'API_SCOPE_NAME', value: 'Dashboard.Read' }
        { name: 'SQL_SERVER', value: sql.properties.fullyQualifiedDomainName }
        { name: 'SQL_DATABASE', value: sqlDatabaseName }
        { name: 'EXPORT_STORAGE_ACCOUNT_URL', value: dataStorage.properties.primaryEndpoints.blob }
        { name: 'EXPORT_CONTAINER', value: exportsContainer.name }
        { name: 'FX_DEFAULT_USD_BRL', value: '5.40' }
        { name: 'ANOMALY_MIN_DELTA_BRL', value: '50' }
      ]
    }
    functionAppConfig: {
      deployment: {
        storage: {
          type: 'blobContainer'
          value: '${dataStorage.properties.primaryEndpoints.blob}${deploymentsContainer.name}'
          authentication: { type: 'SystemAssignedIdentity' }
        }
      }
      scaleAndConcurrency: {
        maximumInstanceCount: 40
        instanceMemoryMB: 2048
      }
      runtime: {
        name: 'python'
        version: '3.11'
      }
    }
  }
}

// ------------------------------------------------------------------ RBAC
resource raFuncBlob 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  scope: dataStorage
  name: guid(dataStorage.id, func.id, roleStorageBlobDataOwner)
  properties: {
    principalId: func.identity.principalId
    principalType: 'ServicePrincipal'
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', roleStorageBlobDataOwner)
  }
}

resource raFuncQueue 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  scope: dataStorage
  name: guid(dataStorage.id, func.id, roleStorageQueueDataContributor)
  properties: {
    principalId: func.identity.principalId
    principalType: 'ServicePrincipal'
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', roleStorageQueueDataContributor)
  }
}

resource raFuncTable 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  scope: dataStorage
  name: guid(dataStorage.id, func.id, roleStorageTableDataContributor)
  properties: {
    principalId: func.identity.principalId
    principalType: 'ServicePrincipal'
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', roleStorageTableDataContributor)
  }
}

resource raDeployWeb 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  scope: webStorage
  name: guid(webStorage.id, deployPrincipalId, roleStorageBlobDataContributor)
  properties: {
    principalId: deployPrincipalId
    principalType: 'ServicePrincipal'
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', roleStorageBlobDataContributor)
  }
}

// ------------------------------------------------------------------ saídas
// ---------- Azure Front Door (domínio customizado + HTTPS gerenciado) ----------
var useFd = !empty(customDomain)
var webHost = replace(replace(webStorage.properties.primaryEndpoints.web, 'https://', ''), '/', '')

resource fd 'Microsoft.Cdn/profiles@2024-02-01' = if (useFd) {
  name: 'afd-${prefix}-finops'
  location: 'global'
  tags: tags
  sku: { name: 'Standard_AzureFrontDoor' }
}

resource fdEndpoint 'Microsoft.Cdn/profiles/afdEndpoints@2024-02-01' = if (useFd) {
  parent: fd
  name: 'finops-${take(suffix, 6)}'
  location: 'global'
  tags: tags
  properties: { enabledState: 'Enabled' }
}

resource fdOriginGroup 'Microsoft.Cdn/profiles/originGroups@2024-02-01' = if (useFd) {
  parent: fd
  name: 'web'
  properties: {
    loadBalancingSettings: { sampleSize: 4, successfulSamplesRequired: 3, additionalLatencyInMilliseconds: 50 }
    healthProbeSettings: { probePath: '/index.html', probeRequestType: 'HEAD', probeProtocol: 'Https', probeIntervalInSeconds: 240 }
  }
}

resource fdOrigin 'Microsoft.Cdn/profiles/originGroups/origins@2024-02-01' = if (useFd) {
  parent: fdOriginGroup
  name: 'static-web'
  properties: {
    hostName: webHost
    originHostHeader: webHost
    httpsPort: 443
    httpPort: 80
    priority: 1
    weight: 1000
    enforceCertificateNameCheck: true
  }
}

resource fdDomain 'Microsoft.Cdn/profiles/customDomains@2024-02-01' = if (useFd) {
  parent: fd
  name: replace(customDomain, '.', '-')
  properties: {
    hostName: customDomain
    tlsSettings: { certificateType: 'ManagedCertificate', minimumTlsVersion: 'TLS12' }
  }
}

resource fdRoute 'Microsoft.Cdn/profiles/afdEndpoints/routes@2024-02-01' = if (useFd) {
  parent: fdEndpoint
  name: 'default'
  dependsOn: [ fdOrigin ]
  properties: {
    originGroup: { id: fdOriginGroup.id }
    customDomains: [ { id: fdDomain.id } ]
    supportedProtocols: [ 'Http', 'Https' ]
    httpsRedirect: 'Enabled'
    forwardingProtocol: 'HttpsOnly'
    linkToDefaultDomain: 'Enabled'
    patternsToMatch: [ '/*' ]
  }
}

output frontDoorHost string = useFd ? fdEndpoint!.properties.hostName : ''
output customDomainValidationToken string = useFd ? fdDomain!.properties.validationProperties.validationToken : ''

output webStorageName string = webStorage.name
output webEndpoint string = webStorage.properties.primaryEndpoints.web
output dataStorageName string = dataStorage.name
output dataStorageId string = dataStorage.id
output functionAppName string = func.name
output functionPrincipalId string = func.identity.principalId
output apiBaseUrl string = 'https://${func.properties.defaultHostName}/api'
output sqlServerFqdn string = sql.properties.fullyQualifiedDomainName
output sqlServerName string = sql.name
output sqlDatabaseName string = sqlDatabaseName
