# Microwave Link Analyzer — Djezzy Edition

A Flask web application for analyzing Huawei Microwave Link Report CSV files and Congestion Excel files, with a modern card‑based UI, red & white theme, and your signature.

## Features

- **Upload MLR CSV** – parse microwave link details (skips first 11 lines).
- **Correct short MLR names** – when `Link Name` has fewer than 5 characters, build it as `Source NE Name`-`Sink NE Name` after removing spaces from both endpoint names.
- **Upload Congestion Excel** – parse BW utilization, drop, and range statistics.
- **Merge Data** – automatically match links by name to show utilization and drop info.
- **Frequency Inference** – if the frequency (GHz) field is missing or set to `/` or `0`, the app automatically infers the frequency band from the **NE Frequency (MHz)** column using the ranges you specified.
- **Card View** – each link shows:
  - Source/Sink NE, Board, Level, Tx/Rx Power
  - **Equipment Information** (Source & Sink)
  - **Station Type** (Source & Sink) – **TX high** appears in **red ▲**, **TX low** in **blue ▼** for instant identification
  - **NE Frequency (MHz)** (Source & Sink)
  - **XPIC Polarization** (Source & Sink)
  - Radio Mode, PLA/Port type, PLA ID
  - Congestion metrics (BW Utilization %, BW kbps, Drop %, Rang)
- **Frequency Filtering** – filter links by any of the supported bands: **7, 15, 18, 26, 38, 42, 81 GHz (E-band)**.
- **Congestion Summary** – displays counts for all four ranges: **00%-70%**, **70%-80%**, **80%-90%**, **90%-100%**, and total congested.
- **Filter by Wilaya** – select a governorate to view links from that region only.
- **Filter by congestion range** – `[00%-70%]`, `[70%-80%]`, `[80%-90%]`, `[90%-100%]`.
- **Sort links** by BW Utilization, Drop, Link Name, or Rang.
- **Search & Filters** – by name, frequency band, type (PLA/Port).
- **Export to Excel** – export all merged data (including all fields) to a formatted Excel file with two sheets: `Merged Data` and `Congestion Summary`.
- **Dark / Light Mode** – toggle with one click.
- **Signature** – displayed in header and footer.

## Installation

Create and activate a virtual environment before installing the dependencies.
The project is tested with Python 3.14 on Windows. Use Python 3.10 or newer.

### Windows PowerShell

```bash
python -m venv .venv
.\.venv\Scripts\Activate.ps1
python -m pip install --upgrade pip
python -m pip install -r requirements.txt
python app.py
```

If PowerShell blocks script execution, activate the environment from Command Prompt instead:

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

When the environment is active, your terminal prompt should include `(.venv)`. To leave it, run:

```bash
deactivate
```

Open `http://localhost:5000` in your browser.

### Verify the installation

With the virtual environment activated, run:

```bash
python -c "import flask, pandas, openpyxl; print('Dependencies OK')"
```

Then open the local URL, upload one MLR CSV report and one congestion Excel report,
and use **Export Excel** to create the merged workbook.

## Project Structure

```
microwave-link-analyzer/
├── app.py
├── parser.py
├── requirements.txt
├── README.md
├── templates/
│   └── index.html
└── static/
    ├── css/
    │   └── style.css
    └── js/
        └── app.js
```

## Author

**Abderrahmane BENHALIMA**
BH & Core Transport Planning Engineer
📞 +213 770 90 01 29
✉️ Abderrahmane.BENHALI@djezzy.dz

# microwave-link-analyzer
# microwave-link-analyzer
