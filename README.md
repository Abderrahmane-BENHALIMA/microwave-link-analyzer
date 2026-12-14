# Microwave Link Analyzer — Djezzy Edition

**Version:** 0.6.6-beta
**Status:** Beta — active development; not version 1.0.

The Microwave Link Analyzer is a Flask application for exploring microwave-link inventory, radio parameters, congestion, frequency plans, and microwave backhaul design. It accepts Huawei and Nokia exports and combines their data in a searchable dashboard, with optional route exploration and Excel export.

The frontend is delivered directly to the browser from pinned CDNs. It does not use a Node.js package install, local frontend dependency tree, or frontend build step. The Python backend and its requirements still need to be installed; browsers need internet access to retrieve the CDN assets.

## What the application does

### 1. Ingest Huawei and Nokia reports

- **Huawei MLR CSV** — reads link names, source and sink network elements and boards, level/capacity, reported and inferred frequencies, radio mode, Tx/Rx power, equipment, XPIC polarization, PLA/Port attributes, and protection data. Report metadata before the table header is skipped. Short link names can be reconstructed from their endpoints.
- **Nokia Link Table workbook** — reads Nokia link and sub-link records, sites, zone, frequency band, Tx/Rx frequency, ODU, radio capacity, channel spacing, interface type, modulation, and link configuration. Empty sub-links are ignored and duplicate variants are removed.
- **Huawei congestion workbook** — reads per-link utilization, throughput, drop, and congestion range from the report's `ALL` sheet. Five- and six-column layouts are supported. Missing drop/range values remain unknown; a link is classified as no-traffic only when both utilization and throughput are unavailable.
- **Nokia NFM-P congestion workbook** — finds the `NFM-P Link Table` header, reads utilization and throughput, and calculates drop percentage from congestion counts when available.
- **GNE In Service workbook** — reads in-service GNE records and site codes for route searches; planned-site data is not treated as active GNE inventory.
- Uploads are available from the **Data & uploads** workspace. Upload validation and parser errors are returned to the user.

### 2. Explore link inventory

- Search links by name, site code, or network-element name.
- Filter by vendor, frequency band, link type, region, multiple Wilayas, and congestion range.
- Keep the search field prominent; less-used filters are grouped under **More filters**, while active filter pills remain visible.
- Sort by utilization, drop, link name, or congestion range.
- Switch between detailed **Cards** and compact **Table** views.
- The table keeps each link on one row without horizontal scrolling at supported responsive widths. It includes radio mode and Tx/Rx power; endpoints are shown in the Link cell. Expand a row for detailed source/sink RF data and OTA frequency layers.
- Receive-power readings are color-coded by signal level; Huawei and Nokia labels use distinct vendor colors.
- Congestion states distinguish measured utilization, recorded no-traffic reports, missing matching reports, and unavailable utilization. Missing data is not displayed as zero.

### 3. Review dashboard analytics

- **Frequency distribution** chart summarizes the frequency-band mix in the loaded inventory.
- **Congestion summary** shows counts for no traffic, utilization bands, unmatched reports, unavailable utilization, and total congested links, alongside a bar chart.
- **Wilaya congestion distribution** compares congestion ranges by Wilaya. It can be sorted by link count, congestion, or name, and filtered by region/Wilaya.
- The Wilaya distribution's region, vendor, and Wilaya filters share the dashboard's active dataset, updating the overview KPIs, frequency distribution, congestion summary, and link results together.
- Overview KPIs summarize total links, frequency bands, PLA/Port types, and links at or above the congestion threshold.
- A live, collapsible **Data readiness** panel tracks link inventory and capacity reports, marks GNE inventory as optional for route exploration, and collapses after both core sources are loaded.

### 4. Trace routes to GNEs

The **GNE routes** workspace traces available inventory links from a selected site to reachable in-service GNEs. It shows shortest paths, preserves parallel circuits as separate links, and reports link direction, receive-power readings, frequency, protection, and available congestion. Route results can be ranked using measured utilization; links without measurements remain distinct from measured zero utilization.

