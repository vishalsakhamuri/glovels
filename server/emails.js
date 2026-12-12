'use strict';
/**
 * The emails themselves.
 *
 * Every one is written twice — plain text and HTML — because a mail client that
 * blocks HTML must still show a usable message, and because a text part is what
 * keeps a mail out of the spam folder.
 *
 * House rules, from the site's own copy:
 *   - No exclamation marks and no "Dear valued customer".
 *   - Say what happens next and when. A confirmation that does not tell you the
 *     next step is a receipt, not a message.
 *   - Never promise something the system cannot do. If a counsellor calls
 *     within one working day, say that; do not say "immediately".
 */

const money = paise => '₹' + Number(paise / 100).toLocaleString('en-IN');
/* A whole-unit amount in another currency, the way the checkout printed it. */
const localMoney = (units, code) => {
  try {
    return new Intl.NumberFormat('en', { style: 'currency', currency: code, maximumFractionDigits: 0, minimumFractionDigits: 0 }).format(Number(units || 0));
  } catch (e) { return code + ' ' + Math.round(Number(units || 0)).toLocaleString('en'); }
};

const esc = s => String(s == null ? '' : s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/* The site's address, for the logo in the header. Set once at start-up by the
   server (setSiteUrl); until then the header is the wordmark alone. A client
   that hides remote images until asked shows the alt text in its place. */
let SITE = '';
function setSiteUrl(u) { SITE = String(u || '').replace(/\/+$/, ''); }

/* One shell, so every message looks like it came from the same company. Inline
   styles only: every mail client strips <style> blocks. The header carries the
   same globe logo as every page of the site (assets/glovels-logo.png). */
function shell(title, bodyHtml, footNote) {
  const head = SITE
    /* The logo is navy on white, so the header is white with a navy rule under
       it — the same band as the top of every page of the site. */
    ? `<tr><td style="background:#ffffff;padding:16px 26px;border-bottom:4px solid #0b1e31">
    <img src="${esc(SITE + '/assets/glovels-logo.png')}" alt="Glovels — Education · Visa · Work" width="132" height="55" style="display:block;width:132px;height:55px;border:0;outline:0" />
  </td></tr>`
    : `<tr><td style="background:#0b1e31;padding:20px 26px">
    <span style="font:700 19px/1 Georgia,serif;color:#ffffff;letter-spacing:.02em">GLOVELS</span>
    <span style="font:600 10px/1 Helvetica,Arial,sans-serif;color:#c8d6e4;letter-spacing:.16em;text-transform:uppercase;padding-left:10px">Education · Visa · Work</span>
  </td></tr>`;
  return `<!doctype html><html><body style="margin:0;padding:0;background:#f7f5ef">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f7f5ef;padding:26px 12px">
<tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border:1px solid #e6e2d7;border-radius:16px;overflow:hidden">
  ${head}
  <tr><td style="padding:26px">
    <h1 style="margin:0 0 14px;font:700 21px/1.3 Georgia,serif;color:#0b1e31">${esc(title)}</h1>
    ${bodyHtml}
  </td></tr>
  <tr><td style="padding:16px 26px;background:#f7f5ef;border-top:1px solid #e6e2d7;
      font:400 11.5px/1.6 Helvetica,Arial,sans-serif;color:#5b6b7e">
    ${footNote || 'Glovels · Hyderabad · <a href="tel:+917093314089" style="color:#123a7b">+91 70933 14089</a> · <a href="mailto:info@glovels.com" style="color:#123a7b">info@glovels.com</a>'}
  </td></tr>
</table>
</td></tr></table></body></html>`;
}

const p = t => `<p style="margin:0 0 13px;font:400 14.5px/1.65 Helvetica,Arial,sans-serif;color:#0e1a24">${t}</p>`;
const small = t => `<p style="margin:0 0 13px;font:400 12.6px/1.6 Helvetica,Arial,sans-serif;color:#5b6b7e">${t}</p>`;
const button = (href, label) =>
  `<p style="margin:20px 0"><a href="${esc(href)}" style="display:inline-block;background:#1a4fb4;color:#ffffff;
   font:700 14px/1 Helvetica,Arial,sans-serif;text-decoration:none;padding:14px 22px;border-radius:10px">${esc(label)}</a></p>`;

const rows = pairs => `<table role="presentation" cellpadding="0" cellspacing="0" width="100%"
  style="margin:0 0 16px;border:1px solid #e6e2d7;border-radius:10px;border-collapse:separate">
  ${pairs.map(([k, v], i) => `<tr>
    <td style="padding:10px 14px;font:400 13px/1.5 Helvetica,Arial,sans-serif;color:#5b6b7e;${i ? 'border-top:1px solid #e6e2d7' : ''}">${esc(k)}</td>
    <td style="padding:10px 14px;font:600 13px/1.5 Helvetica,Arial,sans-serif;color:#0b1e31;text-align:right;${i ? 'border-top:1px solid #e6e2d7' : ''}">${esc(v)}</td>
  </tr>`).join('')}
</table>`;

/* --------------------------------------------------------------- templates */

const T = {

  /* Patch 350: the office changed the email a student signs in with. Sent
     to both addresses — the old one so a change they did not ask for is
     seen where they will look, the new one so they know it works. */
  signInEmailChanged({ name, oldEmail, newEmail, by, toOld, siteUrl, link }) {
    const first = String(name || '').split(' ')[0] || 'there';
    const who = by ? ' ' + by + ' at Glovels made the change.' : '';
    /* The old address is told THAT it changed, never to what — it may be
       somebody else's address, which is why it was changed. */
    if (toOld) {
      return {
        subject: 'Your Glovels sign-in email has changed',
        text: `Hi ${first},

The email you sign in to Glovels with has been changed to a different address, so this one no longer signs in.${who}

If you did not ask for this, reply to this email or call +91 70933 14089 and we will put it right.

Glovels
+91 70933 14089`,
        html: shell('Your sign-in email has changed',
          p(`Hi ${esc(first)},`) +
          p('The email you sign in to Glovels with has been changed to a different address, so this one no longer signs in.' + esc(who)) +
          small('If you did not ask for this, reply to this email or call +91 70933 14089 and we will put it right.')),
      };
    }
    const pw = link
      ? 'Set your password with this link (it works for 7 days): ' + link
      : 'Your password has not changed — sign in with ' + newEmail + ' and the password you already use.';
    return {
      subject: 'Your Glovels sign-in email has changed',
      text: `Hi ${first},

This is now the email you sign in to Glovels with (it was ${oldEmail}).${who}

${pw}

If you did not ask for this, reply to this email or call +91 70933 14089 and we will put it right.

Glovels
+91 70933 14089`,
      html: shell('Your sign-in email has changed',
        p(`Hi ${esc(first)},`) +
        p('This is now the email you sign in to Glovels with.' + esc(who)) +
        rows([['Was', oldEmail || '—'], ['Now', newEmail]]) +
        (link
          ? p('Set your password to sign in:') + button(link, 'Set my password') + small('This link works for 7 days.')
          : p(`Your password has not changed — sign in with <b>${esc(newEmail)}</b> and the password you already use.`) + (siteUrl ? button(siteUrl + '/login', 'Sign in') : '')) +
        small('If you did not ask for this, reply to this email or call +91 70933 14089 and we will put it right.')),
    };
  },


  welcome({ name, email, siteUrl }) {
    const first = String(name || '').split(' ')[0] || 'there';
    return {
      subject: 'Your Glovels account is ready',
      text: `Hi ${first},

Your Glovels account is set up. Everything to do with your application now lives in one place — your shortlist, your documents, your deadlines and your counsellor.

Sign in: ${siteUrl}/login
Your email: ${email}

Two things worth doing first:

1. Fill in your profile. It is eleven short sections, and it is what we use to write your SOP, brief your recommenders and build your visa checklist. It is only asked once.
2. Upload your passport and marksheets. Your counsellor verifies each file before it goes anywhere.

If anything is unclear, message your counsellor from the portal — it goes on your file, so nobody is ever working from memory.

Glovels
+91 70933 14089`,
      html: shell('Your account is ready',
        p(`Hi ${esc(first)},`) +
        p('Your Glovels account is set up. Everything to do with your application now lives in one place — your shortlist, your documents, your deadlines and your counsellor.') +
        rows([['Sign in with', email]]) +
        button(siteUrl + '/login', 'Open my dashboard') +
        p('<b>Two things worth doing first:</b>') +
        p('<b>1. Fill in your profile.</b> Eleven short sections. It is what we use to write your SOP, brief your recommenders and build your visa checklist — so it is only asked once.') +
        p('<b>2. Upload your passport and marksheets.</b> Your counsellor verifies each file before it goes anywhere.') +
        small('If anything is unclear, message your counsellor from the portal. It goes on your file, so nobody is ever working from memory.')),
    };
  },

  /*
   * The account we made for somebody, and how they get into it.
   *
   * A password is never in this email. It is not squeamishness: email is stored
   * unencrypted on several machines and forwarded without thinking, and a
   * password that has been emailed is a password that stays readable in an
   * inbox for years. A link that works once and expires cannot be reused by
   * whoever reads the mailbox next.
   */
  invite({ name, email, link, days, siteUrl, reference }) {
    const first = String(name || '').split(' ')[0] || 'there';
    const bought = reference
      ? `Your order ${reference} is already on it, along with the universities it unlocked.`
      : 'Your counsellor set it up for you.';
    return {
      subject: 'Your Glovels account — choose a password',
      text: `Hi ${first},

We have made your Glovels account. ${bought}

Choose your password here — the link works once and lasts ${days} days:
${link}

Your sign-in email is ${email}.

Inside you will find your shortlist, your documents, your deadlines and a direct line to your counsellor.

If you did not ask for this, ignore it — the link expires on its own and nothing happens.

Glovels
+91 70933 14089`,
      html: shell('Your account is ready',
        p(`Hi ${esc(first)},`) +
        p(`We have made your Glovels account. ${esc(bought)}`) +
        button(link, 'Choose my password') +
        rows([['Your sign-in email', email], ['This link lasts', days + ' days']]) +
        p('Inside you will find your shortlist, your documents, your deadlines and a direct '
          + 'line to your counsellor.') +
        small('The link works once. If you did not ask for this, ignore it — it expires on '
          + 'its own and nothing happens.')),
    };
  },

  /*
   * The account, and the password to open it with once.
   *
   * A password in an email is a password that stays readable in a mailbox for
   * years, so this one is built to be replaced: the account refuses to do
   * anything until the person has chosen their own, and the message says so
   * plainly rather than burying it.
   */
  credentials({ name, email, password, siteUrl, role, madeBy }) {
    const first = String(name || '').split(' ')[0] || 'there';
    const what = role === 'student' || !role
      ? 'your Glovels student account'
      : 'your Glovels ' + role + ' account';
    const who = madeBy ? ` ${madeBy} set it up for you.` : '';
    return {
      subject: 'Your Glovels sign-in',
      text: `Hi ${first},

We have made ${what}.${who}

Sign in: ${siteUrl}/login
Email:    ${email}
Password: ${password}

That password is temporary. The first time you sign in you will be asked to choose your own, and nothing works until you do — so this message stops being useful the moment you have used it. Delete it then.

Glovels
+91 70933 14089`,
      html: shell('Your Glovels sign-in',
        p(`Hi ${esc(first)},`) +
        p(`We have made ${esc(what)}.${esc(who)}`) +
        rows([['Email', email], ['Temporary password', password]]) +
        button(siteUrl + '/login', 'Sign in and choose a password') +
        p('<b>That password is temporary.</b> The first time you sign in you will be asked to '
          + 'choose your own, and nothing works until you do.') +
        small('Which means this message stops being useful the moment you have used it. '
          + 'Delete it then.')),
    };
  },

  orderReceipt({ name, email, reference, packageName, grossPaise, publicUnis, siteUrl,
    hasAccount, services, matchedOnly, exportSale, seller, vatRate, local }) {
    const first = String(name || '').split(' ')[0] || 'there';
    /* The amount as the buyer saw it. Abroad the checkout showed "£81" and
       the card is charged £81; the receipt leads with that, and the rupee
       price it was converted from follows in brackets. In India it is the
       rupee figure alone, as it always was. */
    const paid = local && local.currency && local.currency !== 'INR'
      ? localMoney(local.units, local.currency) + ' (' + money(grossPaise) + ')'
      : money(grossPaise);
    const tax = vatRate ? Math.round(grossPaise - grossPaise / (1 + vatRate / 100))
      : exportSale ? 0 : Math.round(grossPaise - grossPaise / 1.18);
    /* A receipt for services has to name them. "2 services — ₹4,498" is not a
       receipt, it is a bank statement line. */
    const bought = (services || []).length
      ? '\n' + services.map(x => '  \u00b7 ' + x).join('\n') + '\n' : '';
    /* "Your universities" is right for a package and wrong for a receipt that
       bought an SOP rewrite. */
    const what = (services || []).length ? 'This order is' : 'Your universities are';
    /*
     * "User should get the message: after you sign in with the details you can
     *  see your universities."
     *
     * Their names are not on the website any more and never were meant to live
     * in one browser tab. Signing in is the whole delivery, so the email has to
     * say it in the first line somebody reads rather than after the GST.
     */
    const nextStep = hasAccount
      ? `${what} in your account. Sign in with ${email} and open My Universities:
${siteUrl}/dashboard`
      : `Create your account with ${email} — ${(services || []).length
          ? 'this order is' : 'your universities are'} attached the moment you do:
${siteUrl}/login?signup=1&email=${encodeURIComponent(email)}`;
    return {
      /* The subject line is what decides whether this is opened at all, so it
         says what arrived rather than filing a reference number. */
      subject: publicUnis
        ? `Your ${publicUnis} universities — sign in to see them`
        : `Your Glovels order ${reference} — ${packageName}`,
      text: `Hi ${first},

${(services || []).length
  ? `You have booked:${bought}`
  : `Your ${packageName} package is active.`}
Order reference   ${reference}
Amount            ${paid} ${vatRate ? '(including ' + money(tax) + ' VAT at ' + vatRate + '%)' : exportSale ? '' : '(including ' + money(tax) + ' GST)'}${seller
  ? `
Sold by           ${seller} — card payment taken by Stripe` : ''}${publicUnis
  ? `
Universities      ${publicUnis} public universities, named in your account` : ''}

${nextStep}

What happens next:

1. ${publicUnis
  ? `Sign in and open My Universities. Your ${publicUnis} universities are named there, each with the fee, the intake and the application deadline. They are not shown anywhere on the website — that list is yours.`
  : matchedOnly
    ? 'Answer the six questions on your profile (what you want to study, where, the level and your budget). Your matched universities appear on your shortlist within a minute — nobody has to call you.'
    : 'A counsellor calls you within one working day, Mon–Sat 9:30–19:30 IST, to agree your shortlist with you. That agreed shortlist is what the guarantee applies to.'}
${/offer|boarding/i.test(String(packageName || ''))
  ? `2. Upload your documents in the portal. Start with the passport and your transcripts — the APS certificate for Germany takes 6–8 weeks, so it is the one to begin first.
3. We file in deadline order, and follow every application up until there is a decision on record.`
  : `2. Tell us anything on your profile that has changed. The list is picked again whenever you do.
3. Message your counsellor from inside your account if you want to talk any of them through.`}

Admission is the university's decision, not ours. What we guarantee is that your file is the strongest it can be and that nothing is left unchased.

Glovels
+91 70933 14089`,
      html: shell(packageName + ' is active',
        p(`Hi ${esc(first)},`) +
        (publicUnis
          ? p('<b>Your ' + publicUnis + ' universities are in your account.</b> Sign in '
            + 'with <b>' + esc(email) + '</b> and open <b>My Universities</b> — each one '
            + 'is named there, with the fee, the intake and the application deadline. '
            + 'They are not shown anywhere on the website: that list is yours.')
          : '') +
        rows([
          ['Order reference', reference],
          ['Package', packageName],
          /* Patch 195: an export sale carries no GST — the HTML said "incl.
             GST" for those too — and a Stripe sale names the German seller. */
        ].concat(vatRate
          ? [['Amount paid', paid + ' incl. VAT'], ['VAT @ ' + vatRate + '%', money(tax)]]
          : exportSale
          ? [['Amount paid', paid]]
          : [['Amount paid', paid + ' incl. GST'], ['GST @ 18%', money(tax)]]
        ).concat(seller ? [['Sold by', seller]] : []).concat([
          /* Only when there is a number. "Universities unlocked: 0" on a
             receipt for an SOP rewrite is a line that answers nothing. */
        ]).concat(publicUnis ? [['Universities', String(publicUnis)]] : [])) +
        (hasAccount
          ? button(siteUrl + '/dashboard', 'Open my dashboard')
          : p('Create your account with <b>' + esc(email) + '</b> and your universities are attached straight away.')
            + button(siteUrl + '/login?signup=1&email=' + encodeURIComponent(email), 'Create my account')) +
        p('<b>What happens next</b>') +
        p(publicUnis
          ? '<b>1.</b> Open My Universities and read them. Your counsellor can add or '
            + 'drop any of them with you once you have looked.'
          : matchedOnly
            ? '<b>1.</b> Answer the six questions on your profile. Your matched universities appear on your shortlist within a minute \u2014 nobody has to call you.'
            : '<b>1.</b> A counsellor calls you within one working day, Mon–Sat 9:30–19:30 IST, to agree your shortlist. That agreed shortlist is what the guarantee applies to.') +
        p(/offer|boarding/i.test(String(packageName || ''))
          /* The same rule alerts.js uses to decide what a student is asked
             for. Telling somebody on a shortlisting package to upload their
             transcripts is asking for work nobody is going to do with. */
          ? '<b>2.</b> Upload your documents. Start with your passport and transcripts — the APS certificate for Germany takes 6–8 weeks, so begin that one first.'
          : '<b>2.</b> Tell us anything on your profile that has changed — the list is picked again whenever you do.') +
        p('<b>3.</b> We file in deadline order and follow every application up until a decision is on record.') +
        small('Admission is the university\'s decision, not ours. What we guarantee is that your file is the strongest it can be and that nothing is left unchased.')),
    };
  },

  passwordReset({ name, link, minutes }) {
    const first = String(name || '').split(' ')[0] || 'there';
    return {
      subject: 'Reset your Glovels password',
      text: `Hi ${first},

Someone asked to reset the password on your Glovels account. If that was you, use this link:

${link}

It works once, and expires in ${minutes} minutes.

If it was not you, you can ignore this — nothing has changed, and your current password still works.

Glovels
+91 70933 14089`,
      html: shell('Reset your password',
        p(`Hi ${esc(first)},`) +
        p('Someone asked to reset the password on your Glovels account. If that was you:') +
        button(link, 'Set a new password') +
        small(`This link works once and expires in ${minutes} minutes.`) +
        small('If it was not you, ignore this message. Nothing has changed and your current password still works.')),
    };
  },

  enquiryToOffice({ name, phone, email, destination, sourcePage, note, ref }) {
    /* `note` carries what they were looking at when they asked — the
       university and programme they pressed Apply on. A lead that says only
       which country is a lead the counsellor starts from nothing. */
    return {
      subject: (note ? `${note} — ${name}` : `Counselling request — ${name}`) + (ref ? ` [${ref}]` : ''),
      text: `A ${note ? 'request to apply' : 'counselling request'} came in from the website.

${ref ? 'Enquiry no.  ' + ref + '\n' : ''}Name         ${name}
Mobile       ${phone}
Email        ${email}
Destination  ${destination || 'Not specified'}${note ? `
About        ${note}` : ''}
Page         ${sourcePage || '/'}

They are expecting a call back within one working day.`,
      html: shell(note ? 'Request to apply' : 'Counselling request',
        rows((ref ? [['Enquiry no.', ref]] : []).concat([
          ['Name', name], ['Mobile', phone], ['Email', email],
          ['Destination', destination || 'Not specified'],
        ]).concat(note ? [['About', note]] : []).concat([['Page', sourcePage || '/']])) +
        p('They are expecting a call back within one working day.')),
    };
  },

  enquiryToStudent({ name, destination, ref }) {
    /* The home-page form sends the option's label, flag and all — "🇩🇪 Germany"
       — and an emoji in a sentence reads as a glitch in most mail clients. */
    destination = String(destination || '').replace(/[\u{1F1E6}-\u{1F1FF}]/gu, '').trim();
    const first = String(name || '').split(' ')[0] || 'there';
    return {
      subject: 'We have your counselling request' + (ref ? ' — enquiry ' + ref : ''),
      text: `Hi ${first},

We have your request${destination ? ' about studying in ' + destination : ''}, and a counsellor will call you within one working day — Mon–Sat, 9:30–19:30 IST.

${ref ? 'Your enquiry number is ' + ref + '. Quote it when you call or WhatsApp us, and we will have your history in front of us.\n\n' : ''}There is nothing to pay and no obligation. The call is to understand where you are, tell you honestly what is realistic for your profile, and answer whatever you want to ask.

If it is urgent, WhatsApp is faster: https://wa.me/917093314089

Glovels
+91 70933 14089`,
      html: shell('We have your request',
        p(`Hi ${esc(first)},`) +
        p(`We have your request${destination ? ' about studying in <b>' + esc(destination) + '</b>' : ''}, and a counsellor will call you <b>within one working day</b> — Mon–Sat, 9:30–19:30 IST.`) +
        (ref ? p('Your enquiry number is <b>' + esc(ref) + '</b>. Quote it when you call or WhatsApp us, and we will have your history in front of us.') : '') +
        p('There is nothing to pay and no obligation. The call is to understand where you are, tell you honestly what is realistic for your profile, and answer whatever you want to ask.') +
        button('https://wa.me/917093314089', 'WhatsApp us instead') +
        small('If it is urgent, WhatsApp is faster than waiting for the call.')),
    };
  },

  newStudentMessage({ studentName, studentEmail, body, siteUrl }) {
    return {
      subject: `New message from ${studentName}`,
      text: `${studentName} (${studentEmail}) wrote:

"${body}"

Reply from your counsellor workspace: ${siteUrl}/counsellor`,
      html: shell('New message from ' + studentName,
        p('<b>' + esc(studentName) + '</b> <span style="color:#5b6b7e">(' + esc(studentEmail) + ')</span> wrote:') +
        `<blockquote style="margin:0 0 16px;padding:13px 15px;background:#f7f5ef;border-left:3px solid #1a4fb4;
          border-radius:0 8px 8px 0;font:400 14px/1.6 Helvetica,Arial,sans-serif;color:#0e1a24">${esc(body)}</blockquote>` +
        button(siteUrl + '/counsellor', 'Open my workspace')),
    };
  },

  /* Patch 282: a website-chat visitor who left before the office answered.
     The link signs this browser back into the same chat, on any device. */
  guestChatReply({ name, counsellorName, bodies, link, ref, signup, byEmail }) {
    const first = String(name || '').split(' ')[0] || 'there';
    const lines = [].concat(bodies || []).map(b => String(b || '').trim()).filter(Boolean);
    const who = counsellorName || 'Glovels';
    return {
      subject: `${who} from Glovels replied to your chat` + (ref ? ` — enquiry ${ref}` : ''),
      text: `Hi ${first},

You asked us a question in the chat on glovels.com. Here is our reply:

${lines.map(b => '"' + b + '"').join('\n\n')}

${byEmail ? 'Just reply to this email — your answer goes straight into the chat.' : 'Continue the chat: ' + link}
${signup ? '\nCreate a free account and the whole conversation moves into it, so you can message your counsellor any time, from any device, and see the universities you match: ' + signup + '\n' : ''}${ref ? '\nYour enquiry number is ' + ref + '. Quote it when you call or WhatsApp us (+91 70933 14089) and we will have the whole conversation in front of us.\n' : ''}${byEmail ? '\nOr continue on the website: ' + link : '\nOr simply reply to this email.'}`,
      html: shell(who + ' replied to your chat',
        p(`Hi ${esc(first)},`) +
        p('You asked us a question in the chat on glovels.com. Here is our reply:') +
        lines.map(b => `<blockquote style="margin:0 0 12px;padding:13px 15px;background:#f7f5ef;border-left:3px solid #1a4fb4;
          border-radius:0 8px 8px 0;font:400 14px/1.6 Helvetica,Arial,sans-serif;color:#0e1a24">${esc(b)}</blockquote>`).join('') +
        (byEmail ? p('<b>Just reply to this email</b> — your answer goes straight into the chat.') : '') +
        button(link, 'Continue the chat') +
        (signup ? p('Create a free account and the whole conversation moves into it — message your counsellor any time, from any device, and see the universities you match. <a href="' + esc(signup) + '" style="color:#1a4fb4;font-weight:700">Create my free account</a>') : '') +
        (ref ? p('Your enquiry number is <b>' + esc(ref) + '</b>. Quote it when you call or WhatsApp us on +91 70933 14089, and we will have the whole conversation in front of us.') : '') +
        (byEmail ? '' : p('<span style="color:#5b6b7e;font-size:13px">Or simply reply to this email.</span>'))),
    };
  },

  counsellorReplied({ studentName, counsellorName, body, siteUrl }) {
    const first = String(studentName || '').split(' ')[0] || 'there';
    return {
      subject: `${counsellorName} replied to you`,
      text: `Hi ${first},

${counsellorName} replied to your message:

"${body}"

Read it and reply here: ${siteUrl}/messages`,
      html: shell(counsellorName + ' replied',
        p(`Hi ${esc(first)},`) +
        `<blockquote style="margin:0 0 16px;padding:13px 15px;background:#f7f5ef;border-left:3px solid #1a4fb4;
          border-radius:0 8px 8px 0;font:400 14px/1.6 Helvetica,Arial,sans-serif;color:#0e1a24">${esc(body)}</blockquote>` +
        button(siteUrl + '/messages', 'Read and reply')),
    };
  },

  /*
   * A document that has to come again.
   *
   * A counsellor sending one back used to write a status into a database and
   * nothing else: no message, no email, and the dashboard's own "what is
   * missing" list counted the rejected file as present. The one document being
   * chased was the one the student could not see. This is the half that leaves
   * the building.
   *
   * It says what is wrong where we know, and it says what to do — which is
   * always the same thing, and is one tap from the link.
   */
  documentRescan({ name, docName, note, siteUrl }) {
    const first = String(name || '').split(' ')[0] || 'there';
    const why = String(note || '').trim();
    return {
      subject: `Your ${docName} needs another copy`,
      text: `Hi ${first},

Your counsellor has looked at your ${docName} and it needs to come again.
${why ? '\n' + why + '\n' : '\nThe copy we have is not clear enough to send on.\n'}
Upload a new one here — it takes a minute: ${siteUrl}/documents

Nothing else on your file is held up by this, but applications that need this
document cannot go out until it is replaced.`,
      html: shell('One document needs another copy',
        p(`Hi ${esc(first)},`) +
        p(`Your counsellor has looked at your <b>${esc(docName)}</b> and it needs to come again.`) +
        (why
          ? `<blockquote style="margin:0 0 16px;padding:13px 15px;background:#f7f5ef;border-left:3px solid #c0392b;
              border-radius:0 8px 8px 0;font:400 14px/1.6 Helvetica,Arial,sans-serif;color:#0e1a24;white-space:pre-wrap">${esc(why)}</blockquote>`
          : p('The copy we have is not clear enough to send on.')) +
        button(siteUrl + '/documents', 'Upload a new copy') +
        p('Applications that need this document cannot go out until it is replaced.')),
    };
  },

  /*
   * Work that has gone past the date it was promised by.
   *
   * Goes to the counsellor who owes it AND to the office, which is what was
   * asked for: "we need to automatically send them email or via chat that you
   * missed the SLA". One email per person per sweep, listing everything of
   * theirs that is late, rather than one per task — a counsellor with nine
   * late items has a problem to sit down with, not nine notifications.
   *
   * `toName` is the reader. `forName` is whose work it is, which is the same
   * person when the counsellor gets it and is not when the office does.
   */
  taskOverdue({ toName, forName, items, siteUrl, admin }) {
    const first = String(toName || '').split(' ')[0] || 'there';
    const n = items.length;
    const line = t => t.student + ' — ' + t.title + ' (due ' + t.due + ', '
      + t.over + ' day' + (t.over === 1 ? '' : 's') + ' ago)';
    const where = admin ? '/admin#tasks' : '/counsellor';
    return {
      subject: admin
        ? `${forName}: ${n} task${n === 1 ? '' : 's'} past the agreed date`
        : `${n === 1 ? 'A task of yours is past its date' : n + ' tasks of yours are past their date'}`,
      text: `Hi ${first},

${admin
  ? forName + ' has ' + n + (n === 1 ? ' piece' : ' pieces') + ' of work past the date agreed with the student:'
  : 'These were due and are not marked done:'}

${items.map(t => '  · ' + line(t)).join('\n')}

${admin
  ? 'Open the Tasks board to see the whole list and chase it.'
  : 'If one of these is finished, mark it done. If it cannot be, mark it blocked and say why — an unanswered date is the thing the office has to chase.'}

${siteUrl}${where}`,
      html: shell(admin ? forName + ' is behind on ' + n + ' task' + (n === 1 ? '' : 's')
        : (n === 1 ? 'A task of yours is past its date'
          : n + ' tasks of yours are past their date'),
        p('Hi ' + esc(first) + ',') +
        p(admin
          ? '<b>' + esc(forName) + '</b> has ' + n + (n === 1 ? ' piece' : ' pieces')
            + ' of work past the date agreed with the student.'
          : 'These were due and are not marked done:') +
        '<ul style="margin:0 0 16px;padding-left:20px;font:400 14px/1.7 Helvetica,Arial,sans-serif;color:#0e1a24">'
        + items.map(t => '<li><b>' + esc(t.student) + '</b> — ' + esc(t.title)
          + ' <span style="color:#a8343a">(due ' + esc(t.due) + ', ' + t.over + ' day'
          + (t.over === 1 ? '' : 's') + ' ago)</span></li>').join('')
        + '</ul>' +
        p(admin
          ? 'Open the Tasks board to see the whole list and chase it.'
          : 'If one of these is finished, mark it done. If it cannot be, mark it blocked and say why — an unanswered date is the thing the office has to chase.') +
        button(siteUrl + where, admin ? 'Open the Tasks board' : 'Open my workspace')),
    };
  },

  /*
   * The office's own word to a counsellor about a file: "admin should be able
   * to send message to the counsellors who is working on file saying there is
   * this much delay or task has to be completed by so and so time."
   */
  staffChase({ toName, fromName, studentName, body, siteUrl }) {
    const first = String(toName || '').split(' ')[0] || 'there';
    return {
      subject: `${fromName} about ${studentName}`,
      text: `Hi ${first},

${fromName} left you a note on ${studentName}'s file:

"${body}"

Open the file: ${siteUrl}/counsellor`,
      html: shell(fromName + ' about ' + studentName,
        p('Hi ' + esc(first) + ',') +
        p('<b>' + esc(fromName) + '</b> left you a note on <b>' + esc(studentName) + '</b>’s file:') +
        `<blockquote style="margin:0 0 16px;padding:13px 15px;background:#f7f5ef;border-left:3px solid #1a4fb4;
          border-radius:0 8px 8px 0;font:400 14px/1.6 Helvetica,Arial,sans-serif;color:#0e1a24">${esc(body)}</blockquote>` +
        button(siteUrl + '/counsellor', 'Open the file')),
    };
  },
};

/* Patch 360: an approved letter is ready to read. The student (or, for a
   student an agency added, the agency) — never notes, reviewers or checks. */
T.letterReady = ({ name, what, forWhom, update, link }) => {
  const first = String(name || '').split(' ')[0] || 'there';
  const subj = (forWhom ? forWhom + '’s ' : 'Your ') + what + (update ? ' has been updated' : ' is ready to read');
  return {
    subject: subj,
    text: `Hi ${first},

${forWhom ? forWhom + '’s ' + what : 'Your ' + what} ${update ? 'has a new version' : 'is ready to read'}. It has been checked by our team.

Read it here: ${link}

Questions or changes? ${forWhom ? 'Tell your Glovels contact' : 'Message your counsellor'} — they will make the changes.`,
    html: shell(subj,
      p('Hi ' + esc(first) + ',') +
      p((forWhom ? esc(forWhom) + '’s <b>' + esc(what) + '</b>' : 'Your <b>' + esc(what) + '</b>') + (update ? ' has a new version.' : ' is ready to read.') + ' It has been checked by our team.') +
      button(link, 'Read it') +
      small('Questions or changes? ' + (forWhom ? 'Tell your Glovels contact' : 'Message your counsellor') + ' — they will make the changes.')),
  };
};

/* The wrapper, exported on its own. The daily digest builds its own body — a
   list that changes shape every morning — and still has to look like every
   other email this site sends. */
T.shell = shell;

/* Patch 360: each reviewer's morning list — what is waiting, oldest first. */
T.reviewDigest = ({ name, rows, link }) => {
  const first = String(name || '').split(' ')[0] || 'there';
  const subj = rows.length + (rows.length === 1 ? ' letter is' : ' letters are') + ' waiting for your review';
  return {
    subject: subj,
    text: `Hi ${first},

${rows.map(r => '- ' + r.what + ' for ' + r.student + ' — written by ' + r.writer + ', waiting ' + r.waiting + (r.due ? ', due ' + r.due : '')).join('\n')}

Open Reviews: ${link}`,
    html: shell(subj,
      p('Hi ' + esc(first) + ',') + p('Waiting for your review, oldest first:') +
      '<ul style="margin:0 0 16px;padding-left:18px;font:400 14px/1.7 Helvetica,Arial,sans-serif;color:#0e1a24">'
      + rows.map(r => '<li><b>' + esc(r.what) + '</b> for ' + esc(r.student) + ' — written by ' + esc(r.writer) + ', waiting ' + esc(r.waiting) + (r.due ? ', due ' + esc(r.due) : '') + '</li>').join('') + '</ul>' +
      button(link, 'Open Reviews')),
  };
};

/* Patch 206: a booked call. `when` is already worded on the reader's clock. */
T.callBooked = ({ name, when, whenOffice }) => {
  const first = String(name || '').split(' ')[0] || 'there';
  return {
    subject: 'Your call with Glovels is booked — ' + when,
    text: `Hi ${first},\n\nYour free counselling call is booked for ${when} (${whenOffice} office time).\n\nYour counsellor will send you a video link before the call, or ring you on the number you gave. Keep your marksheets and any test scores to hand — it makes the half hour count.\n\nNeed another time? Just reply to this email.\n\nGlovels`,
    html: shell('Your call is booked',
      p(`Hi ${esc(first)},`) +
      p(`Your free counselling call is booked for <b>${esc(when)}</b> <span style="color:#5b6b7e">(${esc(whenOffice)} office time)</span>.`) +
      p('Your counsellor will send you a video link before the call, or ring you on the number you gave. Keep your marksheets and any test scores to hand — it makes the half hour count.') +
      small('Need another time? Just reply to this email.')),
  };
};
T.callAssigned = ({ counsellor, student, phone, email, when, whenOffice, destination, link }) => ({
  subject: 'Call booked with you: ' + student + ' — ' + whenOffice,
  text: `Hi ${counsellor},\n\n${student} has a call with you on ${whenOffice} (${when} their time).\nPhone: ${phone}\nEmail: ${email}${destination ? '\nDestination: ' + destination : ''}\n\nSend them a meeting link, or plan to ring them: ${link}\n\nGlovels`,
  html: shell('A call is booked with you',
    p(`Hi ${esc(counsellor)},`) +
    p(`<b>${esc(student)}</b> has a call with you on <b>${esc(whenOffice)}</b> <span style="color:#5b6b7e">(${esc(when)} their time)</span>.`) +
    p(`Phone: ${esc(phone)}<br>Email: ${esc(email)}${destination ? '<br>Destination: ' + esc(destination) : ''}`) +
    button(link, 'Open the call') + small('Send them a meeting link from there, or plan to ring them.')),
});
T.callLink = ({ name, when, link, counsellor, mode, phoneOffice }) => {
  const first = String(name || '').split(' ')[0] || 'there';
  const video = mode === 'video' && link;
  return {
    subject: video ? 'Your Glovels call link — ' + when : 'Your Glovels call — ' + when,
    text: video
      ? `Hi ${first},\n\nHere is the link for your call with ${counsellor} on ${when}:\n${link}\n\nOpen it a minute early. Glovels`
      : `Hi ${first},\n\n${counsellor} will ring you on ${when} on the number you gave us${phoneOffice ? ', from ' + phoneOffice : ''}.\n\nGlovels`,
    html: shell(video ? 'Your call link' : 'We will ring you',
      p(`Hi ${esc(first)},`) +
      (video
        ? p(`Here is the link for your call with <b>${esc(counsellor)}</b> on <b>${esc(when)}</b>.`) + button(link, 'Join the call') + small('Open it a minute early so you are ready on time.')
        : p(`<b>${esc(counsellor)}</b> will ring you on <b>${esc(when)}</b> on the number you gave us${phoneOffice ? ', from ' + esc(phoneOffice) : ''}.`))),
  };
};

T.setSiteUrl = setSiteUrl;
module.exports = T;
