# Add Warehouse (WH-C1)

Standalone admin activity to add a new warehouse as a first-class operation,
with dual-admin approval, strict canonical naming, and consistent visibility
across the bot.

## Where to find it

- **Admin Hub → 🏭 Add Warehouse** (top of the admin activity list, just
  before "Manage Warehouses").
- Callback: `act:add_warehouse`.

## Flow

1. Admin taps **🏭 Add Warehouse** → anchored card asks for the warehouse name.
2. Admin types a name (e.g. `kano main`).
3. Bot **canonicalizes** it (`Kano Main`) and shows a confirmation card with:
   - Canonical name
   - List of existing warehouses (Inventory ∪ `WAREHOUSE_LIST`)
   - **Confirm / Back / Cancel** buttons.
4. **Confirm** → request enters dual-admin approval queue
   (`add_warehouse` is in `ALWAYS_APPROVAL_ACTIONS` and, since WH-R1 of
   20-Dec-2026, in `DUAL_ADMIN_ACTIONS`: an employee's request needs two
   admins, an admin's own needs one other admin. Before that day one
   approval was enough, whatever this page said).
5. The last admin approves → warehouse is appended to `WAREHOUSE_LIST` in
   the `Settings` sheet and immediately appears in:
   - Goods Receipt flow (warehouse picker)
   - Manage Warehouses screen
   - Bulk Receive validator (accepts the new name)

## Naming rules

- Trimmed, internal whitespace collapsed, Title-Cased.
- Allowed characters: letters, digits, single spaces, `-`. Length 1–50.
- Must start with an alphanumeric character.
- Examples:
  - `  kano   MAIN  ` → `Kano Main` ✅
  - `LAGOS MAIN` → `Lagos Main` ✅
  - `Aba-North` → `Aba-North` ✅
  - `Kano,Lagos`, `Ka=no`, `Kano!`, ` Kano`, 51+ chars → ❌ rejected with clear error

## Deduplication

A name is rejected if it already exists (case-insensitive) in **either**:

- the `Inventory` sheet's existing warehouse column, **or**
- the `Settings.WAREHOUSE_LIST` value.

This fixes a prior bug where a name appearing only in Inventory could be
re-added via Settings.

A name that was REMOVED (Settings `WAREHOUSES_REMOVED`, WH-R1) is refused
with "was removed" and a pointer to ↩️ Restore, at the typed step, at
Submit and again at approval: an old waiting Add Warehouse request cannot
bring a removed name back.

## Removing a warehouse (WH-R1)

🏭 Warehouses → **➖ Remove Warehouse** (admins of Railway `ADMIN_IDS`; two
admins). Nothing is deleted: the name is marked in Settings
`WAREHOUSES_REMOVED`, hidden where goods arrive or a store is assigned, and
kept in every history screen. ↩️ Restore is the same door. Rule:
`docs/BUSINESS_RULES.md` §28; spec: `specs/WH-R1_REMOVE_WAREHOUSE.md`.

## UX-C1 compliance

- Single anchored card (`editOrSendAnchored`) — no stranded messages.
- Every screen has **Back** and **Cancel**.
- All error paths render via `renderError()` with **Try again / Back / Cancel**.

## Smoke coverage

`scripts/smoke.js` → **S16.1–S16.10**: canonicalization, regex bounds,
merged-list dedup, risk policy, registry placement, service-level dedup fix,
and export surface. **S56.1–S56.10** (WH-R1): the removed-warehouse mark,
the two request types, the door, the classified list of files that read a
store list, Data Health check C16 and the goods-back notice.
