# P3 — The door (flows/warehouseRemoveFlow.js), the wiring and the approval cards

Checkout read: `/tmp/claude-0/s/505878056360/scratchpad/wh/telegram-ops-bot` (paths below are relative to it).
Owner of the pieces: this plan owns S3 (door + wiring) and the card / notice WORDS. The services it
consumes (`warehouseRegistry`, `warehouseRemoval.judge`, the executors) are S2 and belong to the core
plan; the interface the door needs from them is stated in Design §D1 so the two plans can be aligned.

## Facts

### F1 Model flow: warehouseFlow.js (Add Warehouse, WH-C1)
- Session type `wh_add_flow`, steps `await_name` | `await_confirm` — `src/flows/warehouseFlow.js:186-192`
  `sessionStore.set(userId, { type: 'wh_add_flow', step: 'await_name', flowMessageId: messageId || null, name: '', startedAt: … })`.
- Own `render()` (edit `session.flowMessageId`, else send and re-anchor), Markdown, title `🏭 *Add Warehouse*\n\n` — `:129-147`.
- `const { cancelRow } = require('../utils/flowKit').rowsFor('wh');` — `:149`. Callbacks `wh:cancel` `wh:back` `wh:retry` `wh:submit` — `:262-302`.
- `handleText` → `canonicalizeWarehouseName(raw)` (`:83-95`, title-cases) → length / `NAME_RE` checks (`:219-231`) → dedup
  `const { lower } = await listMergedWarehouses(); if (lower.has(name.toLowerCase())) { await renderError(… \`Warehouse \\\`${name}\\\` already exists.…` — `:236-241`.
- `listMergedWarehouses()` swallows every read error (`try { fromInv = await inventoryRepository.getWarehouses(); } catch (_) {}`) — `:108-122`: LENIENT.
- `submit()` — `:308-337`:
  ```js
  const aj = { action: 'add_warehouse', name };
  const risk = await riskEvaluate.evaluate({ action: 'add_warehouse', userId });
  const requestId = idGenerator.requestId();
  const raised = await require('../services/approvalGate').raise({
    requestId, fresh: true, audit: false, userId: userId, actionJSON: aj,
    riskReason: risk.reason || 'dual_admin_required',
  });
  if (!raised.created) return;
  …
  await approvalEvents.notifyAdminsApprovalRequest(bot, requestId,
    await require('../services/approvalCards').resolveUserLabel(userId, bot),
    `🏭 Add warehouse: ${name}`, risk.reason, excludeId);
  ```
- No admin gate in `start()` on purpose (`:178-185`: the Goods Receipt "➕ New warehouse" delegates here for non-admins); `warehouseFlow` does NOT `require('../config')` today.

### F2 Model flow: customerRemoveFlow.js (RMV-1)
- `SESSION_TYPE = 'customer_remove_flow'`, `MODES` remove/restore with `otherLabel: '↩️ Restore a removed customer'` — `src/flows/customerRemoveFlow.js:41-51`.
- Admin gate uses `auth.isAdmin(userId)` (`:83`) — which ALSO accepts sheet-role admins: `src/middlewares/auth.js:113-121` `if (envAdminIds().includes(id)) return true; … return _sheetAdmins.has(id);`. **Not the gate WH-R1 wants.**
- Request id minted when the card is drawn (SUB-1): `if (!session.requestId) session.requestId = idGenerator.requestId();` — `:174`; raise with the session's id and `guard: false` — `:193-197`; `_submitting` flag — `:186-187`.
- Receipt is a NEW message, no gate chips: `bot.sendMessage(chatId, \`⏳ *${created ? 'Submitted' : 'Already submitted'} for a second admin's approval*…` — `:205-207`.
- Stale chip: `if (!target) { await ack('That chip belongs to an earlier list — pick again.'); … }` — `:273`. Expired: `'This screen has expired — open ➖ Remove Customer again.'` — `:249`.
- Tile callback is `rmc:start` directly (`src/services/activityRegistry.js:235`), not `act:`.

### F3 The ADMIN_IDS-only, private-chat gate (the one to copy)
- `src/flows/drivePhotosFlow.js:95` `const isAdmin = (userId) => (config.access.adminIds || []).map(String).includes(String(userId));`
- `:77` `const PRIVATE_ONLY = '📥 Photos from Drive opens in your private chat with the bot.';` and `:388-394`
  `if (!isAdmin(id)) { … } if (String(chatId) !== id) { await bot.sendMessage(chatId, PRIVATE_ONLY); return; }`.
- One thing at a time: `:97` `const inTurn = (userId, fn) => mutex.runExclusive(\`dpi:${userId}\`, fn);` (`src/utils/asyncMutex.js:36 runExclusive`).
- `backupFlow.js:48` same rule: `const isEnvAdmin = (id) => offsiteBackup.envAdmins().includes(String(id));`.
- Controller tiles gate on the same list: `if (!config.access.adminIds.includes(uid)) { await bot.sendMessage(chatId, 'Admin only.'); break; }` (`telegramController.js:10652`, `:10861`).

### F4 Anchored message, stale cards, pager, escapes
- `flowKit.makeRenderer({ parseMode })` — `src/utils/flowKit.js:37-66`; `parseMode: null` → plain text; returns the message id; re-anchors on fallback send.
- `rowsFor(ns)` → `backRow/cancelRow/closeRow/backAndCancelRow/menuRow` — `:73-85`.
- `mdEscape(s)` = `String(s).replace(/([_*\`[\]])/g, '\\$1')` — `:169-171` (legacy Markdown).
- Only the newest card answers: `catalogueEntryFlow.js:952-956`
  `if (session.flowMessageId && tapped && Number(tapped) !== Number(session.flowMessageId)) { await answer('That card is an older one. Use the card at the bottom.'); await stripButtons(bot, chatId, tapped); return; }`, `stripButtons` = `editMessageReplyMarkup({ inline_keyboard: [] })` — `:434-437`.
- `listPager.paginate(list, page, size)` → `{items,page,pages,total,start,size}`; `navRow(pg, cbFor)` → `[]` on one page, else `◀ Back` / `Next ▶`; `pageLine(pg)` → `page 2 of 4` or `''` — `src/utils/listPager.js:36-44, 90-106`.
- `navGuard`: a keyboard counts as having a way out when any button text matches `/(^|[\s(])(back|close|cancel|menu|done|exit|finish)\b|⬅|◀|🏠|❌|↩|✖|🔙/i` or a callback starts `act:` — `src/utils/navGuard.js:26, 52-55`; otherwise it appends `⬅ Back to <Hub> · 🏠 Menu`. **`↩️ Restore …` matches `↩`**, so the pick screen would get NO footer from navGuard: the flow draws its own footer (`menuNav.hubAndMenuFooterRow('warehouses','Warehouses')`, `src/utils/menuNav.js:32-37` → `⬅ Back to Warehouses` `act:__hub__:warehouses` + `🏠 Menu` `act:__back__`). Footer taps end the flow (`sessionJanitor.leaveFlow`, controller `:10395`).
- Holding grammar: `unitDisplayService.countQty(rows, { holding: true, roster })` (`:292`), `buildBaleRoster(allRows)`, `formatCounts({ bales, thans, empty })` → `201B + 4t` or `empty` (`:343-350`). The supply store screen uses exactly this: `telegramController.js:6399-6400` `const c = qty.count(inPlay.filter((r) => r.warehouse === w), { holding: true }); … unitDisplayService.formatCounts({ ...c, empty: '0B' })`.
- `inventoryRepository.getAll(fresh)` THROWS on a failed read (`readRange` not caught; `:172-183`) and drops rows with neither packageNo nor design (`.filter((r) => r.packageNo || r.design)`, `:179`). `settingsRepository.getAllStrict()` throws; `getAll()` answers DEFAULTS on failure — `src/repositories/settingsRepository.js:377-418`. `approvalQueueRepository.getAllPending()` reads `A2:H`, no catch (`:73-81`) → throws.

