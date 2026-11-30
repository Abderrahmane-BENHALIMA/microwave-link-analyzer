# Microwave Link Analyzer — Djezzy Edition

A comprehensive Flask web application for analyzing **Huawei** and **Nokia** Microwave Link Reports and Congestion Excel workbooks, featuring dual display modes (Card View & List/Table View), OTA frequency layer analysis (with upgrade & downgrade paths), automated link protection detection, Wilaya & Regional analytics, and a modern red & white UI with dark mode support.

## Features

### Multi-Vendor Microwave Link Support
- **Huawei MLR CSV Upload** – parses microwave link details, frequencies, radio modes, transmit/receive power, levels, equipment, XPIC polarization, and PLA/Port parameters (skipping report metadata).
- **Nokia Link Table Excel Upload** – automatically detects headers and parses Nokia link workbooks (ODU types, modulations, capacities, interface types, 2+0/1+0 XPIC configurations, frequencies, and zone wilayas).
- **Automatic Link Protection Detection**:
  - **Huawei**: Automatically detects link protection configuration (`1+0`, `2+0`, `4+0`, etc.) based on merged carrier/board records per link name.
  - **Nokia**: Automatically extracts and displays link configurations (e.g., `2+0 XPIC`, `1+0`, `4+0`).
- **Short Name Correction** – when Huawei `Link Name` has fewer than 5 characters, automatically constructs it as `Source NE Name`-`Sink NE Name` (with whitespace removed).
- **Frequency Band Inference** – automatically infers frequency bands (7, 11, 15, 18, 26, 38, 42, 80 GHz E-band) from NE Frequency (MHz) or ODU frequency ranges.

### Multi-Vendor Congestion & Capacity Analytics
- **Huawei Congestion Excel** – parses BW utilization (%), BW kbps throughput, drop (%), and congestion ranges (`[00%-70%]`, `[70%-80%]`, `[80%-90%]`, `[90%-100%]`).
- **Nokia NFM-P Congestion Excel** – parses Max BW utilization, throughput (Mbps), and congestion count metrics to compute accurate drop percentages.
- **NA & No Traffic Handling** – links with "NA" in congestion metrics (BW utilization, throughput, drop) are classified as **"No traffic recorded"** and styled with distinctive grey indicators in range sections, charts, and table views.
- **Zero-Congestion Defaults** – links present in report tables without matching congestion records automatically receive baseline 0% utilization defaults and are included in all Wilaya analytics and filters.
- **Congestion Summary & KPI Cards** – instant overview of link counts across all utilization bands (including No Traffic) and congested totals.

### Wilaya & Regional Distribution Analytics
- **Site Code Mapping** – automatically derives Wilayas from link and site names using Algerian regional site codes (`O` for West, `A` for Center, `C` for East + 2-digit Wilaya number) mapped via `Wilayas.csv`.
- **Region & Multi-Wilaya Filtering** – filter links seamlessly by Region (West, Center, East) and check/select multiple Wilayas simultaneously with an interactive searchable multi-select dropdown, live counts, and Select All / Clear actions.
- **Interactive Wilaya Distribution Chart** – visual stacked bar chart displaying congestion distribution per Wilaya, sortable by total links, total congestion, or alphabetically.

### Dual Display Modes: Card View & List/Table View
- **Card View** – visually rich cards displaying:
  - Source/Sink NE, Boards, Levels, Tx/Rx Power
  - Equipment Information, Wilaya, and Link Protection (`1+0`, `2+0`, etc.)
  - **Station Types** with dynamic **TX high** (red ▲) and **TX low** (blue ▼) indicators
  - NE Frequency (MHz), Radio Mode, PLA/Port info
  - Congestion KPI metrics
- **List / Table View** – high-density structured table view allowing rapid scanning of all links, complete with sortable parameters and expandable accordion rows to inspect full RF details and OTA layers.

