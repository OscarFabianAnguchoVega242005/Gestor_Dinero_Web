// js/auth.js
// Login con Google en la misma pestaña (sin ventanas emergentes): vamos a Google,
// vuelve a esta página con un id_token en el #hash y Supabase lo valida.
// Así Google muestra nuestro dominio y no el de Supabase.

// ID público del cliente OAuth (no es secreto). La dirección de auth.html en cada
// dominio debe estar en Google Cloud → Clientes → URIs de redireccionamiento autorizados.
const GOOGLE_CLIENT_ID = '809492001127-8pg1fm8n1kajvn18u3s8cvin1c9uc94n.apps.googleusercontent.com';
const REDIRECT_URI = new URL('auth.html', window.location.href).href;
const PENDING_KEY  = 'google-login';

// Respuesta de Google; se saca de la URL enseguida para que el token no quede en el historial.
const googleReply = new URLSearchParams(window.location.hash.slice(1));
if (window.location.hash) history.replaceState(null, '', window.location.pathname);

const btnGoogle = document.getElementById('btn-google');

function showMsg(text, type) {
  const el = document.getElementById('msg');
  el.textContent = text;
  el.className = text ? `msg ${type}` : 'msg';
}

function setLoading(text) {
  btnGoogle.disabled = !!text;
  document.getElementById('google-label').textContent = text || 'Continuar con Google';
}

const toHex = bytes => Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
const randomHex = () => toHex(crypto.getRandomValues(new Uint8Array(32)));
const sha256Hex = async text =>
  toHex(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))));

async function goToGoogle() {
  showMsg('');
  setLoading('Abriendo Google...');
  try {
    // state: la respuesta es de este intento. nonce: el token no se puede reutilizar
    // (Google recibe el hash y Supabase el valor original).
    const pending = { state: randomHex(), nonce: randomHex() };
    sessionStorage.setItem(PENDING_KEY, JSON.stringify(pending));
    window.location.assign('https://accounts.google.com/o/oauth2/v2/auth?' + new URLSearchParams({
      client_id: GOOGLE_CLIENT_ID,
      redirect_uri: REDIRECT_URI,
      response_type: 'id_token',
      scope: 'openid email profile',
      state: pending.state,
      nonce: await sha256Hex(pending.nonce),
      prompt: 'select_account',
      hl: 'es',
    }));
  } catch (err) {
    console.error('goToGoogle:', err);
    showMsg('No se pudo abrir Google. Inténtalo de nuevo.', 'error');
    setLoading('');
  }
}

async function finishLogin() {
  const pending = JSON.parse(sessionStorage.getItem(PENDING_KEY) || 'null');
  sessionStorage.removeItem(PENDING_KEY);

  if (googleReply.get('error') === 'access_denied') {
    showMsg('Cancelaste el acceso con Google.', 'error');
    return;
  }
  const token = googleReply.get('id_token');
  if (!token || !pending || googleReply.get('state') !== pending.state) {
    console.error('Respuesta de Google no válida:', googleReply.get('error') || 'state');
    showMsg('No se pudo entrar con Google. Inténtalo de nuevo.', 'error');
    return;
  }

  setLoading('Entrando...');
  const { error } = await _supabase.auth.signInWithIdToken({ provider: 'google', token, nonce: pending.nonce });
  if (error) {
    console.error('signInWithIdToken:', error);
    showMsg('No se pudo entrar con Google. Inténtalo de nuevo.', 'error');
    setLoading('');
    return;
  }
  window.location.replace('index.html');
}

(async () => {
  btnGoogle.addEventListener('click', goToGoogle);
  if (googleReply.has('id_token') || googleReply.has('error')) { await finishLogin(); return; }
  const { data: { session } } = await _supabase.auth.getSession();
  if (session) window.location.replace('index.html');
})();

// Al volver con el botón "atrás" desde Google, el botón no debe quedar bloqueado
window.addEventListener('pageshow', e => { if (e.persisted) setLoading(''); });
