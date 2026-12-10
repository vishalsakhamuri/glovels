/**
 * Patch 354: GST on every kind of bank line that counts in profit and loss,
 * and "Commission received".
 *
 * Owner, 10 Dec: "in sales for other income there is no gst option. please
 * check for all option we should have gst option otherwise it will be
 * wrong" … "even for purchases for all options" … "also in sales we need one
 * more option commision … received from banks, universities etc".
 *
 * Lines are written straight into the book (one per kind), named through
 * the API, and the year's figures, the sales register and the accountant's
 * GST figure must agree to the paisa. Then the Bank screen: the GST choice
 * is there for every kind that counts, and gone for money that only moved.
 *
 *   node tests/financegsttest.js        (its own server on 8354)
 */
const { chromium } = require('playwright');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const ROOT = path.resolve(__dirname, '..');
const PORT = Number(process.env.PORT || 8354);
const BASE = 'http://localhost:' + PORT;
const DIR = '/tmp/db-fingst-' + PORT;
const ok = [], bad = [];
const check = (n, pass, note) => (pass ? ok : bad).push(n + (note == null ? '' : ' — ' + String(note).slice(0, 300)));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const until = async (fn, ms) => { const end = Date.now() + (ms || 8000); while (Date.now() < end) { try { if (await fn()) return true; } catch (e) { /* not yet */ } await sleep(120); } return false; };
let jar = '';
async function req(method, p, body) {
  const h = { 'content-type': 'application/json' }; if (jar) h.cookie = jar;
  const r = await fetch(BASE + p, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
  const set = r.headers.getSetCookie ? r.headers.getSetCookie() : [];
  if (set.length) jar = set.map(c => c.split(';')[0]).join('; ');
  const t = await r.text(); let j = {}; try { j = JSON.parse(t); } catch (e) { j = { text: t }; }
  return { status: r.status, body: j };
}

(async () => {
  fs.rmSync(DIR, { recursive: true, force: true }); fs.mkdirSync(DIR, { recursive: true });
  const child = spawn(process.execPath, ['serve.js'], { cwd: ROOT, detached: true, stdio: 'ignore',
    env: Object.assign({}, process.env, { PORT: String(PORT), DATA_DIR: DIR, FX_AUTO: 'off', GEO_AUTO: 'off' }) });
  let browser = null;
  try {
    for (let i = 0; i < 60; i++) { await sleep(400); try { if ((await fetch(BASE + '/api/health')).ok) break; } catch (e) { /* starting */ } }
    await req('POST', '/api/auth/login', { email: 'admin@glovels.com', password: 'glovels123' });
    const B0 = (await req('GET', '/api/staff/finance/books?company=IN&year=2026')).body;
    const kl = B0.kindList || [];
    const com = kl.find(k => k.id === 'commission');
    check('"Commission" is a kind of money in, counted as a sale', com && com.dir === 'in' && com.pl === 'sale' && com.label === 'Commission', JSON.stringify(com));
    check('it sits right after "Sale (no invoice raised)"', kl.findIndex(k => k.id === 'commission') === kl.findIndex(k => k.id === 'sales-direct') + 1);

    /* ---- one line of each, June 2026 (India's year 2026–27) ---- */
    const db = new DatabaseSync(DIR + '/glovels.db');
    const L = {};
    let n = 0;
    const add = (key, amount, desc) => {
      n++;
      const r = db.prepare('INSERT INTO fin_lines (company, account, date, description, amount, hash, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run('IN', '900000000000354', '2026-06-' + String(n).padStart(2, '0'), desc || ('LINE ' + key), amount, 'h354-' + key, new Date().toISOString());
      L[key] = Number(r.lastInsertRowid);
    };
    add('other', 118000, 'NEFT/ABC CONSULTING/OTHER');
    add('interest', 59000, 'SAVINGS PAID');
    add('commission', 236000, 'NEFT/EBIXCASH WORLD MONEY/COMMISSION PAYOUT OCT');
    add('capital', 100000, 'CAPITAL FROM DIRECTOR');
    add('deposit', 50000, 'CASH DEP HYDERABAD');
    add('refund', -118000, 'IMPS/REFUND STUDENT');
    add('charges', -11800, 'MONTHLY SERVICE CHRGS');
    add('taxpaid', -5000, 'GST PAYMENT CBIC');
    add('drawings', -20000, 'TO DIRECTOR');
    add('custom', 47200, 'PARTNER REFERRAL');
    add('salenoinv', 11800, 'UPI/WALKIN');
    db.close();

    const lines = async () => (await req('GET', '/api/staff/finance/lines?company=IN&from=2026-06-01&to=2026-06-30')).body.lines || [];
    const ln = async k => (await lines()).find(l => l.id === L[k]);
    check('the bank’s words "COMMISSION PAYOUT" suggest Commission', (await ln('commission')).guess === 'commission', (await ln('commission')).guess);

    const name = (k, category, taxRate) => req('PUT', '/api/staff/finance/line/' + L[k], { company: 'IN', category, taxRate, party: 'P ' + k });
    let r;
    r = await name('other', 'other-income', 18);
    check('Other income keeps GST 18% (it was dropped before)', r.status === 200 && (await ln('other')).taxRate === 18, JSON.stringify(r.body).slice(0, 200));
    r = await name('interest', 'interest', 0);
    check('Bank interest with No GST', r.status === 200 && (await ln('interest')).taxRate === 0);
    r = await name('commission', 'commission', 18);
    check('Commission with GST 18%', r.status === 200 && (await ln('commission')).taxRate === 18);
    r = await name('capital', 'capital', 18);
    check('Owner’s money: GST is not kept on money that only moved', r.status === 200 && (await ln('capital')).taxRate === 0);
    r = await name('deposit', 'cash-deposit', 18);
    check('Cash paid into the bank: no GST (it was counted on the cash sale)', r.status === 200 && (await ln('deposit')).taxRate === 0);
    r = await name('refund', 'student-refund', 18);
    check('Refund to a student keeps GST 18% (purchases side, was dropped before)', r.status === 200 && (await ln('refund')).taxRate === 18);
    r = await name('charges', 'bank-charges', 18);
    check('Bank charges still keep GST 18%', r.status === 200 && (await ln('charges')).taxRate === 18);
    r = await name('taxpaid', 'tax-paid', 18);
    check('GST paid to the government carries no GST inside it', r.status === 200 && (await ln('taxpaid')).taxRate === 0);
    r = await name('drawings', 'drawings', 18);
    check('Owner’s drawings: no GST', r.status === 200 && (await ln('drawings')).taxRate === 0);
    check('a rate that is not India’s is refused', (await name('salenoinv', 'sales-direct', 5)).status === 422);
    r = await name('salenoinv', 'sales-direct', 18);
    check('Sale (no invoice raised) unchanged', r.status === 200 && (await ln('salenoinv')).taxRate === 18);
    /* one of the office's own names, counted as other income */
    const ck = await req('POST', '/api/staff/finance/kind', { label: 'Referral fees', dir: 'in', type: 'income' });
    check('an own name for other income can be added', ck.status === 200, JSON.stringify(ck.body).slice(0, 200));
    r = await name('custom', ck.body.kind && ck.body.kind.id, 18);
    check('an own income name keeps GST too', r.status === 200 && (await ln('custom')).taxRate === 18);

    /* ---- the year ---- */
    const Bk = (await req('GET', '/api/staff/finance/books?company=IN&year=2026')).body, t = Bk.totals;
    /* GST inside: other 18000, commission 36000, custom 7200, sale 1800, refund −18000 */
    check('sales before GST: commission 2,000 + sale 100 − refund 1,000', t.sales === 200000 + 10000 - 100000, t.sales);
    check('other income before GST: other 1,000 + interest 590 + referral 400', t.otherIncome === 100000 + 59000 + 40000, t.otherIncome);
    check('GST on sales: 180 + 360 + 72 + 18 − 180', t.salesTax === 18000 + 36000 + 7200 + 1800 - 18000, t.salesTax);
    check('GST on purchases: bank charges 18', t.costsTax === 1800, t.costsTax);
    check('GST paid to the government is still only the payment', t.taxPaid === 5000, t.taxPaid);
    check('profit counts the income without its GST', t.profit === t.sales + t.otherIncome - t.costs && t.costs === 10000, t.profit + ' / ' + t.costs);
    const S = Bk.sales;
    const row = k => S.find(x => x.lineId === L[k]);
    check('Other income with GST is in the sales register, marked as other income', row('other') && row('other').income && row('other').kind === 'named' && row('other').tax === 18000 && row('other').net === 100000);
    check('Bank interest without GST is not in the sales register', !row('interest'));
    check('Commission is in the sales register', row('commission') && row('commission').tax === 36000 && /^Commission/.test(row('commission').what));
    check('the refund gives its GST back in the register', row('refund') && row('refund').tax === -18000 && row('refund').refund && row('refund').net === -100000);
    check('the register’s GST adds up to the year’s GST on sales', S.reduce((a, x) => a + x.tax, 0) === t.salesTax, S.reduce((a, x) => a + x.tax, 0));
    const K = Bk.kinds.find(k => k.category === 'other-income');
    check('the kinds list shows other income without its GST', K && K.amount === 100000, K && K.amount);
    /* ---- the accountant's pack ---- */
    const P = (await req('GET', '/api/staff/finance/pack?company=IN&year=2026')).body;
    const I = P.tax.invoiced;
    check('accountant: sales without an invoice are only the sales (commission + sale)', I.uninvoiced.tax === 36000 + 1800 && I.uninvoiced.count === 2, JSON.stringify(I.uninvoiced));
    check('accountant: other income with GST on its own line', I.taxedIncome.tax === 18000 + 7200 && I.taxedIncome.count === 2, JSON.stringify(I.taxedIncome));
    check('accountant: GST given back on refunds on its own line', I.taxedRefunds.tax === -18000 && I.taxedRefunds.count === 1, JSON.stringify(I.taxedRefunds));
    check('accountant: GST to pay counts all three', I.outputAll === I.output + 36000 + 1800 + 18000 + 7200 - 18000, I.outputAll + ' / ' + I.output);
    check('accountant: GST received figure', P.tax.received.output === t.salesTax && P.tax.received.input === 1800);
    check('accountant: the taxable amount includes taxed other income', P.tax.received.taxable === t.sales + 100000 + 40000, P.tax.received.taxable);
    const gst = await fetch(BASE + '/api/staff/finance/pack/report/gst?company=IN&year=2026', { headers: { cookie: jar } });
    const gt = await gst.text();
    check('the printed GST page names other income and asks for a credit note on the refund', gst.status === 200 && /other income receipt/.test(gt) && /credit note/.test(gt) && /given back on refunds/.test(gt));
    const plR = await fetch(BASE + '/api/staff/finance/pack/report/pl?company=IN&year=2026', { headers: { cookie: jar } }); const pl = await plR.text(); if (process.env.SHOWPL) console.log((pl.match(/Sales, by how they came in[\s\S]{0,900}/) || [""])[0].replace(/<[^>]+>/g, " "));
    const sb = (pl.match(/Sales, by how they came in[\s\S]*?Costs, by kind/) || [''])[0].replace(/<[^>]+>/g, ' ');
    check('printed profit and loss: the sales breakdown adds up to sales (other income left out of it)', /without an invoice\s+₹2,100\.00/.test(sb) && /Refunds to students[^₹]*₹-1,000\.00/.test(sb), sb.slice(0, 300));
    const rg = await (await fetch(BASE + '/api/staff/finance/pack/register/sales.csv?company=IN&year=2026', { headers: { cookie: jar } })).text();
    check('sales register spreadsheet says what each row is', /Other income/.test(rg) && /Refund/.test(rg) && /No invoice/.test(rg) && !/,named,/.test(rg), rg.slice(0, 300));
    const ln2 = await (await fetch(BASE + '/api/staff/finance/pack/register/lines.csv?company=IN&year=2026', { headers: { cookie: jar } })).text();
    check('bank lines spreadsheet calls the student refund a refund', /Refund \(less sales\)/.test(ln2));

    /* ---- the screen ---- */
    /* Two fresh lines to open: one in, one out. */
    const db2 = new DatabaseSync(DIR + '/glovels.db');
    const ins = (key, amount, desc, d) => { const r2 = db2.prepare('INSERT INTO fin_lines (company, account, date, description, amount, hash, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run('IN', '900000000000354', d, desc, amount, 'h354-' + key, new Date().toISOString()); L[key] = Number(r2.lastInsertRowid); };
    ins('uiIn', 30000, 'NEFT/SOMEONE/MISC', '2026-06-20');
    ins('uiOut', -30000, 'IMPS/SOMEONE ELSE', '2026-06-21');
    db2.close();
    browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : {});
    const ctx = await browser.newContext({ viewport: { width: 1500, height: 1000 } });
    await ctx.request.post(BASE + '/api/auth/login', { data: { email: 'admin@glovels.com', password: 'glovels123' } });
    const pg = await ctx.newPage();
    const errs = []; pg.on('pageerror', e => errs.push(String(e)));
    await pg.goto(BASE + '/finance.html#IN/bank', { waitUntil: 'domcontentloaded' });
    await pg.waitForSelector('#ln' + L.uiIn);
    await pg.click('#ln' + L.uiIn + ' [data-open]');
    await pg.waitForSelector('#pKind');
    const vis = sel => pg.$eval(sel, e => getComputedStyle(e).display !== 'none');
    const pick = async v => { await pg.selectOption('#pKind', v); await sleep(80); };
    const inOpts = await pg.$$eval('#pKind option', o => o.map(x => x.textContent));
    check('screen: Commission is offered for money in', inOpts.includes('Commission'), JSON.stringify(inOpts));
    await pick('other-income');
    check('screen: Other income shows the GST choice', await vis('#pRate') && !(await vis('#pNoTax')));
    await pick('interest');
    check('screen: Bank interest shows the GST choice', await vis('#pRate'));
    await pick('sales-direct');
    check('screen: a sale starts at 18%', (await pg.$eval('#pRate', s => s.value)) === '18');
    await pick('interest');
    check('screen: switching to Bank interest does not carry the 18% over', (await pg.$eval('#pRate', s => s.value)) === '0');
    await pick('commission');
    check('screen: Commission shows GST with nothing chosen for you, and the hint', await vis('#pRate') && (await pg.$eval('#pRate', s => s.value)) === '0' && await vis('#pComHint') && /abroad/.test(await pg.$eval('#pComHint', e => e.textContent)));
    await pick('other-income');
    check('screen: the commission hint goes away for other kinds', !(await vis('#pComHint')));
    await pick('capital');
    check('screen: Owner’s money says no GST — it only moved', !(await vis('#pRate')) && await vis('#pNoTax') && /only moved/.test(await pg.$eval('#pNoTax', e => e.textContent)));
    await pick('other-income');
    await pg.selectOption('#pRate', '18');
    await pg.click('#pSave');
    check('screen: Other income saved with GST 18%', await until(async () => { const x = await ln('uiIn'); return x && x.category === 'other-income' && x.taxRate === 18; }), JSON.stringify(await ln('uiIn')));
    await until(async () => !(await pg.$('#ln' + L.uiIn)) || /Other income/.test(await pg.$eval('#ln' + L.uiIn, e => e.textContent)));
    await pg.click('#ln' + L.uiOut + ' [data-open]');
    await pg.waitForSelector('#pKind');
    await pick('student-refund');
    check('screen: Refund to a student shows the GST choice', await vis('#pRate'));
    await pick('drawings');
    check('screen: Owner’s drawings has no GST choice', !(await vis('#pRate')) && await vis('#pNoTax'));
    await pick('tax-paid');
    check('screen: GST paid to the government has no GST choice', !(await vis('#pRate')));
    await pick('office');
    check('screen: Office expenses still has it', await vis('#pRate'));
    await pg.click('#pClose');
    /* the Sales tab */
    await pg.click('[data-tab="sales"]');
    await pg.waitForSelector('#view table');
    const tot = await pg.$$eval('#view table tbody tr', rs => { const last = rs[rs.length - 1]; return [...last.querySelectorAll('td')].map(td => td.textContent); });
    const B2 = (await req('GET', '/api/staff/finance/books?company=IN&year=2026')).body;
    const sum = k => B2.sales.reduce((a, x) => a + x[k], 0);
    const rupees = v => Number(String(v).replace(/[^\d.-]/g, '')) * 100;
    check('Sales tab: the total row is the rows added up', Math.round(rupees(tot[2])) === sum('tax') && Math.round(rupees(tot[1])) === sum('gross') && Math.round(rupees(tot[3])) === sum('net'), JSON.stringify(tot));
    const kindsShown = await pg.$$eval('#view table tbody tr td:nth-child(4)', t => t.map(x => x.textContent));
    check('Sales tab: other income and refunds are labelled', kindsShown.includes('Other income') && kindsShown.includes('Refund') && kindsShown.includes('No invoice'), JSON.stringify(kindsShown));
    check('no script errors', errs.length === 0, errs.join(' | '));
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