### OTA Frequency Layer & Upgrade/Downgrade Path Analysis
- Built-in duplex channel plans loaded from `Frequencies_OTA.csv` across all frequency bands.
- **Current Link** – highlights the active frequency couple used by the link.
- **Occupied + Downgradeable** – identifies and highlights constituent lower channel spacing (CS) channels occupied by the link that can serve as downgrade paths.
- **Upgrade Destination** – highlights compatible higher CS channels for capacity expansion.
- **OTA Mismatch Warnings** – flags discrepancies between reported MLR channel spacing and OTA channel raster plans.

### MW Backhaul Design Studio (Alpha)
A dedicated **Backhaul design** workspace tab for planning new microwave links, hardware upgrades and software-only upgrades. It is decision-support only — all RF validation (link budget, rain fade, RSL, fade margin, availability) remains in Pathloss.

- **New link / hardware design** – preliminary common-band candidates use `Frequencies_OTA.csv`, endpoint coordination, available compatibility rules, estimated capacity fit and reference antenna reach. Distance alone does not prefer higher frequency. E-band is not recommended as a standalone link; when needed for capacity it is planned as the E-band member of SDB alongside a common-band fallback.
- **Equipment database** – Huawei ODUs (XMC-2, XMC-3, XMC-3E, XMC-5D, XMC-5D Pro), IF boards (ISV 3, ISM 6, ISM 8, ISM 10), E-band identifiers (MXUF4, MXXI4B, MXXI5E, MXUG4) and Nokia radios (MPT-HC, MPT-HLS, MPT-HQAM, MPT-MC, UBT-m, UBT-T) with confidence levels (VERIFIED / VERIFIED_WITH_CONDITIONS / COMPANY_DATA / ASSUMPTION / REQUIRES_VERIFICATION / NOT_SUPPORTED). Nothing is invented: unknown capabilities are flagged for verification.
- **Capacity engine** – theoretical per-carrier / aggregate / planning capacities from channel spacing × spectral efficiency × efficiency, with explicit notes (1+1 protection does not add capacity, XPIC/CA are conditional, UBT-m is single-carrier E-band, UBT-T carrier mode is set at commissioning).
- **Compatibility checks** – Djezzy frequency-plan CS check, ODU + IF-board + operating-mode rules, Nokia frequency-family / CS / modulation / endpoint checks, modulation ceilings and carrier-aggregation rules, aggregated into GREEN / AMBER / RED / GREY statuses.
- **Frequency coordination** – optional Site A / opposite-site entry shows the frequencies and channel spacing already loaded at those sites and warns when a selected duplex pair is already in use on a shared endpoint; adjacent-channel review is left to the engineer.
- **Traffic classes & 5G** – Terminal (450 Mbit/s), Medium (1 Gbit/s), High (2–4 Gbit/s) reference tiers; 5G sites get a busy-hour forecast reminder (no fixed multiplier assumed); non-terminal/aggregation sites are warned to check the whole path's usage.
- **Higher-capacity guidance** – for targets above 1 Gbit/s the studio suggests wider channel spacing, carrier aggregation on a second frequency, or SDB with E-band as an added member and a common-band fallback. It does not recommend E-band-only operation based on hop distance.
- **E-band / SDB planning status** — New Link Design can select an OTA E-band raster pair or a conditional SDB candidate with separate common/E-band endpoints, capacity attestations, platform/aggregation/QoS checks and fallback comparison. An OTA raster row is not a site allocation, and planner attestations do not replace vendor validation. Exact SDB compatibility and member RF feasibility remain `REQUIRES_VERIFICATION`; see [Backhaul engineering notes](BACKHAUL_ENGINEERING_NOTES.md).
- **Design scenarios** – new site/link (new antennas and equipment), same-antenna hot swap, or new-link hardware upgrade; an existing-link selector pre-fills the design from the loaded inventory.
- **Hardware upgrade sub-tab** – pick an inventoried link, compare current vs proposed radio/board/ODU, band, CS, duplex channel, modulation, radio configuration and antenna diameters, with a compatibility alert and a generated hardware upgrade plan.
- **Software upgrade sub-tab** – pick an inventoried link, choose only the CS / duplex channels / modulations available in its parsed OTA upgrade plan, review current vs planned configuration, frequency-reuse conflicts with adjacent links, and a compatibility review. The **Generate the Work Order** button is intentionally disabled (grey) until the work-order phase is implemented.

