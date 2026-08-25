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

        link = {
            'linkName': row.get('Link Name', '—'),
            'srcNE': row.get('Source NE Name', '—'),
            'srcBoard': row.get('Source Board', '—'),
            'sinkNE': row.get('Sink NE Name', '—'),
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
    return links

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
    """
    if openpyxl is None:
        raise ImportError(
            "The 'openpyxl' library is required to read Excel files. "
            "Please install it with: pip install openpyxl"
        )

    # Read all sheets
    xl = pd.ExcelFile(BytesIO(file_bytes))
    sheet_names = xl.sheet_names

    # 1. ALL sheet (main per-link data)
    links = []
    if 'ALL' in sheet_names:
        df_all = pd.read_excel(xl, sheet_name='ALL', dtype=str)
        # Clean column names: strip spaces
        df_all.columns = df_all.columns.str.strip()
        # Rename columns to standardized names
        rename_map = {
            'wilaya': 'wilaya',
            'Link name': 'linkName',
            'BW Utilization (%)': 'bwUtil',
            'BW Utilization   (kbps)': 'bwKbps',
            'Drop (%)': 'drop',
            'Rang(%)': 'rang'
        }
        # Keep only needed columns
        df_all = df_all[list(rename_map.keys())].copy()
        df_all.rename(columns=rename_map, inplace=True)
        # Convert numeric columns
        for col in ['bwUtil', 'bwKbps', 'drop']:
            df_all[col] = pd.to_numeric(df_all[col], errors='coerce')
        # Drop rows with missing link name
        df_all = df_all.dropna(subset=['linkName'])
        # Convert to list of dicts
        links = df_all.to_dict(orient='records')

    # 2. Summary sheet
    summary_data = {}
    if 'Summary' in sheet_names:
        # Try to read the sheet intelligently
        # First, read without header to inspect
        df_raw = pd.read_excel(xl, sheet_name='Summary', header=None, dtype=str)
        # Find the row that contains 'Wilaya' (case-insensitive)
        header_row_idx = None
        for idx, row in df_raw.iterrows():
            # Check if any cell in the row contains 'Wilaya'
            if row.astype(str).str.contains('Wilaya', case=False, na=False).any():
                header_row_idx = idx
                break
        if header_row_idx is not None:
            # Use that row as header
            df_summary = pd.read_excel(xl, sheet_name='Summary', header=header_row_idx, dtype=str)
            # Clean column names
            df_summary.columns = df_summary.columns.str.strip()
            # Rename columns to standard names
            col_map = {}
            for col in df_summary.columns:
                col_clean = col.strip()
                if 'Wilaya' in col_clean:
                    col_map[col] = 'Wilaya'
                elif '70-80' in col_clean or '[70%-80%]' in col_clean:
                    col_map[col] = '70-80%'
                elif '80-90' in col_clean or '[80%-90%]' in col_clean:
                    col_map[col] = '80-90%'
                elif '90-100' in col_clean or '[90%-100%]' in col_clean:
                    col_map[col] = '90-100%'
                elif 'Total' in col_clean:
                    col_map[col] = 'Total'
            df_summary.rename(columns=col_map, inplace=True)
            # Keep only needed columns
            needed = ['Wilaya', '70-80%', '80-90%', '90-100%', 'Total']
            for col in needed:
                if col not in df_summary.columns:
                    df_summary[col] = 0
            df_summary = df_summary[needed]

            # Convert numeric columns
            for col in ['70-80%', '80-90%', '90-100%', 'Total']:
                df_summary[col] = pd.to_numeric(df_summary[col], errors='coerce').fillna(0).astype(int)

            # Build summary dict
            for _, row in df_summary.iterrows():
                wilaya = str(row['Wilaya']).strip()
                if wilaya and wilaya != 'Total général' and wilaya != 'Total':
                    summary_data[wilaya] = {
                        '70-80%': int(row['70-80%']),
                        '80-90%': int(row['80-90%']),
                        '90-100%': int(row['90-100%']),
                        'total': int(row['Total'])
                    }
            # Add total row if present
            total_row = df_summary[df_summary['Wilaya'].str.contains('Total', case=False, na=False)]
            if not total_row.empty:
                summary_data['Total général'] = {
                    '70-80%': int(total_row.iloc[0]['70-80%']),
                    '80-90%': int(total_row.iloc[0]['80-90%']),
                    '90-100%': int(total_row.iloc[0]['90-100%']),
                    'total': int(total_row.iloc[0]['Total'])
                }
        else:
            # Fallback: try with header=1 (skip first row)
            try:
                df_summary = pd.read_excel(xl, sheet_name='Summary', header=1, dtype=str)
                df_summary.columns = df_summary.columns.str.strip()
                # Rename as above
                col_map = {}
                for col in df_summary.columns:
                    col_clean = col.strip()
                    if 'Wilaya' in col_clean:
                        col_map[col] = 'Wilaya'
                    elif '70-80' in col_clean or '[70%-80%]' in col_clean:
                        col_map[col] = '70-80%'
                    elif '80-90' in col_clean or '[80%-90%]' in col_clean:
                        col_map[col] = '80-90%'
                    elif '90-100' in col_clean or '[90%-100%]' in col_clean:
                        col_map[col] = '90-100%'
                    elif 'Total' in col_clean:
                        col_map[col] = 'Total'
                df_summary.rename(columns=col_map, inplace=True)
                needed = ['Wilaya', '70-80%', '80-90%', '90-100%', 'Total']
                for col in needed:
                    if col not in df_summary.columns:
                        df_summary[col] = 0
                df_summary = df_summary[needed]
                for col in ['70-80%', '80-90%', '90-100%', 'Total']:
                    df_summary[col] = pd.to_numeric(df_summary[col], errors='coerce').fillna(0).astype(int)
                for _, row in df_summary.iterrows():
                    wilaya = str(row['Wilaya']).strip()
                    if wilaya and wilaya != 'Total général' and wilaya != 'Total':
                        summary_data[wilaya] = {
                            '70-80%': int(row['70-80%']),
                            '80-90%': int(row['80-90%']),
                            '90-100%': int(row['90-100%']),
                            'total': int(row['Total'])
                        }
                total_row = df_summary[df_summary['Wilaya'].str.contains('Total', case=False, na=False)]
                if not total_row.empty:
                    summary_data['Total général'] = {
                        '70-80%': int(total_row.iloc[0]['70-80%']),
                        '80-90%': int(total_row.iloc[0]['80-90%']),
                        '90-100%': int(total_row.iloc[0]['90-100%']),
                        'total': int(total_row.iloc[0]['Total'])
                    }
            except Exception:
                # If all fails, leave summary empty
                pass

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
