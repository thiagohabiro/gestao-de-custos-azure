// Publica um site em um profile Front Door existente (compartilhado).
// Cria endpoint + origin group + origin + domínio customizado (certificado gerenciado) + rota.
param profileName string
@description('Nome curto e único do site dentro do profile (ex.: finops)')
param siteName string
param originHost string
param customDomain string
param tags object = {}
param probePath string = '/index.html'

resource fd 'Microsoft.Cdn/profiles@2024-02-01' existing = {
  name: profileName
}

resource endpoint 'Microsoft.Cdn/profiles/afdEndpoints@2024-02-01' = {
  parent: fd
  name: siteName
  location: 'global'
  tags: tags
  properties: { enabledState: 'Enabled' }
}

resource og 'Microsoft.Cdn/profiles/originGroups@2024-02-01' = {
  parent: fd
  name: '${siteName}-og'
  properties: {
    loadBalancingSettings: { sampleSize: 4, successfulSamplesRequired: 3, additionalLatencyInMilliseconds: 50 }
    healthProbeSettings: { probePath: probePath, probeRequestType: 'HEAD', probeProtocol: 'Https', probeIntervalInSeconds: 240 }
  }
}

resource origin 'Microsoft.Cdn/profiles/originGroups/origins@2024-02-01' = {
  parent: og
  name: '${siteName}-origin'
  properties: {
    hostName: originHost
    originHostHeader: originHost
    httpsPort: 443
    httpPort: 80
    priority: 1
    weight: 1000
    enforceCertificateNameCheck: true
  }
}

resource domain 'Microsoft.Cdn/profiles/customDomains@2024-02-01' = {
  parent: fd
  name: replace(customDomain, '.', '-')
  properties: {
    hostName: customDomain
    tlsSettings: { certificateType: 'ManagedCertificate', minimumTlsVersion: 'TLS12' }
  }
}

resource route 'Microsoft.Cdn/profiles/afdEndpoints/routes@2024-02-01' = {
  parent: endpoint
  name: 'default'
  dependsOn: [ origin ]
  properties: {
    originGroup: { id: og.id }
    customDomains: [ { id: domain.id } ]
    supportedProtocols: [ 'Http', 'Https' ]
    httpsRedirect: 'Enabled'
    forwardingProtocol: 'HttpsOnly'
    linkToDefaultDomain: 'Enabled'
    patternsToMatch: [ '/*' ]
  }
}

output endpointHost string = endpoint.properties.hostName
output validationToken string = domain.properties.validationProperties.validationToken
