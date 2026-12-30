# FedGrid Agents

**Agentic Federated Learning + Proof-of-Authority Blockchain Platform for Smart EV Charging & Urban Energy Coordination**

FedGrid Agents turns any multi-site electricity consumption CSV into an interactive, animated 3D smart city. Apartments, offices, malls, and EV charging hubs keep their raw electricity telemetry strictly local in isolated data partitions, collaboratively forecast grid demand using a custom **FedAvg** implementation, coordinate peak charging slots via **multi-agent negotiation** driven by personalized local energy policies, and anchor every model hash and dispatch decision on a tamper-evident **Java Proof-of-Authority (PoA) blockchain**.

---

## Core Novelty

- **Privacy-Preserving Federated Forecasting (Zero Raw Data Sharing)**: Each site node trains a regularized ridge demand forecaster exclusively on its own SQLite partition using per-node standardization and temporal/weekend interaction features. Only parameter vectors and SHA-256 weight hashes cross the network.
- **Policy-Driven Multi-Agent Negotiation**: Every site runs an autonomous energy agent configured with an editable local policy (`cost_first`, `green_first`, `battery_preserving`). Agents submit structured JSON bids (preferred slots, kWh demand, battery discharge offers, FL opt-in), and a Coordinator resolves grid-capacity conflicts via **Google Gemini structured JSON**—with a full deterministic rule-based fallback so the entire platform works offline without an API key.
- **Verifiable Proof-of-Authority Audit Ledger**: A dedicated Spring Boot 3 service chains `MODEL_UPDATE`, `NEGOTIATION_DECISION`, and `ENERGY_TRANSACTION` blocks with recursive canonical JSON SHA-256 hashing, validator allowlisting, raw-data rejection rules, and a demo tamper trigger to demonstrate real-time audit failure detection.
- **Dataset-to-3D City Simulation**: Procedural Three.js buildings sized and colored by `node_type`, live kWh height/window glow modulation, dataset-driven day/night sky lighting, moving instanced EVs, and animated FL/negotiation network flows.

---

## Architecture Diagram

```mermaid
flowchart LR
    User([Operator / Browser]) --> UI[Frontend SPA<br/>React 18 + Vite + Three.js + Recharts<br/>:5173]

    UI -->|REST / Multipart CSV| ML[ML & Agent Service<br/>Python 3.11 + FastAPI<br/>:8000]
    UI -->|Chain Read / Verify / Tamper| Ledger[PoA Blockchain Service<br/>Java 17 + Spring Boot 3<br/>:8080]

    subgraph MLCore[ml-service Internals]
        Ingest[CSV Ingestion & Column Mapper]
        Partitions[(Isolated Node Partitions<br/>SQLite)]
        FedAvg[Custom FedAvg Engine<br/>NumPy + scikit-learn]
        Agents[Multi-Agent Coordinator<br/>Policy Engine + Rule Fallback]
    end

    ML --> Ingest --> Partitions
    Partitions --> FedAvg
    Partitions --> Agents
    Agents <-->|Structured JSON Optional| Gemini[(Google Gemini API)]
    FedAvg -->|MODEL_UPDATE hash only| Ledger
    Agents -->|NEGOTIATION_DECISION &<br/>ENERGY_TRANSACTION| Ledger
    Ledger --> ChainFile[(ledger-chain.json<br/>SHA-256 PoA Chain)]
```

---

## Data-Flow Diagram

