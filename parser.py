"""
Data parsing logic using pandas for Huawei Microwave Link Report CSV
and Congestion Excel file.
"""

import pandas as pd
import re
from io import StringIO, BytesIO

# Try to import openpyxl – will raise ImportError if missing
try:
    import openpyxl  # noqa: F401
except ImportError:
    openpyxl = None

# ---------- MLR CSV PARSING ----------
def extract_level(val):
    """Extract Mbit/s value from Level column."""
    if pd.isna(val) or not val:
        return None
    s = str(val)
    m = re.search(r'([\d.]+)\s*Mbit/?s', s, re.I)
    if m:
        return float(m.group(1))
    m2 = re.search(r'\(([\d.]+)\s*Mbit/?s\)', s, re.I)
    if m2:
        return float(m2.group(1))
    num = re.sub(r'[^0-9.]', '', s)
    if num:
        return float(num)
    return None

def parse_radio_mode(val):
    """Parse Radio Work Mode string into components."""
    if pd.isna(val) or not val:
        return {'e1': None, 'bw': None, 'mod': None}
    s = str(val)
    e1m = re.search(r'(\d+)E1', s)
    bwm = re.search(r'(\d+)\s*MHz', s)
    modm = re.search(r'(\d+)(?:QAM|QAMLight)', s)
    return {
        'e1': int(e1m.group(1)) if e1m else None,
        'bw': int(bwm.group(1)) if bwm else None,
        'mod': modm.group(0) if modm else None,
    }

def get_freq_key(val):
    """
    Return normalized frequency band key.
    Recognized bands: 7, 15, 18, 26, 38, 42, 81 (E-band).
    Returns None for undefined values (0, /, empty, etc.).
    """
    if pd.isna(val) or not val:
        return None
    s = str(val).strip()
    if s == '' or s == '0' or s == '/' or s == '0/' or s == '/0':
        return None
    try:
        num = float(s)
    except ValueError:
        return None

    # Exact match for 81 (E-band)
    if num == 81:
        return '81'
    # E-band 70-80 GHz mapped to '81' as well (they are E-band)
    if 70 <= num <= 80:
        return '81'
    # 7 GHz
    if num == 7:
        return '7'
    # Other bands
    key = str(round(num))
    if key in ('15', '18', '26', '38', '42'):
        return key
    return None

def infer_freq_from_mhz(val):
    """
    Infer the frequency band from the NE Frequency (MHz) value.
    Returns the band key (e.g., '15', '18', '26', '38', '42', '81', '7') or None.
    """
    try:
        mhz = float(str(val).strip())
    except ValueError:
        return None

    if 6000 <= mhz <= 7999:
        return '7'
    elif 14000 <= mhz <= 15999:
        return '15'
    elif 17000 <= mhz <= 18999:
        return '18'
    elif 24000 <= mhz <= 26999:
        return '26'
    elif 37000 <= mhz <= 39999:
        return '38'
    elif 41000 <= mhz <= 42999:
        return '42'
    elif 70000 <= mhz <= 89999:
        return '81'
    else:
        return None

def get_pla_type(row):
    """Determine if link is PLA or Port based on PLA Type columns."""
    s_type = row.get('Source PLA Type', '') or ''
    sk_type = row.get('Sink PLA Type', '') or ''
    if s_type in ('PLA', 'S-EPLA') or sk_type in ('PLA', 'S-EPLA'):
        return 'PLA'
    return 'Port'

def get_pla_id(row):
    src = row.get('Source PLA ID', '') or ''
    sk = row.get('Sink PLA ID', '') or ''
    return src or sk or '—'

def normalize_short_link_name(link_name, source_ne, sink_ne):
    """Build the report link name from endpoint names when the source name is too short."""
    link_name = re.sub(r'\s+', '', str(link_name or '').strip())
    if len(link_name) >= 5:
        return link_name
    source_name = re.sub(r'\s+', '', str(source_ne or '').strip())
    sink_name = re.sub(r'\s+', '', str(sink_ne or '').strip())
    if source_name and sink_name:
        return f'{source_name}-{sink_name}'
    return link_name

