// Genera dist/ con el sitio estático y js/config.js.
// Con SUPABASE_URL y SUPABASE_KEY definidas (Vercel) crea la configuración;
// sin ellas usa el js/config.js local.
import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';

const { SUPABASE_URL, SUPABASE_KEY } = process.env;

rmSync('dist', { recursive: true, force: true });
mkdirSync('dist/js', { recursive: true });
for (const f of ['index.html', 'auth.html', 'privacidad.html', 'terminos.html', 'legal.css', 'icon-192.png', 'icon-512.png', 'manifest.webmanifest', 'js/periods.js', 'js/app.js', 'js/auth.js', 'js/auth-ui.js']) {
  cpSync(f, `dist/${f}`);
}

if (SUPABASE_URL && SUPABASE_KEY) {
  // Este archivo llega al navegador: nunca debe llevar una clave con privilegios.
  const legacyRole = SUPABASE_KEY.startsWith('eyJ')
    && JSON.parse(Buffer.from(SUPABASE_KEY.split('.')[1], 'base64url')).role;
  if (SUPABASE_KEY.startsWith('sb_secret_') || legacyRole === 'service_role') {
    console.error('SUPABASE_KEY es una clave secreta. Usa la "publishable" (o "anon").');
    process.exit(1);
  }
  writeFileSync('dist/js/config.js', `const _supabase = supabase.createClient(
  ${JSON.stringify(SUPABASE_URL)},
  ${JSON.stringify(SUPABASE_KEY)},
  { auth: { flowType: 'pkce' } }
);
`);
} else if (existsSync('js/config.js')) {
  cpSync('js/config.js', 'dist/js/config.js');
} else {
  console.error('Faltan las variables SUPABASE_URL y SUPABASE_KEY (o un js/config.js local).');
  process.exit(1);
}
console.log('Sitio generado en dist/');