The route API uses short-lived in-memory sessions keyed by opaque tokens. These sessions expire after one hour and are bounded in number.

### 5. Inspect OTA channel plans

`Frequencies_OTA.csv` supplies the duplex channel rasters used by the analyzer and the design workspace. The link details can show:

- The matched current duplex channel and channel spacing.
- Compatible higher-spacing upgrade channels.
- Lower-spacing constituent/downgrade channels.
- Warnings when the reported radio spacing does not match the OTA raster.

Frequency values may be resolved from NE-reported MHz values or ODU frequency ranges where the report omits one side. OTA inference is a planning aid and should be checked against the source report and engineering records.

### 6. Backhaul Design Studio

The **Backhaul Design Studio** is a planning workspace for new microwave links, hardware swaps, and software-only upgrades. Its **Alpha** label indicates that this feature is still under testing.

- Clickable, color-coded workflow steps guide new-link and hardware-upgrade planning and jump directly to the relevant controls; completion states update as required inputs are selected.
- Radio configuration and specialist upgrade settings stay collapsed until requested; workflow steps open the relevant settings when selected.
- New-link planning starts with site code, hop distance, traffic/capacity, optional opposite site, and vendor. Recommendations prefill supported band, channel spacing, channel (when inventory allows), and mapped Huawei radio; manual radio changes are preserved until the user restores the automatic profile.
- The new-link ranking uses the opposite site's most-used band as a preference and favors higher practical common bands on shorter hops. Antenna guidance chooses the smallest listed reference size that covers the entered distance. These are company planning heuristics, not RF feasibility checks; Huawei 42 GHz is offered for manual review only.
- The supplied antenna attenuation values and fixed 0.5 dB connector allowance are shown as a single TX-path allowance where an exact frequency/antenna combination exists. XMC-5D/Pro and E-band use connector-only allowance; missing table combinations are not interpolated.
- Hardware upgrade links can be searched by link name, site, vendor, or band. The proposal shows a live compatibility status and can be reset to the link's reported settings as a starting point.
- Candidate bands and duplex channels from the OTA plan, endpoint frequency coordination, and capacity-fit guidance.
- A local equipment/rules database for selected Huawei and Nokia radios, ODUs, IF boards, modulation modes, and channel-spacing compatibility.
- Capacity estimates and checks for radio configuration, protection, XPIC, carrier aggregation, and supported operating modes.
- Hardware upgrade comparisons for current versus proposed equipment, radio configuration, band, channel spacing, frequency, modulation, and antenna sizes.
- Software-upgrade planner recommendations rank up to three capacity-seeking radio profiles from each link's OTA channel plan and modulation modes observed in the loaded inventory. Known frequency conflicts and configurations explicitly marked unsupported are excluded; the operator reviews and applies a candidate.
- These are radio-configuration candidates, not firmware/software-release recommendations. The imported inventory does not establish installed software versions, feature licenses, or a full vendor release-compatibility matrix.
- Conditional E-band / SDB planning with common-band fallback comparisons and explicit verification requirements.
- Traffic reference tiers and reminders for checking busy-hour demand and the entire transport path.

**Engineering limitation:** While the Backhaul Design Studio is in Alpha testing, its recommendations are decision-support only. They are not a link budget or vendor compatibility approval. The TX-path allowance is not a received signal level or total link loss, and its per-end versus link-total scope must be confirmed. Validate path loss, antenna alignment, rain fade, RSL, fade margin, availability, channel coordination, and site feasibility using the appropriate engineering tools (including Pathloss). Unknown or conditional rules are flagged for verification. See [Backhaul engineering notes](BACKHAUL_ENGINEERING_NOTES.md).

**Vendor reference checks:** Huawei's public XMC-5D Pro example describes a specific 23 GHz, 4+0, four-channel 112 MHz deployment; it must not be generalized to other bands or equipment. Nokia's Wavence documentation provides a product-family/release-specific software upgrade workflow. Use current product and release documentation for the exact installed hardware and software.