```mermaid
sequenceDiagram
    actor User
    participant UI as Frontend (React + 3D Scene)
    participant ML as ml-service (FastAPI)
    participant DB as SQLite (Isolated Partitions)
    participant AI as Gemini / Rule Fallback
    participant Chain as ledger-service (Java PoA)

    User->>UI: Upload CSV (or Load Sample City)
    UI->>ML: POST /dataset/inspect & POST /dataset/upload
    ML->>DB: Store node metadata & per-node isolated partitions
    ML-->>UI: Environment nodes, grid capacity, playback frames
    UI->>UI: Build procedural 3D city & hourly playback loop

    User->>UI: Run Federated Learning Round(s)
    UI->>ML: POST /fl/run
    ML->>DB: Read each node partition locally (never pooled for FL)
    ML->>ML: Local ridge training + weighted FedAvg + compute model_hash
    ML->>Chain: POST /blocks (MODEL_UPDATE with model_hash only)
    Chain-->>ML: Block index
    ML-->>UI: Convergence metrics (FedAvg vs Local-Only vs Centralized)

    User->>UI: Update Policy & Run Negotiation
    UI->>ML: PUT /nodes/{id}/policy & POST /negotiate
    ML->>AI: Generate structured bids & Coordinator conflict resolution
    AI-->>ML: Capacity-compliant dispatch schedule + plain-English rationale
    ML->>Chain: POST /blocks (NEGOTIATION_DECISION & ENERGY_TRANSACTION)
    ML-->>UI: Bid log, slot totals, and 3D negotiation arcs

    User->>UI: Inspect, Tamper & Verify Chain
    UI->>Chain: POST /admin/tamper/{index} & GET /verify
    Chain-->>UI: Verification failure at exact tampered block index
```

---

## Tech Stack

| Layer | Technologies | Responsibility |
| :--- | :--- | :--- |
| **Frontend & 3D Visualization** | React 18 (JSX), Vite 5, React Router, `@react-three/fiber`, `@react-three/drei`, Three.js, Recharts, Axios, Custom CSS (Glassmorphism) | Dataset uploader + column mapping, procedural 3D smart city, playback timeline, FL charts, negotiation chat log, ledger explorer, policy controls |
| **ML & Agent Service** | Python 3.11, FastAPI, NumPy, pandas, scikit-learn, Pydantic, `google-generativeai`, `httpx`, SQLite | CSV validation & partitioning, custom FedAvg ridge regression, Local-Only & Centralized baselines, multi-agent negotiation + deterministic fallback |
| **Blockchain Ledger Service** | Java 17, Spring Boot 3.3, Jackson, Maven, JUnit 5 | SHA-256 canonical block hashing, Proof-of-Authority validator enforcement, raw-data guard on `MODEL_UPDATE`, JSON chain persistence, tamper detection |
| **Infrastructure** | Docker, Docker Compose, Nginx | Multi-container networking, health checks, persistent storage volumes |

---

## Folder Structure

```text
fedgrid-agents/
├── .env.example
├── docker-compose.yml
├── README.md
├── sample-data/
│   ├── generate_sample.py          # Synthetic 7-site smart city generator
│   └── sample_energy.csv           # Pre-generated sample dataset (1,104 rows)
├── ml-service/
│   ├── Dockerfile
│   ├── requirements.txt
│   ├── app/
│   │   ├── main.py                 # FastAPI entrypoint & CORS
│   │   ├── config.py               # Environment settings
│   │   ├── db.py                   # SQLite schema & partition isolation queries
│   │   ├── models/
│   │   │   └── schemas.py          # Pydantic contracts
│   │   ├── routers/
│   │   │   ├── dataset.py          # /dataset/sample, /inspect, /upload
│   │   │   ├── environment.py      # /environment, /environment/nodes/{id}
│   │   │   ├── fl.py               # /fl/round, /fl/run, /fl/metrics, /fl/model, /fl/reset
│   │   │   └── negotiation.py      # /negotiate, /negotiations, /nodes/{id}/policy
│   │   └── services/
│   │       ├── ingestion.py        # CSV validation & header mapping
│   │       ├── environment_builder.py
│   │       ├── fl_engine.py        # Custom FedAvg + Local-Only + Centralized baselines
│   │       ├── negotiation_agents.py # Policy agents + Gemini/deterministic coordinator
│   │       └── ledger_client.py    # HTTP bridge to ledger-service
│   └── tests/
│       ├── test_stage1.py
│       ├── test_stage2.py
│       └── test_stage3_integration.py
├── ledger-service/
│   ├── Dockerfile
│   ├── pom.xml
│   └── src/
│       ├── main/
│       │   ├── java/com/fedgrid/ledger/
│       │   │   ├── LedgerApplication.java
│       │   │   ├── controller/LedgerController.java
│       │   │   ├── model/
│       │   │   │   ├── Block.java
│       │   │   │   ├── BlockType.java
│       │   │   │   ├── ChainResponse.java
│       │   │   │   ├── CreateBlockRequest.java
│       │   │   │   └── VerificationResponse.java
│       │   │   └── service/
│       │   │       ├── BlockchainService.java
│       │   │       └── HashUtil.java
│       │   └── resources/application.properties
│       └── test/java/com/fedgrid/ledger/
│           └── LedgerServiceTests.java
└── frontend/
    ├── Dockerfile
    ├── index.html
    ├── package.json
    ├── vite.config.js
    └── src/
        ├── App.jsx
        ├── main.jsx
        ├── api/client.js
        ├── context/AppContext.jsx
        ├── styles/
        │   ├── tokens.css
        │   └── global.css
        ├── components/
        │   ├── Layout.jsx
        │   ├── NodeDetailPanel.jsx
        │   ├── EmptyState.jsx
        │   ├── Skeleton.jsx
        │   └── ToastContainer.jsx
        ├── scene/
        │   ├── CityCanvas.jsx
        │   ├── CityEnvironment.jsx
        │   ├── CityBuilding.jsx
        │   ├── AggregatorTower.jsx
        │   ├── EvTraffic.jsx
        │   ├── NetworkFlows.jsx
        │   ├── SkyAndLighting.jsx
        │   └── proceduralTextures.js
        └── pages/
            ├── UploadPage.jsx
            ├── SimulationPage.jsx
            ├── FederatedPage.jsx
            ├── NegotiationPage.jsx
            ├── LedgerPage.jsx
            └── PoliciesPage.jsx
```