### F5 activityRegistry (warehouses hub)
- Hub: `{ id: 'warehouses', label: 'Warehouses', icon: '🏭', parent: 'inventory' }` — `src/services/activityRegistry.js:65`.
- Tiles (`:181-189`):
  ```js
  { code: 'add_warehouse',     label: 'Add Warehouse',     icon: '🏭', callback: 'act:add_warehouse', hub: 'warehouses' },
  { code: 'manage_warehouses', label: 'Manage Warehouses', icon: '🏭', callback: 'act:manage_wh',     hub: 'warehouses' },
  { code: 'warehouse_audit', … hub: null },
  { code: 'display_units',     label: 'Display Units',     icon: '📐', callback: 'act:display_units', hub: 'warehouses' },
  ```
- `adminOnly` tiles are dropped from every department list (`filterByCodes`, `:396-399`); admins get `getAll()` (controller `:5592`, `:5883`).
- Tests that snapshot hubs / tile order: `test/unit/services/activityRegistry.nav3.test.js` (orders, marketers, designs, child hubs of inventory — NOT the warehouses hub), `test/characterization/salesDoorNavigation.test.js:151-159` (Inventory hub rows: `🏭 Warehouses <act:__hub__:warehouses>` — a child hub, unchanged), `scripts/smoke.js` S16.8 (`:2843-2851`: Add Warehouse immediately before Manage Warehouses — still true). **No existing test snapshots the warehouses hub's tiles: none changes.**

### F6 Controller anchors (all verified)
- `case 'add_warehouse': {` — `telegramController.js:10647-10655`.
- `case 'manage_wh': {` — `:10860-10882` (quoted whole in Edit E8).
- `case 'drive_photos':` — `:10950-10953`; `case 'display_units': {` — `:10810`.
- Prefix table `const FLOW_CALLBACK_ROUTES = [` — `:7825`; the wh: line `:7862`
  `{ prefixes: ['wh:'], handle: (bot, cq) => warehouseFlow.handleCallback(bot, cq) },`; dispatcher `:8009-8015` (first matching route; prefixes must be disjoint).
- `whr:` is FREE: `grep -rn "whr:" src test scripts` → no hit. `'whr:x'.startsWith('wh:')` is false, so the `wh:` route never catches it.
- The act: path strips the tapped menu's keyboard and hands `messageId` to the start function (`:10417` `editMessageReplyMarkup({ inline_keyboard: [] }, …)`), and `navGuard.rememberHub(uid, act.hub)` (`:10408`).
- The door needs NO typed step, so no `handleMessage` hand-off (the RMV-1 one is `:4014-4018`, the wh_add one `:4049-4057`).

### F7 Raising and notifying
- `approvalGate.raise(p)` — `src/services/approvalGate.js:230-238`, `raiseOnce` `:244-330`: with `requestId` and no `fresh`, it reads the id first and returns `{created:false, duplicate:true}` when the row exists; double-tap merge by payload unless `guard:false`; twin check per ACTION only (`findOpenTwin` filters `r.actionJSON.action === action`, `:186-198`) and FAIL-OPEN on a queue read error (`:184-189`). Returns `{ok:false, refused:'twin', twin}` when refused.
- `receiptRow(requestId)` → `[🔔 Remind approvers apg:nudge:<id>, 📋 Status apg:st:<id>]` — `:364-369`; used by `paymentFlow.js:342`, `paymentReceivedFlow.js:399`, `backupFlow.js:160`.
- `notifyAdminsApprovalRequest(bot, requestId, userLabel, actionSummary, riskReason, excludeUserId, opts = {})` — `src/events/approvalEvents.js:2027`. Text = `🔔 *Approval required* · <shortRef>\nFrom: <label>\n\n<summary escaped for MarkdownV2>` + `_<reasonFact>_`; keyboard `approve:<id>` / `reject:<id>`; loops `config.access.adminIds` minus `excludeUserId` / `opts.excludeIds` (`:2093-2095`); returns `{sent, failed}` (used by `backupFlow.js:244-251`). **Read only — not changed.**
- `riskEvaluate.evaluate` for an `ALWAYS_APPROVAL` action: `reason: \`All ${formatAction(action)} operations require ${who} approval.\`` with `who = isAdm ? '2nd admin' : …` — `src/risk/evaluate.js:331-339`; `formatAction` falls back to `action.replace(/_/g,' ')` (`:379`). `reasonFact` keeps that sentence (the BOILERPLATE regex `approvalCards.js:1814` does not match `require 2nd admin approval`), exactly as on a bale switch today.
- `approvalCards.shortRequestRef(id)` → `R-4F72` (`:1541-1544`); `shortTransferRef` (`:1552`); `resolveUserLabel(id, bot)`.

### F8 Cards another admin sees
- `buildAddWarehouseCard(aj)` — `src/services/approvalCards.js:1565-1584` (plain text, `🏭 Add Warehouse — "<name>"`, existing list, ⚠️ duplicate).
- Per-action dispatch `buildCardFromActionJSON(aj, opts)` — `:1699`; the lines to sit next to:
  `if (aj.action === 'remove_customer' || aj.action === 'restore_customer') return buildRemoveCustomerCard(aj);` (`:1716`)
  `if (aj.action === 'add_warehouse') return await buildAddWarehouseCard(aj);` (`:1717`).
- `ACTION_LABELS` — `:99` (inbox rows read `actionLabel(item)` → `approvalCards.actionLabel`, `approvalsInboxFlow.js:159-161, 812-818`).
- Inbox category — `src/flows/approvalsInboxFlow.js:96`
  `{ key: 'warehouse', label: '🏭 Warehouse & labels', actions: ['add_warehouse', 'rename_warehouse', 'set_unit_display', 'set_design_category'], dual: true },`. Unmapped actions fall to ❓ Other (`categoryOf`, `:118-122`).
- The inbox drill-in escapes the card (`escCard(card)`, `:1165-1168`) under legacy Markdown, so a plain-text card is safe there; the DM path escapes it for MarkdownV2.
- My Requests title and the status / progress card read `registry.describe(aj)` (`src/services/myRequests.js:173`, `approvalProgress.js:124, 157`): `[icon label, oneLine||genericOneLine].join(' · ')` — `approvalRegistry.js:262-268`. Without an entry: label from `actionLabel` (`'remove warehouse'` → `Remove warehouse`), detail from `genericOneLine` (`a.name`).
- Decided record: inbox calls `buildCardFromActionJSON(aj, { decided: true })` (FIX-INBOX, doc `:1690-1697`).

### F9 After approval
- Approving admin reads, plain text: `✅ Request ${requestId} approved${by}. Changes applied.` + `\n${result.note}` — `approvalEvents.js:2680-2702`; `result.note = paymentNote || closingNote` — `inventoryService.js:2869`. (`customMessage` is NOT shown: `:1929-1934`.)
- Requester's closing card gets `result.note` too (`approvalEvents.js:2730-2736`).
- `afterClosed` runs once the row reads approved, failures swallowed — `inventoryService.js:973, 2853-2857`.
- `adminNotice.tell(text, { except = [], only = null })` — plain text, every ADMIN_IDS + sheet admin, best-effort, `{bound,sent,failed}` — `src/services/adminNotice.js:65-70`; bound in `server.js:32`. Pattern: `baleSwitch.js:1137` `await adminNotice.tell(text, { except: [asker, closedBy || approvedBy].filter(Boolean) });`.

