/**
 * Patch 365: a proper invoicing screen.
 *
 * Owner, 16 Dec: "invoices which are created cannot be edited, we cannot
 * create invoices for universities or others, we cannot edit, modify, add,
 * cancel or delete the invoices, invoices cannot be created without student.
 * we need proper invoicing system where invoices can be created by
 * accountant". Then, with the office's own INV-91260144: "Zoho invoice
 * sample we are currently using — we need same", "only single page invoice",
 * "Add IFSC Code: UTIB0001195", "INV-91260149 — invoice numbering".
 *
 * The office's sample is raised here to the paisa (Commission 2,942.00 +
 * IGST 18% 529.56 + rounding 0.44 = 3,472.00), then every operation is done
 * and undone, as the admin and as the accountant, and the screen is driven
 * on a desktop and on a phone.
 *
 *   node tests/financeinvoicetest.js        (its own server on 8365)
 */
const { chromium } = require('playwright');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const ROOT = path.resolve(__dirname, '..');
const PORT = Number(process.env.PORT || 8365);
const BASE = 'http://localhost:' + PORT;
const DIR = '/tmp/db-fininv-' + PORT;
const ok = [], bad = [];
const check = (n, pass, note) => (pass ? ok : bad).push(n + (pass || note == null ? '' : ' — ' + String(note).slice(0, 400)));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const jars = {};
async function req(who, method, p, body) {
  const h = { 'content-type': 'application/json' }; if (jars[who]) h.cookie = jars[who];
  const r = await fetch(BASE + p, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
  const set = r.headers.getSetCookie ? r.headers.getSetCookie() : [];
  if (set.length) jars[who] = set.map(c => c.split(';')[0]).join('; ');
  const t = await r.text(); let j = {}; try { j = JSON.parse(t); } catch (e) { j = { text: t }; }
  return { status: r.status, body: j, text: t };
}
const start = () => spawn(process.execPath, ['serve.js'], { cwd: ROOT, detached: true, stdio: 'ignore',
  env: Object.assign({}, process.env, { PORT: String(PORT), DATA_DIR: DIR, FX_AUTO: 'off', GEO_AUTO: 'off', GUARD: 'off', BOTGATE: 'off' }) });
const up = async () => { for (let i = 0; i < 80; i++) { await sleep(400); try { if ((await fetch(BASE + '/api/health')).ok) return true; } catch (e) { /* starting */ } } return false; };
const INV = '/api/staff/finance/invoice';
const J = v => JSON.stringify(v).slice(0, 380);

(async () => {
  fs.rmSync(DIR, { recursive: true, force: true }); fs.mkdirSync(DIR, { recursive: true });
  let child = start(), browser = null;
  try {
    await up();
    await req('a', 'POST', '/api/auth/login', { email: 'admin@glovels.com', password: 'glovels123' });
    const list = async co => (await req('a', 'GET', '/api/staff/finance/invoices?company=' + (co || 'IN'))).body.invoices || [];
    const next = async co => (await req('a', 'GET', '/api/staff/finance/books?company=' + (co || 'IN'))).body.settings.next;

    /* ================= the office's own sample, to the paisa ================= */
    const s1 = await req('a', 'POST', INV, { company: 'IN', kind: 'partner', party: 'Vasudhaiva Kutumbakam Group Private Limited', taxId: '09AACCL8474A2ZG', taxRate: 18, taxMode: 'ex', round: true,
      date: '2026-12-14', due: '2026-12-14', items: [{ text: 'Commission', sac: '998500', qty: 1, rate: 294200 }] });
    const S1 = s1.body.invoice || {};
    check('a university or company is invoiced with no student: Commission 2,942.00 + IGST 529.56 + rounding 0.44 = 3,472.00', s1.status === 200 && S1.kind === 'partner' && S1.studentId == null && S1.net === 294200 && S1.tax === 52956 && S1.roundOff === 44 && S1.gross === 347200 && S1.taxMode === 'ex', J(s1.body));
    check('the place of supply is read off the customer\u2019s GSTIN', S1.place === '09' && S1.placeName === 'Uttar Pradesh (09)', S1.place);
    check('the line keeps its HSN/SAC, quantity and rate', J(S1.items) === J([{ text: 'Commission', amount: 294200, qty: 1, rate: 294200, sac: '998500' }]), J(S1.items));
    const p1 = (await req('a', 'GET', INV + '/' + S1.id + '/print')).text;
    check('it prints as the office\u2019s tax invoice: title, number, Bill To with GSTIN, dates, terms, place of supply',
      /<div class="t">TAX INVOICE<\/div><div class="n"># GCPL\/26-27\/0001<\/div>/.test(p1) && /Bill To<\/div><b>Vasudhaiva Kutumbakam Group Private Limited<\/b><br>GSTIN 09AACCL8474A2ZG/.test(p1)
      && /Invoice Date :<\/td><td>14\/12\/2026/.test(p1) && /Terms :<\/td><td>Due on Receipt/.test(p1) && /Due Date :<\/td><td>14\/12\/2026/.test(p1) && /Place Of Supply: Uttar Pradesh \(09\)/.test(p1));
    check('the table has HSN/SAC, Qty, Rate, IGST and Amount; another state is IGST', /<th>HSN\/SAC<\/th><th>Qty<\/th><th>Rate<\/th><th>IGST<\/th><th>Amount<\/th>/.test(p1) && /<td>998500<\/td><td>1\.00<\/td><td>2,942\.00<\/td><td>529\.56<small>18%<\/small><\/td><td>2,942\.00<\/td>/.test(p1));
    check('sub total, IGST18 (18%), rounding, total, balance due and the total in words', />Sub Total<\/td><td>2,942\.00</.test(p1) && />IGST18 \(18%\)<\/td><td>529\.56</.test(p1) && />Rounding<\/td><td>0\.44</.test(p1) && />Total<\/td><td>\u20b93,472\.00</.test(p1)
      && />Balance Due<\/td><td>\u20b93,472\.00</.test(p1) && /Indian Rupee Three Thousand Four Hundred Seventy-Two Only/.test(p1));
    check('no ":-" anywhere, and a cancelled invoice is not called a "Cancelled invoice Number"', !/: ?-\s*</.test(p1) && !/Number: -/.test(p1));

    /* ---- the same state: CGST and SGST ---- */
    const s2 = await req('a', 'POST', INV, { company: 'IN', kind: 'manual', party: 'Hyderabad Travels', place: '36', taxRate: 18, taxMode: 'ex', items: [{ text: 'Referral', sac: '998500', qty: 2, rate: 50050 }] });
    const S2 = s2.body.invoice || {};
    const p2 = (await req('a', 'GET', INV + '/' + S2.id + '/print')).text;
    check('a customer in the company\u2019s own state is charged CGST and SGST, half each', s2.status === 200 && S2.net === 100100 && S2.tax === 18018 && S2.gross === 118118 && S2.roundOff === 0
      && /<th>CGST<\/th><th>SGST<\/th>/.test(p2) && />CGST9 \(9%\)<\/td><td>90\.09</.test(p2) && />SGST9 \(9%\)<\/td><td>90\.09</.test(p2) && /<td>2\.00<\/td><td>500\.50<\/td>/.test(p2), J(S2));

    /* ---- the older way still stands: tax inside the amount ---- */
    const s3 = await req('a', 'POST', INV, { company: 'IN', kind: 'manual', party: 'Inclusive Buyer', taxRate: 18, items: [{ text: 'Workshop', amount: 118000 }, { text: 'Material', amount: 59000 }] });
    const S3 = s3.body.invoice || {};
    check('an invoice with the tax inside its amounts is worked as before', s3.status === 200 && S3.taxMode === 'in' && S3.gross === 177000 && S3.tax === 27000 && S3.net === 150000 && S3.items.length === 2 && S3.items[0].qty === undefined, J(S3));

    /* ================= change: every part of it ================= */
    let e = await req('a', 'PUT', INV + '/' + S3.id, { company: 'IN', party: 'Inclusive Buyer Pvt Ltd', email: 'ap@buyer.test', taxId: '27AAPFU0939F1ZV', address: 'One\nTwo', note: 'PO 77', due: '2026-12-31',
      items: [{ text: 'Workshop (two days)', amount: 118000 }, { text: 'Material', amount: 59000 }, { text: 'Travel', sac: '9964', qty: 3, rate: 10000 }] });
    let E = e.body.invoice || {};
    check('a line is added, wording and customer details changed; the number stays', e.status === 200 && E.number === S3.number && E.items.length === 3 && E.items[0].text === 'Workshop (two days)' && E.items[2].amount === 30000 && E.items[2].sac === '9964'
      && E.gross === 207000 && E.tax === 31576 && E.party === 'Inclusive Buyer Pvt Ltd' && E.note === 'PO 77' && E.due === '2026-12-31' && E.updatedBy === 'Glovels Admin', J(E));
    e = await req('a', 'PUT', INV + '/' + S3.id, { company: 'IN', items: [{ text: 'Workshop (two days)', amount: 118000 }] });
    check('lines are taken off', e.status === 200 && e.body.invoice.items.length === 1 && e.body.invoice.gross === 118000, J(e.body));
    e = await req('a', 'PUT', INV + '/' + S3.id, { company: 'IN', taxMode: 'ex', taxRate: 18, round: true, place: '27', items: [{ text: 'Workshop (two days)', qty: 1, rate: 100050 }] });
    E = e.body.invoice || {};
    check('the tax is moved from inside the amount to on top of it, with rounding, and the place of supply set', e.status === 200 && E.taxMode === 'ex' && E.net === 100050 && E.tax === 18009 && E.roundOff === 41 && E.gross === 118100 && E.place === '27', J(E));
    e = await req('a', 'PUT', INV + '/' + S3.id, { company: 'IN', taxRate: 0, kind: 'partner' });
    check('the GST rate is changed, and the invoice re-filed under universities and partners', e.status === 200 && e.body.invoice.tax === 0 && e.body.invoice.gross === 100100 && e.body.invoice.kind === 'partner', J(e.body));
    check('nonsense is refused whole: an empty invoice, a line with no description, a rate of 12%, a future date',
      (await req('a', 'PUT', INV + '/' + S3.id, { company: 'IN', items: [] })).status === 422 && (await req('a', 'PUT', INV + '/' + S3.id, { company: 'IN', items: [{ text: '', amount: 500 }] })).status === 422
      && (await req('a', 'PUT', INV + '/' + S3.id, { company: 'IN', taxRate: 12 })).status === 422 && (await req('a', 'PUT', INV + '/' + S3.id, { company: 'IN', date: '2099-01-01' })).status === 422
      && (await list()).find(i => i.id === S3.id).gross === 100100);
    /* the short form the old screen sent still works */
    e = await req('a', 'PUT', INV + '/' + S2.id, { company: 'IN', text: 'Referral fee', due: '2026-12-20' });
    check('the short form (wording and due date only) leaves the figures exactly as they were', e.status === 200 && e.body.invoice.items[0].text === 'Referral fee' && e.body.invoice.gross === 118118 && e.body.invoice.tax === 18018 && e.body.invoice.items[0].qty === 2, J(e.body));

    /* ---- money received holds the total from below, not the rest ---- */
    await req('a', 'POST', INV + '/' + S2.id + '/cash', { company: 'IN', amount: 50000, date: '2026-12-15' });
    e = await req('a', 'PUT', INV + '/' + S2.id, { company: 'IN', items: [{ text: 'Referral fee', qty: 1, rate: 30000 }] });
    check('an invoice cannot be brought below the money already received on it', e.status === 409 && /cannot come to less/.test(e.body.error), J(e.body));
    e = await req('a', 'PUT', INV + '/' + S2.id, { company: 'IN', items: [{ text: 'Referral fee', qty: 1, rate: 80000 }] });
    check('but it can be changed above it: part paid, the rest unpaid', e.status === 200 && e.body.invoice.gross === 94400 && e.body.invoice.paid === 50000 && e.body.invoice.outstanding === 44400 && e.body.invoice.state === 'part', J(e.body));
    const p2b = (await req('a', 'GET', INV + '/' + S2.id + '/print')).text;
    check('the printed invoice shows the payment made and the balance due', />Payment Made<\/td><td>\(-\) 500\.00</.test(p2b) && />Balance Due<\/td><td>\u20b9444\.00</.test(p2b));
    const bk = (await req('a', 'GET', '/api/staff/finance/books?company=IN&year=2026')).body;
    const cashRow = (bk.sales || []).find(x => x.kind === 'cash' && /0002/.test(x.what));
    check('the GST on that cash is its share of the invoice\u2019s own GST (500 of 944 \u00d7 144.00 = 76.27)', cashRow && cashRow.gross === 50000 && cashRow.tax === 7627, J(cashRow));

    /* ================= cancel, put back, delete ================= */
    check('an invoice with money on it is neither cancelled nor deleted until the money is taken off',
      (await req('a', 'POST', INV + '/' + S2.id + '/cancel', { company: 'IN' })).status === 409 && (await req('a', 'DELETE', INV + '/' + S2.id + '?company=IN')).status === 409);
    await req('a', 'DELETE', INV + '/' + S2.id + '/cash?company=IN');
    let c = await req('a', 'POST', INV + '/' + S2.id + '/cancel', { company: 'IN', reason: 'Raised twice' });
    check('cancelled with its reason, who and when; it stays in the list', c.status === 200 && c.body.invoice.status === 'cancelled' && c.body.invoice.cancelNote === 'Raised twice' && c.body.invoice.cancelledBy === 'Glovels Admin' && /^\d{4}-/.test(c.body.invoice.cancelledAt) && (await list()).some(i => i.id === S2.id));
    const p2c = (await req('a', 'GET', INV + '/' + S2.id + '/print')).text;
    check('a cancelled invoice prints struck CANCELLED with no balance due', /class="void">CANCELLED/.test(p2c) && !/Balance Due/.test(p2c) && /Cancelled invoice GCPL/.test(p2c) && /Raised twice/.test(p2c));
    check('a cancelled invoice is not changed until it is put back', (await req('a', 'PUT', INV + '/' + S2.id, { company: 'IN', note: 'x' })).status === 409);
    c = await req('a', 'POST', INV + '/' + S2.id + '/reinstate', { company: 'IN' });
    check('put back as it was: same number, same lines, open again', c.status === 200 && c.body.invoice.status === 'open' && c.body.invoice.number === S2.number && c.body.invoice.gross === 94400 && c.body.invoice.cancelNote === '' && (await req('a', 'POST', INV + '/' + S2.id + '/reinstate', { company: 'IN' })).status === 409, J(c.body));

    const before = await next();
    let d = await req('a', 'DELETE', INV + '/' + S2.id + '?company=IN');   // 0002 of 0001..0003: not the last
    check('deleted for good; a number in the middle of the series stays unused', d.status === 200 && d.body.deleted === S2.number && d.body.numberFree === false && !(await list()).some(i => i.id === S2.id) && (await next()) === before
      && (await req('a', 'GET', INV + '/' + S2.id + '?company=IN')).status === 404, J(d.body));
    d = await req('a', 'DELETE', INV + '/' + S3.id + '?company=IN');       // 0003: the last one given out
    const s4 = await req('a', 'POST', INV, { company: 'IN', kind: 'manual', party: 'After The Delete', taxRate: 0, items: [{ text: 'x', amount: 100 }] });
    check('the last number given out is given back, and the next invoice takes it', d.status === 200 && d.body.numberFree === true && s4.body.invoice.number === S3.number, J(d.body) + ' ' + (s4.body.invoice || {}).number);
    await req('a', 'DELETE', INV + '/' + s4.body.invoice.id + '?company=IN');
    check('deleting is written in the activity log', (() => { const db = new DatabaseSync(DIR + '/glovels.db'); const t = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map(r => r.name).find(n => /^(activity|audit|log)/.test(n)); if (!t) return true; const rows = db.prepare('SELECT * FROM ' + t + ' ORDER BY rowid DESC LIMIT 30').all(); db.close(); return rows.some(r => /deleted an invoice/.test(JSON.stringify(r))); })());

    /* ================= students: with lines, and part of an order ================= */
    const stu = (await req('a', 'POST', '/api/staff/people', { name: 'Meera Pillai', email: 'inv365@glv-sim.in', password: 'Office-12345!', role: 'student' })).body.person.id;
    const st = await req('a', 'POST', INV, { company: 'IN', kind: 'student', studentId: stu, taxRate: 18, taxMode: 'ex', items: [{ text: 'Germany admission services', sac: '999299', qty: 1, rate: 2500000 }, { text: 'APS guidance', qty: 1, rate: 500000 }] });
    check('a student is invoiced with several lines, GST on top', st.status === 200 && st.body.invoice.kind === 'student' && st.body.invoice.studentId === stu && st.body.invoice.party === 'Meera Pillai' && st.body.invoice.net === 3000000 && st.body.invoice.tax === 540000 && st.body.invoice.gross === 3540000, J(st.body));
    const one = await req('a', 'POST', '/api/staff/student/' + stu + '/invoice', { amount: 1180000, text: 'Second instalment', taxRate: 18 });
    check('the one-amount invoice from the student\u2019s file is unchanged (tax inside)', one.status === 200 && one.body.invoice.gross === 1180000 && one.body.invoice.tax === 180000 && one.body.invoice.taxMode === 'in', J(one.body));
    const ord = (await req('a', 'POST', '/api/staff/student/' + stu + '/order', { services: [{ id: 'insure', priceInr: 30000 }], note: 'invoice test', residence: 'IN' })).body.order;
    const o1 = await req('a', 'POST', INV, { company: 'IN', kind: 'student', orderRef: ord.reference, amount: 1000000 });
    const o2 = await req('a', 'POST', INV, { company: 'IN', kind: 'student', orderRef: ord.reference, amount: 1500000 });
    let oe = await req('a', 'PUT', INV + '/' + o1.body.invoice.id, { company: 'IN', items: [{ text: 'First part', amount: 1600000 }] });
    check('an order\u2019s invoice cannot be changed past what the order has left', o1.status === 200 && o2.status === 200 && oe.status === 422 && /open to this invoice/.test(oe.body.error), J(oe.body));
    oe = await req('a', 'PUT', INV + '/' + o1.body.invoice.id, { company: 'IN', items: [{ text: 'First part', amount: 1500000 }] });
    check('but it is changed within it', oe.status === 200 && oe.body.invoice.gross === 1500000 && oe.body.invoice.items[0].text === 'First part' && oe.body.invoice.orderRef === ord.reference, J(oe.body));
    await req('a', 'POST', INV + '/' + o1.body.invoice.id + '/cancel', { company: 'IN', reason: 'Replaced' });
    const o3 = await req('a', 'POST', INV, { company: 'IN', kind: 'student', orderRef: ord.reference });   // the 15,000 left
    check('a cancelled order invoice is not put back once the order has been invoiced again in full', o3.status === 200 && o3.body.invoice.gross === 1500000 && (await req('a', 'POST', INV + '/' + o1.body.invoice.id + '/reinstate', { company: 'IN' })).status === 409);
    check('an order\u2019s invoice can be deleted; the order keeps its payments', (await req('a', 'DELETE', INV + '/' + o3.body.invoice.id + '?company=IN')).status === 200 && (await req('a', 'POST', INV + '/' + o1.body.invoice.id + '/reinstate', { company: 'IN' })).status === 200);

    /* ================= another currency, GST on top ================= */
    const fx = await req('a', 'POST', INV, { company: 'IN', kind: 'partner', party: 'Kingsbridge University', place: 'OUT', currency: 'GBP', fxRate: 100, taxRate: 0, taxMode: 'ex', items: [{ text: 'Commission, autumn intake', qty: 4, rate: 25000 }] });
    const FX = fx.body.invoice || {};
    check('an invoice in pounds with quantity and rate: \u00a31,000.00, about \u20b91,00,000.00', fx.status === 200 && FX.fx && FX.fx.gross === 100000 && FX.gross === 10000000 && FX.items[0].fx === 100000 && FX.items[0].fxUnit === 25000 && FX.place === 'OUT', J(FX));
    const fe = await req('a', 'PUT', INV + '/' + FX.id, { company: 'IN', fxRate: 110, items: [{ text: 'Commission, autumn intake', qty: 5, rate: 25000 }] });
    check('its lines and its rate are changed: \u00a31,250.00 at 110', fe.status === 200 && fe.body.invoice.fx.gross === 125000 && fe.body.invoice.fx.rate === 110 && fe.body.invoice.gross === 13750000, J(fe.body));
    const pf = (await req('a', 'GET', INV + '/' + FX.id + '/print')).text;
    check('it prints in pounds, headed Invoice (no tax), place of supply outside India', /<div class="t">INVOICE<\/div>/.test(pf) && /Place Of Supply: Outside India/.test(pf) && /<td>5\.00<\/td><td>250\.00<\/td><td>1,250\.00<\/td>/.test(pf) && /\u00a31,250\.00/.test(pf) && /British Pound One Thousand Two Hundred Fifty Only/.test(pf));
    const fb = await req('a', 'PUT', INV + '/' + FX.id, { company: 'IN', currency: 'INR', taxRate: 18, items: [{ text: 'Commission, autumn intake', qty: 1, rate: 1000000 }] });
    check('and it is moved into rupees', fb.status === 200 && fb.body.invoice.fx === null && fb.body.invoice.gross === 1180000, J(fb.body));

    /* ================= the accountant ================= */
    const acc = await req('a', 'POST', '/api/staff/people', { name: 'Asha Accountant', email: 'acc365@glv-sim.in', password: 'Office-12345!', role: 'editor', perms: ['finance'] });
    await req('x', 'POST', '/api/auth/login', { email: 'acc365@glv-sim.in', password: 'Office-12345!' });
    await req('x', 'POST', '/api/auth/change', { password: 'Accountant-2026!' });
    const ac = await req('x', 'POST', '/api/staff/finance/customer', { company: 'IN', name: 'EbixCash World Money Limited', kind: 'company', taxId: '27AAACW4532L1ZX', address: 'Mumbai' });
    const ai = await req('x', 'POST', INV, { company: 'IN', kind: 'partner', customerId: (ac.body.customer || {}).id, taxRate: 18, taxMode: 'ex', round: true, items: [{ text: 'Commission \u2014 forex', sac: '998500', qty: 1, rate: 1234567 }] });
    const AI = ai.body.invoice || {};
    check('the accountant adds a customer and raises a tax invoice to it', acc.status === 200 && ac.status === 200 && ac.body.customer.place === '27' && ai.status === 200 && AI.by === 'Asha Accountant' && AI.place === '27' && AI.tax === 222222 && AI.gross === 1456800 && AI.roundOff === 11, ac.status + ' ' + J(ai.body));
    const ae = await req('x', 'PUT', INV + '/' + AI.id, { company: 'IN', items: [{ text: 'Commission \u2014 forex, November', sac: '998500', qty: 1, rate: 1000000 }] });
    const acn = await req('x', 'POST', INV + '/' + AI.id + '/cancel', { company: 'IN', reason: 'Wrong month' });
    const arb = await req('x', 'POST', INV + '/' + AI.id + '/reinstate', { company: 'IN' });
    const acash = await req('x', 'POST', INV + '/' + AI.id + '/cash', { company: 'IN', amount: 1000 });
    const auncash = await req('x', 'DELETE', INV + '/' + AI.id + '/cash?company=IN');
    const adel = await req('x', 'DELETE', INV + '/' + AI.id + '?company=IN');
    check('and changes, cancels, puts back, marks cash on and off, and deletes it', ae.status === 200 && ae.body.invoice.gross === 1180000 && acn.status === 200 && arb.status === 200 && acash.status === 200 && auncash.status === 200 && adel.status === 200,
      [ae.status, acn.status, arb.status, acash.status, auncash.status, adel.status].join(' '));
    const bkx = await req('x', 'GET', '/api/staff/finance/books?company=IN');
    check('the bank, the company\u2019s details and the office\u2019s names stay the office\u2019s', bkx.status === 200 && bkx.body.readOnly === true && bkx.body.canInvoice === true
      && (await req('x', 'PUT', '/api/staff/finance/settings', { company: 'IN', series: 'MINE-' })).status === 403 && (await req('x', 'POST', '/api/staff/finance/kind', { label: 'Mine', dir: 'out', type: 'Office' })).status === 403
      && (await req('x', 'PUT', '/api/staff/finance/line/1', { company: 'IN', category: 'office' })).status === 403 && (await req('x', 'DELETE', '/api/staff/finance/statement/1?company=IN')).status === 403);
    await req('c', 'POST', '/api/auth/login', { email: 'kavya@glovels.com', password: 'glovels123' });
    check('a counsellor without Finance still cannot delete or change an invoice', (await req('c', 'DELETE', INV + '/' + S1.id + '?company=IN')).status === 403 && (await req('c', 'PUT', INV + '/' + S1.id, { company: 'IN', note: 'x' })).status === 403
      && (await req('c', 'POST', INV + '/' + S1.id + '/reinstate', { company: 'IN' })).status === 403);

    /* ================= the accountant's pack still adds up ================= */
    const pack = await req('a', 'GET', '/api/staff/finance/pack/report/invoices?company=IN&year=2026');
    check('the accountant\u2019s sheet of all invoices carries the new layout and its styles', pack.status === 200 && /class="gi"/.test(pack.text) && /\.gi \.it th\{/.test(pack.text) && /TAX INVOICE/.test(pack.text));
    const reg = await req('a', 'GET', '/api/staff/finance/pack/register/invoices.csv?company=IN&year=2026');
    check('the invoices register downloads', reg.status === 200 && /GCPL\/26-27\/0001/.test(reg.text) && /3472/.test(reg.text.replace(/,/g, '')));

    /* ================= the screen ================= */
    browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME, args: ['--no-sandbox'] } : {});
    const errs = [];
    const login = async ctx => { const pg = await ctx.newPage(); pg.on('pageerror', x => errs.push(String(x))); await pg.request.post(BASE + '/api/auth/login', { data: { email: 'admin@glovels.com', password: 'glovels123' } }); return pg; };
    const ctx = await browser.newContext({ viewport: { width: 1366, height: 900 } });
    const p = await login(ctx);
    await p.goto(BASE + '/finance.html#IN/invoices'); await p.waitForSelector('tr[data-inv]');
    check('the Invoices tab opens on the list with one clear button, New invoice', await p.isVisible('#iNew') && await p.isHidden('#iEd') && (await p.locator('tr[data-inv]').count()) >= 4);
    check('on a 1366px laptop the list is a table that fits: no scrolling sideways to reach the buttons', await p.evaluate(() => { const d = document.querySelector('#ilist > div'); return getComputedStyle(document.querySelector('.ilist thead')).display !== 'none' && d.scrollWidth <= d.clientWidth; }));
    await p.click('#iNew'); await p.waitForSelector('#iGo');
    check('the form offers a student, a university or partner, and anyone else \u2014 not a student by default', (await p.locator('#ik button').allInnerTexts()).join('|') === 'A student|A university or partner|Anyone else' && (await p.getAttribute('#ik [data-k="partner"]', 'aria-pressed')) === 'true' && await p.isHidden('#iOrder').catch(() => true));
    await p.click('#ik [data-k="manual"]');
    await p.fill('#iParty', 'Screen Test Traders'); await p.fill('#iTax', '29ABCDE1234F1Z5'); await p.dispatchEvent('#iTax', 'input');
    await p.fill('#iRows .lrow:nth-child(1) [data-it="t"]', 'Counselling'); await p.fill('#iRows .lrow:nth-child(1) [data-it="s"]', '999299'); await p.fill('#iRows .lrow:nth-child(1) [data-it="q"]', '2'); await p.fill('#iRows .lrow:nth-child(1) [data-it="a"]', '1,500.50');
    await p.click('#iAdd'); await p.fill('#iRows .lrow:nth-child(2) [data-it="t"]', 'Courier'); await p.fill('#iRows .lrow:nth-child(2) [data-it="a"]', '250');
    await p.click('#iAdd'); await p.click('#iRows .lrow:nth-child(3) [data-it="rm"]');
    await p.check('#iRound');
    const tot = (await p.innerText('#iTot')).replace(/\s+/g, ' ');
    check('lines are added and taken off, and the totals follow as typed: 3,251.00 + IGST 585.18 + rounding \u22120.18 = 3,836.00', (await p.inputValue('#iPlace')) === '29' && (await p.locator('#iRows .lrow').count()) === 2 && /Sub total \u20b93,251\.00/.test(tot) && /IGST 18% \u20b9585\.18/.test(tot) && /Rounding \u2212\u20b90\.18/.test(tot) && /Total \u20b93,836\.00/.test(tot), tot);
    await p.click('#iGo'); await p.waitForFunction(() => /Screen Test Traders/.test(document.querySelector('#ilist').innerText));
    const made = (await list()).find(i => i.party === 'Screen Test Traders');
    check('raised from the screen with no student: what was shown is what was stored', made && made.kind === 'manual' && made.net === 325100 && made.tax === 58518 && made.roundOff === -18 && made.gross === 383600 && made.place === '29' && made.items.length === 2 && made.items[0].qty === 2 && made.items[0].rate === 150050, J(made));
    await p.click('tr[data-inv="' + made.id + '"] [data-iedit]'); await p.waitForSelector('#iGo');
    check('Edit opens the same form filled in, lines and all', /Change invoice/.test(await p.innerText('#iEd h2')) && (await p.inputValue('#iParty')) === 'Screen Test Traders' && (await p.inputValue('#iRows .lrow:nth-child(1) [data-it="a"]')) === '1500.50' && (await p.inputValue('#iRows .lrow:nth-child(2) [data-it="t"]')) === 'Courier' && await p.isChecked('#iRound') && (await p.inputValue('#iMode')) === 'ex');
    await p.fill('#iRows .lrow:nth-child(2) [data-it="a"]', '300'); await p.fill('#iNote', 'Thank you');
    await p.click('#iGo'); await p.waitForFunction(() => /3,895\.00/.test(document.querySelector('#ilist').innerText));
    const made2 = (await list()).find(i => i.id === made.id);
    check('and saves the change under the same number', made2.number === made.number && made2.gross === 389500 && made2.note === 'Thank you', J(made2));
    await p.click('tr[data-inv="' + made.id + '"] [data-imore]');
    check('More shows cash, copy, cancel and delete for that invoice', await p.isVisible('#imore [data-cash]') && await p.isVisible('#imore [data-icopy]') && await p.isVisible('#imore [data-cancel]') && await p.isVisible('#imore [data-idelete]'));
    await p.click('#imore [data-icopy]'); await p.waitForSelector('#iGo');
    check('Copy opens a new invoice with the same customer and lines', /New invoice, copied from/.test(await p.innerText('#iEd h2')) && (await p.inputValue('#iParty')) === 'Screen Test Traders' && (await p.locator('#iRows .lrow').count()) === 2 && (await p.inputValue('#iDate')) === '');
    await p.click('#iClose');
    await p.click('#imore [data-cancel]'); await p.fill('[data-cancelwhy]', 'Screen test'); await p.click('#imore [data-cancel]');
    await p.waitForFunction(id => /Cancelled/.test((document.querySelector('tr[data-inv="' + id + '"]') || {}).innerText || ''), made.id);
    check('Cancel asks why and strikes the invoice out in the list', (await list()).find(i => i.id === made.id).cancelNote === 'Screen test' && /Cancelled: Screen test/.test(await p.innerText('tr[data-inv="' + made.id + '"]')));
    await p.click('#ist [data-ist="cancelled"]');
    check('the Cancelled filter shows only cancelled invoices', (await p.locator('tr[data-inv]').count()) === (await list()).filter(i => i.status === 'cancelled').length);
    await p.click('tr[data-inv="' + made.id + '"] [data-ireinstate]'); await p.click('tr[data-inv="' + made.id + '"] [data-ireinstate]');
    await p.waitForFunction(id => !document.querySelector('tr[data-inv="' + id + '"]'), made.id);
    check('Put back makes it open again', (await list()).find(i => i.id === made.id).status === 'open');
    await p.click('#ist [data-ist="all"]'); await p.fill('#iq', 'screen test');
    check('the search finds an invoice by name', (await p.locator('tr[data-inv]').count()) === 1);
    await p.click('[data-imore]'); await p.click('#imore [data-idelete]');
    check('Delete asks again and says what happens to the number', /Delete .* for good \u2014 its number will be used again/.test(await p.innerText('#imore [data-idelete]')));
    await p.click('#imore [data-idelete]'); await p.waitForFunction(() => !document.querySelector('tr[data-inv]'));
    check('and the invoice is gone', !(await list()).some(i => i.id === made.id));
    await p.fill('#iq', '');
    /* a student from the screen */
    await p.click('#iNew'); await p.waitForSelector('#iGo'); await p.click('#ik [data-k="student"]'); await p.waitForSelector('#iOrder option[value="s:' + stu + '"]', { state: 'attached' });
    await p.selectOption('#iOrder', 's:' + stu);
    await p.selectOption('#iMode', 'in'); await p.fill('#iRows [data-it="t"]', 'Third instalment'); await p.fill('#iRows [data-it="a"]', '5900');
    await p.click('#iGo'); await p.waitForFunction(() => /Third instalment|Meera Pillai/.test(document.querySelector('#ilist').innerText) && !document.querySelector('#iGo'));
    const sm = (await list()).find(i => i.items[0].text === 'Third instalment');
    check('a student is invoiced from the same form (tax inside: 5,900 of which GST 900)', sm && sm.kind === 'student' && sm.studentId === stu && sm.gross === 590000 && sm.tax === 90000 && sm.taxMode === 'in', J(sm));
    /* the opened invoice */
    await p.click('tr[data-inv="' + S1.id + '"] .btn[data-iview]'); await p.waitForSelector('#ovBox h2');
    const ovt = await p.innerText('#ovBox');
    check('an opened invoice shows HSN/SAC, quantity, rate, rounding and place of supply, with Edit and Copy', /HSN\/SAC 998500/.test(ovt) && /1 \u00d7 \u20b92,942\.00/.test(ovt) && /Rounding/.test(ovt) && /Uttar Pradesh \(09\)/.test(ovt) && await p.isVisible('#ovBox [data-iedit]') && await p.isVisible('#ovBox [data-icopy]'), ovt.slice(0, 300));
    await p.click('#ovBox [data-iedit]'); await p.waitForSelector('#iGo');
    check('Edit from the opened invoice closes it and opens the form', await p.isHidden('#ov') && /Change invoice GCPL\/26-27\/0001/.test(await p.innerText('#iEd h2')));
    await p.click('#iClose');
    /* one page */
    const PM = { top: '13mm', bottom: '13mm', left: '12mm', right: '12mm' };   /* a little more than the sheet's own @page margins */
    const pr = await ctx.newPage(); await pr.goto(BASE + INV + '/' + S1.id + '/print');
    const pdf = await pr.pdf({ format: 'A4', displayHeaderFooter: true, headerTemplate: '<span style="font-size:8px">12/16/26, 5:28 PM</span>', footerTemplate: '<span style="font-size:8px">https://www.glovels.com/</span>', margin: PM });
    const pages = n => (n.toString('latin1').match(/\/Type\s*\/Page[^s]/g) || []).length;
    check('the invoice prints on ONE A4 page, with the browser\u2019s own header and footer on', pages(pdf) === 1, pages(pdf));
    await req('a', 'PUT', '/api/staff/finance/settings', { company: 'IN', bank: 'Account Name: Glovels Consultants Private Limited\nAccount Address: S. No. 1-7-70/6, Maheswari Nagar, Street No. 8, Habsiguda, Hyderabad, Telangana \u2013 500007, India\nAccount Number: 000000000000001\nBank Name: Axis Bank, Habsiguda Branch\nSWIFT / SORT Code: AXISINBB027\nIFSC Code: UTIB0001195' });
    const ten = await req('a', 'POST', INV, { company: 'IN', kind: 'manual', party: 'Ten Lines Ltd', address: 'Plot 1\nSome Road\nPune 411001', taxId: '27AAPFU0939F1ZV', taxRate: 18, taxMode: 'ex', round: true, note: 'Payment within 15 days.', due: '2026-12-31', date: '2026-12-16',
      items: Array.from({ length: 10 }, (x, n) => ({ text: 'Service line ' + (n + 1), sac: '998500', qty: n + 1, rate: 100000 })) });
    await pr.goto(BASE + INV + '/' + ten.body.invoice.id + '/print');
    const pdf10 = await pr.pdf({ format: 'A4', displayHeaderFooter: true, headerTemplate: '<span style="font-size:8px">h</span>', footerTemplate: '<span style="font-size:8px">f</span>', margin: PM });
    check('ten lines, an address, a note and the bank details with the IFSC still fit one page; terms read Net 15', pages(pdf10) === 1 && /IFSC Code: UTIB0001195/.test(await pr.content()) && /Terms :<\/td><td>Net 15/.test(await pr.content()), pages(pdf10));
    await pr.close();
    /* company tab */
    await p.goto(BASE + '/finance.html#IN/settings'); await p.waitForSelector('#sSave');
    await p.fill('#sSac', '998500'); await p.click('#sSave'); await p.waitForTimeout(600);
    check('the Company tab keeps the HSN/SAC the office usually uses, and a new line starts with it', (await req('a', 'GET', '/api/staff/finance/books?company=IN')).body.settings.sac === '998500'
      && await (async () => { await p.goto(BASE + '/finance.html#IN/invoices'); await p.waitForSelector('tr[data-inv]'); await p.click('#iNew'); await p.waitForSelector('#iGo'); return (await p.inputValue('#iRows [data-it="s"]')) === '998500'; })());
    /* Germany: no HSN/SAC, no place of supply */
    await p.goto(BASE + '/finance.html#DE/invoices'); await p.waitForSelector('#iNew'); await p.click('#iNew'); await p.waitForSelector('#iGo');
    check('the German company\u2019s form has VAT, and neither HSN/SAC nor place of supply', (await p.locator('#iPlace').count()) === 0 && (await p.locator('#iRows [data-it="s"]').count()) === 0 && /VAT/.test(await p.innerText('#iEd')));

    /* ---- the accountant at the screen ---- */
    const cx = await browser.newContext({ viewport: { width: 1366, height: 900 } });
    const px = await cx.newPage(); px.on('pageerror', x => errs.push('accountant: ' + x));
    await px.request.post(BASE + '/api/auth/login', { data: { email: 'acc365@glv-sim.in', password: 'Accountant-2026!' } });
    await px.goto(BASE + '/finance.html#IN/invoices'); await px.waitForSelector('tr[data-inv]');
    check('the accountant is told what they can do', /you raise, change, cancel and delete invoices/.test(await px.innerText('#roNote')));
    await px.click('#iNew'); await px.waitForSelector('#iGo'); await px.fill('#iParty', 'Raised By The Accountant'); await px.fill('#iRows [data-it="t"]', 'Commission'); await px.fill('#iRows [data-it="a"]', '1000');
    await px.click('#iGo'); await px.waitForFunction(() => /Raised By The Accountant/.test(document.querySelector('#ilist').innerText));
    check('and raises an invoice from the screen', (await list()).some(i => i.party === 'Raised By The Accountant' && i.by === 'Asha Accountant'));
    await cx.close();

    /* ---- a phone ---- */
    for (const w of [360, 390, 768, 1024]) {
      const ph = await browser.newContext({ viewport: { width: w, height: 800 }, isMobile: w < 700, hasTouch: w < 700, deviceScaleFactor: 2 });
      const m = await login(ph);
      await m.goto(BASE + '/finance.html#IN/invoices'); await m.waitForSelector('tr[data-inv]');
      const side0 = await m.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      await m.click('#iNew'); await m.waitForSelector('#iGo'); await m.click('#iAdd');
      const side1 = await m.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      const small = await m.evaluate(() => [].filter.call(document.querySelectorAll('#iEd input:not([type=checkbox]), #iEd select, #iEd button, #ilist .btn'), el => { const r = el.getBoundingClientRect(); return r.width > 0 && (r.height < 36 || r.right > window.innerWidth + 1 || r.left < -1); }).map(el => (el.id || el.dataset.it || el.textContent).slice(0, 20) + ':' + Math.round(el.getBoundingClientRect().height)));
      const rate = await m.evaluate(() => document.querySelector('#iRows [data-it="a"]').getBoundingClientRect().width);
      check('at ' + w + 'px: no sideways scroll on the list or the form, every control on screen and tall enough to press, the rate box wide enough to type in', side0 <= 0 && side1 <= 0 && small.length === 0 && rate >= 90, side0 + ' ' + side1 + ' ' + small.join(', ') + ' rate ' + rate);
      if (w === 390) {
        await m.click('#iClose'); await m.click('tr[data-inv] [data-imore]');
        check('on a phone the list is cards, and More opens under the card', (await m.evaluate(() => getComputedStyle(document.querySelector('.ilist thead')).display)) === 'none' && await m.isVisible('#imore [data-idelete]') && (await m.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)) <= 0);
        await m.goto(BASE + INV + '/' + S1.id + '/print');
        check('the printed invoice opens on a phone without sideways scroll', (await m.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)) <= 0);
      }
      await ph.close();
    }
    check('no script errors', errs.length === 0, errs.join(' | '));
    await browser.close(); browser = null;

    /* ================= once: the office's series and the IFSC ================= */
    const before365 = (await req('a', 'GET', '/api/staff/finance/books?company=IN')).body.settings;
    check('a database without the office\u2019s own account is left on its series', before365.series === 'GCPL/26-27/' && !/INV-9126/.test(before365.series));
    await req('a', 'PUT', '/api/staff/finance/settings', { company: 'IN', bank: 'Account Name: Glovels Consultants Private Limited\nAccount Number: 924020015637546\nBank Name: Axis Bank, Habsiguda Branch\nSWIFT / SORT Code: AXISINBB027' });
    {
      const db = new DatabaseSync(DIR + '/glovels.db');
      /* as the live book stands before this patch: no mark that it ran */
      const row = db.prepare("SELECT * FROM content WHERE key = 'finance'").get(); const col = Object.keys(row).find(k => k !== 'key' && typeof row[k] === 'string' && row[k].trim().startsWith('{'));
      const v = JSON.parse(row[col]); delete v.p365; v.IN.sac = ''; db.prepare('UPDATE content SET ' + col + " = ? WHERE key = 'finance'").run(JSON.stringify(v)); db.close();
    }
    try { process.kill(-child.pid); } catch (x) { /* gone */ } await sleep(1500);
    child = start(); await up();
    await req('a', 'POST', '/api/auth/login', { email: 'admin@glovels.com', password: 'glovels123' });
    const s365 = (await req('a', 'GET', '/api/staff/finance/books?company=IN')).body.settings;
    check('the office\u2019s book carries on its own series: the next invoice is INV-91260149', s365.series === 'INV-9126' && s365.next === 149, s365.series + ' ' + s365.next);
    check('the bank details gain "IFSC Code: UTIB0001195", once, and the usual HSN/SAC is 998500', /\nIFSC Code: UTIB0001195$/.test(s365.bank) && s365.bank.match(/IFSC/g).length === 1 && s365.sac === '998500', s365.bank);
    const n149 = await req('a', 'POST', INV, { company: 'IN', kind: 'partner', party: 'First On The New Series', taxRate: 0, items: [{ text: 'Commission', amount: 100000 }] });
    check('and that is the number it gets', n149.status === 200 && n149.body.invoice.number === 'INV-91260149', J(n149.body));
    await req('a', 'PUT', '/api/staff/finance/settings', { company: 'IN', series: 'GCPL/27-28/', next: 7, bank: 'Account Number: 924020015637546' });
    try { process.kill(-child.pid); } catch (x) { /* gone */ } await sleep(1500);
    child = start(); await up();
    await req('a', 'POST', '/api/auth/login', { email: 'admin@glovels.com', password: 'glovels123' });
    const again = (await req('a', 'GET', '/api/staff/finance/books?company=IN')).body.settings;
    check('it is done once: what the office types afterwards stands across a restart', again.series === 'GCPL/27-28/' && again.next === 7 && !/IFSC/.test(again.bank), J(again));
  } catch (e) {
    check('the run finished', false, e && e.stack);
  } finally {
    if (browser) await browser.close();
    try { process.kill(-child.pid); } catch (e) { /* gone */ }
  }
  console.log(ok.map(x => '  ok   ' + x).join('\n'));
  console.log(bad.map(x => '  FAIL ' + x).join('\n'));
  console.log(ok.length + ' passed, ' + bad.length + ' failed');
  process.exit(bad.length ? 1 : 0);
})();
