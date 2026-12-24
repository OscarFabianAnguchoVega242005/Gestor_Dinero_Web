// js/auth.js
// Google entrega el acceso directamente a esta página y Supabase lo valida,
// así el usuario ve nuestro dominio y no el de Supabase.

// ID público del cliente OAuth (no es secreto). Cada dominio desde el que se use
// debe estar en Google Cloud → Clientes → Orígenes autorizados de JavaScript.
const GOOGLE_CLIENT_ID = '809492001127-8pg1fm8n1kajvn18u3s8cvin1c9uc94n.apps.googleusercontent.com';

function showMsg(text, type) {
  const el = document.getElementById('msg');
  el.textContent = text;
  el.className = `msg ${type}`;
}

// Google recibe el hash y Supabase el valor original: así un token robado
// de otra sesión no se puede reutilizar.
async function createNonce() {
  const hex = bytes => Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
  const nonce = hex(crypto.getRandomValues(new Uint8Array(32)));
  const hash  = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(nonce));
  return { nonce, hashed: hex(new Uint8Array(hash)) };
}

// Se escucha desde el arranque: la etiqueta de Google va justo después de este script.
const googleReady = new Promise((resolve, reject) => {
  window.onGoogleLibraryLoad = resolve;
  // "error" no burbujea, pero sí se captura desde window
  window.addEventListener('error', e => {
    if (e.target?.id === 'gsi-script') reject(new Error('gsi no cargó'));
  }, true);
  setTimeout(() => reject(new Error('gsi tardó demasiado')), 15000);
});
googleReady.catch(() => {}); // el error se muestra en startAuth()

async function startAuth() {
  const { data: { session } } = await _supabase.auth.getSession();
  if (session) { window.location.replace('index.html'); return; }

  const { nonce, hashed } = await createNonce();
  await googleReady;

  google.accounts.id.initialize({
    client_id: GOOGLE_CLIENT_ID,
    nonce: hashed,
    callback: async ({ credential }) => {
      showMsg('Entrando...', 'success');
      const { error } = await _supabase.auth.signInWithIdToken({ provider: 'google', token: credential, nonce });
      if (error) {
        console.error('signInWithIdToken:', error);
        showMsg('No se pudo entrar con Google. Inténtalo de nuevo.', 'error');
        return;
      }
      window.location.replace('index.html');
    },
  });

  const box = document.getElementById('google-btn');
  google.accounts.id.renderButton(box, {
    type: 'standard', theme: 'outline', size: 'large', text: 'continue_with',
    shape: 'rectangular', logo_alignment: 'center', locale: 'es',
    width: Math.min(box.clientWidth, 400),
  });
}

startAuth().catch(err => {
  console.error('auth:', err);
  showMsg('No se pudo cargar el acceso con Google. Revisa tu conexión o el bloqueador de anuncios y recarga la página.', 'error');
});
