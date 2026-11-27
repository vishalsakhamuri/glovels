/**
 * Patch 328: WhatsApp and Instagram set up on Organisation → Settings.
 *
 * The server starts with NO WhatsApp or Instagram settings in its
 * environment (only the address of a local stand-in for Meta). An admin types
 * them on the Connections card; from then on messages are verified with the
 * secret typed there, come in as leads, and replies go out with the token
 * typed there. Secrets are never sent back whole. Nobody but an admin may
 * read or change them. An Instagram token is renewed.
 *
 *   node connectionstest.js        (its own server on 8328, the stand-in on 8329)
 */
const { spawn } = require('child_process');
const http = require('http');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const ROOT = path.resolve(__dirname, '..');
const PORT = Number(process.env.PORT || 8328), META = PORT + 1;
let pass = 0, fail = 0;
const check = (n, c, note) => { c ? pass++ : fail++; if (!c) console.log('  ✗ ' + n + (note == null ? '' : ' — ' + String(note).slice(0, 300))); };
const wait = ms => new Promise(r => setTimeout(r, ms));

const WA_TOKEN = 'EAAG-wa-token-ABCD1234', WA_SECRET = 'wa-secret-9876', IG_TOKEN = 'IGAA-ig-token-WXYZ5555', IG_SECRET = 'ig-secret-4321';
const seen = [];
let igToken = IG_TOKEN;
const meta = http.createServer((req, res) => {
  let b = ''; req.on('data', c => { b += c; }); req.on('end', () => {
    seen.push({ method: req.method, url: req.url, auth: req.headers.authorization, body: b });
    const ok = o => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
    const no = (code, o) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
    if (req.method === 'GET' && /^\/v21\.0\/1234567890123\?fields=display_phone_number,verified_name/.test(req.url)) {
      return req.headers.authorization === 'Bearer ' + WA_TOKEN ? ok({ display_phone_number: '+91 70933 14089', verified_name: 'Glovels', id: '1234567890123' }) : no(401, { error: { message: 'Invalid OAuth access token' } });
    }
    if (req.method === 'GET' && /^\/v25\.0\/me\?/.test(req.url)) {
      return req.headers.authorization === 'Bearer ' + igToken ? ok({ user_id: '17841400000000009', username: 'glovels' }) : no(400, { error: { message: 'Invalid token' } });
    }
    if (req.method === 'GET' && /^\/refresh_access_token\?grant_type=ig_refresh_token/.test(req.url)) {
      igToken = 'IGAA-renewed-7777'; return ok({ access_token: igToken, token_type: 'bearer', expires_in: 5184000 });
    }
    if (req.method === 'GET' && /\/v25\.0\/IGSID555\?/.test(req.url)) return ok({ name: 'Rahul S', username: 'rahul.s', id: 'IGSID555' });
    if (req.method === 'GET' && /^\/v21\.0\/MEDIA1(\?|$)/.test(req.url)) return ok({ url: 'http://localhost:' + META + '/files/MEDIA1', mime_type: 'image/jpeg', id: 'MEDIA1' });
    if (req.method === 'GET' && req.url === '/files/MEDIA1') { res.writeHead(200, { 'content-type': 'image/jpeg' }); return res.end(Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(400, 7)])); }
    if (req.method === 'POST' && /\/media$/.test(req.url)) return ok({ id: 'UPLOADED1' });
    if (req.method === 'POST') return ok({ messages: [{ id: 'wamid.out' }], message_id: 'mid.out' });
    no(404, {});
  });
}).listen(META);