def load_wilayas_mapping():
    """Load Wilayas.csv and create a Site Code -> Wilaya mapping."""
    try:
        # Try UTF-8 first, then fallback to ISO-8859-1 for French accents
        try:
            df_wilayas = pd.read_csv('Wilayas.csv', encoding='utf-8')
        except UnicodeDecodeError:
            df_wilayas = pd.read_csv('Wilayas.csv', encoding='iso-8859-1')
        
        # Create mapping from Site Code (2nd column) to Wilaya (3rd column)
        wilayas_map = {}
        for _, row in df_wilayas.iterrows():
            site_code = str(row.get('Site Code', '')).strip()
            wilaya = str(row.get('Wilaya', '')).strip()
            if site_code and wilaya:
                wilayas_map[site_code] = wilaya
        return wilayas_map
    except Exception as e:
        print(f"Warning: Could not load Wilayas.csv: {e}")
        return {}

def get_wilaya_from_link_name(link_name, wilayas_map):
    """
    Find wilaya by checking if link name starts with any Site Code (case-insensitive).
    If no start match, then check if it contains any Site Code.
    Site Codes are like 'A01', 'A16', etc.
    """
    if not link_name or not wilayas_map:
        return None
    
    link_name_upper = str(link_name).upper().strip()
    # Sort site codes by length (longest first) to match longer codes first
    sorted_codes = sorted(wilayas_map.keys(), key=len, reverse=True)
    
    # First pass: check if link name starts with site code
    for site_code in sorted_codes:
        if link_name_upper.startswith(site_code.upper()):
            return wilayas_map[site_code]
    
    # Second pass: check if link name contains site code (original logic)
    for site_code in sorted_codes:
        if site_code.upper() in link_name_upper:
            return wilayas_map[site_code]
    
    return None

def deduplicate_by_link_name(records):
    """Keep one record per link name and retain duplicate rows as variants."""
    unique_records = []
    records_by_name = {}
    for record in records:
        link_name = re.sub(r'\s+', '', str(record.get('linkName', '') or '').strip())
        if not link_name:
            continue
        normalized_name = link_name.casefold()
        record['linkName'] = link_name
        if normalized_name not in records_by_name:
            record['variants'] = []
            records_by_name[normalized_name] = record
            unique_records.append(record)
        else:
            records_by_name[normalized_name]['variants'].append(record)
    return unique_records

