// Profile Azure Front Door COMPARTILHADO entre projetos (rg-shared-edge).
// Cada projeto cria apenas seu endpoint/origem/domínio/rota com o módulo infra/modules/frontdoor-site.bicep.
// Deploy: az deployment group create -g rg-shared-edge -f infra/shared/frontdoor.bicep
param profileName string = 'afd-nwe-shared'
param tags object = {
  ambiente: 'producao'
  projeto: 'compartilhado'
  aplicacao: 'front-door'
  'centro-de-custo': 'ti'
  owner: 'ti'
}

resource fd 'Microsoft.Cdn/profiles@2024-02-01' = {
  name: profileName
  location: 'global'
  tags: tags
  sku: { name: 'Standard_AzureFrontDoor' }
}

output profileName string = fd.name
output profileId string = fd.id
