# WH-R1 build notes (working papers)

The plan the Remove Warehouse build is typed from: six area plans (P1 to P5), the two critics'
findings (C1, C2) and the merged build plan (PLAN.md). Kept on the working branch only, so the
build can go on if the build machine is replaced. They are removed when the build is done; what
stays is `specs/WH-R1_REMOVE_WAREHOUSE.md`.

Orchestrator's rulings that override PLAN.md:

- R1 `rename_warehouse` is refused only when it names a removed store (PLAN decision 31).
- R2 `formatAction` in `risk/evaluate.js` gains the two labels (PLAN decision 13 overridden).
- R3 PLAN decision 18 and S4 item 44 are dropped: `myProductsService` is not changed.
- R4 Manage Warehouses draws the Remove button only for an admin of Railway `ADMIN_IDS`.
- R5 The Add Warehouse card's "who approves" words come from the gate's own count.
- R6 The result code `APPROVAL_NOT_RECORDED` is not used.
- R7 An existing message's escaping is not changed unless the edit adds a store name to it.
- R8 With an empty `WAREHOUSES_REMOVED` cell every existing screen reads byte for byte as before.
