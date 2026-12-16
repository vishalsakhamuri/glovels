#!/bin/bash
# Every suite, each against a database that has just been created.
#
# Order matters less than isolation: several of these delete universities or
# rewrite the home page, and a suite that inherits another's leftovers passes or
# fails for reasons that have nothing to do with the code.
# THE SUITES THAT LIVE BESIDE THIS SCRIPT, not the ones at a path typed into it.
#
# This said `cd /home/claude/glovels` — one directory ABOVE the repository, an
# untracked scratch copy of every suite. So a full run read whichever version of
# a test happened to have been copied up there, while `srv.sh` started the
# server from the repository. Edit a suite, add checks to it, watch them pass on
# their own, then read "ok importtest.js 23 passed" out of a full run that never
# saw the file. The two counts differ by exactly the checks you just wrote,
# which is the only reason it was ever noticed.
#
# A test harness that reads from somewhere other than where the work is done
# reports on a build nobody has.
cd "$(cd "$(dirname "$0")" && pwd)" || exit 1
export UNLOCK_UNPAID=${UNLOCK_UNPAID:-on}   # patch 215: legacy suites expect an unpaid order to unlock; unlocktest checks the live rule
PASS=0; FAIL=0; REPORT=/tmp/testreport.txt
: > "$REPORT"

run() {                       # run <suite> <port> [env...]
  local suite=$1 port=$2; shift 2
  ./srv.sh "$port" "$@" > /dev/null || { echo "SERVER FAILED for $suite" | tee -a "$REPORT"; FAIL=$((FAIL+1)); return; }
  # A moment for the previous suite's browser to actually exit. Without it the
  # next one starts while a dozen chromium processes are still shutting down,
  # and a click times out for reasons that have nothing to do with the code.
  sleep 6
  local out
  # Eight, not three. A suite that dies rather than reporting a count prints a
  # stack, and three lines of it is the file and the line number with the
  # MESSAGE cut off — which is the one part that says what went wrong.
  out=$(node "$suite" 2>&1 | tail -8)
  local line
  line=$(echo "$out" | grep -oE '[0-9]+ passed, [0-9]+ failed' | tail -1)
  [ -z "$line" ] && line="did not report a count"
  if echo "$line" | grep -q '^[0-9]* passed, 0 failed$'; then
    printf '  ok    %-18s %s\n' "$suite" "$line" | tee -a "$REPORT"
    PASS=$((PASS+1))
  else
    printf '  FAIL  %-18s %s\n' "$suite" "$line" | tee -a "$REPORT"
    echo "$out" | sed 's/^/          /' >> "$REPORT"
    FAIL=$((FAIL+1))
  fi
}

