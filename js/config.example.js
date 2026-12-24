// Copia este archivo como js/config.js para trabajar en local.
// Datos en Supabase → Settings → API Keys. Usa la clave "publishable", nunca la "secret".
const SUPABASE_URL = 'https://TU-PROYECTO.supabase.co';
const SUPABASE_KEY = 'sb_publishable_...';

const _supabase = supabase.createClient(SUPABASE_URL, SUPABASE_KEY, { auth: { flowType: 'pkce' } });
