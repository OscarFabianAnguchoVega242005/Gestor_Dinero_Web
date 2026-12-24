// js/app.js
// Las fechas, los períodos y la lógica de recurrentes están en periods.js

const MAX_AMOUNT     = 2000000000; // la columna amount es integer
const CARRY_CATEGORY = '💰 Saldo anterior';
const WITHDRAW_CATEGORY = '🏦 Retiro de ahorro'; // se guarda como ingreso y resta de lo ahorrado

let currentUser       = null;
let userProfile       = {};
let transactions      = [];
let savingGoals       = [];
let recurringExpenses = [];
let selectedKey       = '';
let currentType       = 'expense';
let editingRecId      = null;
let lastSeenDay       = localISODate(new Date());

// ── Inicialización ────────────────────────────────────────

async function init() {
  try {
    const { data: { session } } = await _supabase.auth.getSession();
    if (!session) { window.location.replace('auth.html'); return; }

    currentUser = session.user;
    // La sesión guardada puede tener el perfil viejo si se cambió en otro equipo
    const { data: fresh } = await _supabase.auth.getUser();
    if (fresh?.user) currentUser = fresh.user;
    const profile = currentUser.user_metadata || {};
    userProfile = {
      full_name:    profile.full_name || currentUser.email,
      pay_period:   ['weekly', 'biweekly', 'monthly'].includes(profile.pay_period) ? profile.pay_period : 'weekly',
      budgets:      { ...profile.budgets },      // límite de gasto por categoría en cada período
      budget_notes: { ...profile.budget_notes }, // descripción opcional de cada límite
      goal_targets: { ...profile.goal_targets }, // cuánto se quiere ahorrar en cada meta
    };
    document.getElementById('user-name').textContent = userProfile.full_name;

    await Promise.all([loadTransactions(), loadSavingGoals(), loadRecurring()]);

    // Con Google no hay formulario de registro: el período se pregunta la primera vez.
    // Si ya hay movimientos se conserva el valor por defecto con el que se agruparon.
    if (!currentUser.user_metadata?.pay_period && !transactions.length) await askPayPeriod();

    selectedKey = getCurrentPeriodKey();
    try { await applyRecurring(); } catch (e) { console.warn('applyRecurring:', e); }

    buildPayPeriodUI();
    buildSavingGoalSelect();
    resetRecurringForm();
    setDefaultDate();
    renderAll();
    document.getElementById('load-state').hidden = true;
    document.getElementById('app-main').hidden = false;
  } catch (err) {
    console.error('init error:', err);
    document.getElementById('load-text').textContent = 'No se pudieron cargar tus datos. Revisa tu conexión.';
    document.getElementById('load-retry').hidden = false;
  }
}

// Preferencias en el perfil de la cuenta: pay_period, budgets, budget_notes o goal_targets
async function saveProfile(changes) {
  const { error } = await _supabase.auth.updateUser({ data: changes });
  if (error) { console.error('saveProfile:', error); showToast('No se pudo guardar, inténtalo de nuevo', 'var(--red)'); return false; }
  Object.assign(userProfile, changes);
  return true;
}

function askPayPeriod() {
  return new Promise(resolve => {
    const btn = document.getElementById('btn-first-period');
    btn.onclick = async () => {
      btn.disabled = true;
      const saved = await saveProfile({ pay_period: document.getElementById('first-period').value });
      btn.disabled = false;
      if (!saved) return;
      closeModal('modal-period');
      resolve();
    };
    openModal('modal-period');
  });
}

async function handleLogout() {
  const { error } = await _supabase.auth.signOut();
  if (error) await _supabase.auth.signOut({ scope: 'local' }); // sin conexión, al menos en este equipo
  window.location.replace('auth.html');
}

// Sesión cerrada en otra pestaña o vencida
_supabase.auth.onAuthStateChange(event => {
  if (event === 'SIGNED_OUT') window.location.replace('auth.html');
});

// Si la app queda abierta de un día para otro, se pone al día al volver a ella
document.addEventListener('visibilitychange', async () => {
  const today = localISODate(new Date());
  if (document.hidden || !currentUser || today === lastSeenDay) return;
  lastSeenDay = today;
  selectedKey = getCurrentPeriodKey();
  setDefaultDate();
  try { await applyRecurring(); } catch (e) { console.warn('applyRecurring:', e); }
  renderAll();
});

// ── Períodos ──────────────────────────────────────────────

function getPeriodType()       { return userProfile.pay_period || 'weekly'; }
function getCurrentPeriodKey() { return getPeriodKey(new Date(), getPeriodType()); }
function labelFor(key)         { return periodLabel(key, getPeriodType(), getCurrentPeriodKey()); }

function periodKeys() {
  return [...new Set([getCurrentPeriodKey(), ...transactions.map(t => t.period_key)])].sort().reverse();
}

function buildPeriodSelector() {
  const keys = periodKeys();
  if (!keys.includes(selectedKey)) selectedKey = getCurrentPeriodKey();

  const sel = document.getElementById('period-select');
  sel.innerHTML = keys.map(k => `<option value="${esc(k)}">${esc(labelFor(k))}</option>`).join('');
  sel.value = selectedKey;
}

function onPeriodChange() {
  selectedKey = document.getElementById('period-select').value;
  renderAll();
}

function openPeriod(key) {
  selectedKey = key;
  switchView('home');
  window.scrollTo(0, 0);
}

// Textos y opciones que dependen de cada cuánto se recibe el sueldo
function buildPayPeriodUI() {
  const type = getPeriodType();
  document.getElementById('period-type').value = type;
  document.getElementById('period-label').textContent =
    { weekly: 'Semana:', biweekly: 'Quincena:', monthly: 'Mes:' }[type];
  document.getElementById('history-title').textContent =
    { weekly: '📊 Historial semanal', biweekly: '📊 Historial quincenal', monthly: '📊 Historial mensual' }[type];
}

async function onPayPeriodChange() {
  const sel = document.getElementById('period-type');
  sel.disabled = true;
  const saved = await saveProfile({ pay_period: sel.value });
  sel.disabled = false;
  if (!saved) { sel.value = getPeriodType(); return; }

  setTransactions(transactions); // se reagrupan según su fecha
  selectedKey = getCurrentPeriodKey();
  buildPayPeriodUI();
  resetRecurringForm();
  renderAll();
  showToast(Object.keys(userProfile.budgets).length
    ? '✅ Período actualizado. Revisa tus límites por categoría' : '✅ Período actualizado', 'var(--green)');
}

// ── Cargar datos ──────────────────────────────────────────

// Supabase devuelve máximo 1000 filas por consulta: se piden por páginas
async function fetchAll(table, ascending) {
  const PAGE = 1000;
  const rows = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await _supabase
      .from(table)
      .select('*')
      .eq('user_id', currentUser.id)
      .order('created_at', { ascending })
      .order('id')
      .range(from, from + PAGE - 1);
    if (error) throw error;
    rows.push(...data);
    if (data.length < PAGE) return rows;
  }
}

async function loadTransactions() { setTransactions(await fetchAll('transactions', false)); }
async function loadSavingGoals()  { savingGoals = await fetchAll('saving_goals', true); }
async function loadRecurring()    { recurringExpenses = await fetchAll('recurring_expenses', true); }