---

## API Reference

### `ml-service` (`http://localhost:8000`)

| Method | Endpoint | Description |
| :--- | :--- | :--- |
| `GET` | `/health` | Service liveness check |
| `GET` | `/dataset/sample` | Download sample city energy CSV (`sample_energy.csv`) |
| `POST` | `/dataset/inspect` | Inspect CSV headers and sample rows for optional column mapping |
| `POST` | `/dataset/upload` | Validate CSV, isolate per-node SQLite partitions, build simulation environment |
| `GET` | `/environment` | Retrieve initialized city nodes, grid capacity, and playback frames |
| `GET` | `/environment/nodes/{node_id}` | Retrieve node summary and local demand time series |
| `POST` | `/fl/round` | Execute 1 FedAvg training round and post `MODEL_UPDATE` block hash |
| `POST` | `/fl/run` | Execute `N` sequential FedAvg rounds |
| `GET` | `/fl/metrics` | Get round-by-round MAE/RMSE history + Local-Only & Centralized baselines |
| `GET` | `/fl/model` | Inspect current global model weights, bias, and `model_hash` |
| `POST` | `/fl/reset` | Clear FL round history |
| `PUT` | `/nodes/{node_id}/policy` | Switch agent policy (`cost_first` \| `green_first` \| `battery_preserving`) |
| `POST` | `/negotiate` | Run multi-agent bidding + conflict resolution and anchor ledger blocks |
| `GET` | `/negotiations` | List past negotiation rounds and schedules |

### `ledger-service` (`http://localhost:8080`)

| Method | Endpoint | Description |
| :--- | :--- | :--- |
| `GET` | `/health` | Service liveness check |
| `POST` | `/blocks` | Append a PoA-validated SHA-256 block (`MODEL_UPDATE`, `NEGOTIATION_DECISION`, `ENERGY_TRANSACTION`) |
| `GET` | `/chain` | Return full blockchain length, authorized validators, and all blocks |
| `GET` | `/blocks/{index}` | Inspect a single block by index |
| `GET` | `/verify` | Audit entire chain for hash linkage, SHA-256 integrity, and PoA validators |
| `POST` | `/admin/tamper/{index}` | Demo endpoint: corrupt a block payload without updating its hash |
| `POST` | `/admin/reset` | Restore a clean Genesis chain |

---

## Setup & Run Instructions

### Option 1: Docker Compose (Recommended)

1. Copy the environment template:
   ```bash
   cd fedgrid-agents
   cp .env.example .env
   ```
   *(Optional)* Add your `GEMINI_API_KEY` in `.env` to enable live Gemini negotiation synthesis. Leave it empty to use the built-in deterministic rule-based coordinator.

