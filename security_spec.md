# FedGrid Firestore Security Specification (Phase 0 TDD)

## 1. Data Invariants
1. **Default Deny**: All paths outside explicitly declared collections are denied for read and write.
2. **Public Catalogs (No PII), Admin-Only Writes**: `stations`, `stations/{stationId}/bays`, `datasets`, `datasets/{datasetId}/nodes`, `datasets/{datasetId}/frames`, and `dataset_sync_meta` contain only non-PII public catalog/simulation data. Writes require a verified admin (`isAdmin()`).
3. **Master Gate Sync**: Subcollections (`stations/{stationId}/bays/{bayId}`, `datasets/{datasetId}/nodes/{nodeId}`, `datasets/{datasetId}/frames/{frameId}`) verify their parent document exists via `exists()` on create/update and match `stationId`/`datasetId`.
4. **PII Isolation**: `/users/{userId}` stores `email` and is readable/listable/writable strictly by `isOwner(userId)` or `isAdmin()`.
5. **Verified Admin Bootstrap**: `isAdmin()` checks either an existing `/admins/{uid}` document OR `request.auth.token.email == 'vcvnr26@gmail.com' && request.auth.token.email_verified == true`. No client can self-assign into `/admins`.
6. **Simulation Runs Ownership & Terminal Lock**: `/simulation_runs/{runId}` enforces `ownerId == request.auth.uid` on create/update/delete, `exists(/datasets/{datasetId})` on create, `list` scoped to `resource.data.ownerId == request.auth.uid || isAdmin()`, and locks updates once `status == 'completed'` (except `isAdmin()`).
7. **Temporal Integrity**: All `createdAt`, `updatedAt`, and `syncedAt` fields must equal `request.time`.
8. **Strict Key & Size Bounds**: Every write validates `isValidId()`, `keys().hasAll(...)`, `keys().hasOnly(...)`, type safety, and `.size()` limits on every string and array.

## 2. The "Dirty Dozen" Attack Payloads
1. **Unauthenticated Station Write**: Anonymous POST to `/stations/stn-1` -> DENIED.
2. **Non-Admin Verified User Station Poisoning**: Verified driver writes to `/stations/stn-greenview-apt` -> DENIED.
3. **Spoofed Admin Email (Unverified)**: `email: 'vcvnr26@gmail.com'`, `email_verified: false` writes to `/datasets/sample_energy_csv` -> DENIED.
4. **Self-Assigned Admin Escalation**: Regular user writes `/admins/{uid}` with `role: 'admin'` -> DENIED.
5. **Cross-User PII Read**: User B reads `/users/{userA}` -> DENIED.
6. **Blanket User List Scraping**: Non-admin runs unfiltered `list` on `/users` -> DENIED.
7. **Shadow Field Injection**: Admin writes `/stations/stn-1` with extra `isVerified: true` -> DENIED (`hasOnly`).
8. **Value Poisoning on Update**: User updates `/simulation_runs/r1` setting `speedLabel` to a 500-char string -> DENIED (`isValidSimulationRun`).
9. **ID Poisoning**: Creating `/simulation_runs/` with 200-char or `../` ID -> DENIED (`isValidId`).
10. **Orphaned Subcollection Write**: Creating `/stations/nonexistent/bays/bay-01` -> DENIED (`exists` parent gate).
11. **Terminal State Bypass**: User updates `/simulation_runs/r1` after `status == 'completed'` -> DENIED.
12. **Client-Forged Timestamp**: Creating `/simulation_runs/r1` with `createdAt` != `request.time` -> DENIED.