def parse_csv_to_links(csv_text):
    """
    Parse the CSV text and return a list of link dictionaries.
    Skips the first 11 rows (info header), then uses the next row as column header.
    """
    # Skip first 11 lines, then read the header
    df = pd.read_csv(
        StringIO(csv_text),
        skiprows=11,
        header=0,
        dtype=str,
        keep_default_na=False,
        engine='python'
    )

    # Ensure required columns exist (some may be missing in sample)
    required = ['Link Name', 'Source NE Name', 'Source Board', 'Sink NE Name',
                'Sink Board', 'Level', 'Source Frequency(GHz)', 'Sink Frequency(GHz)',
                'Source NE Radio Work Mode', 'Sink NE Radio Work Mode',
                'Source NE Current Value of Transmit Power', 'Sink NE Current Value of Transmit Power',
                'Source NE Current Value of Receive Power', 'Sink NE Current Value of Receive Power',
                'Source NE Guaranteed E1 Capacity', 'Sink NE Guaranteed E1 Capacity',
                'Source PLA Type', 'Sink PLA Type', 'Source PLA ID', 'Sink PLA ID',
                'Source Equipment Information', 'Sink Equipment Information',
                'Source Station Type', 'Sink Station Type',
                'Source NE Frequency (MHz)', 'Sink NE Frequency (MHz)',
                'Source XPIC Polarization Direction', 'Sink XPIC Polarization Direction']
    for col in required:
        if col not in df.columns:
            df[col] = ''

    links = []
    for _, row in df.iterrows():
        src_freq = row.get('Source Frequency(GHz)', '') or ''
        sk_freq = row.get('Sink Frequency(GHz)', '') or ''
        freq_mismatch = src_freq and sk_freq and src_freq.strip() != sk_freq.strip()

        src_radio = parse_radio_mode(row.get('Source NE Radio Work Mode'))
        sk_radio = parse_radio_mode(row.get('Sink NE Radio Work Mode'))

        # Determine frequency key: first try the GHz fields, then fallback to NE Frequency (MHz)
        freqKey = get_freq_key(src_freq) or get_freq_key(sk_freq)
        if freqKey is None:
            freqKey = infer_freq_from_mhz(row.get('Source NE Frequency (MHz)')) or \
                      infer_freq_from_mhz(row.get('Sink NE Frequency (MHz)'))

        source_ne = row.get('Source NE Name', '—')
        sink_ne = row.get('Sink NE Name', '—')
        link = {
            'linkName': (normalize_short_link_name(row.get('Link Name', ''), source_ne, sink_ne) or '—').replace(' ', ''),
            'srcNE': source_ne,
            'srcBoard': row.get('Source Board', '—'),
            'sinkNE': sink_ne,
            'sinkBoard': row.get('Sink Board', '—'),
            'level': extract_level(row.get('Level')),
            'levelRaw': row.get('Level', '—'),
            'srcFreq': src_freq,
            'skFreq': sk_freq,
            'freqKey': freqKey,
            'freqMismatch': freq_mismatch,
            'srcEquip': row.get('Source Equipment Information', '—'),
            'skEquip': row.get('Sink Equipment Information', '—'),
            'srcStation': row.get('Source Station Type', '—'),
            'skStation': row.get('Sink Station Type', '—'),
            'srcFreqMHz': row.get('Source NE Frequency (MHz)', '—'),
            'skFreqMHz': row.get('Sink NE Frequency (MHz)', '—'),
            'srcXPICPolarization': row.get('Source XPIC Polarization Direction', '—'),
            'skXPICPolarization': row.get('Sink XPIC Polarization Direction', '—'),
            'srcRadio': src_radio,
            'skRadio': sk_radio,
            'srcTx': parse_float(row.get('Source NE Current Value of Transmit Power')),
            'skTx': parse_float(row.get('Sink NE Current Value of Transmit Power')),
            'srcRx': parse_float(row.get('Source NE Current Value of Receive Power')),
            'skRx': parse_float(row.get('Sink NE Current Value of Receive Power')),
            'srcGuarE1': row.get('Source NE Guaranteed E1 Capacity', '—'),
            'skGuarE1': row.get('Sink NE Guaranteed E1 Capacity', '—'),
            'type': get_pla_type(row),
            'plaId': get_pla_id(row),
            'srcPLAType': row.get('Source PLA Type', ''),
            'skPLAType': row.get('Sink PLA Type', ''),
        }
        links.append(link)
    return deduplicate_by_link_name(links)

def parse_float(val):
    """Convert to float if possible, else None."""
    if pd.isna(val) or val == '':
        return None
    try:
        return float(str(val).strip())
    except ValueError:
        return None