2. Build and start all three services:
   ```bash
   docker-compose up --build
   ```

3. Open the application at **`http://localhost:5173`** (`ml-service` runs on `:8000`, `ledger-service` runs on `:8080`).

---

### Option 2: Manual Local Run (3 Terminals)

**Prerequisites**: Python 3.11+, Java 17 (JDK), Maven 3.9+, Node.js 18+ / npm.

1. **(Optional) Regenerate sample CSV**:
   ```bash
   python3 fedgrid-agents/sample-data/generate_sample.py
   ```

2. **Terminal 1 — Java Ledger Service (`:8080`)**:
   ```bash
   cd fedgrid-agents/ledger-service
   mvn spring-boot:run
   ```

3. **Terminal 2 — Python ML & Agents Service (`:8000`)**:
   ```bash
   cd fedgrid-agents/ml-service
   python3 -m venv .venv
   source .venv/bin/activate        # On Windows: .venv\Scripts\activate
   pip install -r requirements.txt
   uvicorn app.main:app --reload --port 8000
   ```

4. **Terminal 3 — React + Three.js Frontend (`:5173`)**:
   ```bash
   cd fedgrid-agents/frontend
   npm install
   npm run dev
   ```

---

## Automated Tests

- **Java JUnit 5 Ledger Tests** (canonical SHA-256 hashing, PoA validator enforcement, tamper detection):
  ```bash
  cd fedgrid-agents/ledger-service
  mvn test
  ```
- **Python ML & Negotiation Tests**:
  ```bash
  cd fedgrid-agents/ml-service
  pytest
  ```
- **Frontend Production Build Check**:
  ```bash
  cd fedgrid-agents/frontend
  npm run build
  ```

---

## End-to-End Live Demo Script

1. **Upload & Build City (`/`)**: Click **Load Sample Dataset & Build Environment** (or upload a custom CSV and map columns if headers differ). Confirm 7 isolated site partitions and grid capacity appear.
2. **Explore the 3D Smart City (`/simulation`)**: Switch playback between `1x`, `4x`, and `16x` to watch building heights/window glows adapt to live kWh loads and the sky transition from dawn to night. Click any building to open the **Node Detail Panel** and inspect its local time series.
3. **Train Federated Forecaster (`/federated`)**: Click **Run 5 Rounds**. Show how FedAvg MAE drops smoothly below the **Local-Only** baseline and approaches the **Centralized** benchmark without sharing raw consumption rows.
4. **Customize Site Policies (`/policies`)**: Switch `mall_central_01` to `green_first` and `ev_hub_downtown` to `battery_preserving`.
5. **Run Multi-Agent Negotiation (`/negotiation`)**: Choose peak hour `18:00`, click **Run Negotiation**, and inspect the live chat-style bid log, Coordinator rationale, and the per-slot bar chart proving every scheduled slot stays under `grid_capacity_kwh`. Return to **3D Simulation** and click **Trigger FL Round** / **Run Negotiation** to watch 3D packets and negotiation arcs animate across the city.
6. **Verify & Tamper-Test the Blockchain (`/ledger`)**: Click **Verify Chain** to confirm a clean green audit across `MODEL_UPDATE` and `NEGOTIATION_DECISION` blocks. Select a block, click **Tamper Block**, and click **Verify Chain** again to show instant detection of the corrupted hash and exact failing block index.

---

## Limitations & Future Work

- **Synchronous In-Process FL Simulation**: Client partitions are stored in isolated SQLite namespaces inside `ml-service` for single-host reproducibility; production deployment would run separate edge containers communicating over gRPC/mTLS.
- **Single-Node PoA Ledger Persistence**: The Java ledger persists blocks to a local JSON chain file with static PoA validator IDs rather than multi-peer Byzantine consensus and asymmetric ECDSA signatures.
- **Linear Ridge Forecaster**: Ridge regression with standardized temporal/site interactions provides fast, stable FedAvg convergence on small hourly datasets; future versions can swap in PyTorch/ONNX temporal CNN or LSTM weights over the same `/fl/*` contract.
