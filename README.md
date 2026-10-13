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

### Search, Filter & Multi-Sheet Excel Export
- Search by Link Name, Site Code, or NE Name.
- Filter by Region, Multiple Wilayas (multi-select checkable list), Vendor (Huawei, Nokia), Frequency Band, Link Type (PLA/Port), and Congestion Range.
- Sort by BW Utilization, Drop (%), Link Name (A-Z / Z-A), or Congestion Range.
- **Export to Excel** – exports formatted multi-vendor merged data (with Wilaya, Protection, Vendor, and RF metrics) and Congestion Summary sheets to `.xlsx`.

### UI & Aesthetics
- **Header Actions & Direct Upload Buttons** – 4 direct upload buttons in the top header (`Huawei MLR`, `Huawei Congestion`, `Nokia Links`, `Nokia Congestion`) alongside theme toggle and Excel export.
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
├── app.py                      # Flask application and REST routes
├── parser.py                   # Parsing logic (Huawei MLR, Nokia Link Table, Congestion, OTA plans)
├── Frequencies_OTA.csv         # OTA frequency raster database
├── Wilayas.csv                 # Algerian Wilayas and regional site codes
├── requirements.txt            # Python package dependencies
├── test_freq_analysis.py       # Pytest unit tests suite
├── README.md                   # Project documentation
├── templates/
│   └── index.html              # Dashboard HTML template
└── static/
    ├── css/
    │   └── style.css           # Modern styles, Card/Table views, Dark mode
    └── js/
        └── app.js              # Interactive UI, charts, OTA visualization, filtering
```

## Author

**Abderrahmane BENHALIMA**  
BH & Core Transport Planning Engineer  
📞 +213 770 90 01 29  
✉️ Abderrahmane.BENHALI@djezzy.dz
