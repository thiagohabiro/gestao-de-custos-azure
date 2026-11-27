/* Autenticação com Microsoft Entra ID (MSAL.js, fluxo Authorization Code + PKCE para SPA). */
(function () {
  'use strict';
  const FO = (window.FO = window.FO || {});
  const cfg = window.FINOPS_CONFIG;
  let msal = null;
  let account = null;

  FO.auth = {
    async init() {
      if (cfg.mock) {
        account = { name: 'Usuário Demonstração', username: 'demo@contoso.com' };
        return account;
      }
      if (!window.msal) throw new Error('Biblioteca MSAL não carregada');
      msal = new window.msal.PublicClientApplication({
        auth: {
          clientId: cfg.clientId,
          authority: 'https://login.microsoftonline.com/' + cfg.tenantId,
          redirectUri: window.location.origin + window.location.pathname,
          navigateToLoginRequestUrl: true,
        },
        cache: { cacheLocation: 'sessionStorage', storeAuthStateInCookie: false },
      });
      await msal.initialize();
      const result = await msal.handleRedirectPromise();
      if (result && result.account) account = result.account;
      if (!account) {
        const all = msal.getAllAccounts();
        if (all.length) account = all[0];
      }
      if (account) msal.setActiveAccount(account);
      return account;
    },

    login() {
      return msal.loginRedirect({ scopes: [cfg.apiScope], prompt: 'select_account' });
    },

    logout() {
      if (cfg.mock) { location.reload(); return; }
      return msal.logoutRedirect({ account, postLogoutRedirectUri: window.location.origin + window.location.pathname });
    },

    account() { return account; },

    async token() {
      if (cfg.mock) return 'mock';
      const request = { scopes: [cfg.apiScope], account };
      try {
        const r = await msal.acquireTokenSilent(request);
        return r.accessToken;
      } catch (e) {
        if (e instanceof window.msal.InteractionRequiredAuthError) {
          await msal.acquireTokenRedirect(request);
          return new Promise(() => {}); // redireciona
        }
        throw e;
      }
    },
  };
})();