// created_at es la fecha del movimiento. El período se calcula de ella, así se
// puede cambiar entre semanal, quincenal y mensual sin perder la agrupación.
function setTransactions(rows) {
  const type = getPeriodType();
  rows.forEach(t => { if (t.created_at) t.period_key = getPeriodKey(new Date(t.created_at), type); });
  // Del día más reciente al más antiguo, sin importar cuándo se anotó; dentro del día, lo último primero
  transactions = rows
    .map(t => ({ t, day: localISODate(movementDay(t)), time: new Date(t.created_at).getTime() }))
    .sort((a, b) => b.day.localeCompare(a.day) || b.time - a.time)
    .map(({ t }) => t);
}

function addTransactions(rows) { setTransactions([...transactions, ...rows]); }

function periodTxns(key) { return transactions.filter(t => t.period_key === key); }

// Un movimiento de hoy lleva la hora actual; los de otro día, el mediodía
function buildMovement(fields, isoDate = localISODate(new Date())) {
  const date = isoDate === localISODate(new Date()) ? new Date() : parseISODate(isoDate);
  return {
    user_id:      currentUser.id,
    goal_id:      null,
    recurring_id: null,
    ...fields,
    week_day:     weekDayName(date),
    period_key:   getPeriodKey(date, getPeriodType()),
    created_at:   date.toISOString(),
  };
}

// ── Formateo ──────────────────────────────────────────────

// Escapa texto antes de insertarlo en HTML (datos de la BD o del usuario).
function esc(v) {
  return String(v ?? '').replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[c]));
}

function formatCOP(n) { return '$' + Math.abs(n).toLocaleString('es-CO'); }
function formatSigned(n) { return (n < 0 ? '-' : '') + formatCOP(n); }

// Corto, para las barras
function formatShort(n) {
  if (n >= 1000000) return `$${(n / 1000000).toFixed(1).replace('.0', '').replace('.', ',')}M`;
  if (n >= 10000)   return `$${Math.round(n / 1000)}k`;
  if (n >= 1000)    return `$${(n / 1000).toFixed(1).replace('.0', '').replace('.', ',')}k`;
  return '$' + n;
}

// Los montos se escriben con puntos de miles: 50.000 son cincuenta mil, no 50
function readMoney(id) {
  const n = Number(document.getElementById(id).value.replace(/\D/g, ''));
  if (!n)             { showToast('Ingresa un monto válido', 'var(--red)'); return null; }
  if (n > MAX_AMOUNT) { showToast(`El monto máximo es ${formatCOP(MAX_AMOUNT)}`, 'var(--red)'); return null; }
  return n;
}

function formatMoneyInput(input, pasted) {
  let text = input.value;
  const digitsAfterCaret = text.slice(input.selectionStart).replace(/\D/g, '').length;
  if (pasted) text = text.replace(/[.,]\d{1,2}$/, ''); // centavos: 50.000,00
  const digits = text.replace(/\D/g, '').slice(0, 10);
  input.value = digits ? Number(digits).toLocaleString('es-CO') : '';
  let caret = input.value.length;
  for (let left = digitsAfterCaret; left > 0 && caret > 0; caret--) if (/\d/.test(input.value[caret - 1])) left--;
  input.setSelectionRange(caret, caret);
}

function todayDayIndex() { return DAYS.indexOf(weekDayName(new Date())); }

// Día al que pertenece un movimiento. En datos antiguos solo se elegía el día de la
// semana, así que puede no coincidir con created_at: se toma ese día de esa misma semana.
function movementDay(t) {
  const created = new Date(t.created_at);
  const chosen  = DAYS.indexOf(t.week_day);
  return chosen < 0 ? created : addDays(created, chosen - DAYS.indexOf(weekDayName(created)));
}

function movementDate(t) {
  return t.created_at ? `${t.week_day.slice(0, 3)} ${shortDate(movementDay(t))}` : t.week_day;
}

function dayTitle(iso) {
  const date  = parseISODate(iso);
  const today = parseISODate(localISODate(new Date()));
  const name  = `${weekDayName(date)} ${shortDate(date)}`;
  if (iso === localISODate(today))              return `Hoy · ${name}`;
  if (iso === localISODate(addDays(today, -1))) return `Ayer · ${name}`;
  return name;
}

let toastTimer;
function showToast(msg, color) {
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.style.color = color || 'var(--textP)';
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 3000);
}

// ── Render principal ──────────────────────────────────────

function sumOf(rows)       { return rows.reduce((sum, t) => sum + t.amount, 0); }
function isWithdrawal(t)   { return t.type === 'income' && t.category === WITHDRAW_CATEGORY; }
function isSavingMove(t)   { return t.type === 'saving' || isWithdrawal(t); }
function savedIn(rows)     { return rows.filter(isSavingMove).reduce((sum, t) => sum + (t.type === 'saving' ? t.amount : -t.amount), 0); }
// goalId null: ahorros sin meta. Una meta borrada también cuenta como "sin meta".
function goalOf(t)         { return savingGoals.some(g => g.id === t.goal_id) ? t.goal_id : null; }
function goalTotal(goalId, rows = transactions) { return savedIn(rows.filter(t => goalOf(t) === goalId)); }

function renderAll() {
  buildPeriodSelector();
  const txns    = periodTxns(selectedKey);
  const income  = sumOf(txns.filter(t => t.type === 'income' && !isWithdrawal(t)));
  const expense = sumOf(txns.filter(t => t.type === 'expense'));
  const saved   = savedIn(txns);
  const balance = income - expense - saved;
  const spendPct = income === 0 ? 0 : Math.max(0, Math.min(100, Math.round(((expense + saved) / income) * 100)));

  const balEl = document.getElementById('balance-amount');
  balEl.textContent = formatSigned(balance);
  balEl.className   = `balance-amount ${balance >= 0 ? 'positive' : 'negative'}`;

  document.getElementById('stat-income').textContent   = formatCOP(income);
  document.getElementById('stat-expenses').textContent = formatCOP(expense);
  document.getElementById('stat-saved').textContent    = formatSigned(saved);
  document.getElementById('stat-pct').textContent      = income ? spendPct + '%' : '—';

  const pw = document.getElementById('progress-wrap');
  if (income > 0) {
    pw.style.display = 'block';
    const fill = document.getElementById('progress-fill');
    fill.style.width      = spendPct + '%';
    fill.style.background = spendPct > 80
      ? 'linear-gradient(90deg,#f87171,#ef4444)'
      : 'linear-gradient(90deg,#7c5cbf,#a855f7)';
    document.getElementById('progress-label').textContent = `Usado: ${spendPct}% del ingreso`;
  } else {
    pw.style.display = 'none';
  }

  const isCurrent = selectedKey === getCurrentPeriodKey();
  document.getElementById('money-alert').classList.toggle('show', balance < 0 && isCurrent);
  renderCarryOver(isCurrent);
  renderPending(isCurrent, balance);

  renderDayBars(txns);
  renderCategories(txns, expense);
  renderTxList(txns);
  renderSavings();
  renderHistory();
  renderRecurringList();
}

// Lo que sobró en el período anterior se puede sumar a este, una sola vez
function carryOverAmount() {
  const currentKey = getCurrentPeriodKey();
  if (periodTxns(currentKey).some(t => t.category === CARRY_CATEGORY)) return 0;
  const previousKey = getPeriodKey(addDays(parseISODate(currentKey), -1), getPeriodType());
  return Math.max(0, balanceOf(previousKey));
}

