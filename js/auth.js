// js/auth.js

// Al volver de Google, Supabase deja ?code=... (éxito) o ?error=... en la URL.
// Se guarda antes de que getSession() procese y limpie la URL.
const returnParams = new URLSearchParams(window.location.search);
const hashParams   = new URLSearchParams(window.location.hash.slice(1));

(async () => {
  const { data: { session } } = await _supabase.auth.getSession();
  if (session) { window.location.replace('index.html'); return; }

  const oauthError = returnParams.get('error') || hashParams.get('error');
  if (oauthError || returnParams.has('code')) {
    console.error('OAuth:', oauthError, returnParams.get('error_description') || hashParams.get('error_description'));
    showMsg(
      oauthError === 'access_denied'
        ? 'Cancelaste el acceso con Google.'
        : 'No se pudo entrar con Google. Inténtalo de nuevo.',
      'error'
    );
    history.replaceState(null, '', window.location.pathname);
  }
})();

function showMsg(text, type) {
  const el = document.getElementById('msg');
  el.textContent = text;
  el.className = `msg ${type}`;
}

function clearMsg() {
  const el = document.getElementById('msg');
  el.className = 'msg';
  el.textContent = '';
}

function setGoogleLoading(loading) {
  document.getElementById('btn-google').disabled = loading;
  document.getElementById('google-label').textContent = loading ? 'Abriendo Google...' : 'Continuar con Google';
}

async function handleGoogle() {
  setGoogleLoading(true); clearMsg();
  const { error } = await _supabase.auth.signInWithOAuth({
    provider: 'google',
    options: {
      // Funciona igual en local, previews y producción. Cada dominio debe estar
      // en Supabase → Authentication → URL Configuration → Redirect URLs.
      redirectTo: new URL('auth.html', window.location.href).href,
    },
  });
  if (error) { showMsg('No se pudo abrir Google. Inténtalo de nuevo.', 'error'); setGoogleLoading(false); }
}

// Si se vuelve con el botón "atrás" desde Google, el botón no debe quedar bloqueado
window.addEventListener('pageshow', (e) => { if (e.persisted) setGoogleLoading(false); });

// Eventos (sin manejadores inline, compatible con CSP)
const AUTH_ACTIONS = { handleGoogle };
document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-action]');
  if (el && Object.hasOwn(AUTH_ACTIONS, el.dataset.action)) AUTH_ACTIONS[el.dataset.action]();
});