### F10 Tests infrastructure
- `test/helpers/telegramMarkdown.js` `strict(bot)` (`:69-90`): refuses unparsable legacy Markdown (only when `parse_mode === 'Markdown'`), >4096 chars, a button without text or with >64-byte callback.
- Pattern of a two-admin test: `test/characterization/baleSwitchAfterSend.test.js:15-175` — `process.env.ADMIN_IDS = '777,888,999'`, `createFakeSheets({ Inventory: [HEADER,…], ApprovalQueue: [QUEUE_HEADER], AuditLog: [AUDIT_HEADER] })`, `installFakeSheets(fake)`, `installFakeIntent(…)`, `loadController()`, `src('utils/idGenerator').requestId = () => RID`, `strictBot()` (strict + `refused[]`), `bound(bot)` = `adminNotice.bind(bot)`, approve with `controller.handleCallbackQuery(bot, cb(\`approve:${RID}\`, '888'))`, the asker's own tap answered `'🔒 You cannot approve your own request — a second admin must review it.'`.
- `cb(data, uid = '4242', msgId = 5)` → `{ id:'cb', data, from:{id:uid}, message:{ chat:{id:uid}, message_id: msgId } }` — `test/helpers/charFixture.js:18-20`.
- Settings fake sheet: header `['Key','Value','UpdatedAt']` (`settingsRepository.js:15`), read range `A2:C`.

## Design

### D1 What the door consumes from S2 (interface to align with the core plan)
```
warehouseRegistry.key(name) -> string                          // §7 normalisation
warehouseRegistry.removedEntries({ strict }) -> Promise<Array<{key, name}>>
      // the names as written in WAREHOUSES_REMOVED, one per key; strict:true throws on a failed read,
      // strict:false reads settingsRepository.getAll (30 s cache) and answers [] on failure
warehouseRegistry.removedSet({ strict }) -> Promise<Set<key>>   // = keys of removedEntries
warehouseRegistry.pickable(names, set) -> names                  // names whose key is not in set
warehouseRemoval.judge({ name, key, excludeRequestId }) -> Promise<
   { ok: true, blocked: boolean, lines: string[],               // the 🔒 lines, in order, as §3/§7 print them
     codes: Set<'shelf'|'road'|'unusual'|'transfer'|'requests'|'unreadable'|'catalogue'|'onlyStore'>,
     facts: { pastSales, employees, customers, linked, catalogueOut, spellings: string[] } }
 | { ok: false, what: 'Inventory'|'Settings'|'ApprovalQueue'|'Users'|'Customers'|'CatalogStock'|…, error } >
warehouseRemoval.openRequestFor(key, { pending? }) -> Promise<{requestId, action, user, createdAt}|null>
      // any PENDING remove_warehouse / restore_warehouse whose actionJSON.key === key; throws on a failed read
```
If S2 names differ, the door adapts; the shapes above are what the screens need.

### D2 New pure module `src/services/warehouseRemovalCards.js` (S3; words live here, nowhere else)
```
REASONS = { m: { code: 'mistake', label: 'Added by mistake' }, c: { code: 'closed', label: 'Closed' }, d: { code: 'duplicate', label: 'Duplicate name' } }
groupPlaces({ rows, settings, locationNames }) -> Array<{ key, name, spellings[], shelf:{bales,thans}, road:{bales,thans}, live }>
chipLabel(g) -> string
pickText({ pg }) / restoreText({ pg, empty }) / refusedText(name, verdict) / checkText(name, verdict, { reasonLabel, soleAdmin })
restoreCheckText(name) / receiptText({ mode, name, reasonLabel, ref, duplicate, reached })
waitingText({ name, open, askerName, age }) / failedText({ mode, what }) / goneText({ mode, name })
adminCard(aj, { decided }) -> string        // remove_warehouse and restore_warehouse, plain text
closingNote(aj) -> string                    // the executor's result.note
noticeText(aj, { ref, askerName, approverName }) -> string   // adminNotice.tell after close
```
All texts are PLAIN (no parse_mode). Reason: every §3 screen is plain, and a warehouse name can hold `_ * [ \``
(Inventory names were never validated). No escaping is needed and the strict bot does not parse plain text.

`groupPlaces` (pure):
```
names = rows.map(r => r.warehouse) ∪ csv(settings.WAREHOUSE_LIST) ∪ locationNames
byKey = group names by warehouseRegistry.key (skip '' keys)
for each group:
  spellings = distinct raw spellings, sorted by row count desc, then A–Z;  name = spellings[0]
  shelf = countQty(rows with key && status === 'available', { holding:true, roster: buildBaleRoster(rows) })
  road  = countQty(rows with key && status === 'in_transit', { holding:true, roster })
  live  = count(rows with key && String(status).trim().toLowerCase() !== 'sold')
removed keys are dropped by the caller
sort: live === 0 first, then A–Z (en, case-insensitive)   // matches §3: Cashmere, Chinos · empty, then Cashmere Store, IDUMOTA
```
`chipLabel(g)`: `shelf` non-zero → `${name} · ${formatCounts(shelf)}`; else road non-zero → `${name} · ${formatCounts(road)} on the road`; else live > 0 → `${name} · in use`; else `${name} · empty`. Cut to 60 chars by shortening the NAME (never the count).

### D3 Session (`type: 'wh_remove_flow'`)
```
{ type:'wh_remove_flow', chatId, flowMessageId, mode:'remove'|'restore',
  step:'pick'|'refused'|'check'|'send'|'restore_pick'|'restore_check'|'waiting'|'failed',
  page:0, rpage:0,
  groups:[{key,name,spellings}],    // the remove list as last drawn (whole list, absolute indexes)
  removed:[{key,name}],              // the restore list as last drawn
  target:{key,name,spellings}|null, verdict:null|{lines,codes,facts},
  reasonKey:null|'m'|'c'|'d', requestId:null, _submitting:false, failedStep:null, startedAt }
```
`requestId` is minted when the SEND card (remove) or the restore confirm card is drawn (SUB-1) and dropped whenever the
target or the reason changes.

### D4 Callbacks (`whr:`; longest is `whr:rpg:<n>` / `whr:why:m` — far below 64 bytes)
| data | needs session | does |
|---|---|---|
| `whr:start` | no (entry) | admin + private checks → new session → pick list |
| `whr:rs` | no (entry) | same, opens the restore list (from the pick screen and from Add Warehouse) |
| `whr:pg:<n>` / `whr:rpg:<n>` | yes | page of the remove / restore list (re-read, redraw same message) |
| `whr:p:<i>` | yes | pick `session.groups[i]` → re-resolve on a fresh read → refused / check / waiting / gone |
| `whr:rp:<i>` | yes | pick `session.removed[i]` → re-resolve → restore check / waiting / gone |
| `whr:why:<m\|c\|d>` | yes, step `check`/`send` | reason → send card (mints requestId) |
| `whr:send` | yes, step `send` | remove: re-check and raise |
| `whr:rsend` | yes, step `restore_check` | restore: re-check and raise |
| `whr:back` | yes | to the list of the current mode (check/send/refused/waiting → pick; restore_check → restore_pick); from `send` → `check` (choose another reason) |
| `whr:retry` | yes | redraw `session.failedStep` |
| `whr:cancel` | yes (none → toast) | `❌ Cancelled. Nothing was changed.` + `[🏠 Back to menu]`, session cleared |
| `whr:noop` | no | answer silently |