function renderCarryOver(isCurrent) {
  const amount = isCurrent ? carryOverAmount() : 0;
  const btn    = document.getElementById('carry-over');
  btn.classList.toggle('show', amount > 0);
  const previous = { weekly: 'la semana pasada', biweekly: 'la quincena pasada', monthly: 'el mes pasado' }[getPeriodType()];
  btn.textContent = `Te sobraron ${formatCOP(amount)} de ${previous}. Sumarlos ➕`;
}

async function handleCarryOver() {
  const amount = carryOverAmount();
  if (!amount) return;
  await saveMovement([buildMovement({
    type: 'income', amount, description: 'Saldo del período anterior', category: CARRY_CATEGORY,
  })]);
}

// Gastos de la lista que todavía no llegan en este período
function pendingRecurring() {
  const today = parseISODate(localISODate(new Date()));
  const type  = getPeriodType();
  const { end } = periodRange(getCurrentPeriodKey(), type);
  return recurringExpenses.reduce((sum, r) =>
    sum + r.amount * planRecurring(r, addDays(today, 1), end, transactions, type).length, 0);
}

function renderPending(isCurrent, balance) {
  const pending = isCurrent ? pendingRecurring() : 0;
  const el = document.getElementById('pending-info');
  el.hidden = !pending;
  el.textContent = `📋 Faltan ${formatCOP(pending)} en gastos de tu lista. Después te quedarían ${formatSigned(balance - pending)}.`;
}

function renderDayBars(txns) {
  const map = {};
  DAYS.forEach(d => map[d] = 0);
  txns.filter(t => t.type === 'expense').forEach(t => {
    map[t.week_day] = (map[t.week_day] || 0) + t.amount;
  });

  const maxVal    = Math.max(...Object.values(map), 1);
  const isCurrent = selectedKey === getCurrentPeriodKey();
  const todayIdx  = todayDayIndex();
  const MAX_H     = 36;

  document.getElementById('day-bars').innerHTML = DAYS.map((d, i) => {
    const val     = map[d];
    const barH    = val === 0 ? 3 : Math.max(6, (val / maxVal) * MAX_H);
    const isToday = isCurrent && i === todayIdx;
    const cls     = isToday ? 'today' : val > 0 ? 'has-value' : '';
    return `
      <div class="day-col">
        <div class="day-amount" style="color:${isToday ? 'var(--purpleP)' : 'var(--textM)'}">${val > 0 ? formatShort(val) : ''}</div>
        <div class="day-bar ${cls}" style="height:${barH}px"></div>
        <div class="day-name ${isToday ? 'today' : ''}">${d.substring(0, 2)}</div>
      </div>`;
  }).join('');
}

function renderCategories(txns, totalExpense) {
  const budgets = userProfile.budgets;
  const map = Object.fromEntries(Object.keys(budgets).map(cat => [cat, 0]));
  txns.filter(t => t.type === 'expense').forEach(t => { map[t.category] = (map[t.category] || 0) + t.amount; });
  const entries = Object.entries(map).sort((a, b) => b[1] - a[1]);

  document.getElementById('cat-list').innerHTML = entries.map(([cat, amt]) => {
    const limit = budgets[cat];
    const description = limit && userProfile.budget_notes[cat];
    const pct   = limit ? Math.round((amt / limit) * 100) : totalExpense ? Math.round((amt / totalExpense) * 100) : 0;
    const level = !limit ? '' : pct > 100 ? 'over' : pct >= 80 ? 'near' : 'fine';
    const note  = !limit ? '' : amt > limit ? `Te pasaste por ${formatCOP(amt - limit)}` : `Te quedan ${formatCOP(limit - amt)} (${pct}% usado)`;
    return `
      <button class="cat-row" data-action="openBudgetModal" data-arg="${esc(cat)}" aria-label="Límite de ${esc(cat)}">
        <span class="cat-row-top"><span class="cat-name">${esc(cat)}</span><span class="cat-amt">${formatCOP(amt)}${limit ? `<small> / ${formatCOP(limit)}</small>` : ''}</span></span>
        <span class="cat-fill"><span class="cat-inner ${level}" style="width:${Math.min(100, pct)}%"></span></span>
        ${description ? `<span class="cat-note">📝 ${esc(description)}</span>` : ''}
        ${note ? `<span class="cat-note ${level}">${note}</span>` : ''}
      </button>`;
  }).join('') || '<div class="empty-state">Aquí verás en qué gastas</div>';
}

// ── Límites por categoría ─────────────────────────────────

function openBudgetModal(category) {
  const sel = document.getElementById('budget-category');
  const options = [...document.getElementById('add-category').options].map(o => o.value);
  if (category && !options.includes(category)) options.push(category);
  sel.innerHTML = options.map(c => `<option value="${esc(c)}">${esc(c)}</option>`).join('');
  if (category) sel.value = category;
  document.getElementById('budget-msg').textContent =
    `¿Cuánto quieres gastar como máximo ${{ weekly: 'cada semana', biweekly: 'cada quincena', monthly: 'cada mes' }[getPeriodType()]}? Te avisamos al llegar al 80%.`;
  onBudgetCategoryChange();
  openModal('modal-budget');
  document.getElementById('budget-amount').focus();
}

function onBudgetCategoryChange() {
  const category = document.getElementById('budget-category').value;
  const limit = userProfile.budgets[category];
  document.getElementById('budget-desc').value = userProfile.budget_notes[category] || '';
  document.getElementById('budget-amount').value = limit ? limit.toLocaleString('es-CO') : '';
  document.getElementById('budget-remove').hidden = !limit;
}

async function handleBudget() {
  const amount = readMoney('budget-amount');
  if (!amount) return;
  const category = document.getElementById('budget-category').value;
  const { [category]: _, ...notes } = userProfile.budget_notes;
  const description = document.getElementById('budget-desc').value.trim();
  if (description) notes[category] = description;
  await saveBudgets({ ...userProfile.budgets, [category]: amount }, notes, '🎯 Límite guardado');
}

async function removeBudget() {
  const category = document.getElementById('budget-category').value;
  const { [category]: _limit, ...budgets } = userProfile.budgets;
  const { [category]: _note, ...notes } = userProfile.budget_notes;
  await saveBudgets(budgets, notes, 'Límite quitado');
}

async function saveBudgets(budgets, budget_notes, message) {
  if (!await saveProfile({ budgets, budget_notes })) return;
  closeModal('modal-budget');
  renderAll();
  showToast(message, 'var(--purpleP)');
}

function budgetWarning(category, key) {
  const limit = userProfile.budgets[category];
  if (!limit) return null;
  const spent = sumOf(periodTxns(key).filter(t => t.type === 'expense' && t.category === category));
  const name  = category.split(' ').slice(1).join(' ');
  if (spent > limit)        return `⚠️ Te pasaste ${formatCOP(spent - limit)} del límite de ${name}`;
  if (spent >= limit * 0.8) return `⚠️ Llevas el ${Math.round((spent / limit) * 100)}% del límite de ${name}`;
  return null;
}

