/**
 * Who is doing this one, asked where the work actually arrives.
 *
 * Three things come in: an enquiry from the contact form, an order from
 * somebody who has paid, and a message from somebody who already has a file.
 * Every one of those has its own screen, and on every one of those screens the
 * name of the counsellor was printed as text. The control that set it existed
 * once — on a fourth screen, a list of students sorted by name — so answering
 * "give this one to Bhargav" meant leaving the thing you were looking at,
 * finding the person on another list, and coming back.
 *
 * This drives the three screens and checks the answer sticks on the server,
 * not just in the cell.
 */
const { chromium } = require('playwright');

const BASE = process.env.BASE || 'http://localhost:8099';
const ok = [], bad = [];
const check = (n, pass, note) => (pass ? ok : bad).push(n + (note ? ' — ' + note : ''));
const stamp = Date.now();

(async () => {
  const browser = await chromium.launch();
  const staff = await browser.newContext({ viewport: { width: 1800, height: 1100 } });
  const login = (ctx, email, password) => ctx.request.post(BASE + '/api/auth/login',
    { data: { email, password } });
  await login(staff, 'admin@glovels.com', 'glovels123');

  /* ------------------------------------------- somebody buys something ---- */
  const guest = await browser.newContext();
  const email = 'buyer' + stamp + '@example.com';
  await guest.request.post(BASE + '/api/orders', {
    data: {
      packageId: 'pkg-roadmap', name: 'Buyer ' + stamp, email, phone: '9876500001',
      acceptedTerms: true,
    },
    headers: { 'x-forwarded-for': '203.0.113.44' },
  });
  /* An order with no account behind it cannot be assigned to anybody, which is
     itself a thing the screen has to say rather than show a dead select. */
  await guest.request.post(BASE + '/api/auth/register', {
    data: { name: 'Buyer ' + stamp, email, password: 'buyer12345', phone: '9876500001' },
    headers: { 'x-forwarded-for': '203.0.113.44' },
  });

  /* ------------------------------------------- and somebody enquires ------ */
  const lguest = await browser.newContext();
  await lguest.request.post(BASE + '/api/enquiries', {
    data: { name: 'Asker ' + stamp, email: 'ask' + stamp + '@example.com', phone: '9876500002', consent: 'yes' },
    headers: { 'x-forwarded-for': '203.0.113.55' },
  });

  /* 12 Oct (ADM-08): the dropdowns offer active counsellors only — not the
     administrator — so the counsellor to hand work to comes from that list. */
  /* A counsellor of its own, so the files here (auto-assigned to the seeded
     one) really do move when they are handed to it. */
  await staff.request.post(BASE + '/api/staff/people', { data: { name: 'Assign Target ' + stamp,
    email: 'at' + stamp + '@glovels.com', password: 'at-' + stamp + '-pw-long', role: 'counsellor' } });
  const people = await (await staff.request.get(BASE + '/api/staff/counsellors')).json();
  const counsellor = (people.counsellors || []).find(c => c.name === 'Assign Target ' + stamp)
    || (people.counsellors || [])[0];
  check('there is a counsellor to hand work to', !!counsellor,
    counsellor ? counsellor.name : 'none in the overview');
  if (!counsellor) { report(); return; }

  /* ==================================================== the order book ==== */
  const page = await staff.newPage();
  /* Patch 327: the order book is the Orders screen, not a tab of Organisation. */
  await page.goto(BASE + '/admin.html#orders');
  await page.waitForSelector('#ordRows tr');
  await page.waitForTimeout(300);

  const heads = await page.$$eval('#o-orders thead th', ts => ts.map(t => t.textContent.trim()));
  check('the order book has a Counsellor column', heads.includes('Counsellor'),
    heads.join(' | '));

  const orderRow = await page.$('#ordRows tr:has-text("Buyer ' + stamp + '")');
  check('the new order is in the book', !!orderRow);

  const sel = orderRow && await orderRow.$('select[data-assign]');
  check('and it carries the control that assigns it', !!sel);

  if (sel) {
    await sel.selectOption(String(counsellor.id));
    await page.waitForTimeout(300);
    /* Patch 163 (F5): the change asks first — Move / Keep — and saves on Move. */
    const ask = await page.$('.assign-ask [data-move]');
    check('the change asks before it moves anyone', !!ask);
    if (ask) await ask.click();
    await page.waitForTimeout(700);

    const orders = await (await staff.request.get(BASE + '/api/staff/orders')).json();
    const mine = (orders.orders || []).find(o => o.email === email);
    check('assigning from the order row reaches the server',
      mine && Number(mine.counsellorId) === Number(counsellor.id),
      mine ? 'counsellorId=' + mine.counsellorId : 'order not found');

    /* The same student on the Students page agrees (patch 355: the row
       shows the counsellor; the side panel is where an admin changes it). */
    const sp = await staff.newPage();
    await sp.goto(BASE + '/ops.html#students');
    await sp.waitForSelector('#stuRows tr[data-stu]');
    await sp.waitForTimeout(500);
    const stuCell = await sp.$eval('#stuRows tr:has-text("Buyer ' + stamp + '") td.coc', e => e.textContent).catch(() => '');
    check('and the Students page agrees', stuCell.includes(counsellor.name), 'cell=' + stuCell);
    await sp.close();
  }

  /* --------------------- an order nobody is on, said out loud ------------ */
  {
    const od = await (await staff.request.get(BASE + '/api/staff/orders')).json();
    const one = (od.orders || []).find(o => o.studentId);
    await staff.request.put(BASE + '/api/staff/student/' + one.studentId + '/counsellor',
      { data: { counsellorId: null } });

    const p2 = await staff.newPage();
    await p2.goto(BASE + '/admin.html#orders');
    await p2.waitForSelector('#ordRows tr');
    await p2.waitForTimeout(700);

    const said = await p2.$eval('#ordNone', el => el.hidden ? '' : el.textContent.trim());
    check('the order book says how many nobody is on', /nobody on (it|them)/.test(said),
      said || 'chip hidden');

    await p2.click('#ordNone');
    await p2.waitForTimeout(350);
    const rows = await p2.$$eval('#ordRows tr', r => r.length);
    const loose = (od.orders || []).filter(o => o.studentId && !o.counsellorId).length + 1;
    check('and pressing it shows exactly those', rows === loose,
      rows + ' rows, expected ' + loose);
    await p2.close();

    /* Put it back so the rest of this suite sees what it expects. */
    await staff.request.put(BASE + '/api/staff/student/' + one.studentId + '/counsellor',
      { data: { counsellorId: counsellor.id } });
  }

  /* ============================== the Students page (patch 327) ========== */
  {
    const od = await (await staff.request.get(BASE + '/api/staff/orders')).json();
    const one = (od.orders || []).find(o => o.email === email) || (od.orders || []).find(o => o.studentId);
    const other = (people.counsellors || []).find(c => Number(c.id) !== Number(counsellor.id));
    const sp = await staff.newPage();
    await sp.goto(BASE + '/ops.html#students');
    await sp.waitForSelector('#stuRows tr[data-stu]');
    /* Patch 355: the change moved to the side panel. */
    await sp.click('#stuRows tr[data-stu="' + one.studentId + '"] .stnm');
    await sp.waitForSelector('#spCou');
    const sel2 = await sp.$('#spCou');
    check('an admin can change the counsellor from the side panel', !!sel2);
    if (sel2 && other) {
      await sel2.selectOption(String(other.id));
      await sp.waitForTimeout(900);
      const st = await (await staff.request.get(BASE + '/api/staff/students/board')).json();
      const row = (st.students || []).find(x => Number(x.id) === Number(one.studentId));
      check('and it reaches the server', row && row.counsellor && Number(row.counsellor.id) === Number(other.id),
        row ? JSON.stringify(row.counsellor) : 'no row');
      check('without opening the file', /\/ops(\.html)?#students$/.test(sp.url()), sp.url());
      await staff.request.put(BASE + '/api/staff/student/' + one.studentId + '/counsellor', { data: { counsellorId: counsellor.id } });
    }
    await sp.close();
  }

  /* ========================================================= the leads ==== */
  const lead = await page.context().newPage();
  await lead.goto(BASE + '/leads.html');
  await lead.waitForSelector('#lbRows tr[data-row]');
  /* Patch 346: 15 a page — find the lead by searching for it. */
  await lead.fill('#fQ', 'Asker ' + stamp);
  await lead.waitForTimeout(1200);

  const ownSel = await lead.$('#lbRows tr[data-row]:has-text("Asker ' + stamp + '") select[data-owner]');
  check('a lead can be given to somebody from the book', !!ownSel);

  if (ownSel) {
    await ownSel.selectOption(String(counsellor.id));
    /* Patch 346: the choice saves at once, with Undo. */
    await lead.waitForTimeout(900);
    const leads = await (await staff.request.get(BASE + '/api/staff/leads')).json();
    const mine = (leads.leads || []).find(l => l.name === 'Asker ' + stamp);
    check('and that reaches the server too',
      mine && Number(mine.ownerId) === Number(counsellor.id),
      mine ? 'ownerId=' + mine.ownerId : 'lead not found');
    check('with Undo offered', /Undo/.test(await lead.textContent('#lbToast')));

    /* Choosing an owner must not also open the lead. */
    check('choosing an owner does not open the lead underneath', !(await lead.$('#lbPanel.open')));
  }
  await lead.fill('#fQ', '');
  await lead.waitForTimeout(1200);

  /* ------------------------------------------------- the four counts ----- */
  const tiles = await lead.$$('.lbcount[data-count]');
  check('the four counts on the leads screen are buttons', tiles.length === 4,
    tiles.length + ' found');

  for (const key of ['contact', 'due', 'unassigned', 'won']) {
    const btn = await lead.$('.lbcount[data-count="' + key + '"]');
    if (!btn) { check('count ' + key + ' exists', false); continue; }
    const said = Number(await btn.$eval('b', b => b.textContent.trim()));
    await btn.click();
    await lead.waitForTimeout(900);
    const rows = Number(((await lead.textContent('#lbShow')).match(/^\s*(\d+)/) || [])[1]);
    check('pressing "' + key + '" opens exactly the rows it counted',
      said === rows, 'count said ' + said + ', list shows ' + rows);
    await btn.click();
    await lead.waitForTimeout(700);
  }

  await lead.click('.lbcount[data-count="unassigned"]');
  await lead.waitForTimeout(900);
  check('a pressed count says which one is holding the book down',
    /Unassigned/.test(await lead.textContent('#lbShow')), await lead.textContent('#lbShow'));
  const pressed = await lead.$eval('.lbcount[data-count="unassigned"]', b => b.classList.contains('on'));
  check('and the count itself looks pressed', pressed === true);
  await lead.click('.lbcount[data-count="unassigned"]');
  await lead.waitForTimeout(900);
  const shown = await lead.textContent('#lbShow');
  const m = shown.match(/^\s*(\d+) of (\d+)/) || [];
  check('pressing it again gives the whole book back', m[1] && m[1] === m[2] && !/Unassigned/.test(shown), shown);

  /* ------------------- a lost lead can still be handed to somebody -------- */
  const leads2 = await (await staff.request.get(BASE + '/api/staff/leads')).json();
  const victim = (leads2.leads || []).find(l => l.name === 'Asker ' + stamp);
  if (victim) {
    await staff.request.put(BASE + '/api/staff/lead/' + victim.id,
      { data: { status: 'lost', lostReason: (leads2.reasons || ['other'])[0] } });
    const r = await staff.request.put(BASE + '/api/staff/lead/' + victim.id,
      { data: { ownerId: null } });
    check('a lead already marked lost can still change hands', r.ok(),
      r.status() + ' ' + (r.ok() ? '' : (await r.text()).slice(0, 90)));
  }

  await browser.close();
  report();

  function report() {
    ok.forEach(n => console.log('  ok   ' + n));
    bad.forEach(n => console.log('  BAD  ' + n));
    console.log('\n' + ok.length + ' passed, ' + bad.length + ' failed');
    process.exit(bad.length ? 1 : 0);
  }
})();