Every tap, in this order, inside `inTurn(uid)` (`mutex.runExclusive(\`whr:${uid}\`)`):
1. `isEnvAdmin(uid)` (`config.access.adminIds`) else toast `Admin only.` (show_alert), nothing else.
2. private chat: `String(query.message.chat.id) === uid` else toast `➖ Remove Warehouse opens in your private chat with the bot.`
3. entry verbs (`start`, `rs`, `noop`) need no session.
4. session gone or another type → toast `This screen has expired. Open ➖ Remove Warehouse again.` + strip the tapped card's buttons.
5. `query.message.message_id !== session.flowMessageId` → toast `That card is an older one. Use the card at the bottom.` + strip its buttons.
6. index verbs re-resolve on a fresh read; an index past the list → toast `That chip belongs to an earlier list. Pick again.` and redraw the list.

### D5 Screens (plain text; footer row F = `[⬅ Back to Warehouses → act:__hub__:warehouses] [🏠 Menu → act:__back__]`)

S-PICK (spec §3, word for word; page line only when there is more than one page):
```
➖ Remove a warehouse
Nothing is deleted. Goods, sales and reports stay as they are.
```
(+ `\npage 1 of 2` when pages > 1)
keyboard: chips two a row, eight a page (`paginate(groups, page, 8)`, callback `whr:p:<pg.start+i>`) · `navRow(pg, n => \`whr:pg:${n}\`)` · `[↩️ Restore a removed warehouse (N)] → whr:rs` only when N > 0 · F.
No warehouse: text `➖ Remove a warehouse\nNo warehouse to remove.`; keyboard restore row (if N) · F.

S-REFUSED (spec §3 word for word for its example):
```
➖ Remove <name>: not possible yet
<verdict.lines, one per line>
<closing line>
```
closing line from `verdict.codes`: goods = shelf|road|unusual|transfer; requests = requests|unreadable; catalogue; onlyStore.
- goods ∧ requests → `Move the goods out with 🚚 Transfer Stock and finish these first.` (the spec sentence)
- goods only → `Move the goods out with 🚚 Transfer Stock first.`
- requests only → `Finish these first.`
- then, when present, appended lines: catalogue → `Move the catalogue books with 🗂 Manage Catalog Stock.`; onlyStore → `Give them another store in 👥 Manage Users.`
keyboard: `[⬅ Back → whr:back] [🏠 Menu → act:__back__]`.

S-CHECK (spec §3 word for word for its example):
```
➖ Remove <name>?
✅ No goods on the shelf or on the road
✅ No waiting request names it
✅ No catalogue books
📒 Past sales from it stay in every report                          ← only when facts.pastSales > 0
👥 Still pointing at it: 2 employees, 5 customers (their records are not changed)   ← only when either > 0; "1 employee", "1 customer"; one part alone when the other is 0
🔗 1 linked customer is pinned to it (their record is not changed)   ← facts.linked > 0 (proposed)
📚 3 catalogue books given from there are still out; they can be returned to another place   ← facts.catalogueOut > 0 (proposed)
✏️ Also written as: CHINOS · chinos                                ← facts.spellings.length > 1 (proposed; all but the name shown)

Why?
```
keyboard: `[Added by mistake → whr:why:m] [Closed → whr:why:c] [Duplicate name → whr:why:d]` · `[⬅ Back → whr:back] [❌ Cancel → whr:cancel]`.
Sole admin (no other id in ADMIN_IDS): `Why?` is replaced by `🔒 A second admin must approve this, and you are the only admin. Nothing can be sent.` and the reason row is not drawn.

S-SEND = S-CHECK with `Why?` → `Reason: <label>`; keyboard `[✅ Send for approval → whr:send]` · `[⬅ Back → whr:back] [❌ Cancel → whr:cancel]`.