function renderTxList(txns) {
  if (!txns.length) {
    document.getElementById('tx-list').innerHTML = '<div class="empty-state">Sin movimientos en este período</div>';
    return;
  }
  let lastDay = '';
  document.getElementById('tx-list').innerHTML = txns.map(t => {
    const day    = localISODate(movementDay(t));
    const header = day === lastDay ? '' : `<h4 class="tx-day">${esc(dayTitle(day))}</h4>`;
    lastDay = day;
    const isIncome = t.type === 'income';
    const isSaving = t.type === 'saving';
    const cls      = isIncome ? 'income' : isSaving ? 'saving' : 'expense';
    const sign     = isIncome ? '+' : '-';
    const emoji    = t.category.split(' ')[0];
    const goalName = isSavingMove(t) && t.goal_id
      ? (savingGoals.find(g => g.id === t.goal_id)?.name || '') : '';
    const meta = goalName
      ? goalName : t.category.split(' ').slice(1).join(' ');
    const recTag = t.recurring_id
      ? ' <span style="font-size:9px;color:var(--orange);font-weight:600">🔄</span>' : '';
    return `${header}
      <div class="tx-item">
        <div class="tx-icon ${cls}">${esc(emoji)}</div>
        <button class="tx-info" data-action="openEditModal" data-arg="${esc(t.id)}" aria-label="Editar ${esc(t.description)}">
          <span class="tx-desc">${esc(t.description)}${recTag}</span>
          <span class="tx-meta">${esc(meta)} ✎</span>
        </button>
        <div class="tx-right">
          <span class="tx-amount ${cls}">${sign}${formatCOP(t.amount)}</span>
          <button class="btn-del" data-del="tx" data-id="${esc(t.id)}" aria-label="Eliminar movimiento">✕</button>
        </div>
      </div>`;
  }).join('');
}

// ── Ahorros ───────────────────────────────────────────────

function renderSavings() {
  document.getElementById('savings-grand-total').textContent = formatSigned(savedIn(transactions));
  document.getElementById('savings-goals-count').textContent =
    `${savingGoals.length} meta${savingGoals.length !== 1 ? 's' : ''} de ahorro`;

  const cards = savingGoals.map(g => goalCard(g.id, g.name));
  if (goalTotal(null)) cards.push(goalCard('', 'Sin meta'));
  document.getElementById('savings-grid').innerHTML = cards.join('')
    || '<div class="savings-empty empty-state">Aún no tienes metas de ahorro.<br>¡Crea una abajo!</div>';

  const moves = transactions.filter(isSavingMove).slice(0, 20);
  document.getElementById('saving-tx-list').innerHTML = moves.map(t => {
    const goalName = savingGoals.find(g => g.id === t.goal_id)?.name || 'Sin meta';
    const out = isWithdrawal(t);
    return `
      <div class="tx-item">
        <div class="tx-icon saving">${out ? '↩️' : '🏦'}</div>
        <button class="tx-info" data-action="openEditModal" data-arg="${esc(t.id)}" aria-label="Editar ${esc(t.description)}">
          <span class="tx-desc">${esc(t.description)}</span>
          <span class="tx-meta">${esc(goalName)} · ${esc(movementDate(t))} ✎</span>
        </button>
        <div class="tx-right">
          <span class="tx-amount ${out ? 'expense' : 'saving'}">${out ? '-' : '+'}${formatCOP(t.amount)}</span>
          <button class="btn-del" data-del="tx" data-id="${esc(t.id)}" aria-label="Eliminar movimiento">✕</button>
        </div>
      </div>`;
  }).join('') || '<div class="empty-state">Sin depósitos aún</div>';
}

function goalCard(id, name) {
  const total  = goalTotal(id || null);
  const target = id ? userProfile.goal_targets[id] : null;
  const pct    = target ? Math.max(0, Math.min(100, Math.floor((total / target) * 100))) : 0;
  const status = !target ? (id ? 'Sin objetivo todavía' : 'Ahorros sin asignar')
    : total >= target ? '🎉 ¡Meta cumplida!' : `Te faltan ${formatCOP(target - total)}`;
  return `
    <div class="saving-card">
      ${id ? `<button class="saving-card-del" data-del="goal" data-id="${esc(id)}" aria-label="Eliminar meta">✕</button>` : ''}
      <div class="saving-card-name">${esc(name)}</div>
      <div class="saving-card-amount">${formatSigned(total)}</div>
      ${target ? `<div class="saving-card-count">de ${formatCOP(target)} · ${pct}%</div>
      <div class="goal-bar"><div class="${total >= target ? 'done' : ''}" style="width:${pct}%"></div></div>` : ''}
      <div class="saving-card-count">${status}</div>
      <div class="saving-card-actions">
        <button data-action="saveToGoal" data-arg="${esc(id)}">Ahorrar</button>
        ${total > 0 ? `<button data-action="openWithdrawModal" data-arg="${esc(id)}">Retirar</button>` : ''}
        ${id ? `<button data-action="editGoal" data-arg="${esc(id)}" aria-label="Editar meta">Editar</button>` : ''}
      </div>
    </div>`;
}

function buildSavingGoalSelect() {
  const sel = document.getElementById('add-saving-goal');
  sel.innerHTML = '<option value="">— Sin asignar —</option>'
    + savingGoals.map(g => `<option value="${esc(g.id)}">${esc(g.name)}</option>`).join('');
}

let editingGoalId = null;

function openGoalModal(goal = null) {
  editingGoalId = goal?.id || null;
  const target  = goal && userProfile.goal_targets[goal.id];
  document.getElementById('goal-title').textContent = goal ? '✏️ Editar meta' : '🏦 Nueva meta de ahorro';
  document.getElementById('goal-ok').textContent    = goal ? 'Guardar' : 'Crear';
  document.getElementById('goal-name').value   = goal?.name || '';
  document.getElementById('goal-target').value = target ? target.toLocaleString('es-CO') : '';
  openModal('modal-new-goal');
  document.getElementById('goal-name').focus();
}

function editGoal(id) {
  const goal = savingGoals.find(g => g.id === id);
  if (goal) openGoalModal(goal);
}

function saveToGoal(id) {
  switchView('add');
  setType('saving');
  document.getElementById('add-saving-goal').value = id;
  document.getElementById('add-amount').focus();
}

async function handleGoal() {
  const name = document.getElementById('goal-name').value.trim();
  if (!name) return showToast('Ingresa un nombre', 'var(--red)');
  const hasTarget = document.getElementById('goal-target').value !== '';
  const target    = hasTarget ? readMoney('goal-target') : null;
  if (hasTarget && !target) return;

  const table = _supabase.from('saving_goals');
  const { data, error } = await (editingGoalId
    ? table.update({ name }).eq('id', editingGoalId)
    : table.insert([{ user_id: currentUser.id, name }])
  ).select().single();
  if (error) { console.error('goal:', error); showToast('Error al guardar la meta', 'var(--red)'); return; }

  const wasEditing = !!editingGoalId;
  if (wasEditing) Object.assign(savingGoals.find(g => g.id === data.id), data);
  else savingGoals.push(data);
  editingGoalId = data.id; // si falla el objetivo, al reintentar no se crea otra meta
  buildSavingGoalSelect();
  renderAll();

  if ((userProfile.goal_targets[data.id] || null) !== target) {
    // De paso se limpian los objetivos de metas que ya no existen
    const targets = Object.fromEntries(Object.entries(userProfile.goal_targets).filter(([id]) => savingGoals.some(g => g.id === id)));
    if (target) targets[data.id] = target; else delete targets[data.id];
    if (!await saveProfile({ goal_targets: targets })) return;
  }
  closeModal('modal-new-goal');
  renderAll();
  showToast(wasEditing ? '✅ Meta actualizada' : '✅ Meta creada', 'var(--blue)');
}

// ── Retirar de un ahorro ──────────────────────────────────

let withdrawGoalId = null;