echo "=== the suites ===" | tee -a "$REPORT"
run contenttest.js  8099
run hometest.js     8099
run appendtest.js   8099
run bulktest.js     8099
run aitest.js       8099
run writingtest.js  8099
run chatboxtest.js  8099
run reqtest.js      8099
run findertest.js   8099
run ordertest.js    8099
run admintest.js    8099
run gatetest.js     8099
run shortlisttest.js 8099
run applytest.js    8099
run blogtest.js     8099
# On its own line with the live settings: half of what it asserts — an absolute
# og:image, a canonical, an indexable article — is only wrong when there is a
# real site address to be absolute against.
run postseotest.js  8099 ALLOW_INDEXING=true GLOVELS_URL=https://glovels.example
# Pictures in posts, and the glovels.com blog brought across from a stand-in
# Wix the suite runs itself on 8123.
run imagetest.js    8099 WIX_BASE=http://localhost:8123
# A page per university: the sitemap and the robots tag need the live settings.
run unitest.js      8099 ALLOW_INDEXING=true GLOVELS_URL=https://glovels.example
# The eight destinations and visa-processing, and the deploy that adds the
# destinations to an older database.
run desttest.js     8099 ALLOW_INDEXING=true GLOVELS_URL=https://glovels.example
run leadtest.js     8099
run assigntest.js   8099
run sopdetailtest.js 8099
# Indexing ON, so the robots tag and the sitemap are exercised the way the
# live deployment runs rather than the way a preview build does. On 8099
# like everything else: the suite defaults to that port, and pointing the
# server somewhere else just left it testing whichever stale server still
# held 8099.
run storytest.js    8099 ALLOW_INDEXING=true GLOVELS_URL=https://glovels.example
run partnertest.js  8099
run booktest.js     8099
run feetest.js      8099
run delivertest.js  8099
run alerttest.js    8099
run contracttest.js 8099
run partstest.js    8099
run sharedtest.js   8099
run guidetest.js    8099
run sheettest.js    8099
run cgpatest.js      8099
run reachtest.js     8099
run deliverytest.js  8099
run pagetest.js      8099
run bartest.js       8099
run cattest.js       8099
run stagetest.js     8099
run servicetest.js  8086
run showcasetest.js 8089
# Last, and on its own port: one person's walk through the whole business,
# rather than one screen at a time.
run mobiletest.js   8099
run seotest.js      8099
run copytest.js     8099
run authscreentest.js 8099
run counscardtest.js 8099
run twolisttest.js   8099
run visatest.js      8099
run sweeptest.js     8099
run scaletest.js     8099 ALLOW_INDEXING=true GLOVELS_URL=https://glovels.example
run scholartest.js   8099
run pushtest.js      8099
run moneytest.js     8099
run entrytest.js     8099
run profiletest.js  8099
run deletetest.js   8099
# On its own port: this one stops the server to prove the offline screen, then
# starts it again. See the note at the top of apptest.js.
run apptest.js      8093
run spushtest.js    8099
run twatest.js      8099
run round2test.js   8099
run studenttest.js  8099
run formtest.js     8099
run formtest2.js    8099
run gradetest.js    8099
run doclisttest.js  8099
run docsettest.js   8099
run boundstest.js   8099
run intaketest.js   8099
run importtest.js   8099
run portaltest.js   8099
run paneltest.js    8099
run roundtest.js    8099
run viewtest.js     8099
run trackertest.js  8099
run edittest.js      8099
run mailtest.js      8081
run pwresettest.js   8099
run legaltest.js    8099
run paytest.js      8099
run hardentest.js   8099 WHATSAPP_APP_SECRET=testsecret
# The sweep of the whole tool that followed the task board: a filename, a
# partner's logo, a lead note, a footer link, and what day it is in Hyderabad.
run round133test.js 8099
run deep133test.js  8099
# The form-fill sweep: who may add a public university, what a blank search is
# for, what an account records about the terms, and whose voice a message is in.
run round134test.js 8099
# The destination pages reading from the catalogue rather than from what
# somebody typed into an HTML file, and what an empty one offers instead.
run desttest135.js  8099 ALLOW_INDEXING=true GLOVELS_URL=https://glovels.example
# The 25 September round: a rate as the browser sends it, a counsellor's own
# name on their own messages, the three things the office reaches somebody by,
# and a catalogue that is readable without being editable.
run round137test.js 8099
# Patch 139: what a programme asks for. The record's own rules without a
# server, then every door it goes through with one.
node reqsunit.js | tail -1 | tee -a "$REPORT"
run reqstest.js     8099
# The 26 September round: eleven screenshots — rows, cards, a map, a tracker.
run round140test.js 8099
# Patch 141: the server checks the course links; a fake university answers each way.
run linktest.js     8099 LINKCHECK_ALLOW_LOCAL=true
# The 27 September round: three names, a CGPA, two counts, who sent a message, a refusal.
run round142test.js 8099
# Patch 143: the shortlisting audit — requirements, levels, two promises, the office's removals.
run round143test.js 8099
# Patch 144: intakes by term — this semester, next semester, the exact closing date.
run round144test.js 8099
# Patch 145: what the student agents found — intake, visa, subject, words, the receipt.
node round145test.js | tail -1 | tee -a "$REPORT"
node round149test.js | tail -1 | tee -a "$REPORT"
node round150test.js | tail -1 | tee -a "$REPORT"
# Patch 153: MOI clears, GRE sections, ECTS, top %, restricted admission, held picks — the rules without a server.
node round153test.js | tail -1 | tee -a "$REPORT"
# Patch 146: the match is what a package buys — no id or name leaks from locked rows.
run round146test.js 8099
run round147test.js 8099
run round151test.js 8099
run round152test.js 8099
# Patch 159: /find-university — filters in the address, sort, compare, save.
run findtest.js     8099
# Patch 164: a completed file is read-only, a left one is shut.
run round164test.js 8099
# 10 Oct: the tag search — the dictionary, derived tags, the three boxes.
run tagtest.js      8099
# 11 Oct: the ranking rule on the real German catalogue — the SET (country,
# level, field, CGPA), the best 3/5/10 by package, secondary filters that rank
# and never drop, the counsellor's full list and swap. Loads the German sheets
# itself on a fresh database (R165_SHEETS, or the defaults in the file).
run round165test.js 8097
# 11 Oct: the same rule swept across every field of the German catalogue at
# four CGPAs, API-level — set, order, picks, secondary filters, CGPA subset —
# and 24 students buying the three packages across eight fields.
run round166test.js 8097
run round168test.js 8097
run round169webtest.js 8101
run round169stafftest.js 8102
run round169studenttest.js 8103
run round170test.js 8105 ALLOW_INDEXING=true GLOVELS_URL=https://glovels.example
# 15 Oct report, the website half: SVG flags, the home page's line, tab and
# Most Booked, the Search button, the inside-page banner, university pages on
# a phone, a name with no letter, facets after the CGPA, Babelsberg's site.
run round172webtest.js 8111
# 22 Oct (patch 172): N17-02 documents grouped per document, one link and one
# Accept / Query / Remove / Replace per file; leads archive (admin only);
# never auto-assign to a closed or test counsellor; closed partner files take
# no uploads.
run round172docstest.js 8113
# 16 Oct (N17-01/03/04/05/08/09): the journey from what is on the file — core
# steps for everyone, documents/visa gates, the visa decision, one message per
# outcome, alerts quiet for an enrolled file, one journey on both screens.
run round172journeytest.js 8112
# 22 Oct: every university page has an Official site chip — the shipped
# home pages (assets/university-websites.json) for the ones whose course
# links give nothing, or the wrong thing. Loads the German sheets itself.
run round172sitestest.js 8115
# Round 172: "M.Sc" is a degree, not a link — renderer guard, Wix import guard,
# and the one-time repair of every stored post.
run round172blogtest.js 8114
run round173test.js 8116
run round174test.js 8117
# Round 175 (items 4, 5, 7): closed deadlines ranked last and warned on
# Add; a file's own state (never "verified" by its slot) and the file
# sweep; Organisation tiles count active files; internal enquiries.
run round175counseltest.js 8120
run round175leaktest.js 8118
# Round 175 (items 2, 6, 8): the country-page CGPA filter, the matcher's
# impossible scores / MOI / levels / labels, the Foundation level filter.
run round175rulestest.js 8119
run round175dupestest.js 8122
# Round 176 (owner, go-live): the hidden set cannot be counted — ≤ 12 locked
# placeholders per response, /api/find/locked per filter, no counts on any
# public page; a 3-university student sees 3 named + ≤ 12; staff keep all.
# Loads the German sheets itself.
run round176secrecytest.js 8123
# Round 176 (regression sweep, 28 Oct): one blockquote from several ">" lines,
# the refer form shows the server's reason, published posts render from the
# database, numeric names refused with the reason, document file types.
run round176regressiontest.js 8124
# Round 176 (go-live): indexing switch, one host, legal placeholder, mail /
# payments / analytics states, readiness report, QA purge, backups, headers.
run round176golivetest.js 8125 ALLOW_INDEXING=true GLOVELS_URL=https://glovels.com WHATSAPP_APP_SECRET=testsecret
# Round 177 (28 Oct full test, items 2/4/5/12/14/18/19): each document FILE
# carries its own state (ok / replaced / bad / rescan / wait) and the
# document's is derived; "Referred by <agency>" + Source filter + partner
# uploads by:'partner'; one open-file rule for every student count; phone
# search; no ₹0 order for an unpriced service; "Longest without a reply"
# puts waiting students first; traffic sources count visitors.
run round177docstest.js 8128
# Round 177 (28 Oct full test, items 1/8/13/15/16/17/20/21): a hard miss on
# a stated requirement is a NEAR row below every fit; impossible pass mark /
# unknown destination refused; Find University's divider; the WhatsApp
# corner above the compare bar; forgot-password address check; one 2,000
# message limit; services priced "from" / on request; "Ones I qualify for".
# Loads the German sheets itself.
run round177mattest.js 8129
# Round 177 (28 Oct full test, items 3/6/7/9/10/11): a derived "done" passes
# the tick's lock, the phase follows the evidence, four more locked steps,
# the dashboard journey and the "still needed" box agree, the application
# PUT is a partial update with optimistic concurrency and 422s, and the
# staff document route reports the state the file landed in.
run round177journeytest.js 8127
# Round 178 (30 Oct package, data): agent-portal fees are indicative —
# counsellors see them flagged, visitors and students never; awarding body;
# "if already on the site = update"; absent columns keep the row's value;
# a slice of every upload sheet; USA / Australia destinations; the
# success-stories page and the home rail from the v3 public file.
run round178datatest.js 8133
# Round 178 (Part F filters, owner 30 Oct): home/public HIDES, counsellor RANKS;
# tags OR within a kind; CGPA + German grade; ECTS 3-year rule; MBA under
# Master's; Germany-only filters; shortlist export. Loads the sheets itself.
run round178filterstest.js 8132
# Round 178 (Part D): a page per NAMED programme, the university FAQ, and the
# Germany master's guides (MOI, 3-year, tuition-free, low CGPA, English-taught,
# deadline month, branch) — no German public programme name, no counts, thin
# guides 404. Loads the German sheets itself.
run round178pagestest.js 8135 ALLOW_INDEXING=true GLOVELS_URL=https://www.glovels.com
# Round 178 (SEO / go-live): robots for named crawlers, sitemap dates, llms.txt,
# LocalBusiness / BlogPosting / Service JSON-LD, the www host redirect, the
# "significant update" switch and the test / off-topic blog review. Starts a
# second, staging server of its own on 8935.
run round178seotest.js 8134 ALLOW_INDEXING=true GLOVELS_URL=https://www.glovels.com
run round178historytest.js 8131
# Round 178 (30 Oct "Status and History", BUG-087/088/089/090/091/095): the
# tasks board is one row per student with the timeline in place, sorted by
# urgency with an Overdue state; done steps say when and by whom (or ticked
# automatically); the counsellor's Tasks tab is the same timeline; the bell
# groups alerts by student.
run round178taskstest.js 8130 TASK_STEP_HOURS=0
run round178labelstest.js 8136
run traffictest.js  8099
run socialtest.js   8099
# patch 265: the website in nine languages — starts its own server (8260) and
# its own stand-in for the translation API (8261).
node langtest.js | tail -1 | sed 's/^/  langtest.js        /' | tee -a "$REPORT"
node i18nlimittest.js | tail -1 | sed 's/^/  i18nlimittest.js   /' | tee -a "$REPORT"
node i18nlivetest.js | tail -1 | sed 's/^/  i18nlivetest.js    /' | tee -a "$REPORT"
run i18nimporttest.js 8099
# patch 266: a sign-up is a lead — starts its own server (8266).
node signupleadtest.js | tail -1 | sed 's/^/  signupleadtest.js  /' | tee -a "$REPORT"
# patch 267: marketing tags, Conversions API, IndexNow, consent — own server (8267) and stub (8268).
node marktagstest.js | tail -1 | sed 's/^/  marktagstest.js    /' | tee -a "$REPORT"
# patch 268: the portal's language picker, the home H2, the sitemap index dates — own server (8269).
node portallangtest.js | tail -1 | sed 's/^/  portallangtest.js  /' | tee -a "$REPORT"
# patch 273: keep-alive held for Render's proxy (125 s) — own server (8273).
node keepalivetest.js | tail -1 | sed 's/^/  keepalivetest.js   /' | tee -a "$REPORT"
run phonecctest.js  8099 GUARD=off   # patch 274: country code on every phone box
# patch 275: crawlers at the door, crawler hits per day, real visitors — own server (8275).
node botgatetest.js | tail -1 | sed 's/^/  botgatetest.js     /' | tee -a "$REPORT"
# patch 276: photos made smaller, new and old — own server (8276).
node shrinktest.js | tail -1 | sed 's/^/  shrinktest.js      /' | tee -a "$REPORT"
# patch 277: Organisation, Orders and Users as three screens — own server (8277).
node viewstest.js | tail -1 | sed 's/^/  viewstest.js       /' | tee -a "$REPORT"
# patch 284: the APS / blocked-account tip goes to Germany students only — own server (8284).
node apstiptest.js | tail -1 | sed 's/^/  apstiptest.js      /' | tee -a "$REPORT"
run e2e.js          8097
run teamtest.js     8095 SEED_DEMO=false ADMIN_EMAIL=boss@glovels.com ADMIN_PASSWORD=a-long-admin-password-9f2c
# patch 285: "3 / 5 applied" on the command centre, and which documents are missing — own server (8285).
node appcounttest.js | tail -1 | sed 's/^/  appcounttest.js    /' | tee -a "$REPORT"
# patch 286: exceptional approval on a documents step — own server (8286).
node docexceptiontest.js | tail -1 | sed 's/^/  docexceptiontest.js /' | tee -a "$REPORT"
# patch 287: the command centre says whose move each file is — own server (8287).
node pendingtest.js | tail -1 | sed 's/^/  pendingtest.js     /' | tee -a "$REPORT"
# patch 288: "1 document to check" says which, and the file opens on it — own server (8288).
node doccheckshowtest.js | tail -1 | sed 's/^/  doccheckshowtest.js /' | tee -a "$REPORT"
# patch 289: a B2B agency has one admin and up to ten counsellors — own server (8289).
node b2bteamtest.js | tail -1 | sed 's/^/  b2bteamtest.js     /' | tee -a "$REPORT"
# patch 290: slow requests and stalls are logged; the backup runs at night — own server (8290).
node slowlogtest.js | tail -1 | sed 's/^/  slowlogtest.js     /' | tee -a "$REPORT"
# patch 291: the student file says where the student stands, stage by stage — own server (8291).
node standingtest.js | tail -1 | sed 's/^/  standingtest.js    /' | tee -a "$REPORT"
# patch 292: the handed-over logo, everywhere, at its own shape — own server (8294).
node logotest.js | tail -1 | sed 's/^/  logotest.js        /' | tee -a "$REPORT"
# patch 293: what a counsellor has done and what is left — own server (8295).
node counsellorworktest.js | tail -1 | sed 's/^/  counsellorworktest.js /' | tee -a "$REPORT"
# patch 294: leads by counsellor — new, working, converted, not converted, follow-ups — own server (8296).
node leadboardtest.js | tail -1 | sed 's/^/  leadboardtest.js /' | tee -a "$REPORT"
# patch 295: a lead logged as already converted, and given to a counsellor — own server (8297).
node leadlogconverttest.js | tail -1 | sed 's/^/  leadlogconverttest.js /' | tee -a "$REPORT"
# patch 298: the Students tab on the Command centre — own server (8299).
node studentstabtest.js | tail -1 | sed 's/^/  studentstabtest.js /' | tee -a "$REPORT"
# patch 302: the office can say "Applicant" on its own screens — own server (8305).
node wordingtest.js | tail -1 | sed 's/^/  wordingtest.js     /' | tee -a "$REPORT"
# patch 304: the sitemap offers nothing robots.txt forbids; the log names a slowed crawler — own server (8306).
node sitemapgatetest.js | tail -1 | sed 's/^/  sitemapgatetest.js /' | tee -a "$REPORT"
# patch 307: Traffic and Marketing count a slice at a time; the health check answers meanwhile — own server (8309).
node trafficslicetest.js | tail -1 | sed 's/^/  trafficslicetest.js /' | tee -a "$REPORT"
# patch 316: tag searches and the fit test run on a second thread, with the old answers — own two servers (8316, 8317).
node heavytest.js | tail -1 | sed 's/^/  heavytest.js        /' | tee -a "$REPORT"
# patch 318: guide pages rebuilt behind the ones being served, hand-added universities ranked on the second thread, the download in slices — own two servers (8318, 8319).
node guiderebuildtest.js | tail -1 | sed 's/^/  guiderebuildtest.js /' | tee -a "$REPORT"
# patch 325: WhatsApp and Instagram messages become chats and leads — own server (8325) and a stand-in for Meta (8326).
node whatsappleadtest.js | tail -1 | sed 's/^/  whatsappleadtest.js /' | tee -a "$REPORT"
node connectionstest.js | tail -1 | sed 's/^/  connectionstest.js  /' | tee -a "$REPORT"
node stepexceptiontest.js | tail -1 | sed 's/^/  stepexceptiontest.js /' | tee -a "$REPORT"
node attendancetest.js | tail -1 | sed 's/^/  attendancetest.js   /' | tee -a "$REPORT"
# patch 308: Students is in the side menu of every staff screen — reads the pages, no server.
node navstudentstest.js | tail -1 | sed 's/^/  navstudentstest.js  /' | tee -a "$REPORT"
# patch 309: Finance — statements (PDF), matching, invoices, the year's books, two companies — own server (8311).
node financetest.js | tail -1 | sed 's/^/  financetest.js      /' | tee -a "$REPORT"
# patch 365: the invoicing screen — tax invoice as the office issues it, change, cancel, put back, delete, the accountant, one page, phones — own server (8365).
node financeinvoicetest.js | tail -1 | sed 's/^/  financeinvoicetest.js /' | tee -a "$REPORT"

# patches 334–339: phone Back arrow; Leads date filter and Sort; the SLA switch; notifications in the bell; Students close/reopen/delete.
run phonebacktest.js    8099
run leadsortdatetest.js 8099
run bellpushtest.js     8099
node slaswitchtest.js | tail -1 | sed 's/^/  slaswitchtest.js   /' | tee -a "$REPORT"
node stucloseddeletetest.js | tail -1 | sed 's/^/  stucloseddeletetest.js /' | tee -a "$REPORT"
node orgtilestest.js | tail -1 | sed 's/^/  orgtilestest.js /' | tee -a "$REPORT"
node partnerstest.js | tail -1 | sed 's/^/  partnerstest.js /' | tee -a "$REPORT"
node commentstest.js | tail -1 | sed 's/^/  commentstest.js /' | tee -a "$REPORT"
node stage7test.js | tail -1 | sed 's/^/  stage7test.js /' | tee -a "$REPORT"
node catalogueviewtest.js | tail -1 | sed 's/^/  catalogueviewtest.js /' | tee -a "$REPORT"
echo "" | tee -a "$REPORT"
echo "$PASS suite(s) green, $FAIL red" | tee -a "$REPORT"
exit $FAIL