### Search, Filter & Multi-Sheet Excel Export
- Search by Link Name, Site Code, or NE Name.
- Filter by Region, Multiple Wilayas (multi-select checkable list), Vendor (Huawei, Nokia), Frequency Band, Link Type (PLA/Port), and Congestion Range.
- Sort by BW Utilization, Drop (%), Link Name (A-Z / Z-A), or Congestion Range.
- **Export to Excel** – exports formatted multi-vendor merged data (with Wilaya, Protection, Vendor, and RF metrics) and Congestion Summary sheets to `.xlsx`.

### UI & Aesthetics
- **Header Actions & Direct Upload Buttons** – 5 direct upload buttons in the top header (`Huawei MLR`, `Huawei Congestion`, `Nokia Links`, `Nokia Congestion`, `GNE workbook`) alongside theme toggle and Excel export.
- **Full-Screen Upload Loader** – a full-screen loading overlay is shown whenever a report (MLR, Huawei/Nokia congestion, Nokia Link Table or GNE workbook) is uploaded, with a per-file status message; concurrent uploads are handled safely.
- **Space-Optimized Collapsible Dropzones** – upload dropzone cards automatically collapse once reports are loaded with a one-click "Re-upload Reports" toggle to maximize dashboard viewing area.
- **Compact Search & Filter Explorer** – space-optimized search bar with live autocomplete, multi-Wilaya selector, vendor filters, and quick reset.
- **Dark / Light Mode Toggle** with persistent user preference.
- Modern responsive layout with smooth transitions and status chips.
- Signature header and footer.

## Installation

Create and activate a virtual environment before installing dependencies. The project requires Python 3.10 or newer.

### Windows PowerShell

```bash
python -m venv .venv
.\.venv\Scripts\Activate.ps1
python -m pip install --upgrade pip
python -m pip install -r requirements.txt
python app.py
```

### Windows Command Prompt

```bat
python -m venv .venv
.venv\Scripts\activate.bat
python -m pip install --upgrade pip
python -m pip install -r requirements.txt
python app.py
```

### macOS/Linux

```bash
python3 -m venv .venv
source .venv/bin/activate
python -m pip install --upgrade pip
python -m pip install -r requirements.txt
python app.py
```

Open `http://localhost:41007` in your browser.

### Running Tests

To run the automated unit test suite:

```bash
pytest
```

## Project Structure

```
microwave-link-analyzer/
├── app.py                      # Flask application and REST routes (incl. /alpha/frequency-plan)
├── parser.py                   # Parsing logic (Huawei MLR, Nokia Link Table, Congestion, OTA plans)
├── Frequencies_OTA.csv         # OTA frequency raster database
├── Wilayas.csv                 # Algerian Wilayas and regional site codes
├── requirements.txt            # Python package dependencies
├── test_freq_analysis.py       # Pytest unit tests suite
├── test_alpha_design.py        # Alpha Backhaul Design Studio tests
├── README.md                   # Project documentation
├── templates/
│   └── index.html              # Dashboard HTML template (incl. Backhaul design tab)
└── static/
    ├── css/
    │   └── style.css           # Modern styles, Card/Table views, Dark mode
    └── js/
        ├── app.js              # Interactive UI, charts, OTA visualization, filtering
        ├── backhaul_data.js    # Alpha equipment database, capacity engine, compatibility rules
        └── backhaul.js         # Alpha Backhaul Design Studio logic (design / hardware / software)
```

## Author

**Abderrahmane BENHALIMA**  
BH & Core Transport Planning Engineer  
📞 +213 770 90 01 29  
✉️ Abderrahmane.BENHALI@djezzy.dz