function openWithdrawModal(id) {
  withdrawGoalId = id || null;
  const name = savingGoals.find(g => g.id === withdrawGoalId)?.name || 'Sin meta';
  document.getElementById('withdraw-msg').textContent =
    `Tienes ${formatCOP(goalTotal(withdrawGoalId))} en "${name}". Lo que retires vuelve a tu balance de hoy.`;
  document.getElementById('withdraw-amount').value = '';
  openModal('modal-withdraw');
  document.getElementById('withdraw-amount').focus();
}

function withdrawAll() {
  document.getElementById('withdraw-amount').value = goalTotal(withdrawGoalId).toLocaleString('es-CO');
}

async function handleWithdraw() {
  const amount = readMoney('withdraw-amount');
  if (!amount) return;
  const available = goalTotal(withdrawGoalId);
  if (amount > available) return showToast(`Solo tienes ${formatCOP(available)} ahí`, 'var(--red)');
  const name = savingGoals.find(g => g.id === withdrawGoalId)?.name;
  if (await saveMovement([buildMovement({
    type: 'income', amount, category: WITHDRAW_CATEGORY, goal_id: withdrawGoalId,
    description: name ? `Retiro de ${name}` : 'Retiro de ahorro',
  })])) closeModal('modal-withdraw');
}

// ── Editar un movimiento ──────────────────────────────────

let editingTx = null;

function openEditModal(id) {
  const t = transactions.find(x => x.id === id);
  if (!t) return;
  editingTx = t;
  const fill = (selId, sourceId, value) => {
    const sel = document.getElementById(selId);
    sel.innerHTML = document.getElementById(sourceId).innerHTML;
    if (![...sel.options].some(o => o.value === value)) sel.add(new Option(value, value));
    sel.value = value;
  };
  document.getElementById('edit-amount').value = t.amount.toLocaleString('es-CO');
  document.getElementById('edit-desc').value   = t.description;
  document.getElementById('edit-cat-group').hidden  = t.type !== 'expense';
  document.getElementById('edit-goal-group').hidden = !isSavingMove(t);
  if (t.type === 'expense') fill('edit-category', 'add-category', t.category);
  if (isSavingMove(t))      fill('edit-goal', 'add-saving-goal', goalOf(t) || '');
  // La fecha de un gasto automático la decide la lista: cambiarla podría repetir u omitir cobros
  document.getElementById('edit-date-group').hidden = !!t.recurring_id;
  const date = document.getElementById('edit-date');
  date.max   = localISODate(new Date());
  date.value = localISODate(movementDay(t));
  openModal('modal-edit');
}

async function handleEdit() {
  const t = editingTx;
  const amount = readMoney('edit-amount');
  if (!t || !amount) return;
  const changes = { amount, description: document.getElementById('edit-desc').value.trim() || t.description };
  if (t.type === 'expense') changes.category = document.getElementById('edit-category').value;
  if (isSavingMove(t))      changes.goal_id  = document.getElementById('edit-goal').value || null;

  const date = document.getElementById('edit-date').value;
  if (!t.recurring_id && date !== localISODate(movementDay(t))) {
    if (!date || date > localISODate(new Date()) || date < '2000-01-01')
      return showToast('Elige una fecha de hoy o anterior', 'var(--red)');
    const { week_day, period_key, created_at } = buildMovement({}, date);
    Object.assign(changes, { week_day, period_key, created_at });
  }

  // Se comprueba cómo quedaría todo antes de guardar
  const updated = { ...t, ...changes };
  const others  = transactions.filter(x => x !== t);
  const after   = [...others, updated];
  if (isSavingMove(t) && [t, updated].some(x => goalTotal(goalOf(x), after) < 0))
    return showToast('Ese ahorro quedaría en negativo por los retiros', 'var(--red)');
  if (t.type === 'saving' && amount > t.amount && balanceOf(updated.period_key, others) < amount)
    return showToast('No te alcanza para ahorrar eso en ese período', 'var(--red)');

  const { data, error } = await _supabase.from('transactions').update(changes).eq('id', t.id).select().single();
  if (error) { console.error('edit:', error); showToast('Error al guardar', 'var(--red)'); return; }
  setTransactions([...others, data]);
  closeModal('modal-edit');
  renderAll();
  showToast((data.type === 'expense' && budgetWarning(data.category, data.period_key)) || '✅ Cambios guardados');
}

// Pide confirmación y ejecuta los borrados en orden. Si alguno falla, se recarga
// todo para mostrar lo que de verdad quedó guardado.
// option (opcional): { label, run(marcada) } muestra una casilla y se ejecuta tras los borrados.
function confirmAction(title, message, doneMessage, buildDeletes, option = null) {
  document.getElementById('modal-title').textContent = title;
  document.getElementById('modal-msg').textContent   = message;
  const check = document.getElementById('modal-check');
  check.checked = false;
  document.getElementById('modal-check-row').hidden = !option?.label;
  document.getElementById('modal-check-label').textContent = option?.label || '';
  document.getElementById('modal-ok').onclick = async () => {
    closeModal('modal-confirm');
    let failed = false;
    for (const query of buildDeletes()) {
      const { error } = await query;
      if (error) { console.error('delete:', error); failed = true; break; }
    }
    if (!failed && option) failed = !await option.run(check.checked);
    try {
      await Promise.all([loadTransactions(), loadSavingGoals(), loadRecurring()]);
    } catch (e) { console.error('reload:', e); failed = true; }
    if (editingRecId && !recurringExpenses.some(r => r.id === editingRecId)) resetRecurringForm();
    buildSavingGoalSelect();
    renderAll();
    showToast(failed ? 'No se pudo completar, inténtalo de nuevo' : doneMessage, failed ? 'var(--red)' : undefined);
  };
  openModal('modal-confirm');
}

function confirmDeleteGoal(id, name) {
  const total = goalTotal(id);
  confirmAction('Eliminar meta',
    `¿Borrar "${name}" con todos sus depósitos y retiros?` + (total ? ` Los ${formatCOP(total)} volverán al balance de la fecha en que los ahorraste.` : ''),
    '🗑️ Meta eliminada', () => [
      _supabase.from('transactions').delete().eq('goal_id', id),
      _supabase.from('saving_goals').delete().eq('id', id),
    ]);
}

// ── Agregar sueldo ────────────────────────────────────────

function openSalaryModal() {
  document.getElementById('salary-amount').value = '';
  document.getElementById('salary-desc').value   = '';
  openModal('modal-salary');
  document.getElementById('salary-amount').focus();
}

async function handleSalary() {
  const amount = readMoney('salary-amount');
  if (!amount) return;
  const description = document.getElementById('salary-desc').value.trim() || 'Sueldo';
  if (await saveMovement([buildMovement({ type: 'income', amount, description, category: '💵 Sueldo' })])) {
    closeModal('modal-salary');
  }
}

// ── Agregar transacción manual ────────────────────────────

function setType(type) {
  if (type === 'recurring') { switchView('recurring'); return; }
  currentType = type;
  ['expense','income','saving','recurring'].forEach(t => {
    document.getElementById(`type-${t}`)?.classList.toggle('active', t === type);
  });
  document.getElementById('cat-group').style.display    = type === 'expense' ? 'block' : 'none';
  document.getElementById('saving-group').style.display = type === 'saving'  ? 'block' : 'none';
  const btn = document.getElementById('btn-submit');
  btn.className   = `btn-submit ${type}`;
  btn.textContent = { expense:'Registrar gasto', income:'Registrar ingreso', saving:'Registrar ahorro' }[type];
}

function setDefaultDate() {
  const input = document.getElementById('add-date');
  input.max = input.value = localISODate(new Date());
}

