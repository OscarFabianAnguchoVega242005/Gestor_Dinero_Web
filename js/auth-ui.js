// js/auth-ui.js (antes script inline en auth.html; movido para poder usar CSP sin unsafe-inline)

/* ── PARTICLES ── */
(function() {
  const container = document.getElementById('particles');
  for (let i = 0; i < 18; i++) {
    const p = document.createElement('div');
    p.className = 'particle';
    const size = Math.random() * 4 + 2;
    p.style.cssText = `
      width:${size}px; height:${size}px;
      left:${Math.random() * 100}%;
      bottom:-${size}px;
      animation-duration:${Math.random() * 12 + 8}s;
      animation-delay:${Math.random() * 10}s;
      opacity:0;
    `;
    container.appendChild(p);
  }
})();

/* ── TABS ── */
function switchTab(tab) {
  const tabs = document.querySelectorAll('.tab');
  document.getElementById('form-login').style.display    = tab === 'login' ? '' : 'none';
  document.getElementById('form-register').style.display = tab === 'register' ? '' : 'none';
  tabs[0].classList.toggle('active', tab === 'login');
  tabs[1].classList.toggle('active', tab === 'register');

  // re-trigger form animation
  const form = document.getElementById('form-' + tab);
  form.style.animation = 'none';
  requestAnimationFrame(() => { form.style.animation = ''; });

  document.getElementById('msg').className = 'msg';
}

/* ── PASSWORD TOGGLE ── */
const EYE_OPEN = `<path stroke-linecap="round" stroke-linejoin="round" d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" /><path stroke-linecap="round" stroke-linejoin="round" d="M2.458 12C3.732 7.943 7.523 5 12 5c4.478 0 8.268 2.943 9.542 7-1.274 4.057-5.064 7-9.542 7-4.477 0-8.268-2.943-9.542-7z" />`;
const EYE_OFF  = `<path stroke-linecap="round" stroke-linejoin="round" d="M13.875 18.825A10.05 10.05 0 0112 19c-4.478 0-8.268-2.943-9.543-7a9.97 9.97 0 011.563-3.029m5.858.908a3 3 0 114.243 4.243M9.878 9.878l4.242 4.242M9.88 9.88l-3.29-3.29m7.532 7.532l3.29 3.29M3 3l3.59 3.59m0 0A9.953 9.953 0 0112 5c4.478 0 8.268 2.943 9.543 7a10.025 10.025 0 01-4.132 5.411m0 0L21 21" />`;

function togglePassword(inputId, btn) {
  const input = document.getElementById(inputId);
  const svg   = btn.querySelector('svg');
  const isHidden = input.type === 'password';
  input.type = isHidden ? 'text' : 'password';
  svg.innerHTML = isHidden ? EYE_OFF : EYE_OPEN;
  btn.setAttribute('aria-label', isHidden ? 'Ocultar contraseña' : 'Ver contraseña');
  // small scale pop
  btn.style.transform = 'translateY(-50%) scale(1.3)';
  setTimeout(() => btn.style.transform = 'translateY(-50%) scale(1)', 150);
}