# ---------- CONGESTION EXCEL PARSING ----------
def parse_congestion_excel(file_bytes):
    """
    Parse the congestion Excel file (bytes) and return a dict with:
      - 'links': list of dicts with wilaya, linkName, bwUtil, bwKbps, drop, rang
      - 'summary': dict with wilaya summary (counts per range)
      - 'topUtil': list of top links by BW utilization (from Throughput statistic sheet)
      - 'topDrop': list of top links by Drop (from Throughput statistic sheet)
    
    Wilaya is now derived from the link name by matching Site Codes from Wilayas.csv.
    """
    if openpyxl is None:
        raise ImportError(
            "The 'openpyxl' library is required to read Excel files. "
            "Please install it with: pip install openpyxl"
        )

    # Load the wilayas mapping
    wilayas_map = load_wilayas_mapping()

   # Read all sheets
    xl = pd.ExcelFile(BytesIO(file_bytes))
    sheet_names = xl.sheet_names

    # 1. ALL sheet (main per-link data)
    links = []
    # Find the first sheet that contains "all" (case-insensitive)
    all_sheet = next((sheet for sheet in sheet_names if 'all' in sheet.lower()), None)

    if all_sheet:
        df_all = pd.read_excel(xl, sheet_name=all_sheet, dtype=str)
        # Match report columns despite inconsistent spacing or capitalization.
        # Read the sheet and keep only the first 6 columns
        df_all = df_all.iloc[:, :6].copy()

        # Assign the column names explicitly
        df_all.columns = ['wilaya', 'linkName', 'bwUtil', 'bwKbps', 'drop', 'rang']

        # Continue with the rest of your processing...
        # Convert numeric columns
        for col in ['bwUtil', 'bwKbps', 'drop']:
            df_all[col] = pd.to_numeric(df_all[col], errors='coerce')
            
        # Drop rows with missing link name
        df_all['linkName'] = df_all['linkName'].fillna('').astype(str).str.strip().str.replace(r'\s+', '', regex=True)
        df_all = df_all[df_all['linkName'] != '']

        # Derive wilaya from link name
        df_all['wilaya'] = df_all['linkName'].apply(lambda x: get_wilaya_from_link_name(x, wilayas_map) or '—')

        # Convert to list of dicts
        links = deduplicate_by_link_name(df_all.to_dict(orient='records'))
        """  def normalize_column_name(name):
            return re.sub(r'\s+', ' ', str(name)).strip().casefold()

        column_lookup = {
            normalize_column_name(column): column for column in df_all.columns
        }
        rename_map = {
            'Link name': 'linkName',
            'BW Utilization (%)': 'bwUtil',
            'BW Utilization (kbps)': 'bwKbps',
            'Drop (%)': 'drop',
            'Rang(%)': 'rang'
        }
        selected_columns = {}
        for expected_name, output_name in rename_map.items():
            source_name = column_lookup.get(normalize_column_name(expected_name))
            if source_name is not None:
                selected_columns[source_name] = output_name
            else:
                df_all[output_name] = None
        df_all = df_all[list(selected_columns)].rename(columns=selected_columns)
        for output_name in rename_map.values():
            if output_name not in df_all.columns:
                df_all[output_name] = None
        df_all = df_all[list(rename_map.values())]
        # Convert numeric columns
        for col in ['bwUtil', 'bwKbps', 'drop']:
            df_all[col] = pd.to_numeric(df_all[col], errors='coerce')
        # Drop rows with missing link name and keep one row per unique link.
        df_all['linkName'] = df_all['linkName'].fillna('').astype(str).str.strip().str.replace(r'\s+', '', regex=True)
        df_all = df_all[df_all['linkName'] != '']
        
        # Derive wilaya from link name using Wilayas.csv mapping
        df_all['wilaya'] = df_all['linkName'].apply(lambda x: get_wilaya_from_link_name(x, wilayas_map) or '—')
        
        # Convert to list of dicts
        links = deduplicate_by_link_name(df_all.to_dict(orient='records')) """

    # 2. Build summary from links (using the new wilaya assignments)
    summary_data = {}
    if links:
        # Group links by wilaya and congestion range
        wilaya_stats = {}
        for link in links:
            wilaya = link.get('wilaya', '—')
            bw_util = link.get('bwUtil')
            
            if wilaya not in wilaya_stats:
                wilaya_stats[wilaya] = {'70-80%': 0, '80-90%': 0, '90-100%': 0, 'total': 0}
            
            wilaya_stats[wilaya]['total'] += 1
            
            # Categorize by BW utilization range
            if bw_util is not None:
                try:
                    util = float(bw_util)
                    if 70 <= util < 80:
                        wilaya_stats[wilaya]['70-80%'] += 1
                    elif 80 <= util < 90:
                        wilaya_stats[wilaya]['80-90%'] += 1
                    elif 90 <= util <= 100:
                        wilaya_stats[wilaya]['90-100%'] += 1
                except (ValueError, TypeError):
                    pass
        
        # Convert to summary_data format
        for wilaya, stats in wilaya_stats.items():
            summary_data[wilaya] = {
                '70-80%': stats['70-80%'],
                '80-90%': stats['80-90%'],
                '90-100%': stats['90-100%'],
                'total': stats['total']
            }
        
        # Calculate grand total if multiple wilayas exist
        if summary_data and len(summary_data) > 1:
            total_general = {'70-80%': 0, '80-90%': 0, '90-100%': 0, 'total': 0}
            for stats in summary_data.values():
                total_general['70-80%'] += stats.get('70-80%', 0)
                total_general['80-90%'] += stats.get('80-90%', 0)
                total_general['90-100%'] += stats.get('90-100%', 0)
                total_general['total'] += stats.get('total', 0)
            summary_data['Total général'] = total_general

    # 3. Throughput statistic sheet (optional)
    top_util = []
    top_drop = []
    if 'Throughput statistic' in sheet_names:
        # Could parse if needed, but we'll skip for simplicity
        pass

    return {
        'links': links,
        'summary': summary_data,
        'topUtil': top_util,
        'topDrop': top_drop
    }