async function handleAdd() {
  const amount = readMoney('add-amount');
  if (!amount) return;
  const date = document.getElementById('add-date').value;
  if (!date || date > localISODate(new Date()) || date < '2000-01-01')
    return showToast('Elige una fecha de hoy o anterior', 'var(--red)');

  let category = '💰 Ingreso';
  let goalId   = null;
  if (currentType === 'expense') category = document.getElementById('add-category').value;
  if (currentType === 'saving') {
    category = '🏦 Ahorro';
    goalId   = document.getElementById('add-saving-goal').value || null;
  }

  const movement = buildMovement({
    type:        currentType,
    amount,
    description: document.getElementById('add-desc').value.trim()
      || { expense: 'Gasto', income: 'Ingreso', saving: 'Ahorro' }[currentType],
    category,
    goal_id:     goalId,
  }, date);

  // No alcanza: se pregunta antes de dejar el balance en negativo
  if (currentType !== 'income' && amount > balanceOf(movement.period_key)) { openMoneyModal(movement); return; }
  await saveMovement([movement]);
}

// Guarda uno o más movimientos juntos: o entran todos o ninguno.
async function saveMovement(rows) {
  const { type, period_key } = rows[rows.length - 1];
  const { data, error } = await _supabase.from('transactions').insert(rows).select();
  if (error) { console.error('saveMovement:', error); showToast('Error al guardar', 'var(--red)'); return false; }

  addTransactions(data);
  document.getElementById('add-amount').value = '';
  document.getElementById('add-desc').value   = '';
  setDefaultDate();
  selectedKey = period_key;
  switchView('home');
  const last    = rows[rows.length - 1];
  const target  = type === 'saving' && userProfile.goal_targets[last.goal_id];
  const total   = target ? goalTotal(last.goal_id) : 0;
  const reached = target && total >= target && total - last.amount < target;
  showToast(
    (type === 'expense' && budgetWarning(last.category, period_key))
      || (reached && '🎉 ¡Cumpliste tu meta de ahorro!')
      || (isWithdrawal(last) && '✅ Retiro registrado')
      || { expense: '✅ Gasto registrado', income: '✅ Ingreso registrado', saving: '✅ Ahorro registrado' }[type],
    { expense: 'var(--textP)', income: 'var(--green)', saving: 'var(--blue)' }[type]
  );
  return true;
}

// ── ¿Te queda dinero? ─────────────────────────────────────

let pendingMovement = null; // gasto o ahorro que espera a que se agregue dinero

function balanceOf(key, rows = transactions) {
  return rows.filter(t => t.period_key === key).reduce((sum, t) => sum + (t.type === 'income' ? t.amount : -t.amount), 0);
}

function openMoneyModal(movement) {
  pendingMovement = movement || null;
  const balance = balanceOf(pendingMovement?.period_key || getCurrentPeriodKey());
  const what    = pendingMovement?.type === 'saving' ? 'ahorrar' : 'gastar';
  document.getElementById('money-msg').textContent = pendingMovement
    ? `Quieres ${what} ${formatSigned(movement.amount)} y tu balance es ${formatSigned(balance)}. Te faltan ${formatSigned(movement.amount - balance)}.`
    : `Tu balance es ${formatSigned(balance)}. Si tienes más dinero, agrégalo para ponerte al día.`;
  document.getElementById('money-amount').value = '';
  document.getElementById('money-ok').textContent =
    !pendingMovement ? 'Agregar' : what === 'ahorrar' ? 'Agregar y ahorrar' : 'Agregar y registrar';
  // Un gasto puede ser real aunque no se haya anotado el ingreso; ahorrar lo que no hay, no.
  document.getElementById('money-skip').style.display = pendingMovement?.type === 'expense' ? 'block' : 'none';
  openModal('modal-money');
  document.getElementById('money-amount').focus();
}

async function submitMoney(rows) {
  if (await saveMovement(rows)) closeModal('modal-money');
}

async function handleMoney() {
  const amount = readMoney('money-amount');
  if (!amount) return;

  if (pendingMovement?.type === 'saving') {
    const missing = pendingMovement.amount - balanceOf(pendingMovement.period_key);
    if (amount < missing) return showToast(`Para ese ahorro te faltan ${formatCOP(missing)}`, 'var(--red)');
  }

  // El dinero entra en la misma fecha que el movimiento, para que cuadre su período
  const income = buildMovement({
    type: 'income', amount, description: 'Dinero agregado', category: '💰 Ingreso',
  }, pendingMovement ? localISODate(new Date(pendingMovement.created_at)) : undefined);
  await submitMoney(pendingMovement ? [income, pendingMovement] : [income]);
}

async function skipMoney() {
  if (pendingMovement?.type === 'expense') await submitMoney([pendingMovement]);
}

// ── Gastos recurrentes ────────────────────────────────────

let recFreqTouched = false; // si ya se eligió la frecuencia a mano, no se sugiere otra

function resetRecurringForm(rec = null) {
  const type = getPeriodType();
  const rule = rec ? recurringRule(rec) : { kind: 'weekdays', days: DAYS.slice(0, 5) };
  editingRecId   = rec?.id || null;
  recFreqTouched = !!rec;

  document.getElementById('rec-frequency').innerHTML = [
    ['weekdays', 'Ciertos días de la semana'],
    ['monthday', { weekly: 'Una vez al mes (elige el día)', biweekly: 'Una vez al mes (elige la quincena)', monthly: 'Una vez al mes, un día fijo' }[type]],
    ['period',   { weekly: 'Todas las semanas', biweekly: 'En las dos quincenas', monthly: 'Una vez al mes, al empezar el mes' }[type]],
  ].map(([value, text]) => `<option value="${value}">${text}</option>`).join('');
  document.getElementById('rec-frequency').value = rule.kind;

  document.getElementById('rec-monthday').innerHTML = (type === 'biweekly'
    ? [[1, '1ra quincena (del 1 al 15)'], [16, '2da quincena (del 16 a fin de mes)']]
    : Array.from({ length: 31 }, (_, i) => [i + 1, `Día ${i + 1}`])
  ).map(([value, text]) => `<option value="${value}">${text}</option>`).join('');
  const day = rule.day || 1;
  document.getElementById('rec-monthday').value = type === 'biweekly' ? (day <= 15 ? 1 : 16) : day;
  document.getElementById('rec-monthday-label').textContent = type === 'biweekly' ? '¿En qué quincena lo pagas?' : '¿Qué día del mes lo pagas?';

  document.getElementById('rec-name').value     = rec?.name || '';
  document.getElementById('rec-amount').value   = rec ? rec.amount.toLocaleString('es-CO') : '';
  const category = document.getElementById('rec-category');
  if (rec) category.value = rec.category; else category.selectedIndex = 0;
  document.querySelectorAll('#rec-days-group input[type=checkbox]').forEach(cb => {
    cb.checked = rule.kind === 'weekdays' ? rule.days.includes(cb.value) : DAYS.indexOf(cb.value) < 5;
  });

  document.getElementById('rec-form-title').textContent = rec ? '✏️ Editar gasto recurrente' : '➕ Nuevo gasto recurrente';
  document.getElementById('rec-submit').textContent     = rec ? 'Guardar cambios' : 'Agregar a la lista';
  document.getElementById('rec-cancel').hidden = !rec;
  showRecurringFields();
}