- [Huawei RTN XMC product support and upgrade documentation](https://support.huawei.com/enterprise/en/transmission-network/rtn-xmc-pid-16321)
- [Huawei XMC-5D Pro 4CA deployment example](https://www.huawei.com/en/news/2023/9/ultrawideband-microwaves-2t2r)
- [Nokia Wavence Device Support Guide, NSP Release 26.4](https://documentation.nokia.com/nsp/26-4/Wavence_Device_Support_Guide/Wavence_Device_Support_Guide_Issue_1.pdf)

### 7. Export and local workspace

- Export merged link/congestion information and available congestion summaries to a formatted `.xlsx` workbook.
- Light/dark theme preference is retained by the browser.
- Uploaded source files can be retained in browser IndexedDB for workspace restoration. The files are still sent to the Flask backend when parsed; browser storage is not a substitute for secure file handling.
- The Flask app limits individual uploads to 16 MiB.

## Technology

- **Backend:** Python, Flask, pandas, openpyxl.
- **Frontend:** HTML, CSS, vanilla JavaScript, and Vue 3 for the link table.
- **Browser libraries via pinned CDN:** Bootstrap, Chart.js, SheetJS, Font Awesome, Vue, and html2canvas.
- **No frontend installation/build:** no npm, bundler, or generated frontend assets are required. An internet connection is needed for CDN resources.

## Run locally

Python 3.10 or newer is required.

### Windows PowerShell

```powershell
python -m venv .venv
.\.venv\Scripts\Activate.ps1
python -m pip install --upgrade pip
python -m pip install -r requirements.txt
python app.py
```

### Windows Command Prompt

```bat
python -m venv .venv
.\.venv\Scripts\activate.bat
python -m pip install --upgrade pip
python -m pip install -r requirements.txt
python app.py
```

### macOS/Linux

```bash
python3 -m venv .venv
source .venv/bin/activate
python -m pip install --upgrade pip
python app.py
```

Open [http://localhost:41007](http://localhost:41007). For deployment, use a production WSGI server such as Gunicorn rather than Flask's development server.

## Tests

Run the Python tests with:

```bash
python -m pytest
```

The suite covers CSV/Excel parsing, frequency resolution and OTA matching, congestion semantics, GNE route discovery, app endpoints, and Backhaul Design Studio rules. Some integration tests use report workbooks under `Links and congs`; provide the required report fixtures when running those tests in a clean checkout.

## Project files

```text
app.py                         Flask app, upload/route/export endpoints, version
parser.py                      Huawei/Nokia parsing, OTA plans, GNE route discovery
Frequencies_OTA.csv            Duplex channel-plan data
Wilayas.csv                    Wilaya names and site-code mapping
requirements.txt               Python backend dependencies
test_freq_analysis.py          Parser, route, and API tests
test_alpha_design.py           Backhaul Design Studio rule tests
BACKHAUL_ENGINEERING_NOTES.md  Backhaul Design Studio assumptions and limitations
templates/index.html           Dashboard markup and pinned CDN references
static/css/style.css           Responsive dashboard, table, and theme styles
static/js/app.js               Uploads, filtering, analytics, export, and routes
static/js/link_table.js        Vue-based expandable link table
static/js/backhaul_data.js     Backhaul equipment data, capacity, and compatibility rules
static/js/backhaul.js          Backhaul Design Studio and upgrade workspace
```

## Beta status

This application is currently **0.6.6-beta**. It remains a beta release; the `1.0` release has not been declared. The **Backhaul Design Studio** has a separate **Alpha** status to show that the feature is still under testing. Its output requires engineering verification before it is used for deployment decisions.

## Author

**Abderrahmane BENHALIMA**  
BH & Core Transport Planning Engineer  
+213 770 90 01 29
Abderrahmane.BENHALI@djezzy.dz
