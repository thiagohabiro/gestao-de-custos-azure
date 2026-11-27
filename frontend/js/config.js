// Configuração do portal. Em produção este arquivo é gerado pelo workflow .github/workflows/web.yml.
// mock: true -> roda com dados fictícios no navegador (sem login e sem API), útil para demonstração.
window.FINOPS_CONFIG = {
  mock: true,
  tenantId: "<tenant-id>",
  clientId: "<client-id do SPA>",
  apiScope: "api://<client-id da API>/Dashboard.Read",
  apiBaseUrl: "https://<function-app>.azurewebsites.net/api",
  appName: "Azure FinOps",
  version: "local"
};