function showRecurringFields() {
  const kind = document.getElementById('rec-frequency').value;
  const type = getPeriodType();
  document.getElementById('rec-days-group').style.display     = kind === 'weekdays' ? 'block' : 'none';
  document.getElementById('rec-monthday-group').style.display = kind === 'monthday' ? 'block' : 'none';
  document.getElementById('rec-monthday-hint').textContent = {
    weekly:   'Se descuenta ese día, solo en la semana en que cae.',
    biweekly: 'Se descuenta al empezar esa quincena. En la otra no se cobra.',
    monthly:  'Se descuenta ese día. Antes aparece como pendiente en tu balance.',
  }[type];
}

function onRecFreqChange() {
  recFreqTouched = true;
  showRecurringFields();
}

// El arriendo casi siempre se paga una vez al mes
function onRecCategoryChange() {
  if (recFreqTouched) return;
  const isRent = document.getElementById('rec-category').value.includes('Arriendo');
  document.getElementById('rec-frequency').value = isRent ? 'monthday' : 'weekdays';
  showRecurringFields();
}

function editRecurring(id) {
  const rec = recurringExpenses.find(r => r.id === id);
  if (!rec) return;
  resetRecurringForm(rec);
  document.getElementById('rec-form-card').scrollIntoView({ behavior: 'smooth' });
}

async function handleAddRecurring() {
  const name = document.getElementById('rec-name').value.trim();
  if (!name) return showToast('Ingresa un nombre', 'var(--red)');
  const amount = readMoney('rec-amount');
  if (!amount) return;

  const kind = document.getElementById('rec-frequency').value;
  let activeDays = DAYS.slice();
  if (kind === 'monthday') activeDays = [`Día ${document.getElementById('rec-monthday').value}`];
  if (kind === 'weekdays') {
    activeDays = Array.from(document.querySelectorAll('#rec-days-group input:checked'), cb => cb.value);
    if (!activeDays.length) return showToast('Selecciona al menos un día', 'var(--red)');
  }

  const fields = {
    name, amount,
    category:    document.getElementById('rec-category').value,
    frequency:   kind === 'weekdays' ? 'daily' : 'weekly',
    active_days: activeDays,
  };
  const editing = recurringExpenses.find(r => r.id === editingRecId);
  // Si cambió cuándo se paga, se revisa de nuevo este período (lo ya cobrado no se repite)
  if (editing && kind !== 'weekdays'
      && (editing.frequency !== fields.frequency || String(editing.active_days) !== String(activeDays))) {
    fields.last_applied_period = null;
  }

  const table = _supabase.from('recurring_expenses');
  const { data, error } = await (editing
    ? table.update(fields).eq('id', editing.id)
    : table.insert([{ user_id: currentUser.id, ...fields, last_applied_period: null }])
  ).select().single();
  if (error) { console.error('recurring:', error); showToast('Error al guardar', 'var(--red)'); return; }

  if (editing) Object.assign(editing, data); else recurringExpenses.push(data);
  try { await applyRecurring(); } catch (e) { console.warn('applyRecurring:', e); }
  resetRecurringForm();
  renderAll();
  showToast(editing ? '✅ Cambios guardados' : '✅ Gasto recurrente agregado', 'var(--orange)');
}

// Registra los gastos de la lista que ya tocan, hasta hoy.
async function applyRecurring() {
  const type     = getPeriodType();
  const today    = parseISODate(localISODate(new Date()));
  const todayISO = localISODate(today);
  let changedElsewhere = false;

  for (const rec of recurringExpenses) {
    const previous = rec.last_applied_period;
    if (previous && previous >= todayISO) continue;
    const dates = planRecurring(rec, recurringStart(rec, today, type), today, transactions, type);

    // Se marca primero y solo si nadie lo marcó antes: con dos pestañas abiertas no se cobra doble
    const mark = _supabase.from('recurring_expenses').update({ last_applied_period: todayISO }).eq('id', rec.id);
    const { data: marked, error: markError } = await (previous
      ? mark.eq('last_applied_period', previous)
      : mark.is('last_applied_period', null)
    ).select('id');
    if (markError) throw markError;
    if (!marked.length) { changedElsewhere = true; continue; }
    rec.last_applied_period = todayISO;
    if (!dates.length) continue;

    const { data, error } = await _supabase.from('transactions').insert(dates.map(date => buildMovement({
      type: 'expense', amount: rec.amount, description: rec.name, category: rec.category, recurring_id: rec.id,
    }, localISODate(date)))).select();
    if (error) {
      // No se guardó: se quita la marca para reintentar la próxima vez
      await _supabase.from('recurring_expenses').update({ last_applied_period: previous }).eq('id', rec.id);
      rec.last_applied_period = previous;
      throw error;
    }
    addTransactions(data);
  }

  if (changedElsewhere) await Promise.all([loadTransactions(), loadRecurring()]);
}

function deleteRecurring(id, name) {
  confirmAction('Eliminar gasto recurrente',
    `¿Eliminar "${name}" de la lista? Los gastos ya generados permanecen en el historial.`,
    '🗑️ Eliminado de la lista', () => [_supabase.from('recurring_expenses').delete().eq('id', id)]);
}

function recurringText(rule, type) {
  if (rule.kind === 'weekdays') return 'Cada semana';
  if (rule.kind === 'period')   return { weekly: 'Todas las semanas', biweekly: 'En las dos quincenas', monthly: 'Cada mes' }[type];
  if (type === 'biweekly')      return `Una vez al mes · ${rule.day <= 15 ? '1ra' : '2da'} quincena`;
  return `Una vez al mes · día ${rule.day}`;
}

function renderRecurringList() {
  const container = document.getElementById('rec-list');
  if (!container) return;
  if (!recurringExpenses.length) {
    container.innerHTML = '<div class="empty-state">Sin gastos recurrentes aún</div>';
    return;
  }
  const type  = getPeriodType();
  const today = parseISODate(localISODate(new Date()));
  container.innerHTML = recurringExpenses.map(r => {
    const rule  = recurringRule(r);
    const next  = nextRecurringDate(r, today, transactions, type);
    const pills = rule.kind === 'weekdays'
      ? rule.days.map(d => `<span class="rec-day-pill">${esc(String(d).substring(0, 2))}</span>`).join('') : '';
    return `
      <div class="rec-item">
        <div class="rec-icon">${esc(r.category.split(' ')[0])}</div>
        <div class="rec-info">
          <div class="rec-name">${esc(r.name)}</div>
          <div class="rec-meta">${esc(recurringText(rule, type))}</div>
          ${next ? `<div class="rec-meta">Próximo: ${esc(weekDayName(next).toLowerCase())} ${esc(shortDate(next))}</div>` : ''}
          <div class="rec-days">${pills}</div>
        </div>
        <div class="rec-right">
          <span class="rec-amount">-${formatCOP(r.amount)}</span>
          <div class="rec-buttons">
            <button class="btn-del btn-edit" data-action="editRecurring" data-arg="${esc(r.id)}" aria-label="Editar gasto recurrente">✎</button>
            <button class="btn-del" data-del="rec" data-id="${esc(r.id)}" aria-label="Eliminar gasto recurrente">✕</button>
          </div>
        </div>
      </div>`;
  }).join('');
}

// ── Eliminar ──────────────────────────────────────────────

function confirmDelete(id, desc) {
  const t = transactions.find(x => x.id === id);
  if (t?.type === 'saving' && goalTotal(goalOf(t)) < t.amount)
    return showToast('Ya retiraste parte de ese ahorro. Borra antes el retiro', 'var(--red)');
  confirmAction('Eliminar movimiento', `¿Seguro que quieres borrar "${desc}"?`, '🗑️ Eliminado',
    () => [_supabase.from('transactions').delete().eq('id', id)]);
}