(async () => {
  const dir = '/tmp/db-conn-' + PORT;
  fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(dir, { recursive: true });
  const env = Object.assign({}, process.env, { PORT: String(PORT), DATA_DIR: dir, FX_AUTO: 'off', GEO_AUTO: 'off', GUARD: 'off', BOTGATE: 'off',
    WHATSAPP_GRAPH: 'http://localhost:' + META, INSTAGRAM_GRAPH: 'http://localhost:' + META, FAST2SMS_HOST: 'http://localhost:' + META });
  ['WHATSAPP_TOKEN', 'WHATSAPP_PHONE_ID', 'WHATSAPP_APP_SECRET', 'WHATSAPP_VERIFY_TOKEN', 'INSTAGRAM_TOKEN', 'INSTAGRAM_ACCOUNT_ID', 'INSTAGRAM_APP_SECRET', 'INSTAGRAM_VERIFY_TOKEN'].forEach(k => { delete env[k]; });
  const start = () => spawn(process.execPath, ['serve.js'], { cwd: ROOT, detached: true, stdio: 'ignore', env });
  let child = start();
  const B = 'http://localhost:' + PORT;
  const up = async () => { for (let i = 0; i < 120; i++) { await wait(500); try { if ((await fetch(B + '/api/health')).ok) return; } catch (e) { /* booting */ } } };
  const login = async (email) => {
    const lr = await fetch(B + '/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password: 'glovels123' }) });
    return lr.headers.getSetCookie().map(c => c.split(';')[0]).join('; ');
  };
  try {
    await up();
    let cookie = await login('admin@glovels.com');
    const req = async (method, p, body, ck) => { const r = await fetch(B + p, { method, headers: { 'content-type': 'application/json', cookie: ck || cookie }, body: body === undefined ? undefined : JSON.stringify(body) }); const t = await r.text(); let j = {}; try { j = JSON.parse(t); } catch (e) { j = {}; } return { status: r.status, body: j, text: t }; };
    const sign = (raw, secret) => 'sha256=' + crypto.createHmac('sha256', secret).update(raw).digest('hex');
    const waHook = async (payload, secret) => { const raw = Buffer.from(JSON.stringify(payload)); return (await fetch(B + '/api/whatsapp/webhook', { method: 'POST', headers: { 'content-type': 'application/json', 'x-hub-signature-256': sign(raw, secret) }, body: raw })).status; };
    const igHook = async (payload, secret) => { const raw = Buffer.from(JSON.stringify(payload)); return (await fetch(B + '/api/instagram/webhook', { method: 'POST', headers: { 'content-type': 'application/json', 'x-hub-signature-256': sign(raw, secret) }, body: raw })).status; };
    const waMsg = (from, name, id, t) => ({ object: 'whatsapp_business_account', entry: [{ id: 'WABA', changes: [{ field: 'messages', value: {
      messaging_product: 'whatsapp', metadata: { phone_number_id: '1234567890123' }, contacts: [{ profile: { name }, wa_id: from }],
      messages: [{ from, id, timestamp: String(Math.floor(Date.now() / 1000)), type: 'text', text: { body: t } }] } }] }] });

    /* ------------------------------------------------------- before */
    let g = await req('GET', '/api/staff/connections');
    check('the card reads as not connected before anything is typed', g.status === 200 && !g.body.whatsapp.connected && !g.body.whatsapp.verified && !g.body.instagram.connected, JSON.stringify(g.body).slice(0, 200));
    check('it gives the callback addresses to paste into Meta', /\/api\/whatsapp\/webhook$/.test(g.body.whatsapp.webhook) && /\/api\/instagram\/webhook$/.test(g.body.instagram.webhook));
    check('a message before the secret is typed is refused', (await waHook(waMsg('919811111111', 'Early', 'e1', 'hi'), WA_SECRET)) === 503);

    /* ------------------------------------------------------- who may */
    const kc = await login('kavya@glovels.com');
    check('a counsellor cannot read the connections', (await req('GET', '/api/staff/connections', undefined, kc)).status === 403);
    check('nor change them', (await req('PUT', '/api/staff/connections', { side: 'whatsapp', token: 'x' }, kc)).status === 403);
    check('nor without signing in', (await fetch(B + '/api/staff/connections')).status === 401);

    /* ------------------------------------------------------- WhatsApp */
    let p = await req('PUT', '/api/staff/connections', { side: 'whatsapp', phoneId: '+91 70933 14089' });
    check('a phone number typed where the number ID goes is refused, saying why', p.status === 422 && /digits only|not the phone number/.test(p.body.error || ''), JSON.stringify(p.body));
    p = await req('PUT', '/api/staff/connections', { side: 'whatsapp', token: WA_TOKEN, phoneId: '1234567890123', appSecret: WA_SECRET, verify: 'glovels-wa' });
    check('saving WhatsApp asks Meta and says it works, with the number and name', p.status === 200 && p.body.check && p.body.check.ok && /70933 14089/.test(p.body.check.said) && /Glovels/.test(p.body.check.said), JSON.stringify(p.body.check));
    check('it now reads as connected', p.body.whatsapp.connected && p.body.whatsapp.verified && p.body.whatsapp.number === '+91 70933 14089');
    check('the token and secret come back only as their last four characters', p.body.whatsapp.token === '••••1234' && p.body.whatsapp.appSecret === '••••9876' && !p.text.includes(WA_TOKEN) && !p.text.includes(WA_SECRET), p.body.whatsapp.token + ' ' + p.body.whatsapp.appSecret);
    check('the GET never has them either', !(await req('GET', '/api/staff/connections')).text.includes(WA_TOKEN));
    const v = await fetch(B + '/api/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=glovels-wa&hub.challenge=4242');
    check('Meta’s handshake works with the verify token typed on the card', v.status === 200 && (await v.text()) === '4242');
    check('and not with another word', (await fetch(B + '/api/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=glovels&hub.challenge=1')).status === 403);
    check('a message signed with the secret typed on the card comes in', (await waHook(waMsg('919822222222', 'Meera Iyer', 'wamid.c1', 'Hello, Canada for MBA?'), WA_SECRET)) === 200);
    await wait(300);
    const lead = ((await req('GET', '/api/staff/leads')).body.leads || []).find(l => /9822222222/.test(String(l.phone || '').replace(/\D/g, '')));
    check('and becomes a WhatsApp lead', lead && lead.source === 'whatsapp' && lead.name === 'Meera Iyer', JSON.stringify(lead || {}).slice(0, 200));
    check('one signed with another secret is refused', (await waHook(waMsg('919833333333', 'X', 'wamid.c2', 'hi'), 'wrong')) === 403);
    g = await req('GET', '/api/staff/connections');
    check('the card says when the last message came in', g.body.whatsapp.lastIn && /T/.test(g.body.whatsapp.lastIn.at));
    check('and that Meta sent something that did not verify', g.body.whatsapp.lastBad && /app secret/.test(g.body.whatsapp.lastBad.detail));
    check('and that Meta checked the address', g.body.whatsapp.lastHello && !!g.body.whatsapp.lastHello.at);
    const chat = ((await req('GET', '/api/staff/chats')).body.chats || []).find(c => c.channel === 'whatsapp');
    seen.length = 0;
    const rep = await req('POST', '/api/staff/chat/' + chat.id + '/reply', { body: 'Yes — let us talk. When can you take a call?' });
    const out = seen.find(x => x.method === 'POST' && /\/v21\.0\/1234567890123\/messages/.test(x.url));
    check('a reply goes out on WhatsApp with the token typed on the card', rep.status === 200 && out && out.auth === 'Bearer ' + WA_TOKEN, rep.status + ' ' + JSON.stringify(rep.body).slice(0, 160));
    p = await req('PUT', '/api/staff/connections', { side: 'whatsapp', token: '••••1234', appSecret: '', phoneId: '1234567890123', verify: 'glovels-wa' });
    check('saving again with the boxes left as they were keeps the token and secret', p.status === 200 && p.body.check.ok && p.body.whatsapp.verified, JSON.stringify(p.body.check));
    p = await req('PUT', '/api/staff/connections', { side: 'whatsapp', token: 'EAAG-wrong-0000' });
    check('a wrong token is saved but said plainly not to work', p.status === 200 && p.body.check && !p.body.check.ok && /401|Invalid/.test(p.body.check.said), JSON.stringify(p.body.check));
    await req('PUT', '/api/staff/connections', { side: 'whatsapp', token: WA_TOKEN });

    /* ------------------------------------------------------- Instagram */
    p = await req('PUT', '/api/staff/connections', { side: 'instagram', token: IG_TOKEN, accountId: '17841400000000009', appSecret: IG_SECRET, verify: 'glovels-ig' });
    check('saving Instagram asks Meta and says which account', p.status === 200 && p.body.check.ok && p.body.check.said === '@glovels' && p.body.instagram.username === 'glovels', JSON.stringify(p.body.check));
    check('Instagram secrets come back masked too', !p.text.includes(IG_TOKEN) && !p.text.includes(IG_SECRET) && p.body.instagram.token === '••••5555');
    const igv = await fetch(B + '/api/instagram/webhook?hub.mode=subscribe&hub.verify_token=glovels-ig&hub.challenge=99');
    check('the Instagram handshake works with its verify token', igv.status === 200 && (await igv.text()) === '99');
    const igm = { object: 'instagram', entry: [{ id: '17841400000000009', time: Date.now(), messaging: [{ sender: { id: 'IGSID555' }, recipient: { id: '17841400000000009' }, timestamp: Date.now(), message: { mid: 'mid.c1', text: 'Is Germany free for masters?' } }] }] };
    check('an Instagram message signed with the secret typed here comes in', (await igHook(igm, IG_SECRET)) === 200);
    await wait(400);
    const ilead = ((await req('GET', '/api/staff/leads')).body.leads || []).find(l => l.source === 'instagram');
    check('and becomes an Instagram lead', ilead && /Rahul S/.test(ilead.name), JSON.stringify(ilead || {}).slice(0, 200));
    p = await req('POST', '/api/staff/connections/instagram/renew');
    check('Renew token now swaps in the new token', p.status === 200 && p.body.instagram.token === '••••7777' && p.body.instagram.expiresAt && p.body.instagram.renewedAt, JSON.stringify(p.body.instagram).slice(0, 200));
    const days = (Date.parse(p.body.instagram.expiresAt) - Date.now()) / 86400000;
    check('good for 60 days from now', days > 59 && days < 61, days);
    seen.length = 0;
    await req('POST', '/api/staff/chat/' + ((await req('GET', '/api/staff/chats')).body.chats || []).find(c => c.channel === 'instagram').id + '/reply', { body: 'Public universities charge no tuition, yes.' });
    const igOut = seen.find(x => x.method === 'POST' && /\/messages/.test(x.url));
    check('and replies go out with the renewed token', igOut && igOut.auth === 'Bearer IGAA-renewed-7777', igOut && igOut.auth);

    /* ------------------------------------------------------- Fast2SMS (patch 332) */
    {
      await req('PUT', '/api/staff/connections', { side: 'whatsapp', token: 'remove', phoneId: '', appSecret: 'remove' });
      let f = await req('PUT', '/api/staff/connections', { side: 'fast2sms', turnOn: true });
      const hook = f.body.fast2sms && f.body.fast2sms.webhook;
      check('Fast2SMS: turning on gives a private address and the template', f.status === 200 && /\/api\/whatsapp\/fast2sms\?k=[0-9a-f]{40}$/.test(hook || '') && /\{\{body\}\}/.test(f.body.fast2sms.template), hook);
      const path0 = hook.replace(/^https?:\/\/[^/]+/, '');
      const post = (p0, body, headers) => fetch(B + p0, { method: 'POST', headers: Object.assign({ 'content-type': 'application/json' }, headers || {}), body: typeof body === 'string' ? body : JSON.stringify(body) });
      check('Fast2SMS: a post to the address without the key is refused', (await post('/api/whatsapp/fast2sms', { webhook_type: 'incoming_message', from: '919811100000', body: 'x' })).status === 403);
      check('Fast2SMS: and with a wrong key', (await post('/api/whatsapp/fast2sms?k=' + 'a'.repeat(40), { webhook_type: 'incoming_message', from: '919811100000', body: 'x' })).status === 403);
      /* the template as Fast2SMS fills it — with a quote in the message, so not valid JSON */
      const filled = f.body.fast2sms.template.replace('{{webhook_type}}', 'incoming_message').replace('{{from}}', '919855501234').replace('{{message_type}}', 'text')
        .replace('{{body}}', 'Hi, I saw your "Study in Germany" ad. Masters in CS?').replace('{{caption}}', '').replace('{{media_url}}', '').replace('{{message_id}}', 'wamid.F2S1')
        .replace('{{phone_number_id}}', '555000111').replace('{{display_phone_number}}', '+91 70933 14089').replace('{{timestamp}}', String(Math.floor(Date.now() / 1000)));
      check('Fast2SMS: a message comes in through the address', (await post(path0, filled)).status === 200);
      check('Fast2SMS: the same message again is filed once', (await post(path0, filled)).status === 200);
      await wait(300);
      const fl = ((await req('GET', '/api/staff/leads')).body.leads || []).filter(l => /9855501234/.test(String(l.phone || '').replace(/\D/g, '')));
      check('Fast2SMS: it becomes one WhatsApp lead, with the words', fl.length === 1 && fl[0].source === 'whatsapp' && /Study in Germany/.test(fl[0].note || ''), JSON.stringify(fl).slice(0, 220));
      const fc = ((await req('GET', '/api/staff/chats')).body.chats || []).find(c => /9855501234/.test(String(c.phone || '')));
      check('Fast2SMS: and a WhatsApp conversation', fc && fc.channel === 'whatsapp');
      const photo = { webhook_type: 'incoming_message', from: '919855501234', message_type: 'image', body: '', caption: 'my marksheet', media_url: 'https://example.com/m.jpg', message_id: 'wamid.F2S2' };
      check('Fast2SMS: a photo comes in with its caption and link', (await post(path0, photo)).status === 200);
      await wait(200);
      g = await req('GET', '/api/staff/connections');
      check('Fast2SMS: the card says the last message came in and learns the number', !!g.body.fast2sms.lastIn && g.body.fast2sms.numberId === '555000111' && /70933/.test(g.body.fast2sms.display), JSON.stringify(g.body.fast2sms).slice(0, 220));
      let r2 = await req('POST', '/api/staff/chat/' + fc.id + '/reply', { body: 'Hello' });
      check('Fast2SMS: without an API key, the website says to reply from the WhatsApp app', r2.status === 503 && /WhatsApp app/.test(r2.body.error || ''), r2.status + ' ' + r2.body.error);
      f = await req('PUT', '/api/staff/connections', { side: 'fast2sms', secret: 'S'.repeat(40), apiKey: 'F2SAPIKEY123456' });
      check('Fast2SMS: the keys are kept and shown masked', f.status === 200 && f.body.fast2sms.secret === '••••SSSS' && !f.text.includes('F2SAPIKEY123456'));
      check('Fast2SMS: with the secret set, a post without the header is refused', (await post(path0, Object.assign({}, photo, { message_id: 'wamid.F2S3' }))).status === 403);
      check('Fast2SMS: and with it, accepted', (await post(path0, Object.assign({}, photo, { message_id: 'wamid.F2S4' }), { webhook_secret_key: 'S'.repeat(40) })).status === 200);
      seen.length = 0;
      r2 = await req('POST', '/api/staff/chat/' + fc.id + '/reply', { body: 'Yes, MS in CS is possible. When can we call?' });
      const sentF2 = seen.find(x => x.method === 'POST' && /\/dev\/whatsapp-session\?phone_number_id=555000111&to=919855501234/.test(x.url));
      check('Fast2SMS: with the API key, a website reply goes out through Fast2SMS', r2.status === 200 && sentF2 && sentF2.auth === 'F2SAPIKEY123456' && /When can we call/.test(sentF2.body), r2.status + ' ' + JSON.stringify(sentF2 || {}).slice(0, 200));
      const old = path0;
      f = await req('PUT', '/api/staff/connections', { side: 'fast2sms', newKey: true });
      check('Fast2SMS: a new address stops the old one', (await post(old, photo, { webhook_secret_key: 'S'.repeat(40) })).status === 403);
      check('Fast2SMS: a counsellor cannot change it', (await req('PUT', '/api/staff/connections', { side: 'fast2sms', turnOff: true }, kc)).status === 403);
      await req('PUT', '/api/staff/connections', { side: 'whatsapp', token: WA_TOKEN, phoneId: '1234567890123', appSecret: WA_SECRET, verify: 'glovels-wa' });
    }

    /* ------------------------------------------------------- patch 333: files, ads, follow-up, two numbers */
    {
      const adMsg = { object: 'whatsapp_business_account', entry: [{ id: 'WABA', changes: [{ field: 'messages', value: {
        messaging_product: 'whatsapp', metadata: { phone_number_id: '1234567890123' }, contacts: [{ profile: { name: 'Ravi Teja' }, wa_id: '919877700011' }],
        messages: [{ from: '919877700011', id: 'wamid.AD1', timestamp: String(Math.floor(Date.now() / 1000)), type: 'image',
          image: { id: 'MEDIA1', mime_type: 'image/jpeg', caption: 'my B.Tech marks memo' },
          referral: { source_url: 'https://fb.me/abc', source_id: '120200000', source_type: 'ad', headline: 'Study in Germany — free tuition', body: 'Talk to us', ctwa_clid: 'CLID123' } }] } }] }] };
      check('333: a photo from an ad comes in', (await waHook(adMsg, WA_SECRET)) === 200);
      await wait(900);
      const ac = ((await req('GET', '/api/staff/chats')).body.chats || []).find(c => /9877700011/.test(String(c.phone || '')));
      const full = ac ? (await req('GET', '/api/staff/chat/' + ac.id)).body.chat || {} : {};
      const line = (full.messages || []).map(m => m.t).join(' ');
      check('333: the photo itself is on the chat', /\[\[file:[a-z0-9]+-[a-f0-9]{12}\.jpg\|image\/jpeg\|/.test(line) && /marks memo/.test(line), line.slice(0, 200));
      const fname = (/\[\[file:([^|\]]+)\|/.exec(line) || [])[1];
      const fr = fname ? await fetch(B + '/api/staff/wa-file/' + fname, { headers: { cookie } }) : { status: 0 };
      check('333: and opens for the office', fr.status === 200 && /image\/jpeg/.test(fr.headers.get('content-type') || ''), String(fr.status));
      check('333: but not for a student', fname ? (await fetch(B + '/api/staff/wa-file/' + fname, { headers: { cookie: await login('student@glovels.com') } })).status === 403 : false);
      const al = ((await req('GET', '/api/staff/leads')).body.leads || []).find(l => /9877700011/.test(String(l.phone || '').replace(/\D/g, '')));
      check('333: the lead says it came from the Meta ad', al && /Meta ad: Study in Germany/.test(al.campaign || '') && /Came from a Meta ad/.test(al.note || ''), JSON.stringify(al || {}).slice(0, 240));
      check('333: the chat is on the direct number, can take files', full.via === 'cloud' && full.canFile === true && full.waWindow === true, JSON.stringify({ via: full.via, canFile: full.canFile, w: full.waWindow }));
      /* a file from the office */
      seen.length = 0;
      const fd = new FormData();
      fd.append('file', new Blob([Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(300, 32), Buffer.from('\n%%EOF')])], { type: 'application/pdf' }), 'Glovels-Germany-checklist.pdf');
      fd.append('caption', 'Your checklist');
      const sf = await fetch(B + '/api/staff/chat/' + ac.id + '/file', { method: 'POST', headers: { cookie }, body: fd });
      const sfb = await sf.json().catch(() => ({}));
      const upl = seen.find(x => x.method === 'POST' && /\/media$/.test(x.url));
      const msgOut = seen.find(x => x.method === 'POST' && /\/messages$/.test(x.url) && /"type":"document"/.test(x.body));
      check('333: the office can send a document; it goes up to Meta and out as a document', sf.status === 200 && upl && msgOut && /UPLOADED1/.test(msgOut.body) && /Glovels-Germany-checklist\.pdf/.test(msgOut.body), sf.status + ' ' + JSON.stringify(sfb).slice(0, 160));
      check('333: and it shows on the chat', /Glovels-Germany-checklist\.pdf/.test(((sfb.chat || {}).messages || []).map(m => m.t).join(' ')));
      /* follow-up */
      let fu = await req('POST', '/api/staff/chat/' + ac.id + '/followup', {});
      check('333: no follow-up without the template name set', fu.status === 409, String(fu.status));
      await req('PUT', '/api/staff/connections', { side: 'whatsapp', followup: 'glovels_follow_up', followupLang: 'en' });
      seen.length = 0;
      fu = await req('POST', '/api/staff/chat/' + ac.id + '/followup', {});
      const tpl = seen.find(x => x.method === 'POST' && /"type":"template"/.test(x.body));
      check('333: the follow-up goes as the approved template with their first name', fu.status === 200 && tpl && /glovels_follow_up/.test(tpl.body) && /"text":"Ravi"/.test(tpl.body), fu.status + ' ' + (tpl && tpl.body).slice(0, 200));
      /* two numbers: a Fast2SMS chat is answered through Fast2SMS even with the direct number connected */
      const fc2 = ((await req('GET', '/api/staff/chats')).body.chats || []).find(c => /9855501234/.test(String(c.phone || '')));
      if (fc2) {
        await req('PUT', '/api/staff/connections', { side: 'fast2sms', apiKey: 'F2SAPIKEY123456' });
        seen.length = 0;
        const r3 = await req('POST', '/api/staff/chat/' + fc2.id + '/reply', { body: 'Answering on the app number' });
        check('333: a chat from the app number is answered on the app number (Fast2SMS), not the direct one',
          seen.some(x => /whatsapp-session/.test(x.url)) && !seen.some(x => /\/v21\.0\/1234567890123\/messages/.test(x.url)), r3.status + ' ' + seen.map(x => x.url).join(' '));
      }
    }

    /* ------------------------------------------------------- a restart keeps it */
    try { process.kill(-child.pid); } catch (e) { /* gone */ }
    await wait(1500);
    child = start(); await up();
    cookie = await login('admin@glovels.com');
    g = await req('GET', '/api/staff/connections');
    check('after a restart both are still connected', g.body.whatsapp.connected && g.body.whatsapp.verified && g.body.instagram.connected && g.body.instagram.verified, JSON.stringify(g.body).slice(0, 200));
    check('a message after the restart still verifies', (await waHook(waMsg('919844444444', 'After Restart', 'wamid.r1', 'hello again'), WA_SECRET)) === 200);
    p = await req('PUT', '/api/staff/connections', { side: 'whatsapp', appSecret: 'remove' });
    check('typing remove clears a secret', p.status === 200 && !p.body.whatsapp.verified);
    const logs = (await req('GET', '/api/staff/content')).text || '';
    check('no secret is written to the activity log', /"audit"/.test(logs) && /connection saved/.test(logs) && !logs.includes(WA_TOKEN) && !logs.includes(IG_TOKEN) && !logs.includes(WA_SECRET));
  } catch (e) {
    fail++; console.log('  ✗ the suite threw: ' + (e && e.stack || e));
  } finally {
    try { process.kill(-child.pid); } catch (e) { /* gone */ }
    meta.close();
  }
  console.log('\nconnectionstest: ' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
})();
