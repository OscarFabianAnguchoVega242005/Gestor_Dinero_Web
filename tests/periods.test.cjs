const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');

const src = fs.readFileSync(path.join(__dirname, '../js/periods.js'), 'utf8');
const P = vm.runInThisContext(`(() => { ${src}
  return { getPeriodKey, periodRange, periodLabel, localISODate, parseISODate, addDays, planRecurring, recurringStart, nextRecurringDate, weekDayName, DAYS }; })()`);

const d = P.parseISODate;
const iso = dates => dates.map(P.localISODate);
const WORK = P.DAYS.slice(0, 5);
const daily = (days = WORK, last = null) => ({ id: 'r', frequency: 'daily', active_days: days, last_applied_period: last });
const once  = (day, last = null) => ({ id: 'r', frequency: 'weekly', active_days: day ? [`Día ${day}`] : P.DAYS, last_applied_period: last });
const row = (date, type) => ({ recurring_id: 'r', period_key: P.getPeriodKey(d(date), type), week_day: P.weekDayName(d(date)) });

// Simula abrir la app cada día y devuelve lo cobrado
function live(rec, from, to, type, txs = [], opened = () => true) {
  const out = [];
  for (let t = d(from); t <= d(to); t = P.addDays(t, 1)) {
    if (!opened(t)) continue;
    const due = P.planRecurring(rec, P.recurringStart(rec, t, type), t, txs, type);
    for (const x of iso(due)) { out.push(x); txs.push(row(x, type)); }
    rec.last_applied_period = P.localISODate(t);
  }
  return out;
}

test('claves de período', () => {
  assert.equal(P.getPeriodKey(new Date(2026, 11, 21, 20), 'weekly'), '2026-12-21');
  assert.equal(P.getPeriodKey(new Date(2026, 11, 27, 23, 59), 'weekly'), '2026-12-21');
  assert.equal(P.getPeriodKey(new Date(2027, 0, 2), 'weekly'), '2026-12-28');
  assert.equal(P.getPeriodKey(d('2026-12-15'), 'biweekly'), '2026-12-01');
  assert.equal(P.getPeriodKey(d('2026-12-16'), 'biweekly'), '2026-12-16');
  assert.equal(P.getPeriodKey(d('2026-02-28'), 'monthly'), '2026-02-01');
});

test('rangos y nombres', () => {
  assert.equal(P.localISODate(P.periodRange('2028-02-16', 'biweekly').end), '2028-02-29');
  assert.equal(P.localISODate(P.periodRange('2026-12-01', 'biweekly').end), '2026-12-15');
  assert.equal(P.periodLabel('2026-12-28', 'weekly', '2026-12-21'), 'Semana: 28 dic al 3 ene');
  assert.equal(P.periodLabel('2026-12-16', 'biweekly', '2026-12-16'), '2da quincena: 16 al 31 dic ✦');
  assert.equal(P.periodLabel('2026-12-01', 'monthly', '2026-12-01'), 'Diciembre 2026 ✦');
});

test('arriendo solo en la 2da quincena', () => {
  assert.deepEqual(live(once(16), '2026-11-20', '2027-01-20', 'biweekly'), ['2026-11-16', '2026-12-16', '2027-01-16']);
});

test('arriendo solo en la 1ra quincena, creado en la 2da: espera al mes siguiente', () => {
  const rec = once(1);
  assert.deepEqual(live(rec, '2026-12-23', '2027-02-03', 'biweekly'), ['2027-01-01', '2027-02-01']);
});

test('en cada quincena', () => {
  assert.deepEqual(live(once(null), '2026-12-20', '2027-01-17', 'biweekly'), ['2026-12-16', '2027-01-01', '2027-01-16']);
});

test('semanal con pago mensual: solo la semana donde cae el día', () => {
  assert.deepEqual(live(once(5), '2026-12-01', '2027-01-31', 'weekly'), ['2026-12-05', '2027-01-05']);
});

test('mensual el día 31 usa el último día en meses cortos', () => {
  assert.deepEqual(live(once(31), '2027-01-05', '2027-04-30', 'monthly'), ['2027-01-31', '2027-02-28', '2027-03-31', '2027-04-30']);
});

test('lunes a viernes se cobra cada día hábil, en cualquier tipo de período', () => {
  for (const type of ['weekly', 'biweekly', 'monthly']) {
    const got = live(daily(), '2026-12-01', '2026-12-31', type);
    assert.equal(got.length, 23, type);
    assert.equal(new Set(got).size, 23, type);
  }
});

test('si no se abre la app unos días, se recuperan sin duplicar', () => {
  const got = live(daily(), '2026-12-01', '2026-12-31', 'biweekly', [], t => t.getDate() % 6 === 1);
  assert.equal(new Set(got).size, got.length);
  assert.equal(got.length, 23);
});

test('ausencia larga: no recupera más de 31 días', () => {
  const got = P.planRecurring(daily(P.DAYS, '2026-01-01'), P.recurringStart(daily(P.DAYS, '2026-01-01'), d('2026-12-23'), 'weekly'), d('2026-12-23'), [], 'weekly');
  assert.equal(got.length, 32);
});

test('datos antiguos: la semana ya cobrada por adelantado no se repite', () => {
  const txs = WORK.map((w, i) => ({ recurring_id: 'r', period_key: '2026-12-21', week_day: w }));
  assert.deepEqual(live(daily(WORK, '2026-12-21'), '2026-12-23', '2026-12-29', 'weekly', txs), ['2026-12-28', '2026-12-29']);
  const once1 = [{ recurring_id: 'r', period_key: '2026-12-16', week_day: 'Lunes' }];
  assert.deepEqual(live(once(null, '2026-12-16'), '2026-12-23', '2027-01-02', 'biweekly', once1), ['2027-01-01']);
});

test('un gasto generado y borrado no vuelve a aparecer', () => {
  const txs = [], rec = daily(WORK);
  live(rec, '2026-12-21', '2026-12-22', 'weekly', txs);
  txs.shift();
  assert.deepEqual(live(rec, '2026-12-22', '2026-12-22', 'weekly', txs), []);
});

test('próxima fecha', () => {
  assert.equal(P.localISODate(P.nextRecurringDate(once(1), d('2026-12-23'), [], 'biweekly')), '2027-01-01');
  assert.equal(P.localISODate(P.nextRecurringDate(daily(['Lunes']), d('2026-12-23'), [], 'weekly')), '2026-12-28');
});