function confirmClearAll() {
  confirmAction('Borrar todos los datos',
    '¿Seguro? Se perderá TODO tu historial, ahorros y lista de recurrentes. Si quieres una copia, descárgala antes.',
    '🗑️ Datos eliminados',
    () => ['transactions', 'saving_goals', 'recurring_expenses']
      .map(table => _supabase.from(table).delete().eq('user_id', currentUser.id)),
    {
      label: Object.keys(userProfile.budgets).length ? 'Borrar también mis límites de gasto y sus descripciones' : '',
      // Los objetivos son de metas que ya no existen: se limpian siempre
      run: withLimits => saveProfile({ goal_targets: {}, ...(withLimits ? { budgets: {}, budget_notes: {} } : {}) }),
    });
}

// ── Descargar copia ───────────────────────────────────────

function handleExport() {
  if (!transactions.length) return showToast('Aún no tienes movimientos', 'var(--red)');
  const cell = value => {
    let text = String(value ?? '');
    if (/^[=+\-@\t\r]/.test(text)) text = "'" + text; // que Excel no lo tome como fórmula
    return `"${text.replace(/"/g, '""')}"`;
  };
  const types = { income: 'Ingreso', expense: 'Gasto', saving: 'Ahorro' };
  const lines = transactions.map(t => [
    cell(localISODate(movementDay(t))), cell(isWithdrawal(t) ? 'Retiro de ahorro' : types[t.type]), cell(t.description),
    cell(t.category), cell(savingGoals.find(g => g.id === t.goal_id)?.name), t.amount,
  ].join(';'));
  const csv = '\uFEFF' + ['Fecha;Tipo;Descripción;Categoría;Meta;Monto', ...lines].join('\r\n');
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  link.download = `miplata-${localISODate(new Date())}.csv`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

// ── Historial ─────────────────────────────────────────────

function renderHistory() {
  const allKeys = [...new Set(transactions.map(t => t.period_key))].sort().reverse();

  if (!allKeys.length) {
    document.getElementById('history-list').innerHTML = '<div class="empty-state">Sin datos aún</div>';
    return;
  }
  document.getElementById('history-list').innerHTML = allKeys.slice(0, 12).map(k => {
    const txns   = periodTxns(k);
    const income = txns.filter(t => t.type === 'income') .reduce((s,t) => s + t.amount, 0);
    const exp    = txns.filter(t => t.type === 'expense').reduce((s,t) => s + t.amount, 0);
    const saved  = txns.filter(t => t.type === 'saving') .reduce((s,t) => s + t.amount, 0);
    const bal    = income - exp - saved;
    const cls    = bal >= 0 ? 'positive' : 'negative';
    return `
      <button class="history-item" data-action="openPeriod" data-arg="${esc(k)}">
        <div>
          <div style="font-size:13px;font-weight:500">${esc(labelFor(k))}</div>
          <div style="font-size:10px;color:var(--textM)">${txns.length} movimientos · Gastos: ${formatCOP(exp)}</div>
        </div>
        <span class="badge ${cls}">${formatSigned(bal)}</span>
      </button>`;
  }).join('');
}

// ── Navegación ────────────────────────────────────────────

function switchView(name) {
  ['home','add','recurring','savings','settings'].forEach(v => {
    document.getElementById(`view-${v}`)?.classList.toggle('active', v === name);
    document.getElementById(`nav-${v}`)?.classList.toggle('active',  v === name);
  });
  window.scrollTo(0, 0);
  renderAll();
}

// ── Modales ───────────────────────────────────────────────

function openModal(id)  { document.getElementById(id).classList.add('open'); }
function closeModal(id) { document.getElementById(id).classList.remove('open'); }

document.addEventListener('click', e => {
  if (e.target.classList.contains('modal-overlay') && !('locked' in e.target.dataset)) e.target.classList.remove('open');
});

document.addEventListener('keydown', e => {
  if (e.key === 'Escape') {
    document.querySelectorAll('.modal-overlay.open:not([data-locked])').forEach(m => m.classList.remove('open'));
  }
  // Enter en un campo equivale a pulsar el botón principal de su formulario
  if (e.key === 'Enter' && e.target.matches('input:not([type=checkbox])')) {
    e.preventDefault();
    e.target.closest('.modal, .view')?.querySelector('[data-primary]')?.click();
  }
});

document.addEventListener('input', e => {
  if (e.target.matches('.money')) formatMoneyInput(e.target, e.inputType === 'insertFromPaste');
});

// ── Eventos (sin manejadores inline, compatible con CSP) ──

// Mientras una acción guarda, se ignoran los clics repetidos
let saving = false;
function once(fn) {
  return async arg => {
    if (saving) return;
    saving = true;
    document.body.classList.add('is-saving');
    try { await fn(arg); }
    catch (e) { console.error(e); showToast('Algo falló, inténtalo de nuevo', 'var(--red)'); }
    finally { saving = false; document.body.classList.remove('is-saving'); }
  };
}

const ACTIONS = {
  handleLogout, openSalaryModal, switchView, setType, confirmClearAll, closeModal,
  saveToGoal, openPeriod, editRecurring, handleExport,
  editGoal, openWithdrawModal, withdrawAll, openEditModal, openBudgetModal,
  openNewGoalModal: () => openGoalModal(),
  handleAdd: once(handleAdd), handleAddRecurring: once(handleAddRecurring), handleSalary: once(handleSalary),
  handleGoal: once(handleGoal), handleWithdraw: once(handleWithdraw), handleEdit: once(handleEdit),
  handleBudget: once(handleBudget), removeBudget: once(removeBudget), handleMoney: once(handleMoney), skipMoney: once(skipMoney),
  handleCarryOver: once(handleCarryOver),
  openMoneyModal: () => openMoneyModal(),
  cancelEditRecurring: () => resetRecurringForm(),
  reload: () => window.location.reload(),
  quickExpense: () => { switchView('add'); setType('expense'); },
};
const CHANGE_ACTIONS = { onPeriodChange, onRecFreqChange, onRecCategoryChange, onPayPeriodChange, onBudgetCategoryChange };

// Los botones de borrar llevan solo el id; el nombre se toma de los datos cargados.
const DELETE_HANDLERS = {
  tx:   id => confirmDelete(id, transactions.find(t => String(t.id) === id)?.description ?? ''),
  goal: id => confirmDeleteGoal(id, savingGoals.find(g => String(g.id) === id)?.name ?? ''),
  rec:  id => deleteRecurring(id, recurringExpenses.find(r => String(r.id) === id)?.name ?? ''),
};

document.addEventListener('click', e => {
  const del = e.target.closest('[data-del]');
  if (del) {
    const fn = Object.hasOwn(DELETE_HANDLERS, del.dataset.del) && DELETE_HANDLERS[del.dataset.del];
    if (fn) fn(del.dataset.id);
    return;
  }
  const el = e.target.closest('[data-action]');
  if (el && Object.hasOwn(ACTIONS, el.dataset.action)) ACTIONS[el.dataset.action](el.dataset.arg);
});

document.addEventListener('change', e => {
  const el = e.target.closest('[data-change]');
  if (el && Object.hasOwn(CHANGE_ACTIONS, el.dataset.change)) CHANGE_ACTIONS[el.dataset.change]();
});

// ── Arranque ──────────────────────────────────────────────
init();