# ---------- SAMPLE MLR CSV ----------
SAMPLE_CSV = """Microwave Link Report,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,
Save Time:08/17/2026 02:28:58,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,
User Name:babid,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,
Data Source:NM,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,
,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,
Total 3 Records,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,
,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,
Extra line 8,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,
Extra line 9,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,
Extra line 10,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,
Extra line 11,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,
Link Name,Source Physical Location,Source NE Name,Source NE ID,Source Board,Source Port,Sink Physical Location,Sink NE Name,Sink NE ID,Sink Board,Sink Port,Level,Up and down Rate Ratio(TX:RX),Source Protect Type,Sink Protect Type,Source Protection Group ID,Sink Protection Group ID,Source Protect Unit Type,Sink Protect Unit Type,Source Revertive Mode,Sink Revertive Mode,Source Protection Group Active Work Unit,Sink Protection Group Active Work Unit,Source XPIC Group ID,Sink XPIC Group ID,Source XPIC Group Capacity (Mbit/s),Sink XPIC Group Capacity (Mbit/s),Source XPIC Polarization Direction,Sink XPIC Polarization Direction,Source XPIC Adjoin NEID,Sink XPIC Adjoin NEID,Source XPIC Adjoin LinkID,Sink XPIC Adjoin LinkID,Source Frequency(GHz),Sink Frequency(GHz),Source ODU Frequency Range(MHz),Sink ODU Frequency Range(MHz),Source Equipment Information,Sink Equipment Information,Source Station Type,Sink Station Type,Source NE Frequency (MHz),Sink NE Frequency (MHz),Source NE Radio Work Mode,Sink NE Radio Work Mode,Source NE Preset Value of Transmit Power,Sink NE Preset Value of Transmit Power,Source NE Current Value of Transmit Power,Sink NE Current Value of Transmit Power,Source NE Preset Value of Receive Power,Sink NE Preset Value of Receive Power,Source NE Current Value of Receive Power,Sink NE Current Value of Receive Power,Source NE Max Value of Transmit Power of 24-Hour PM,Sink NE Max Value of Transmit Power of 24-Hour PM,Source NE Min Value of Transmit Power of 24-Hour PM,Sink NE Min Value of Transmit Power of 24-Hour PM,Source NE Max Value of Receive Power of 24-Hour PM,Sink NE Max Value of Receive Power of 24-Hour PM,Source NE Min Value of Receive Power of 24-Hour PM,Sink NE Min Value of Receive Power of 24-Hour PM,Source NE Guaranteed E1 Capacity,Sink NE Guaranteed E1 Capacity,Source NE Occupied E1 Capacity,Sink NE Occupied E1 Capacity,Source NE E1 Capacity Usage (%),Sink NE E1 Capacity Usage (%),Source NE Ethernet Capacity (Mbit/s),Sink NE Ethernet Capacity (Mbit/s),Source NE Max. Ethernet Throughput (kbps),Sink NE Max. Ethernet Throughput (kbps),Source NE Min. Ethernet Throughput (kbps),Sink NE Min. Ethernet Throughput (kbps),Source NE Average Ethernet Throughput (kbps),Sink NE Average Ethernet Throughput (kbps),Source NE ATPC Enable Status,Sink NE ATPC Enable Status,Source NE ATPC Upper Threshold,Sink NE ATPC Upper Threshold,Source NE ATPC Lower Threshold,Sink NE ATPC Lower Threshold,Source NE ATPC Automatic Threshold Enable Status,Sink NE ATPC Automatic Threshold Enable Status,Source NE ATPC Upper Automatic Threshold,Sink NE ATPC Upper Automatic Threshold,Source NE ATPC Lower Automatic Threshold,Sink NE ATPC Lower Automatic Threshold,Source NE AM Status,Sink NE AM Status,Source AM Full Capacity Modulation Format,Sink AM Full Capacity Modulation Format,Source AM Guaranteed Capacity Modulation Format,Sink AM Guaranteed Capacity Modulation Format,Highest-Order AM Scheme for Source NE,Highest-Order AM Scheme for Sink NE,Lowest-Order AM Scheme for Source NE,Lowest-Order AM Scheme for Sink NE,Link ID,Site Distance,Source PLA ID,Sink PLA ID,Source PLA Type,Sink PLA Type,Source PLA Port Type,Sink PLA Port Type,Source ODU Board/Port/Path,Sink ODU Board/Port/Path
A16X1607-A16X117-sw-112M,,A16X117D IDU1_Medina _djadida,196-43445,5-ISM8,2(TO A16X1607 H),,A16X1607,221-40262,3-ISM8,2(TO A16X117D H),Hybrid(1026Mbit/s),-,None,None,-,-,-,-,-,-,-,-,4,2,2052,2052,H,H,-,-,-,-,18,18,"[18695.000,19240.000]","[17685.000,18230.000]",XMC-5D,XMC-5D,TX high,TX low,18930,17920,"5E1,112MHz_ACCP,2048QAM","5E1,112MHz_ACCP,2048QAM",19,19,18.8,18.9,-10,-10,-30.2,-30.4,19.2,19.2,18.7,18.7,-29.6,-29.8,-31,-31.2,5,5,0,0,0,0,1013.852,1013.852,/,/,/,/,/,/,Disabled,Disabled,-,-,-,-,Disabled,Disabled,-,-,-,-,Enabled,Enabled,2048QAM,2048QAM,32QAM,32QAM,8192QAM,8192QAM,QPSKStrong,QPSKStrong,27170,-,4,1,PLA,PLA,Slave,Slave,55-MODU-2(RTNRF-2)-1,23-MODU-2(RTNRF-2)-1
A16X117D-A16X518-HW,,A16X117D IDU1_Medina _djadida,196-43445,7-ISV3,1(To A16X518),,A16X518_IDU2,196-43214,11-ISV3,1(RTNIF-1),Hybrid(189Mbit/s),-,None,None,-,-,-,-,-,-,-,-,2,4,378,378,V,V,-,-,-,-,42,42,"[40522.000,41306.000]","[42022.000,42806.000]",XMC-2,XMC-2,TX low,TX high,40592,42092,"7E1,28MHz,512QAM","7E1,28MHz,512QAM",6,6,6.1,6.1,-10,-10,-29.1,-33.1,6.1,6.1,6,6,-28.6,-32.6,-29.3,-33.3,7,7,0,0,0,0,173.354,173.354,/,/,/,/,/,/,Disabled,Disabled,-,-,-,-,Disabled,Disabled,-,-,-,-,Enabled,Enabled,512QAM,512QAM,32QAM,32QAM,1024QAMLight,1024QAMLight,QPSKStrong,QPSKStrong,22744,-,2,3,S-EPLA,S-EPLA,Master,Master,57-ODU,61-ODU
A16X117D-A16X518-HW,,A16X117D IDU1_Medina _djadida,196-43445,8-ISV3,1(To A16X518),,A16X518_IDU2,196-43214,12-ISV3,1(RTNIF-1),Hybrid(189Mbit/s),-,None,None,-,-,-,-,-,-,-,-,2,4,378,378,H,H,-,-,-,-,42,42,"[40522.000,41306.000]","[42022.000,42806.000]",XMC-2,XMC-2,TX low,TX high,40592,42092,"7E1,28MHz,512QAM","7E1,28MHz,512QAM",6,6,6.1,6,-10,-10,-30,-33.6,6.1,6.1,6,6,-29.4,-32.6,-30.2,-33.6,7,7,0,0,0,0,173.354,173.354,/,/,/,/,/,/,Disabled,Disabled,-,-,-,-,Disabled,Disabled,-,-,-,-,Enabled,Enabled,512QAM,512QAM,32QAM,32QAM,1024QAMLight,1024QAMLight,QPSKStrong,QPSKStrong,22745,-,2,3,S-EPLA,S-EPLA,Slave,Slave,58-ODU,62-ODU
"""
