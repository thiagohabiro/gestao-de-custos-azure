/* Autenticação com Microsoft Entra ID (MSAL.js, fluxo Authorization Code + PKCE para SPA).
   Fora de iframe: redirect (como sempre). Dentro do Newave Core (iframe): o Entra ID não abre em iframe,
   então usamos ssoSilent e, se precisar de interação, popup. */
(function () {
  'use strict';
  const FO = (window.FO = window.FO || {});
  const cfg = window.FINOPS_CONFIG;
  let msal = null;
  let account = null;

  // Origens que podem emoldurar o portal. A garantia real é o cabeçalho CSP frame-ancestors (Front Door);
  // esta checagem no navegador evita que o portal rode emoldurado por outro site enquanto o cabeçalho não existe.
  const ORIGENS_CORE = (cfg.coreOrigins || ['https://core.nwenergia.com.br', 'https://core-teste.nwenergia.com.br'])
    .concat(/^(localhost|127\.0\.0\.1)$/.test(location.hostname) ? ['http://localhost:5180'] : []);

  const emIframe = (() => { try { return window.self !== window.top; } catch (e) { return true; } })();
  const respostaMsal = /[#&](code|error)=/.test(location.hash) && /[#&]state=/.test(location.hash);
  // Janela aberta pelo MSAL (popup) ou iframe oculto do ssoSilent: quem lê a resposta é o MSAL da página de origem.
  const janelaAuxiliarMsal = respostaMsal && ((window.opener && window.opener !== window) || emIframe);

  function origensAncestrais() {
    try {
      if (location.ancestorOrigins && location.ancestorOrigins.length) return Array.from(location.ancestorOrigins);
    } catch (e) { /* navegador sem ancestorOrigins */ }
    try { return document.referrer ? [new URL(document.referrer).origin] : []; } catch (e) { return []; }
  }

  const request = () => ({ scopes: [cfg.apiScope] });

  FO.auth = {
    emIframe,
    janelaAuxiliarMsal,

    /** false quando o portal está emoldurado por um site que não é o Newave Core. */
    molduraPermitida() {
      if (!emIframe || janelaAuxiliarMsal) return true;
      const anc = origensAncestrais();
      return anc.length > 0 && anc.every(o => o === location.origin || ORIGENS_CORE.includes(o));
    },

    async init() {
      if (janelaAuxiliarMsal) return new Promise(() => {}); // não inicia o app no popup/iframe do MSAL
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
      if (!emIframe) {
        const result = await msal.handleRedirectPromise();
        if (result && result.account) account = result.account;
      }
      if (!account) {
        const all = msal.getAllAccounts();
        if (all.length) account = all[0];
      }
      if (!account && emIframe) {
        // Dentro do Core: reaproveita a sessão do Entra ID sem interação. Se o navegador bloquear
        // (cookies de terceiros), a tela de login mostra o botão, que abre o popup.
        try {
          const r = await msal.ssoSilent(request());
          account = r.account;
        } catch (e) {
          console.info('ssoSilent indisponível; login por popup.', e && e.errorCode);
        }
      }
      if (account) msal.setActiveAccount(account);
      return account;
    },

    async login() {
      if (emIframe) {
        const r = await msal.loginPopup({ ...request(), prompt: 'select_account' });
        account = r.account;
        msal.setActiveAccount(account);
        location.reload();
        return;
      }
      return msal.loginRedirect({ ...request(), prompt: 'select_account' });
    },

    logout() {
      if (cfg.mock) { location.reload(); return; }
      const destino = window.location.origin + window.location.pathname;
      if (emIframe) return msal.logoutPopup({ account, mainWindowRedirectUri: destino });
      return msal.logoutRedirect({ account, postLogoutRedirectUri: destino });
    },

    account() { return account; },

    async token() {
      if (cfg.mock) return 'mock';
      const req = { ...request(), account };
      try {
        const r = await msal.acquireTokenSilent(req);
        return r.accessToken;
      } catch (e) {
        if (e instanceof window.msal.InteractionRequiredAuthError) {
          if (emIframe) {
            // Popup fora de um clique pode ser bloqueado; a tela mostra o erro e a pessoa tenta de novo.
            const r = await msal.acquireTokenPopup(req);
            return r.accessToken;
          }
          await msal.acquireTokenRedirect(req);
          return new Promise(() => {}); // redireciona
        }
        throw e;
      }
    },
  };
})();