S-RESTORE-PICK (proposed):
```
↩️ Restore a removed warehouse
It comes back where goods arrive and where a store is assigned.
```
chips (the mark's own names, A–Z, two a row, eight a page, `whr:rp:<i>`, page `whr:rpg:<n>`) · `[➖ Remove a warehouse → whr:start]` · F.
Empty: `↩️ Restore a removed warehouse\nNo warehouse is removed.` + `[➖ Remove a warehouse]` + F.

S-RESTORE-CHECK (proposed):
```
↩️ Restore <name>?
It comes back where goods arrive and where a store is assigned.
Nothing else changes: its goods, sales and records were never touched.
```
keyboard `[✅ Send for approval → whr:rsend]` · `[⬅ Back] [❌ Cancel]`; sole admin → the 🔒 line, no send button.

S-SENT (receipt, proposed; drawn on the flow message):
```
⏳ Sent for approval · R-4F72            (or: ⏳ Already sent for approval · R-4F72)
➖ Remove Chinos · Added by mistake       (restore: ↩️ Restore Chinos)
One other admin approves. Nothing changes until then, and the checks run again at approval.
⚠️ The card reached no other admin. They can approve it in 🛂 Approvals → 🏭 Warehouse & labels.   ← only when notify sent 0
```
keyboard: `approvalGate.receiptRow(requestId)` · `[🏠 Menu → act:__back__]`. Session cleared AFTER the render.

S-WAITING (one open request for this name, proposed):
```
⏳ A request for <name> is already waiting · R-4F72
➖ Remove · asked by Musa · 2h ago        (↩️ Restore · …)
One request at a time for one warehouse.
```
keyboard: the viewer's own request → `receiptRow(id)`; another admin's → `[✅ Approve → approve:<id>] [❌ Reject → reject:<id>]` (backupFlow.js:162-165 precedent: every guard runs in the ordinary handler) · `[⬅ Back → whr:back] [🏠 Menu]`.

S-GONE (removed / restored meanwhile, proposed):
remove: `➖ Remove <name>\nℹ️ <name> is already removed. Nothing to do.`; restore: `↩️ Restore <name>\nℹ️ <name> is not removed any more. Nothing to do.`; also used when a picked name no longer exists at all: `ℹ️ <name> is not in the list any more.`; keyboard `[⬅ Back → whr:back] [🏠 Menu]`.

S-FAILED (any strict read that throws, or judge `ok:false`):
```
➖ Remove a warehouse            (↩️ Restore a removed warehouse)
⚠️ Could not read the <what> sheet just now. Nothing was changed.
Tap 🔄 Try again in a minute.
```
keyboard `[🔄 Try again → whr:retry]` · F. (`what` = judge's `what`, else the sheet whose read threw; unknown → `the records`.)

Raise error (exception at Send): the send card again with line `⚠️ Could not send: <e.message>. Nothing was sent. Tap ✅ Send for approval again.` above `Reason:`; `_submitting` reset; same requestId (a retry is the same request).

### D6 Pseudo-code
```js
// src/flows/warehouseRemoveFlow.js (S3)
const SESSION_TYPE = 'wh_remove_flow';
const NS = 'whr'; const PAGE = 8;
const render = makeRenderer({ parseMode: null });
const isEnvAdmin = (id) => (config.access.adminIds || []).map(String).includes(String(id));
const otherAdmins = (id) => (config.access.adminIds || []).map(String).filter((x) => x !== String(id));
const inTurn = (id, fn) => mutex.runExclusive(`whr:${id}`, fn);

async function start(bot, chatId, userId, messageId, mode = 'remove') {
  const id = String(userId);
  if (!isEnvAdmin(id)) return bot.sendMessage(chatId, 'Admin only.');
  if (String(chatId) !== id) return bot.sendMessage(chatId, PRIVATE_ONLY);
  await inTurn(id, async () => {
    sessionStore.set(id, { type: SESSION_TYPE, chatId: String(chatId), flowMessageId: messageId || null, mode, step: mode === 'restore' ? 'restore_pick' : 'pick', page: 0, rpage: 0, groups: [], removed: [], target: null, startedAt: new Date().toISOString() });
    await (mode === 'restore' ? showRestoreList : showPick)(bot, chatId, id);
  });
}

async function readPlaces() {                         // strict
  const rows = await inventoryRepository.getAll(true);           // throws → 'Inventory'
  const settings = await settingsRepository.getAllStrict();      // throws → 'Settings'
  let locationNames = []; try { locationNames = (await locationService.allPlaces()).map((p) => p.name); } catch (_) {}
  const removed = await warehouseRegistry.removedEntries({ strict: true });
  const removedKeys = new Set(removed.map((r) => r.key));
  const groups = cards.groupPlaces({ rows, settings, locationNames }).filter((g) => !removedKeys.has(g.key));
  return { groups, removed };
}

async function showPick(bot, chatId, id) {
  const s = mine(id); let data;
  try { data = await readPlaces(); } catch (e) { return showFailed(bot, chatId, id, 'pick', whatOf(e)); }
  s.groups = data.groups.map(({ key, name, spellings }) => ({ key, name, spellings }));
  s.removed = data.removed; s.step = 'pick'; s.mode = 'remove'; s.target = null; s.requestId = null; s.reasonKey = null;
  const pg = paginate(data.groups, s.page, PAGE); s.page = pg.page; save(id, s);
  const chips = pg.items.map((g, i) => ({ text: cards.chipLabel(g), callback_data: `whr:p:${pg.start + i}` }));
  const rows = chunk(chips, 2); const nav = navRow(pg, (n) => `whr:pg:${n}`); if (nav.length) rows.push(nav);
  if (data.removed.length) rows.push([{ text: `↩️ Restore a removed warehouse (${data.removed.length})`, callback_data: 'whr:rs' }]);
  rows.push(FOOTER());
  await render(bot, chatId, id, cards.pickText({ pg, empty: !data.groups.length }), rows);
}

async function onPick(bot, chatId, id, i) {
  const s = mine(id); const g = s.groups[i];
  if (!g) { await toast('That chip belongs to an earlier list. Pick again.'); return showPick(…); }
  let removedKeys, open;
  try { removedKeys = await warehouseRegistry.removedSet({ strict: true }); open = await warehouseRemoval.openRequestFor(g.key); }
  catch (e) { return showFailed(bot, chatId, id, 'pick', whatOf(e)); }
  s.target = g; s.requestId = null; s.reasonKey = null;
  if (removedKeys.has(g.key)) return showGone(…, 'remove');
  if (open) return showWaiting(…, open);
  const v = await warehouseRemoval.judge({ name: g.name, key: g.key });
  if (!v.ok) return showFailed(bot, chatId, id, 'check', v.what);
  s.verdict = { lines: v.lines, codes: [...v.codes], facts: v.facts };
  if (v.blocked) { s.step = 'refused'; save(id, s); return render(…, cards.refusedText(g.name, v), [[BACK, MENU]]); }
  s.step = 'check'; save(id, s);
  return render(…, cards.checkText(g.name, v, { soleAdmin: !otherAdmins(id).length }), checkKeyboard(id));
}

async function onReason(bot, chatId, id, k) {
  const s = mine(id); if (!['check','send'].includes(s.step) || !cards.REASONS[k]) return toast(OLDER);
  if (!otherAdmins(id).length) return toast(SOLE_ADMIN);
  s.reasonKey = k; s.step = 'send'; if (!s.requestId) s.requestId = idGenerator.requestId(); save(id, s);
  return render(…, cards.checkText(s.target.name, s.verdict, { reasonLabel: cards.REASONS[k].label }), sendKeyboard());
}

async function onSend(bot, chatId, id) {
  const s = mine(id); if (s.step !== 'send' || !s.target || !s.reasonKey || !s.requestId) return toast(OLDER);
  if (s._submitting) return toast('Already sending…'); s._submitting = true; save(id, s);
  try {
    if (!otherAdmins(id).length) return …sole-admin card;
    const removedKeys = await warehouseRegistry.removedSet({ strict: true });   // throws → failed card
    if (removedKeys.has(s.target.key)) return showGone(…, 'remove');
    const open = await warehouseRemoval.openRequestFor(s.target.key);
    if (open && open.requestId !== s.requestId) return showWaiting(…, open);
    const v = await warehouseRemoval.judge({ name: s.target.name, key: s.target.key, excludeRequestId: s.requestId });
    if (!v.ok) return showFailed(…, 'send', v.what);
    if (v.blocked) return refused card (the step becomes 'refused');
    const reason = cards.REASONS[s.reasonKey];
    const aj = { action: 'remove_warehouse', name: s.target.name, key: s.target.key, reason: reason.label, reasonCode: reason.code, facts: { ...v.facts } };
    const risk = await riskEvaluate.evaluate({ action: 'remove_warehouse', userId: id });
    const raised = await approvalGate.raise({ requestId: s.requestId, userId: id, actionJSON: aj, riskReason: risk.reason || 'dual_admin_required', auditMeta: { name: aj.name, key: aj.key, reasonCode: aj.reasonCode } });
    if (!raised.ok) return showWaiting(…, { requestId: raised.twin.requestId, action: 'remove_warehouse', user: raised.twin.raisedBy, createdAt: raised.twin.createdAt });
    let reached = null;
    if (raised.created) {
      const res = await approvalEvents.notifyAdminsApprovalRequest(bot, raised.requestId, await approvalCards.resolveUserLabel(id, bot),
        await approvalCards.buildCardFromActionJSON(raised.actionJSON), risk.reason, id);
      reached = (res && res.sent) || 0;
    }
    await render(…, cards.receiptText({ mode: 'remove', name: aj.name, reasonLabel: reason.label, ref: approvalCards.shortRequestRef(raised.requestId), duplicate: !raised.created, reached }),
      [approvalGate.receiptRow(raised.requestId), [MENU]]);
    sessionStore.clear(id);
  } catch (e) { …reset _submitting; send card with the ⚠️ Could not send line }
}
// onRestorePick / onRestoreSend: the same shape; no judge (restore has no guard but "still removed" and "one open per name");
// aj = { action: 'restore_warehouse', name: entry.name, key: entry.key }.
```

### D7 Card for the other admin (`warehouseRemovalCards.adminCard`, plain text)
remove_warehouse:
```
➖ Remove warehouse — Chinos
Reason: Added by mistake
Checked when it was asked:
✅ No goods on the shelf or on the road
✅ No waiting request names it
✅ No catalogue books
📒 Past sales from it stay in every report                      (only when facts.pastSales > 0)
👥 Still pointing at it: 2 employees, 5 customers (their records are not changed)   (same rule as the check card)
🔗 / 📚 / ✏️ lines as on the check card
Nothing is deleted: goods, sales and reports stay as they are.
The checks run again when you approve: if anything has changed, nothing is removed.   (omitted when opts.decided)
```
restore_warehouse:
```
↩️ Restore warehouse — Chinos
It comes back where goods arrive and where a store is assigned.
Nothing else changes: its goods, sales and records were never touched.
```
In the DM it sits under `🔔 Approval required · R-4F72\nFrom: Krishna`, followed by the italic fact
`All warehouse removal operations require 2nd admin approval.` (with the formatAction entry of E6).

### D8 After approval (words; the executor branches are S2)
- `closingNote` (approver's reply after `Changes applied.`, and the requester's closing card):
  remove: `🏭 Chinos is removed. It is hidden where goods arrive or a store is assigned; its goods, sales and records stay as they were. ↩️ Restore brings it back.`
  restore: `🏭 Chinos is restored. It is offered again where goods arrive and where a store is assigned.`
  already done (idempotent run): `🏭 Chinos was already removed. Nothing was written.` / `🏭 Chinos was not removed. Nothing was written.`
- `afterClosed` → `adminNotice.tell(cards.noticeText(aj, { ref, askerName, approverName }), { except: [item.user, approvedBy] })`:
  remove: `➖ Warehouse Chinos removed · R-4F72\nReason: Added by mistake\nAsked by Krishna · approved by Musa\nNothing was deleted. ↩️ Restore in 🏭 Warehouses brings it back.`
  restore: `↩️ Warehouse Chinos restored · R-4F72\nAsked by Krishna · approved by Musa`
  Not sent on an idempotent no-op run.

## Edits

E1 [S3] NEW `src/flows/warehouseRemoveFlow.js` — exports `{ SESSION_TYPE, start, handleCallback, _internals }`; Design D3–D6. Requires: `sessionStore`, `flowKit` (`makeRenderer`, `chunk`), `listPager` (`paginate`, `navRow`), `menuNav`, `asyncMutex`, `config`, `idGenerator`, `riskEvaluate`, `approvalGate`, `approvalEvents` (call only), `approvalCards`, `inventoryRepository`, `settingsRepository`, `locationService`, `warehouseRegistry`, `warehouseRemoval`, `warehouseRemovalCards`, `logger`.

E2 [S3] NEW `src/services/warehouseRemovalCards.js` — pure; D2, D5, D7, D8 words.

E3 [S2] `src/services/approvalCards.js` `buildCardFromActionJSON` — anchor `if (aj.action === 'add_warehouse') return await buildAddWarehouseCard(aj);` (`:1717`). Add directly below:
```js
    // WH-R1 — a warehouse removal / restore: what was checked, and that nothing is deleted.
    if (aj.action === 'remove_warehouse' || aj.action === 'restore_warehouse') return require('./warehouseRemovalCards').adminCard(aj, { decided: opts.decided });
```
Why: the DM summary, 🛂 drill-in, the hourly reminder, 🔔 nudge and the decided record all rebuild through this one function.

E4 [S2] `src/services/approvalCards.js` `ACTION_LABELS` (`:99` `const ACTION_LABELS = {`) — add `remove_warehouse: '➖ remove warehouse', restore_warehouse: '↩️ restore warehouse',` (inbox list rows read `actionLabel`).

E5 [S2] `src/services/approvalRegistry.js` `ENTRIES` — anchor `release_backup: {` (`:68`); add:
```js
  remove_warehouse: { icon: '➖', label: 'Remove warehouse',
    twin: { key: (aj) => (aj && aj.key ? `wh:${aj.key}` : null), policy: 'refuse', scope: 'open', anyRequester: true },
    oneLine: (aj) => [aj.name, aj.reason].filter(Boolean).join(' · ') },
  restore_warehouse: { icon: '↩️', label: 'Restore warehouse',
    twin: { key: (aj) => (aj && aj.key ? `wh:${aj.key}` : null), policy: 'refuse', scope: 'open', anyRequester: true },
    oneLine: (aj) => aj.name || '' },
```
Why: My Requests / 📋 Status / progress read `describe()`; the twin is a same-action backstop only (fail-open, per action) — the cross-action "one open per name" is the door's strict `openRequestFor` plus the executor.

E6 [S2] `src/risk/evaluate.js` `formatAction` map — anchor `switch_bales: 'bale switch', // EDB-3` (`:377`); add `remove_warehouse: 'warehouse removal', restore_warehouse: 'warehouse restore',`. Optional (the fallback reads "remove warehouse"), but it sits beside the two new codes; flag to the core plan since the brief limits evaluate.js to the two codes + add_warehouse.

E7 [S2] `src/flows/approvalsInboxFlow.js` `CATEGORIES` — anchor `actions: ['add_warehouse', 'rename_warehouse', 'set_unit_display', 'set_design_category'], dual: true },` (`:96`) → `actions: ['add_warehouse', 'rename_warehouse', 'remove_warehouse', 'restore_warehouse', 'set_unit_display', 'set_design_category'], dual: true },`. Without it the two land in ❓ Other.

E8 [S2] `src/services/inventoryService.js` executor branches (core plan writes the logic) — set `closingNote = cards.closingNote(aj, { done })` and `afterClosed = async () => adminNotice.tell(cards.noticeText(aj, { ref: approvalCards.shortRequestRef(requestId), askerName, approverName }), { except: [String(item.user), String(approvedBy)] })` (only when the mark was written). Anchor for placement: `} else if (aj.action === 'add_warehouse') {` (`:1848`). Names resolved with `approvalCards.resolveUserLabel(id, adminNotice.boundBot())`.

E9 [S3] `src/services/activityRegistry.js` — anchor `{ code: 'manage_warehouses',     label: 'Manage Warehouses',         icon: '🏭', callback: 'act:manage_wh',          hub: 'warehouses' },` (`:182`). Insert after it (before the `warehouse_audit` comment block, so the hub order reads Add · Manage · Remove · Display Units):
```js
  // WH-R1 — ➖ Remove Warehouse / ↩️ Restore (two admins). ADMINS ONLY: an id in Railway ADMIN_IDS (the flow re-checks).
  { code: 'remove_warehouse',      label: 'Remove Warehouse',          icon: '➖', callback: 'act:remove_warehouse',  hub: 'warehouses', adminOnly: true },
```

E10 [S3] `src/controllers/telegramController.js` — `case 'remove_warehouse'`, inserted right after the `case 'add_warehouse': { … break; }` block (`:10647-10655`, anchor `await warehouseFlow.start(bot, chatId, uid, messageId);\n        break;\n      }`):
```js
      case 'remove_warehouse':
        // WH-R1 — ➖ Remove Warehouse / ↩️ Restore (two admins; the flow re-checks ADMIN_IDS and the private chat).
        await require('../flows/warehouseRemoveFlow').start(bot, chatId, uid, messageId);
        break;
```

E11 [S3] controller `FLOW_CALLBACK_ROUTES` — anchor `{ prefixes: ['wh:'], handle: (bot, cq) => warehouseFlow.handleCallback(bot, cq) },` (`:7862`); add below:
```js
  // WH-R1 — ➖ Remove Warehouse / ↩️ Restore (every tap re-checks ADMIN_IDS and the private chat).
  { prefixes: ['whr:'], handle: (bot, cq) => require('../flows/warehouseRemoveFlow').handleCallback(bot, cq) },
```

E12 [S3] controller `case 'manage_wh'` — current (`:10860-10882`):
```js
      case 'manage_wh': {
        if (!config.access.adminIds.includes(uid)) { await bot.sendMessage(chatId, 'Admin only.'); break; }
        …
        const { raw: whs } = await warehouseFlow.listMergedWarehouses();
        let text = '🏭 *Warehouses*\n\n';
        if (whs.length === 0) {
          text += '_No warehouses registered yet._\nTap below to add one.\n';
        } else {
          for (const w of whs) text += `• ${w}\n`;
          text += '\nTo assign a warehouse to a user, use 👥 Manage Users.';
        }
        const rows = [
          [{ text: '➕ Add Warehouse', callback_data: 'act:add_warehouse' }],
          menuNav.backToMenuRow(),
        ];
```
New (only the lines between `listMergedWarehouses()` and `menuNav.backToMenuRow(),` change):
```js
        const { raw: whs } = await warehouseFlow.listMergedWarehouses();
        // WH-R1 — a removed name is listed apart (lenient read: a failed read shows it with the others, which loses nothing).
        const whReg = require('../services/warehouseRegistry');
        const removedWh = await whReg.removedEntries({ strict: false });
        const activeWh = whReg.pickable(whs, new Set(removedWh.map((r) => r.key)));
        const { mdEscape: mdWh } = require('../utils/flowKit');
        let text = '🏭 *Warehouses*\n\n';
        if (activeWh.length === 0) {
          text += '_No warehouses registered yet._\nTap below to add one.\n';
        } else {
          for (const w of activeWh) text += `• ${mdWh(w)}\n`;
          text += '\nTo assign a warehouse to a user, use 👥 Manage Users.';
        }
        if (removedWh.length) {
          text += `\n\n➖ Removed (${removedWh.length}): ${removedWh.map((r) => mdWh(r.name)).join(' · ')}\n_Hidden where goods arrive or a store is assigned. Their sales stay in every report._`;
        }
        const rows = [
          [{ text: '➕ Add Warehouse', callback_data: 'act:add_warehouse' }, { text: '➖ Remove Warehouse', callback_data: 'act:remove_warehouse' }],
          menuNav.backToMenuRow(),
        ];
```
Why: removed names apart, a way into the door, and a name with `_` / `*` (Inventory names were never validated) no longer makes Telegram refuse the screen (the escape is new: today `• ${w}` is raw under Markdown). The Remove button shows for every ADMIN_IDS admin (the case already refuses anyone else).

E13 [S3] `src/flows/warehouseFlow.js` `handleText` — anchor (`:233-236`):
```js
  // Dedup against the MERGED list (Inventory-derived ∪ WAREHOUSE_LIST).
  …
  const { lower } = await listMergedWarehouses();
```
Insert BEFORE it (a removed name keeps its sold rows, so the merged dedup would otherwise say "already exists"):
```js
  // WH-R1 — a removed name is not added again: it is restored (strict read; a failed read refuses).
  if (await answerRemoved(bot, chatId, userId, name)) return true;
```
and one helper (new, in warehouseFlow):
```js
async function answerRemoved(bot, chatId, userId, name) {
  let removed;
  try { removed = await require('../services/warehouseRegistry').removedSet({ strict: true }); }
  catch (e) {
    await renderError(bot, chatId, userId, 'Could not check the removed warehouses just now. Nothing was sent. Tap 🔄 Try again in a minute.');
    return true;
  }
  const reg = require('../services/warehouseRegistry');
  if (!removed.has(reg.key(name))) return false;
  const isEnvAdm = (require('../config').access.adminIds || []).map(String).includes(String(userId));
  await render(bot, chatId, userId,
    `⚠️ *${name}* was removed.\n` + (isEnvAdm
      ? 'To bring it back, use ↩️ Restore: two admins approve it.'
      : 'An admin can bring it back with ↩️ Restore in 🏭 Warehouses.'),
    [...(isEnvAdm ? [[{ text: '↩️ Restore a removed warehouse', callback_data: 'whr:rs' }]] : []),
      [{ text: '🔄 Try again', callback_data: 'wh:retry' }], cancelRow()]);
  return true;
}
```
(`name` has passed `NAME_RE`: no Markdown character can be in it.)

E14 [S3] `src/flows/warehouseFlow.js` `handleCallback` `wh:submit` — anchor (`:292-298`) `if (data === 'wh:submit') { if (!session.name) {…} await submit(bot, chatId, userId);`. Insert before `await submit(...)`:
```js
    // WH-R1 — the name may have been removed while this card was open.
    if (await answerRemoved(bot, chatId, userId, session.name)) return true;
```
(the session step is `await_confirm`, so `renderError` draws `⬅ Back` there.) The executor's own refusal (S2 `arrivalProblem`) still covers a request already queued.

E15 [S6] `CLAUDE.md` callback registry — add `Remove warehouse (WH-R1) rides \`whr:\` — start · rs · pg:<n> · p:<i> · rpg:<n> · rp:<i> · why:<m|c|d> · send · rsend · back · retry · cancel · noop; every tap re-checks Railway ADMIN_IDS and the private chat, only the newest card answers`; key-file row for `warehouseRemoveFlow` + `warehouseRemovalCards`.

## Tests

New `test/unit/services/warehouseRemovalCards.test.js` (pure, no harness):
1. `groupPlaces` — `LAGOS` / `Lagos` / `lagos ` = one group, name = the spelling with most rows, `spellings` lists all; a Locations-only name and a WAREHOUSE_LIST-only name appear with `empty`.
2. `groupPlaces` sort — live 0 first A–Z, then the rest A–Z (spec order Cashmere, Chinos, Cashmere Store, IDUMOTA).
3. `chipLabel` — `Cashmere · empty`, `Cashmere Store · 730B`, `IDUMOTA · 201B + 4t` (an opened bale counts as t), shelf 0 + road 3B → `· 3B on the road`, unusual status only → `· in use`; 60-char cut keeps the count.
4. `checkText` — the spec block byte for byte (facts 2 employees / 5 customers / pastSales>0); without pastSales no 📒 line; `1 employee` singular; customers only; with reason → `Reason: Added by mistake` in place of `Why?`; sole admin line.
5. `refusedText` — spec block byte for byte from lines `['🔒 102B on the shelf','🔒 3B on the road (transfer 18Dec·02)','🔒 2 waiting requests name it: R-4F72, R-9A01']` + codes goods+requests; each other closing-line combination.
6. `adminCard` remove / restore / `decided: true` (no "checks run again" line); `closingNote` and `noticeText` words.
7. Names holding `_ * [ \`` pass through unchanged (plain text) and every card is ≤ 4096 chars.

New `test/characterization/warehouseRemoveDoor.test.js` — real controller via `controllerHarness`, `telegramMarkdown.strict` bot (the `strictBot()` of baleSwitchAfterSend.test.js:94-102, with `refused[]` asserted empty at the end of every test), `ADMIN_IDS='777,888'`, `EMPLOYEE_IDS='4242'`, fake sheets `Inventory` (header as baleSwitchAfterSend.test.js:29-31), `Settings` (`Key, Value, UpdatedAt`; `WAREHOUSE_LIST`, `WAREHOUSES_REMOVED`), `ApprovalQueue`, `AuditLog`, `Users`, `Customers`, `CatalogStock`, `CatalogLedger`; `idGenerator.requestId = () => RID`; `adminNotice.bind(bot)`. Made-up names only (`Cashmere`, `Chinos`, `Cashmere Store`, `IDUMOTA`, `Lagos`, `Kano office`, people `Krishna`/`Musa`).
1. `the Warehouses hub reads Add · Manage · Remove · Display Units` — `act:__hub__:warehouses` for 777 → rows `🏭 Add Warehouse | 🏭 Manage Warehouses`, `➖ Remove Warehouse | 📐 Display Units`.
2. `an employee and a sheet-role admin never see or open the door` — tile absent from a department list (`filterByCodes(['__all__'])`), `act:remove_warehouse` by 4242 → `Admin only.`; a Users-sheet admin (role admin, not in ADMIN_IDS) → `Admin only.`; `whr:start` by them → toast `Admin only.`, no session.
3. `the pick screen, word for word` — exact text `➖ Remove a warehouse\nNothing is deleted. Goods, sales and reports stay as they are.`, chip rows `[Cashmere · empty] [Chinos · empty]`, `[Cashmere Store · 730B] [IDUMOTA · 201B + 4t]`, `[↩️ Restore a removed warehouse (1)]`, footer; callbacks ≤ 64 bytes.
4. `one name written two ways is one chip` — rows `LAGOS` and `Lagos` → one chip; the check card shows `✏️ Also written as: LAGOS`.
5. `eight a page, Next ▶ / ◀ Back and page 1 of 2` — 11 places; page 2 tap redraws the SAME message (editMessageText on the flow id); a chip on page 2 opens its own place.
6. `still in use: refused, word for word` — Lagos with 102B available, 3B in transit under an open transfer `TR-20261218-002`, two pending requests naming it (R-4F72…, R-9A01…) → the §3 refused block exactly; keyboard Back · Menu; nothing queued.
7. `empty: the check card word for word, then a reason makes the send card` — Chinos with 2 employees (among other stores) and 5 customers, past sales → §3 block; `whr:why:m` → `Reason: Added by mistake` + `[✅ Send for approval]`; Back from send → `Why?` again.
8. `send queues ONE remove_warehouse; the other admin gets the card; the asker cannot approve` — row actionJSON `{ action:'remove_warehouse', name:'Chinos', key:'chinos', reason:'Added by mistake', reasonCode:'mistake', facts:{…} }`, user 777; 888 got `🔔 Approval required · R-…` with the admin card text; 777 got no card; the receipt reads `⏳ Sent for approval · R-…` and carries `🔔 Remind approvers` / `📋 Status`; WAREHOUSES_REMOVED unchanged; a second `whr:send` tap → no second row.
9. `the second admin approves: the mark is written, nothing else changes, everyone is told` — `approve:<RID>` by 777 → `🔒 You cannot approve your own request…`; by 888 → Settings `WAREHOUSES_REMOVED` holds `Chinos`; Inventory, WAREHOUSE_LIST, Users, Customers byte-identical; 888's reply = `✅ Request <RID> approved by Musa. Changes applied.\n<closingNote>`; the third admin (add 999 in this test) gets the notice once; 777 gets the closing card.
10. `restore: the list, the confirm card, two admins, the mark is taken off` — `whr:rs` → restore list text + `Chinos` chip; `whr:rp:0` → restore check card; `whr:rsend` → one `restore_warehouse {name,key}`; 888 approves → mark empty.
11. `one open request per name` — a pending remove for Chinos by 888; 777 picks Chinos → S-WAITING with `[✅ Approve] [❌ Reject]` carrying 888's request id; a pending restore blocks a remove of the same key and vice versa; own request → receiptRow chips.
12. `a name removed or restored meanwhile` — pick list drawn, then WAREHOUSES_REMOVED set by hand, then the chip → `ℹ️ Chinos is already removed. Nothing to do.`; the same for restore after the cell is cleared.
13. `the checks run again at Send` — check card drawn, then a row of Chinos becomes `available` → `whr:send` draws the refused card, nothing queued.
14. `a failed read is never "nothing there"` — Inventory read throws on the pick → S-FAILED with `🔄 Try again`; ApprovalQueue read throws at Send → failed card, nothing queued; Settings strict read throws → failed card; Try again after the fault is fixed draws the list.
15. `older cards and expired screens` — tap with another `message_id` → toast `That card is an older one…` + its buttons stripped; session cleared → toast `This screen has expired…`; `whr:p:99` → `That chip belongs to an earlier list. Pick again.`.
16. `private chat only` — `whr:start` from a group chat id → toast, no session.
17. `sole admin` — `ADMIN_IDS='777'` (separate test file process or a re-set config) → check card shows the 🔒 line and no reason chips; nothing can be queued.
18. `Cancel changes nothing` — `whr:cancel` → `❌ Cancelled. Nothing was changed.`, no row, no Settings write.
19. `a name holding _ * [ and a backtick` — place `Bad_Name *[x]` `` ` `` on Inventory rows: pick, check, send, the admin DM (MarkdownV2 escaped by notify), the 🛂 inbox drill-in (`abx:`), Manage Warehouses (Markdown, escaped) — strict bot refuses nothing.
20. `the request is listed: inbox category, My Requests, Status` — 🛂 `abx:cat:warehouse` lists `➖ remove warehouse`; `myr:l:m:w:0` shows `➖ Remove warehouse · Chinos · Added by mistake`; `apg:st:<RID>` card names it.
21. `Manage Warehouses lists removed names apart and opens the door` — text has `➖ Removed (1): Chinos`, the active list does not; buttons `[➕ Add Warehouse] [➖ Remove Warehouse]`.

New `test/characterization/addWarehouseRemovedName.test.js`:
1. `a removed name typed into Add Warehouse is answered "was removed" with ↩️ Restore` (admin: button `whr:rs` → opens the restore list; nothing queued).
2. `an employee is told an admin can restore it, with no Restore button`.
3. `LAGOS typed for a removed "Lagos" is the same name` (key match after canonicalisation).
4. `a failed Settings read refuses (Try again), never "go ahead"`.
5. `removed while the confirm card was open: wh:submit answers "was removed", nothing queued`.
6. `a name that is not removed still reaches the confirm card` (unchanged path).

Existing tests that change: none expected (no test snapshots the warehouses hub, the manage_wh screen or the warehouse inbox category's action list). Run and watch: `scripts/smoke.js` S16.8 (still holds: Add stays right before Manage), `test/characterization/salesDoorNavigation.test.js` (Inventory hub unchanged), `test/unit/services/activityRegistry.nav3.test.js`, `test/characterization/approvalsInboxFlow.test.js`, smoke stubs of `warehouseFlow` / `settingsRepository` (`smoke.js:2818-2824` stub `settingsRepository` with only `getAll` + `set`: `answerRemoved` must be reached only from `handleText` / `wh:submit`, which S16 never calls — keep the registry require lazy inside the helper).

## Risks and open questions
1. `auth.isAdmin` (used by RMV-1 and `riskEvaluate`) counts sheet-role admins; the door uses `config.access.adminIds` only. `evaluate` will still word the reason `2nd admin` for an ADMIN_IDS asker (correct). A sheet-role admin cannot reach the door at all.
2. The twin check of `approvalGate` is per action and fail-open; "one open request per name" across remove/restore rests on the door's strict `openRequestFor` and the executor (S2). A queue read failure at Send refuses.
3. Sole admin: with one id in ADMIN_IDS a request could never be approved (the executor refuses a non-pair). The door refuses to send it and says why. Proposed words; owner may prefer otherwise.
4. Chip wording when the shelf is empty but goods are on the road (`· 3B on the road`) or only unusual rows (`· in use`) is not in §3; proposed.
5. The footer row on every screen (`⬅ Back to Warehouses · 🏠 Menu`) and the Back/Cancel rows on check / send are additions to the §3 blocks (which show only the content chips). Without them navGuard would add a footer only where no `↩`/`⬅`/`❌` button exists; drawing them explicitly makes every screen deterministic. Tests assert the §3 rows first, then the added row.
6. Plain text everywhere in the door: no bold. §3 shows none, so this matches; flag if a bold title is wanted.
7. E6 (formatAction entries in `risk/evaluate.js`) is outside the brief's strict list for that file; without it the admin DM's italic line reads `All remove warehouse operations require 2nd admin approval.` — acceptable but clumsy. Core plan / owner to decide.
8. `facts` are frozen on the request at Send; the admin card says "Checked when it was asked" so a later approval is not read as a fresh check (the executor re-checks).
9. The Add Warehouse "Restore" button opens the restore LIST, not the confirm for that name (the name's index is not known across flows); one more tap.
10. `listMergedWarehouses` stays lenient for Manage Warehouses; the door builds its own list from strict reads (Inventory `getAll(true)`, Settings `getAllStrict`) plus `allPlaces` names (lenient, supplementary). A name that exists ONLY in Locations and fails to read is simply not offered (nothing is lost: nothing to remove).
11. Depends on S2 for `judge` / `openRequestFor` / `removedEntries` names and shapes (D1). Rows dropped by `inventoryRepository.getAll` (warehouse set, no bale number and no design) cannot be counted by `groupPlaces`; the guard (S2) must read the raw range for §5's corner case — the chip may then say `empty` while the guard refuses (the refused card is the truth).
12. `approvalEvents.js` is unchanged: the approving admin's reply keeps the generic `Changes applied.` first line; the WH-R1 words ride `result.note`.
