// js/periods.js
// Fechas, períodos y gastos recurrentes. Sin DOM ni red, para poder probarlo solo (npm test).

const DAYS = ['Lunes','Martes','Miércoles','Jueves','Viernes','Sábado','Domingo'];
const MONTHS_SHORT = ['ene','feb','mar','abr','may','jun','jul','ago','sep','oct','nov','dic'];
const MAX_CATCH_UP_DAYS = 31; // si no se abre la app, hasta cuánto atrás se recuperan gastos

// ── Fechas (siempre en hora local, no UTC) ────────────────

function localISODate(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

// A mediodía, para que un cambio de hora no mueva el día
function parseISODate(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, m - 1, d, 12);
}

function addDays(date, n) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + n, 12);
}

function lastDayOfMonth(date) { return new Date(date.getFullYear(), date.getMonth() + 1, 0).getDate(); }
function weekDayName(date)    { return DAYS[(date.getDay() + 6) % 7]; }
function shortDate(date)      { return `${date.getDate()} ${MONTHS_SHORT[date.getMonth()]}`; }

// ── Períodos: la clave es la fecha en que empiezan ────────

function getPeriodKey(date, type) {
  if (type === 'biweekly') return localISODate(new Date(date.getFullYear(), date.getMonth(), date.getDate() <= 15 ? 1 : 16, 12));
  if (type === 'monthly')  return localISODate(new Date(date.getFullYear(), date.getMonth(), 1, 12));
  return localISODate(addDays(date, -((date.getDay() + 6) % 7)));
}

function periodRange(key, type) {
  const start = parseISODate(key);
  if (type === 'weekly') return { start, end: addDays(start, 6) };
  const last = type === 'biweekly' && start.getDate() <= 15 ? 15 : lastDayOfMonth(start);
  return { start, end: new Date(start.getFullYear(), start.getMonth(), last, 12) };
}

function periodLabel(key, type, currentKey) {
  const { start, end } = periodRange(key, type);
  const mark = key === currentKey ? ' ✦' : '';
  const year = currentKey && key.slice(0, 4) !== currentKey.slice(0, 4) ? ` ${key.slice(0, 4)}` : '';
  if (type === 'monthly') {
    const name = start.toLocaleDateString('es-CO', { month: 'long' });
    return `${name[0].toUpperCase()}${name.slice(1)} ${start.getFullYear()}${mark}`;
  }
  const from  = start.getMonth() === end.getMonth() ? start.getDate() : shortDate(start);
  const range = `${from} al ${shortDate(end)}${year}`;
  if (type === 'biweekly') return `${start.getDate() === 1 ? '1ra' : '2da'} quincena: ${range}${mark}`;
  return `${mark ? 'Esta semana' : 'Semana'}: ${range}${mark}`;
}

// ── Gastos recurrentes ────────────────────────────────────
// Se guardan en recurring_expenses así:
//   frequency 'daily'  + active_days ['Lunes', ...] → esos días de cada semana
//   frequency 'weekly' + active_days ['Día 16']     → una vez al mes, ese día
//   frequency 'weekly' + cualquier otra cosa        → una vez al empezar cada período
// last_applied_period: último día ya revisado (en datos antiguos, inicio del período aplicado).

function recurringRule(rec) {
  const days = Array.isArray(rec.active_days) ? rec.active_days : [];
  if (rec.frequency === 'daily') return { kind: 'weekdays', days: days.length ? days : DAYS };
  const monthDay = /^Día (\d{1,2})$/.exec(days[0] || '');
  return monthDay ? { kind: 'monthday', day: Number(monthDay[1]) } : { kind: 'period' };
}

function isDue(rule, date, type) {
  if (rule.kind === 'weekdays') return rule.days.includes(weekDayName(date));
  if (rule.kind === 'monthday') return date.getDate() === Math.min(rule.day, lastDayOfMonth(date)); // 31 → 30, 28...
  return localISODate(date) === getPeriodKey(date, type);
}

// Fechas entre from y to en las que falta registrar el gasto, según lo que ya existe.
function planRecurring(rec, from, to, transactions, type) {
  const rule  = recurringRule(rec);
  const count = {};
  const slot  = (key, weekDay) => rule.kind === 'weekdays' ? `${key}|${weekDay}` : key;
  transactions.filter(t => t.recurring_id === rec.id).forEach(t => {
    const s = slot(t.period_key, t.week_day);
    count[s] = (count[s] || 0) + 1;
  });

  const dates = [];
  for (let d = from; d <= to; d = addDays(d, 1)) {
    if (!isDue(rule, d, type)) continue;
    const key = getPeriodKey(d, type);
    const s   = slot(key, weekDayName(d));
    // Cuántos debería haber hasta este día: en una quincena puede haber dos o tres lunes
    const expected = rule.kind === 'weekdays'
      ? Math.floor((d.getDate() - firstWeekDayOffset(key, d)) / 7) + 1
      : 1;
    if ((count[s] || 0) >= expected) continue;
    count[s] = (count[s] || 0) + 1;
    dates.push(d);
  }
  return dates;
}

// Día del mes en que cae por primera vez, dentro del período, el día de la semana de "date"
function firstWeekDayOffset(key, date) {
  let d = date;
  while (localISODate(addDays(d, -7)) >= key) d = addDays(d, -7);
  return d.getMonth() === date.getMonth() ? d.getDate() : date.getDate();
}

// Desde qué día hay que revisar un gasto recurrente
function recurringStart(rec, today, type) {
  if (rec.last_applied_period) {
    const next  = addDays(parseISODate(rec.last_applied_period), 1);
    const limit = addDays(today, -MAX_CATCH_UP_DAYS);
    return next > limit ? next : limit;
  }
  // Recién creado: los de días sueltos cuentan desde hoy; los demás, si tocan en este período
  return recurringRule(rec).kind === 'weekdays' ? today : parseISODate(getPeriodKey(today, type));
}

function nextRecurringDate(rec, today, transactions, type) {
  return planRecurring(rec, addDays(today, 1), addDays(today, 62), transactions, type)[0] || null;
}
