# FedGrid Agents technical audit

## Dataset sources and preprocessing

| Source | Download and output | Transformation |
|---|---|---|
| [Open Power System Data, Household Data v2020-04-15](https://data.open-power-system-data.org/household_data/2020-04-15/) | 15,654,559-byte hourly CSV plus original package metadata. June 2016 produced 7,200 import intervals across 10 sites and 3,600 PV intervals across five meters. | Compute the difference between consecutive cumulative registers one hour apart, and label the result with the UTC interval start. Skip missing data and decreasing registers. Residential sources use the application's apartment category. Industrial and public sources use generic. PV is a separate generation CSV. Source interpolation remains present. Grid import is the forecast target and represents energy drawn from the grid. |
| [Artur Trindade, ElectricityLoadDiagrams20112014](https://doi.org/10.24432/C58C86) | Used a 12,582,912-byte prefix of the official ZIP. Its first member covered the complete Jan 1–30, 2011 experiment. Produced 7,200 hourly rows for 10 active clients. | Require a complete timestamp grid, select the first ten complete nonzero series in source order, multiply each 15-minute average kW value by 0.25 hours, and sum four quarters. Interpret source labels as interval ends. Lisbon used UTC through the selected window. Client types are generic because the source does not identify them. |
| [Caltech ACN-Data](https://ev.caltech.edu/dataset.html) | The token API returned HTTP 401. The official public web export returned HTTP 200 and 145,217 bytes for the Jan 6–13, 2020 Caltech request. The adapter retained 165 sessions across 38 recorded spaces with 1,183.24 kWh delivered and no overlapping occupancy records per space. | Normalize connection, charging completion and disconnection timestamps to UTC. Dedupe by session ID. Preserve station and bay IDs and total measured energy. Retain no user input fields in the normalized output. Sessions do not provide battery SoC or an hourly power curve in this export. |

The OPSD package metadata and UCI record identify CC BY 4.0. Cite Open Power System Data, *Data Package Household Data*, version 2020-04-15, with CoSSMic and the original providers listed in the package. Cite Artur Trindade (2015), UCI Machine Learning Repository, DOI 10.24432/C58C86. Cite [Lee, Li and Low (2019), ACN-Data](https://ev.caltech.edu/assets/pub/ACN_Data_Analysis_and_Applications.pdf) for the local session export. No redistribution license for that export was independently verified. Raw and normalized datasets are kept under ignored 'data/research/'. The three experiments describe separate physical locations.

SHA-256 source fingerprints:

- OPSD hourly CSV: '15956440b27465686eae2abf5895cbc3dab80f934a891bcb2f4f944428e97d60'
- UCI 12 MiB ZIP prefix: '89f289a513d0f19337122b4c03cd259b5ee2fcec5fbc0d0b9586727e1eb6972e'
- ACN JSON export: '3892a12274e9536bdd61a0c77e60569b38856effd51b1e8b40ca069ee39c76fb'

## Forecast results

Three rounds in each experiment, all 10 sites participating. Each site supplied 559 chronological training examples and 158 held-out examples. Metrics are the arithmetic mean of per-site metrics, reported in kWh per hourly interval.

| Dataset | FedAvg MAE / RMSE | Local-only MAE / RMSE | Centralized MAE / RMSE | Validated dispatch total |
|---|---:|---:|---:|---:|
| OPSD grid import | 1.8282 / 2.4339 | 1.2702 / 1.8266 | 1.3248 / 1.9485 | 147.9 kWh |
| UCI load | 52.1596 / 75.9276 | 48.1478 / 68.0404 | 48.6750 / 72.4407 | 324.7 kWh |

FedAvg had higher error than both baselines on these windows. Each experiment also completed a 28.8 kWh synthetic vehicle session under its validated schedule and observed building load, then recorded that session against the correct dataset ID.

## Feature status

| Feature | Status and evidence |
|---|---|
| Root application | VERIFIED WORKING. React/Vite, Express, R3F and Three. Tests started the root app on a fresh loopback port. The nested FastAPI and Java stack is independent and was not exercised for this audit. |
| Import and dynamic environment data | VERIFIED WORKING. POST '/api/dataset/upload' and GET '/api/environment' returned 10 distinct sites and 7,200 rows for each real CSV. The layout generator was executed. Browser rendering of the research imports was NOT TESTED. |
| Persistence and dataset isolation | VERIFIED WORKING for the single-process JSON store. 'server.ts' writes versioned snapshots and the active pointer beside the existing ledger file. The run UUID is the snapshot key and the CSV SHA-256 identifies repeated content. A duplicate upload creates a separate run. Tests checked restart restoration of active observations, policies, global model and negotiations, plus earlier archives and rejection of invalid input. No relational tables, foreign keys, or cross-file transactions exist. Local trained parameter vectors and ACN sessions are not persisted as runtime entities. |
| FedAvg and evaluation | VERIFIED WORKING in one process. GET '/api/environment/nodes/:id', POST '/api/fl/run', GET '/api/fl/metrics', and GET '/api/fl/model'. 'src/fedAvg.ts' receives parameter vectors, biases and counts. A known 1:3 sample weighting produces weights [4, 2] and bias 5. Prior-hour observations feed held-out walk-forward predictions. Local and global training execute in the same process. |
| Coordination | VERIFIED WORKING for deterministic scheduling with real demand inputs. PUT '/api/nodes/:id/policy' and POST '/api/negotiate'. Tested changed bids, limits and persisted results. The rule-based coordinator uses configured charger/battery assumptions and observed demand headroom. Use of forecasts or recorded PV to clear schedules is NOT IMPLEMENTED. Battery discharge is bounded but currently zero in dispatch. |
| EV execution | PARTIALLY WORKING. 'src/scene/evSimulationEngine.js' tests cover slot enforcement, queueing, exclusive bay assignment, energy gain, grid limits and completion. Real ACN records were normalized and audited offline. ACN-driven playback and reconstruction of a measured charging power series are NOT IMPLEMENTED. |
| Hash-linked ledger | VERIFIED WORKING. POST '/api/ledger/charging-event', GET '/api/ledger/chain' and '/api/ledger/verify'. Tests exercised model, negotiation and synthetic charging records, valid chain after restart, and invalid chain after mutating a temporary block. SHA-256, canonicalized payloads, previous hashes and timestamps are implemented in 'server.ts'. The ledger uses centralized storage. Cross-file atomicity with the dataset snapshots is NOT IMPLEMENTED. |

## Reproduction

```powershell
python scripts/preprocess-research.py opsd data/research/opsd.csv
python scripts/preprocess-research.py uci data/research/uci-prefix.zip
python scripts/preprocess-research.py acn data/research/acn-download.bin
node scripts/verify-live-grid.mjs data/research/opsd-grid-import.csv data/research/uci-load.csv
npm run lint
npm run build
```

All commands passed. The integration test uses its own temporary ledger and snapshots. It does not upload into the user's active browser session or mutate its ledger. The production build retained the existing large-chunk warning.

