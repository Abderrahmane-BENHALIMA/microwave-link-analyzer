"""
Data parsing logic using pandas for Huawei Microwave Link Report CSV
and Congestion Excel file.
"""

import pandas as pd
import re
import csv
import os
import unicodedata
from bisect import bisect_right
from functools import lru_cache
from io import StringIO, BytesIO

_WILAYA_CODES_CACHE = {}
_WILAYA_MAP_CACHE = None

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
    # Match both QAM and PSK modulations (e.g.,QPSK,BPSK, 1024QAM, 8PSK, 16QAM, 32QAM, etc.)
    modm = re.search(r'(\d*(?:QAMLight|QAM|QPSK|BPSK|PSK))', s, re.IGNORECASE)
    return {
        'e1': int(e1m.group(1)) if e1m else None,
        'bw': int(bwm.group(1)) if bwm else None,
        'mod': modm.group(0) if modm else None,
    }


def normalize_ota_cs(value):
    """Map MLR CS variants to the canonical OTA frequency-plan CS."""
    try:
        spacing = float(value)
    except (TypeError, ValueError):
        return value
    for variant, canonical in ((27.5, 28.0), (55.0, 56.0), (110.0, 112.0)):
        if abs(spacing - variant) <= 0.1:
            return canonical
    return spacing

def get_freq_key(val):
    """
    Return normalized frequency band key.
    Recognized bands: 7, 11, 15, 18, 26, 38, 42, 81 (E-band).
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

    # Nokia sometimes labels 25 GHz links as 25 GHz while the operational band is 26 GHz.
    if num == 25:
        return '26'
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
    if key in ('11', '15', '18', '26', '38', '42'):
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
    if 10600 <= mhz <= 11799:
        return '11'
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
    """Determine if link is PLA or Port based on PLA ID and PLA Type columns."""
    s_pla_id = str(row.get('Source PLA ID', '') or '').strip()
    sk_pla_id = str(row.get('Sink PLA ID', '') or '').strip()
    s_type = str(row.get('Source PLA Type', '') or '').strip()
    sk_type = str(row.get('Sink PLA Type', '') or '').strip()
    
    # Valid PLA types
    pla_types = {'PLA', 'S-EPLA', 'EPLA', 'S-EPLA Slave', 'Cascade PLA'}
    
    # Check if any PLA Type column has a valid PLA type
    has_pla_type = s_type in pla_types or sk_type in pla_types
    
    # Check if any PLA ID column has data (not empty, not '/') and contains a number
    def has_valid_pla_id(pla_id):
        if not pla_id or pla_id == '/' or pla_id == '—':
            return False
        # Check if it contains at least one digit
        return any(c.isdigit() for c in pla_id)
    
    has_pla_id = has_valid_pla_id(s_pla_id) or has_valid_pla_id(sk_pla_id)
    
    # If at least one PLA Type is valid OR at least one PLA ID has data with a number, it's PLA
    if has_pla_type or has_pla_id:
        return 'PLA'
    return 'Port'

def get_pla_id(row):
    src = row.get('Source PLA ID', '') or ''
    sk = row.get('Sink PLA ID', '') or ''
    return src or sk or '—'

def is_valid_protect_type(value):
    """Check if protect type value has real data (not empty, none, or /)."""
    if value is None or value == '':
        return False
    s = str(value).strip()
    return s != '' and s != '/' and s.lower() != 'none'

def calculate_protection_from_protect_type(src_protect, sk_protect, count):
    """
    Calculate protection based on Source Protect Type and Sink Protect Type columns.
    
    Rules:
    - If at least one of the protect type columns has real data (not none or /):
      - If only one has data, use that as protection type
      - If count is 2, keep as 1+0 (no duplication)
      - If count is 4, count as 2*(protection type)
      - If count is 6, count as 3*(protection type)
      - If no pair (count is 1), keep protection as is from columns
    - If both are none or /, use old duplication method: count+0
    """
    src_valid = is_valid_protect_type(src_protect)
    sk_valid = is_valid_protect_type(sk_protect)
    
    # If both are invalid (none or /), use old duplication method
    if not src_valid and not sk_valid:
        return f"{count}+0"
    
    # At least one has valid data
    # Determine the protection type to use
    protect_type = None
    if src_valid and sk_valid:
        # Both have data - use source as primary
        protect_type = str(src_protect).strip()
    elif src_valid:
        protect_type = str(src_protect).strip()
    else:
        protect_type = str(sk_protect).strip()
    
    # Calculate based on count
    if count == 1:
        # No pair, keep protection as is
        return protect_type
    elif count == 2:
        # One pair, return protection type as-is (e.g., 1+1(SD))
        return protect_type
    elif count == 4:
        # Count as 2*(protection type)
        return f"2*({protect_type})"
    elif count == 6:
        # Count as 3*(protection type)
        return f"3*({protect_type})"
    else:
        # For other counts, use old method
        return f"{count}+0"

def normalize_wilaya_name(value):
    """Normalize common Nokia wilaya aliases to the canonical names in Wilayas.csv."""
    if value is None or pd.isna(value):
        return '—'
    label = str(value).strip()
    if not label:
        return '—'
    normalized = re.sub(r'[._]+', ' ', label).casefold()
    normalized = re.sub(r'\s+', ' ', normalized).strip()
    aliases = {
        'b b arreridj': 'Bordj Bou Arreridj',
        'b b arriveridj': 'Bordj Bou Arreridj',
        'bordj bou arreridj': 'Bordj Bou Arreridj',
        'bordj bou arriveridj': 'Bordj Bou Arreridj',
        'o e bouaghi': 'Oum El Bouaghi',
        'oe bouaghi': 'Oum El Bouaghi',
        'oum el bouaghi': 'Oum El Bouaghi',
        'bejaea': 'Bejaia',
    }
    return aliases.get(normalized, label)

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
    global _WILAYA_MAP_CACHE
    if _WILAYA_MAP_CACHE is not None:
        return _WILAYA_MAP_CACHE
    try:
        base_dir = os.path.dirname(os.path.abspath(__file__))
        wilaya_path = os.path.join(base_dir, 'Wilayas.csv')
        # Try UTF-8 first, then fallback to ISO-8859-1 for French accents
        try:
            df_wilayas = pd.read_csv(wilaya_path, encoding='utf-8')
        except UnicodeDecodeError:
            df_wilayas = pd.read_csv(wilaya_path, encoding='iso-8859-1')
        
        # Create mapping from Site Code (2nd column) to Wilaya (3rd column)
        wilayas_map = {}
        for _, row in df_wilayas.iterrows():
            site_code = str(row.get('Site Code', '')).strip().upper()
            wilaya = normalize_wilaya_name(str(row.get('Wilaya', '')).strip())
            if site_code and wilaya and wilaya != '—':
                wilayas_map[site_code] = wilaya
        _WILAYA_MAP_CACHE = wilayas_map
        return wilayas_map
    except Exception as e:
        print(f"Warning: Could not load Wilayas.csv: {e}")
        return {}

def get_wilaya_from_link_name(link_name, wilayas_map):
    """
    Find wilaya by checking if link name starts with any Site Code (case-insensitive)
    or contains region codes (O/A/C + 2-digit Wilaya number like 'A01', 'A16', 'O31', 'C25').
    """
    if not link_name or not wilayas_map:
        return None
    
    link_name_upper = str(link_name).upper().strip()

    # Direct regex search for standard Algerian site code prefix: [OAC] followed by 2 digits
    m = re.search(r'([OAC]\d{2})', link_name_upper)
    if m:
        code = m.group(1)
        if code in wilayas_map:
            return wilayas_map[code]

    # Cache the ordered keys for the common shared map; avoid sorting per link.
    cache_key = frozenset(wilayas_map.keys())
    sorted_codes = _WILAYA_CODES_CACHE.get(cache_key)
    if sorted_codes is None:
        sorted_codes = sorted(cache_key, key=len, reverse=True)
        _WILAYA_CODES_CACHE[cache_key] = sorted_codes
    
    # First pass: check if link name starts with site code
    for site_code in sorted_codes:
        if link_name_upper.startswith(site_code):
            return wilayas_map[site_code]
    
    # Second pass: check if link name contains site code
    for site_code in sorted_codes:
        if site_code in link_name_upper:
            return wilayas_map[site_code]
    
    return None

def resolve_link_wilaya(link_name, wilayas_map, reported_wilaya=None, endpoint_a=None, endpoint_b=None):
    """Keep the reported wilaya only when a link endpoint belongs to it."""
    wilaya_a = get_wilaya_from_link_name(endpoint_a, wilayas_map)
    wilaya_b = get_wilaya_from_link_name(endpoint_b, wilayas_map)
    reported = normalize_wilaya_name(reported_wilaya)

    def wilaya_key(value):
        decomposed = unicodedata.normalize('NFKD', normalize_wilaya_name(value)).casefold()
        return ''.join(char for char in decomposed if char.isalnum())

    reported_key = wilaya_key(reported)
    link_wilayas = []
    for code in re.findall(r'(?<![A-Z0-9])([OAC]\d{2})', str(link_name or '').upper()):
        wilaya = wilayas_map.get(code)
        if wilaya and wilaya not in link_wilayas:
            link_wilayas.append(wilaya)

    endpoint_wilayas = [wilaya for wilaya in (wilaya_a, wilaya_b) if wilaya]
    if reported_key and any(
        wilaya_key(wilaya) == reported_key
        for wilaya in link_wilayas + endpoint_wilayas
    ):
        return reported

    return (
        (link_wilayas or endpoint_wilayas or [reported])[0]
        or '—'
    )

def merge_variant_data(main_record, variants):
    """Merge data from variant records into the main record to fill missing fields."""
    if not variants:
        return main_record
    
    # Fields that should be merged from variants if missing in main record
    merge_fields = [
        'srcNE', 'srcBoard', 'sinkNE', 'sinkBoard',
        'level', 'levelRaw', 'srcFreq', 'skFreq', 'freqKey',
        'srcEquip', 'skEquip', 'srcStation', 'skStation',
        'srcFreqMHz', 'skFreqMHz', 'srcOduFreqRange', 'skOduFreqRange',
        'srcXPICPolarization', 'skXPICPolarization',
        'srcTx', 'skTx', 'srcRx', 'skRx',
        'srcGuarE1', 'skGuarE1',
        'srcPLAId', 'skPLAId', 'srcPLAType', 'skPLAType',
        'srcProtectType', 'skProtectType',
    ]
    
    # Merge simple fields
    for field in merge_fields:
        main_value = main_record.get(field)
        if main_value is None or main_value == '' or main_value == '—' or main_value == '/':
            for variant in variants:
                variant_value = variant.get(field)
                if variant_value is not None and variant_value != '' and variant_value != '—' and variant_value != '/':
                    main_record[field] = variant_value
                    break
    
    # Merge nested radio mode dictionaries
    for radio_key in ['srcRadio', 'skRadio']:
        main_radio = main_record.get(radio_key, {})
        if not isinstance(main_radio, dict):
            main_radio = {}
        
        for variant in variants:
            variant_radio = variant.get(radio_key, {})
            if isinstance(variant_radio, dict):
                for sub_key in ['e1', 'bw', 'mod']:
                    if (main_radio.get(sub_key) is None or main_radio.get(sub_key) == '') and \
                       variant_radio.get(sub_key) is not None and variant_radio.get(sub_key) != '':
                        main_radio[sub_key] = variant_radio[sub_key]
        
        main_record[radio_key] = main_radio
    
    return main_record

def deduplicate_by_link_name(records):
    """Keep one record per link name and frequency, retaining only matching variants."""
    unique_records = []
    records_by_identity = {}
    for record in records:
        link_name = re.sub(r'\s+', '', str(record.get('linkName', '') or '').strip())
        if not link_name:
            continue
        normalized_name = link_name.casefold()
        record['linkName'] = link_name

        freq_key = str(record.get('freqKey', '') or '').strip()
        if freq_key:
            frequency_identity = get_freq_key(freq_key) or freq_key.casefold()
        else:
            src_freq = str(record.get('srcFreq', '') or '').strip()
            sk_freq = str(record.get('skFreq', '') or '').strip()
            src_band = get_freq_key(src_freq) if src_freq else None
            sk_band = get_freq_key(sk_freq) if sk_freq else None
            bands = sorted(set(band for band in (src_band, sk_band) if band))
            frequency_identity = '|'.join(bands) if bands else ''

        identity = (normalized_name, frequency_identity)
        if identity not in records_by_identity:
            record['variants'] = []
            records_by_identity[identity] = record
            unique_records.append(record)
        else:
            records_by_identity[identity]['variants'].append(record)

    for record in unique_records:
        # Merge data from variants before calculating protection
        merge_variant_data(record, record.get('variants', []))
        
        count = 1 + len(record.get('variants', []))
        if record.get('vendor') == 'Nokia' and record.get('nokiaConfig'):
            record['protection'] = record['nokiaConfig']
        elif record.get('vendor') == 'Huawei':
            # Use new protection logic for Huawei based on Protect Type columns
            src_protect = record.get('srcProtectType', '')
            sk_protect = record.get('skProtectType', '')
            record['protection'] = calculate_protection_from_protect_type(src_protect, sk_protect, count)
        elif not record.get('protection'):
            record['protection'] = f"{count}+0"

    return unique_records

def detect_mlr_delimiter(csv_text):
    """Return the most likely separator for a Huawei MLR export."""
    sample = (csv_text or '')[:4096]
    if '\t' in sample and ',' not in sample:
        return '\t'
    try:
        dialect = csv.Sniffer().sniff(sample, delimiters=',;\t|')
        return dialect.delimiter
    except csv.Error:
        if '\t' in sample:
            return '\t'
        if ';' in sample:
            return ';'
        return ','


def find_mlr_header_row(csv_text):
    """Find the first row containing the canonical Huawei MLR header columns."""
    for index, line in enumerate((csv_text or '').splitlines()):
        if 'Link Name' in line and 'Source NE Name' in line and 'Sink NE Name' in line:
            return index
    return 11


def normalize_column_name(name):
    """Normalize column names by stripping BOM/extra spaces and collapsing whitespace."""
    if name is None:
        return ''
    value = str(name).replace('\ufeff', '').strip()
    return re.sub(r'\s+', ' ', value)


def parse_csv_to_links(csv_text, ota_plan=None):
    """Parse the CSV text and return a list of link dictionaries."""
    delimiter = detect_mlr_delimiter(csv_text)
    start_row = find_mlr_header_row(csv_text)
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
                'Source ODU Frequency Range(MHz)', 'Sink ODU Frequency Range(MHz)',
                'Source XPIC Polarization Direction', 'Sink XPIC Polarization Direction',
                'Source Protect Type', 'Sink Protect Type']
    selected_columns = set(required)

    df = pd.read_csv(
        StringIO(csv_text),
        sep=delimiter,
        skiprows=start_row,
        header=0,
        usecols=lambda column: normalize_column_name(column) in selected_columns,
        dtype=str,
        keep_default_na=False,
        engine='c'
    )

    if df.columns is not None:
        df.columns = [normalize_column_name(col) for col in df.columns]

    # Ensure required columns exist (some may be missing in sample)
    for col in required:
        if col not in df.columns:
            df[col] = ''

    wilayas_map = load_wilayas_mapping()
    if ota_plan is None:
        ota_plan = load_ota_frequency_plan(
            os.path.join(os.path.dirname(__file__), 'Frequencies_OTA.csv')
        )
    links = []
    for row_values in df.itertuples(index=False, name=None):
        row = dict(zip(df.columns, row_values))
        src_freq = row.get('Source Frequency(GHz)', '') or ''
        sk_freq = row.get('Sink Frequency(GHz)', '') or ''
        freq_mismatch = src_freq and sk_freq and src_freq.strip() != sk_freq.strip()

        src_radio = parse_radio_mode(row.get('Source NE Radio Work Mode'))
        sk_radio = parse_radio_mode(row.get('Sink NE Radio Work Mode'))

        source_odu_range = row.get('Source ODU Frequency Range(MHz)', '') or ''
        sink_odu_range = row.get('Sink ODU Frequency Range(MHz)', '') or ''
        freqKey = get_freq_key(src_freq) or get_freq_key(sk_freq)
        if freqKey is None:
            freqKey = (
                infer_freq_from_mhz(row.get('Source NE Frequency (MHz)', ''))
                or infer_freq_from_mhz(row.get('Sink NE Frequency (MHz)', ''))
            )
        source_ne_frequency = row.get('Source NE Frequency (MHz)', '')
        sink_ne_frequency = row.get('Sink NE Frequency (MHz)', '')
        current_cs = src_radio.get('bw') or sk_radio.get('bw')
        ota_frequency_pair = infer_missing_frequency_from_ota(
            source_ne_frequency, sink_ne_frequency, current_cs, freqKey, ota_plan
        )
        if ota_frequency_pair:
            source_freq_mhz, sink_freq_mhz = ota_frequency_pair
        else:
            source_freq_mhz, sink_freq_mhz = resolve_link_frequency_pair(
                source_ne_frequency,
                sink_ne_frequency,
                source_odu_range,
                sink_odu_range,
            )

        # Determine frequency key: first try the GHz fields, then resolved MHz values.
        if freqKey is None:
            freqKey = infer_freq_from_mhz(source_freq_mhz) or infer_freq_from_mhz(sink_freq_mhz)

        source_ne = row.get('Source NE Name', '—')
        sink_ne = row.get('Sink NE Name', '—')
        link_name = (normalize_short_link_name(row.get('Link Name', ''), source_ne, sink_ne) or '—').replace(' ', '')
        wilaya = resolve_link_wilaya(
            link_name, wilayas_map, endpoint_a=source_ne, endpoint_b=sink_ne
        )
        source_station, sink_station = resolve_station_types(
            row.get('Source Station Type', ''),
            row.get('Sink Station Type', ''),
            source_freq_mhz,
            sink_freq_mhz,
        )
        link = {
            'vendor': 'Huawei',
            'linkName': link_name,
            'wilaya': wilaya,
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
            'srcStation': source_station,
            'skStation': sink_station,
            'srcFreqMHz': source_freq_mhz or '—',
            'skFreqMHz': sink_freq_mhz or '—',
            'srcFreqPredicted': bool(ota_frequency_pair and not parse_frequency_values(source_ne_frequency)),
            'skFreqPredicted': bool(ota_frequency_pair and not parse_frequency_values(sink_ne_frequency)),
            'srcOduFreqRange': source_odu_range,
            'skOduFreqRange': sink_odu_range,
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
            'srcPLAId': row.get('Source PLA ID', ''),
            'skPLAId': row.get('Sink PLA ID', ''),
            'srcPLAType': row.get('Source PLA Type', ''),
            'skPLAType': row.get('Sink PLA Type', ''),
            'srcProtectType': row.get('Source Protect Type', ''),
            'skProtectType': row.get('Sink Protect Type', ''),
        }
        links.append(link)
    return deduplicate_by_link_name(links)


def _network_site_codes(value):
    """Extract canonical site-code aliases from endpoint and GNE labels."""
    text = str(value or '').upper()
    full_codes = re.findall(r'(?<![A-Z0-9])([A-Z]\d{2}[STX]\d{3,4}[A-Z]?)(?!\d)', text)
    codes = [code[:-1] if code.endswith('R') else code for code in full_codes]
    prefix_match = re.search(r'(?<![A-Z0-9])([A-Z]\d{2})[STX]\d{3,4}', text)
    if prefix_match:
        prefix = prefix_match.group(1)
        short_codes = re.findall(r'(?<![A-Z0-9])([STX]\d{3,4})(?!\d)', text)
        codes.extend(prefix + code for code in short_codes)
    return list(dict.fromkeys(codes))


def _network_site_aliases(value):
    """Return code aliases plus a normalized full endpoint/site-name alias."""
    text = str(value or '').strip().upper()
    if text.startswith('NAME:'):
        normalized_name = re.sub(r'[^A-Z0-9]+', '', text[5:])
        return [f'NAME:{normalized_name}'] if normalized_name else []
    aliases = _network_site_codes(text)
    normalized_name = re.sub(r'[^A-Z0-9]+', '', text)
    if normalized_name not in {'', '—', '-', '/', 'NONE', 'NULL', 'NA', 'NAN'}:
        aliases.append(f'NAME:{normalized_name}')
    return list(dict.fromkeys(aliases))


def parse_gne_in_service_excel(excel_bytes):
    """Read the GNE In Service sheet and return its searchable GNE records."""
    workbook = pd.ExcelFile(BytesIO(excel_bytes))
    sheet_name = _find_sheet(workbook.sheet_names, 'GNE In Service')
    if not sheet_name:
        raise ValueError('Workbook does not contain a "GNE In Service" sheet')

    column_aliases = {
        'vendor': ('vendor',),
        'wilaya': ('wilaya',),
        'codeSite': ('code site', 'site code', 'core site'),
        'siteName': ('site name', 'gne name'),
        'sitesFO': ('sites fo', 'site fo'),
        'typeFO': ('type of fo', 'fo type'),
        'protection': ('protection',),
        'mw': ('mw',),
        'remarks': ('remarks',),
        'routeur': ('routeur', 'router'),
    }
    def normalize_header(value):
        return re.sub(r'\s+', ' ', str(value).strip()).casefold()

    accepted_headers = {
        alias for aliases in column_aliases.values() for alias in aliases
    }
    frame = pd.read_excel(
        workbook,
        sheet_name=sheet_name,
        dtype=str,
        usecols=lambda column: normalize_header(column) in accepted_headers,
    ).fillna('')
    normalized_columns = {
        normalize_header(column): index
        for index, column in enumerate(frame.columns)
    }
    resolved_columns = {
        key: next((normalized_columns[name] for name in aliases if name in normalized_columns), None)
        for key, aliases in column_aliases.items()
    }
    if resolved_columns['codeSite'] is None:
        raise ValueError('The GNE In Service sheet is missing the "Code Site" or "Core Site" column')

    records = []
    for row in frame.itertuples(index=False, name=None):
        record = {
            key: str(row[column]).strip() if column is not None else ''
            for key, column in resolved_columns.items()
        }
        if record['codeSite']:
            record['codes'] = _network_site_codes(record['codeSite'])
            records.append(record)
    return records


def find_gne_routes(links, gnes, site_code, selected_gne=''):
    """Find all MLR link paths from a site to each reachable GNE (up to 5 paths per GNE)."""
    site_aliases = set(_network_site_aliases(site_code))
    if not site_aliases:
        return []

    adjacency = {}
    edges_by_pair = {}
    alias_nodes = {}

    def register_endpoint(value, fallback, link_name):
        aliases = _network_site_aliases(value or fallback)
        codes = _network_site_codes(value or fallback)
        if not aliases:
            return None
        node = codes[0] if codes else aliases[-1]
        for alias in aliases:
            alias_nodes.setdefault(alias, set()).add(node)
        return node

    for link in links:
        link_name = link.get('linkName', '')
        source = register_endpoint(link.get('srcNE'), '', link_name)
        target = register_endpoint(link.get('sinkNE'), '', link_name)
        if not source or not target:
            link_codes = _network_site_codes(link_name)
            if len(link_codes) >= 2:
                source = source or link_codes[0]
                target = target or link_codes[-1]
        if not source or not target:
            continue
        edge = {'source': source, 'target': target, 'link': link}
        adjacency.setdefault(source, []).append((target, edge))
        adjacency.setdefault(target, []).append((source, edge))
        edges_by_pair.setdefault((source, target), []).append(edge)
        if source != target:
            edges_by_pair.setdefault((target, source), []).append(edge)

    start_nodes = set().union(*(alias_nodes.get(alias, set()) for alias in site_aliases))
    if not start_nodes:
        return []

    gne_aliases = set()
    for gne in gnes:
        gne_aliases.update(gne.get('codes') or _network_site_codes(gne.get('codeSite')))
        gne_aliases.update(_network_site_aliases(gne.get('codeSite')))
        gne_aliases.update(_network_site_aliases(gne.get('siteName')))
    gne_nodes = set().union(*(alias_nodes.get(alias, set()) for alias in gne_aliases)) if gne_aliases else set()

    # BFS to find shortest distances to all nodes
    def breadth_first_distances(origins, blocked_gnes=False):
        result = {origin: 0 for origin in origins}
        pending = list(origins)
        for node in pending:
            if blocked_gnes and node in gne_nodes and node not in origins:
                continue
            for neighbor, _ in adjacency.get(node, []):
                if neighbor not in result:
                    result[neighbor] = result[node] + 1
                    pending.append(neighbor)
        return result

    distances = breadth_first_distances(start_nodes, blocked_gnes=True)

    def dfs_find_paths(current, target, path, visited, max_depth, max_paths=64, start=None):
        """Enumerate simple paths, optionally stopping at a defensive path cap."""
        if current == target:
            return [list(path)]
        if len(path) - 1 >= max_depth:
            return []
        # Distance-to-target lower bounds prune branches that cannot reach within
        # the permitted hop count. The reverse distance cache is built per target.
        remaining = target_distances.get(current, float('inf'))
        if distances.get(current, float('inf')) + remaining > max_depth:
            return []
        all_paths = []
        for neighbor, edge in adjacency.get(current, []):
            if neighbor in visited or (neighbor in gne_nodes and neighbor not in start_nodes and neighbor != target):
                continue
            visited.add(neighbor)
            path.append((neighbor, edge))
            all_paths.extend(dfs_find_paths(neighbor, target, path, visited, max_depth, max_paths, start))
            path.pop()
            visited.remove(neighbor)
            if max_paths is not None and len(all_paths) >= max_paths:
                break
        return all_paths if max_paths is None else all_paths[:max_paths]

    routes = []
    target_distance_cache = {}
    selected_aliases = set(_network_site_aliases(selected_gne)) if selected_gne else set()
    
    for gne in gnes:
        gne_codes = set(gne.get('codes') or _network_site_codes(gne.get('codeSite')))
        gne_aliases = set(gne_codes)
        gne_aliases.update(_network_site_aliases(gne.get('codeSite')))
        gne_aliases.update(_network_site_aliases(gne.get('siteName')))
        if selected_aliases and not selected_aliases.intersection(gne_aliases):
            continue
        targets = set().union(*(alias_nodes.get(alias, set()) for alias in gne_aliases))
        reachable = [node for node in targets if node in distances and node not in start_nodes]
        if not reachable:
            continue
        
        # Find paths to all reachable target nodes for this GNE
        all_gne_paths = []
        for target in reachable:
            if target not in target_distance_cache:
                target_distance_cache[target] = breadth_first_distances({target})
            target_distances = target_distance_cache[target]
            for start in start_nodes:
                visited = {start}
                paths = dfs_find_paths(start, target, [(start, None)], visited, distances.get(target, float('inf')), max_paths=64, start=start)
                all_gne_paths.extend(paths[:max(0, 64 - len(all_gne_paths))])
                if len(all_gne_paths) >= 64:
                    break
            if len(all_gne_paths) >= 64:
                break
        
        # Deduplicate paths by node sequence
        unique_paths = []
        seen = set()
        for path in all_gne_paths:
            seq = tuple(node for node, _ in path)
            if seq not in seen:
                seen.add(seq)
                unique_paths.append(path)
        
        # Only shortest paths are considered. The design planner compares load
        # among LOS candidates without trading extra hops for lower utilization.
        unique_paths = sorted(unique_paths, key=len)[:5]
        
        for path_nodes in unique_paths:
            path = []
            for i in range(len(path_nodes) - 1):
                current, _ = path_nodes[i]
                next_node, _ = path_nodes[i + 1]
                parallel_edges = edges_by_pair.get((current, next_node), [])
                if not parallel_edges:
                    continue
                oriented_edges = []
                for parallel_edge in parallel_edges:
                    link = parallel_edge['link']
                    follows_link_direction = current == parallel_edge['source']
                    source_label, target_label = (link.get('srcNE'), link.get('sinkNE')) if follows_link_direction else (link.get('sinkNE'), link.get('srcNE'))
                    source_rx, target_rx = (link.get('srcRx'), link.get('skRx')) if follows_link_direction else (link.get('skRx'), link.get('srcRx'))
                    oriented_edges.append({
                        **parallel_edge,
                        'source': current,
                        'target': next_node,
                        'sourceLabel': source_label or current,
                        'targetLabel': target_label or next_node,
                        'sourceRx': source_rx,
                        'targetRx': target_rx,
                    })
                path.append({**oriented_edges[0], 'parallelLinks': oriented_edges})
            
            if not path:
                continue
            
            utilization = []
            for edge in path:
                for parallel_edge in edge.get('parallelLinks', [edge]):
                    congestion = parallel_edge['link'].get('congestion') or {}
                    if congestion.get('isDefault'):
                        continue
                    try:
                        value = float(congestion.get('bwUtil'))
                        if 0 <= value <= 100:
                            utilization.append(value)
                    except (TypeError, ValueError):
                        pass
            route_nodes = [path[0]['source'], *[edge['target'] for edge in path]]
            attached_site_total = sum(len({neighbor for neighbor, _ in adjacency.get(node, [])}) for node in route_nodes)
            routes.append({
                'gne': gne,
                'hops': len(path),
                'avgUtilization': sum(utilization) / len(utilization) if utilization else None,
                'peakUtilization': max(utilization) if utilization else None,
                'pathNeighborTotal': attached_site_total,
                'links': path,
            })

    routes.sort(key=lambda route: (
        route['hops'],
        route['avgUtilization'] if route['avgUtilization'] is not None else 101,
        route['gne'].get('codeSite', ''),
    ))
    if routes:
        shortest = min(routes, key=lambda route: (route['hops'], route['avgUtilization'] if route['avgUtilization'] is not None else 101))
        shortest['isShortest'] = True
        measured_routes = [route for route in routes if route['avgUtilization'] is not None]
        if measured_routes:
            least_used = min(measured_routes, key=lambda route: (route['avgUtilization'], route['hops']))
            least_used['isLeastUtilized'] = True
    return routes


def route_depth(previous, node):
    depth = 0
    while previous[node] is not None:
        node = previous[node][0]
        depth += 1
    return depth


def _find_sheet(sheet_names, expected_name):
    """Find an Excel sheet without depending on its letter case."""
    expected = expected_name.casefold()
    return next((name for name in sheet_names if str(name).strip().casefold() == expected), None)


def _nokia_modulation(value):
    """Return the last enabled modulation before the trailing QAM marker."""
    values = [part.strip() for part in str(value or '').split('|') if part.strip()]
    if not values:
        return ''
    if values[-1].casefold() == 'qam':
        return 'QAM' if len(values) == 1 else f'{values[-2]} QAM'
    return values[-1]


def _nokia_frequency_band(value):
    """Extract Huawei-compatible band keys from Nokia labels such as '07 Ghz'."""
    match = re.search(r'(\d+(?:\.\d+)?)', str(value or ''))
    return get_freq_key(match.group(1)) if match else None


def parse_nokia_link_table(file_bytes):
    """Parse Nokia's Link Table workbook into the shared link-card schema."""
    if openpyxl is None:
        raise ImportError("The 'openpyxl' library is required to read Excel files.")

    excel = pd.ExcelFile(BytesIO(file_bytes))
    sheet = _find_sheet(excel.sheet_names, 'Link Table')
    if sheet is None:
        raise ValueError("The workbook must contain a 'Link Table' sheet.")
    required = ['Zone', 'Link Name', 'Sub Link Name', 'Site Name A', 'Site Name B',
                'Frequency Bands', 'ODU Type', 'Radio Capacity Mbps',
                'Reference Channel Spacing (MHz)', 'Tx Frequency (KHz)',
                'Rx Frequency (KHz)', 'Interface Type', 'Link Configuration',
                'Enabled Modulations']
    accepted_columns = {name.casefold() for name in required}
    frame = pd.read_excel(
        excel,
        sheet_name=sheet,
        dtype=str,
        usecols=lambda column: str(column).strip().casefold() in accepted_columns,
    ).fillna('')
    columns = {
        str(column).strip().casefold(): index
        for index, column in enumerate(frame.columns)
    }

    def value(row, name):
        column = columns.get(name.casefold())
        return str(row[column] or '').strip() if column is not None else ''

    missing = [name for name in required if name.casefold() not in columns]
    if missing:
        raise ValueError('Nokia Link Table is missing columns: ' + ', '.join(missing))

    wilayas_map = load_wilayas_mapping()
    links = []
    seen = set()
    for row in frame.itertuples(index=False, name=None):
        sub_link = value(row, 'Sub Link Name')
        if not sub_link:
            continue
        link_name = value(row, 'Link Name')
        config = value(row, 'Link Configuration')
        src_freq = parse_float(value(row, 'Tx Frequency (KHz)'))
        sink_freq = parse_float(value(row, 'Rx Frequency (KHz)'))
        src_freq_mhz = src_freq / 1000 if src_freq is not None else None
        sink_freq_mhz = sink_freq / 1000 if sink_freq is not None else None
        modulation = _nokia_modulation(value(row, 'Enabled Modulations'))
        identity = (link_name.casefold(), sub_link.casefold(), config.casefold(),
                    src_freq_mhz, sink_freq_mhz, modulation.casefold())
        if not link_name or identity in seen:
            continue
        seen.add(identity)
        level_raw = value(row, 'Radio Capacity Mbps')
        channel_spacing = parse_float(value(row, 'Reference Channel Spacing (MHz)'))
        interface_type = value(row, 'Interface Type')
        norm_link_name = re.sub(r'\s+', '', link_name)
        wilaya = resolve_link_wilaya(
            norm_link_name,
            wilayas_map,
            reported_wilaya=value(row, 'Zone'),
            endpoint_a=value(row, 'Site Name A'),
            endpoint_b=value(row, 'Site Name B'),
        )
        links.append({
            'vendor': 'Nokia',
            'linkName': norm_link_name,
            'subLinkName': sub_link,
            'wilaya': wilaya,
            'protection': config or '1+0',
            'srcNE': value(row, 'Site Name A') or '—',
            'sinkNE': value(row, 'Site Name B') or '—',
            'srcBoard': '—',
            'sinkBoard': '—',
            'level': parse_float(level_raw),
            'levelRaw': level_raw or '—',
            'freqKey': _nokia_frequency_band(value(row, 'Frequency Bands')),
            'freqMismatch': False,
            'srcFreq': src_freq_mhz,
            'skFreq': sink_freq_mhz,
            'srcFreqMHz': src_freq_mhz if src_freq_mhz is not None else '—',
            'skFreqMHz': sink_freq_mhz if sink_freq_mhz is not None else '—',
            'srcEquip': value(row, 'ODU Type') or '—',
            'skEquip': value(row, 'ODU Type') or '—',
            'srcStation': '—',
            'skStation': '—',
            'srcXPICPolarization': None,
            'skXPICPolarization': None,
            'srcRadio': {'e1': None, 'bw': channel_spacing, 'mod': modulation or None},
            'skRadio': {'e1': None, 'bw': channel_spacing, 'mod': modulation or None},
            'type': 'Port' if interface_type.casefold() == 'port' else interface_type or '—',
            'plaId': '—',
            'srcTx': None, 'skTx': None, 'srcRx': None, 'skRx': None,
            'srcGuarE1': '—', 'skGuarE1': '—',
            'nokiaConfig': config,
            'nokiaModulation': modulation,
        })
    return links


def parse_nokia_congestion_excel(file_bytes):
    """Parse Nokia's NFM-P Link Table congestion workbook."""
    if openpyxl is None:
        raise ImportError("The 'openpyxl' library is required to read Excel files.")
    excel = pd.ExcelFile(BytesIO(file_bytes))
    sheet = _find_sheet(excel.sheet_names, 'NFM-P Link Table')
    if sheet is None:
        raise ValueError("The workbook must contain an 'NFM-P Link Table' sheet.")
    raw_frame = pd.read_excel(excel, sheet_name=sheet, header=None, dtype=str).fillna('')

    def normalize_column_name(name):
        return re.sub(r'[\s_]+', '', str(name or '')).strip().casefold()

    required_header_tokens = {
        normalize_column_name(name)
        for name in ['Zone', 'Link_Name', 'Site_Name_A', 'Site_Name_B',
                     'Max_Throughput', 'Max_BW']
    }
    optional_header_tokens = {
        normalize_column_name(name)
        for name in ['Count', 'Count_Congestion']
    }
    header_index = None
    for index, row in enumerate(raw_frame.itertuples(index=False, name=None)):
        row_tokens = {normalize_column_name(value) for value in row}
        if required_header_tokens.issubset(row_tokens) and optional_header_tokens & row_tokens:
            header_index = index
            break
    if header_index is None:
        raise ValueError('Could not find the Nokia congestion header row.')

    frame = raw_frame.iloc[header_index + 1:].copy()
    frame.columns = raw_frame.iloc[header_index].tolist()
    columns = {
        normalize_column_name(column): index
        for index, column in enumerate(frame.columns)
    }

    def column(name):
        actual = columns.get(normalize_column_name(name))
        if actual is None:
            raise ValueError("Nokia congestion file is missing column: " + name)
        return actual

    required = ['Zone', 'Link_Name', 'Site_Name_A', 'Site_Name_B', 'Max_Throughput', 'Max_BW', 'Count_Congestion']
    for name in required:
        column(name)
    count_key = normalize_column_name('Count')
    count_column = columns.get(count_key)
    wilayas_map = load_wilayas_mapping()
    links = []
    for row in frame.itertuples(index=False, name=None):
        link_name = re.sub(r'\s+', '', str(row[column('Link_Name')] or '').strip())
        if not link_name:
            continue
        bw_util_raw = str(row[column('Max_BW')] or '').strip()
        bw_util = parse_float(bw_util_raw)
        is_no_traffic = bw_util is None or bw_util_raw.upper() in ('NA', 'N/A', '#N/A', 'NAN', 'NONE', '-', '', 'NO TRAFFIC')

        if is_no_traffic:
            bw_util_val = 'NA'
            bw_kbps_val = 'NA'
            drop_val = 'NA'
            rang = 'No traffic recorded'
        else:
            bw_util_val = bw_util
            bw_kbps_val = parse_float(row[column('Max_Throughput')])
            if bw_util >= 90:
                rang = '[90%-100%]'
            elif bw_util >= 80:
                rang = '[80%-90%]'
            elif bw_util >= 70:
                rang = '[70%-80%]'
            else:
                rang = '[00%-70%]'

            count_congestion = parse_float(row[column('Count_Congestion')])
            total_count = parse_float(row[count_column]) if count_column is not None else None
            if count_congestion is not None and total_count not in (None, 0):
                drop_val = round((count_congestion / total_count) * 100, 2)
            elif count_congestion is not None:
                drop_val = round(count_congestion / 48 * 100, 2)
            else:
                drop_val = None

        source_ne = str(row[column('Site_Name_A')] or '').strip() or '—'
        sink_ne = str(row[column('Site_Name_B')] or '').strip() or '—'
        wilaya = resolve_link_wilaya(
            link_name,
            wilayas_map,
            reported_wilaya=row[column('Zone')],
            endpoint_a=source_ne,
            endpoint_b=sink_ne,
        )
        links.append({
            'vendor': 'Nokia',
            'wilaya': wilaya,
            'linkName': link_name,
            'srcNE': source_ne,
            'sinkNE': sink_ne,
            'bwUtil': bw_util_val,
            'bwKbps': bw_kbps_val,
            'throughputMbps': bw_kbps_val if not is_no_traffic else 'NA',
            'drop': drop_val,
            'rang': rang,
            'isNoTraffic': is_no_traffic
        })
    return {'links': deduplicate_by_link_name(links), 'summary': {}}

def parse_float(val):
    """Convert to float if possible, else None."""
    if pd.isna(val) or val == '':
        return None
    try:
        return float(str(val).strip())
    except ValueError:
        return None


def parse_frequency_values(value):
    """Extract MHz values from a scalar or bracketed frequency range."""
    return [float(number) for number in re.findall(r'\d+(?:\.\d+)?', str(value or ''))]


def frequency_value_matches(value, candidates, tolerance=0.1):
    """Match a frequency against exact values or a reported ODU range."""
    if not candidates:
        return False
    numbers = parse_frequency_values(value)
    if len(candidates) >= 2:
        low, high = min(candidates), max(candidates)
        return any(low - tolerance <= number <= high + tolerance for number in numbers)
    return any(abs(number - candidate) <= tolerance for number in numbers for candidate in candidates)


def infer_missing_frequency_from_ota(source_ne_mhz, sink_ne_mhz, current_cs, freq_key, ota_plan):
    """Return a uniquely matched OTA channel when exactly one NE frequency is defined."""
    source_values = parse_frequency_values(source_ne_mhz)
    sink_values = parse_frequency_values(sink_ne_mhz)
    if bool(source_values) == bool(sink_values) or current_cs is None or not ota_plan:
        return None

    defined_frequency = source_values[0] if source_values else sink_values[0]
    try:
        spacing = float(normalize_ota_cs(current_cs))
    except (TypeError, ValueError):
        return None

    bands = ota_plan.get('bands', [])
    if freq_key:
        preferred_bands = [
            band for band in bands if str(freq_key) in band.get('name', '')
        ]
        if preferred_bands:
            bands = preferred_bands

    counterparts = set()
    for band in bands:
        for channel in band.get('rows', {}).get(f'{spacing:.1f}', []):
            if abs(channel['low'] - defined_frequency) <= 0.1:
                counterparts.add(channel['high'])
            elif abs(channel['high'] - defined_frequency) <= 0.1:
                counterparts.add(channel['low'])

    if len(counterparts) != 1:
        return None
    counterpart = counterparts.pop()
    if source_values:
        return source_values[0], counterpart
    return counterpart, sink_values[0]


def resolve_link_frequency_pair(
    source_ne_mhz,
    sink_ne_mhz,
    source_odu_range,
    sink_odu_range,
    current_cs=None,
    freq_key=None,
    ota_plan=None,
):
    """Resolve missing NE frequencies from OTA channels before using ODU ranges."""
    source_values = parse_frequency_values(source_ne_mhz)
    sink_values = parse_frequency_values(sink_ne_mhz)
    if source_values and sink_values:
        return source_values[0], sink_values[0]

    ota_frequency_pair = infer_missing_frequency_from_ota(
        source_ne_mhz, sink_ne_mhz, current_cs, freq_key, ota_plan
    )
    if ota_frequency_pair:
        return ota_frequency_pair

    source_range_values = parse_frequency_values(source_odu_range)
    if len(source_range_values) >= 2:
        if source_values:
            return source_values[0], source_range_values[1]
        if sink_values:
            return source_range_values[0], sink_values[0]
        return source_range_values[0], source_range_values[1]

    sink_range_values = parse_frequency_values(sink_odu_range)
    if len(sink_range_values) >= 2:
        if source_values:
            return source_values[0], sink_range_values[0]
        if sink_values:
            return sink_range_values[1], sink_values[0]
        return sink_range_values[1], sink_range_values[0]

    return source_ne_mhz, sink_ne_mhz


def resolve_station_types(source_station, sink_station, source_frequency, sink_frequency):
    """Derive TX high/low from detected frequencies when both are distinct."""
    source_values = parse_frequency_values(source_frequency)
    sink_values = parse_frequency_values(sink_frequency)
    if source_values and sink_values and source_values[0] != sink_values[0]:
        if source_values[0] > sink_values[0]:
            return 'TX high', 'TX low'
        return 'TX low', 'TX high'
    return source_station or '—', sink_station or '—'


def load_ota_frequency_plan(csv_path=None):
    """Load OTA duplex channels grouped by band and channel spacing."""
    if csv_path is None:
        csv_path = os.path.join(os.path.dirname(__file__), 'Frequencies_OTA.csv')
    csv_path = os.path.abspath(os.fspath(csv_path))
    file_stat = os.stat(csv_path)
    return _load_ota_frequency_plan_cached(
        csv_path, file_stat.st_mtime_ns, file_stat.st_size
    )


@lru_cache(maxsize=8)
def _load_ota_frequency_plan_cached(csv_path, _modified_ns, _file_size):
    bands = {}
    with open(csv_path, newline='', encoding='utf-8-sig') as csv_file:
        for row in csv.DictReader(csv_file):
            band_name = (row.get('band') or '').strip()
            if not band_name:
                continue
            try:
                channel_spacing = normalize_ota_cs(row['channel_spacing_mhz'])
                low_freq = float(row['low_freq_mhz'])
                high_freq = float(row['high_freq_mhz'])
            except (KeyError, TypeError, ValueError):
                continue

            band = bands.setdefault(band_name, {'name': band_name, 'rows': {}, 'cs': set()})
            spacing_key = f'{channel_spacing:.1f}'
            band['rows'].setdefault(spacing_key, []).append({
                'low': low_freq,
                'high': high_freq,
                'cs': channel_spacing,
            })
            band['cs'].add(channel_spacing)

    return {
        'bands': [
            {
                'name': band['name'],
                'rows': band['rows'],
                'cs': sorted(band['cs']),
            }
            for band in bands.values()
        ]
    }


def _build_ota_overlap_indexes(plan):
    """Index higher-spacing channel ranges for fast associated-upgrade checks."""
    indexes = {}
    for band in plan.get('bands', []):
        spacing_indexes = {}
        spacings = sorted(band.get('cs', []))
        for spacing in spacings:
            intervals = sorted(
                (
                    channel['low'] - channel['cs'] / 2,
                    channel['low'] + channel['cs'] / 2,
                )
                for higher_spacing in spacings
                if higher_spacing > spacing
                for channel in band.get('rows', {}).get(f'{higher_spacing:.1f}', [])
            )
            starts = []
            prefix_max_ends = []
            max_end = float('-inf')
            for start, end in intervals:
                starts.append(start)
                max_end = max(max_end, end)
                prefix_max_ends.append(max_end)
            spacing_indexes[spacing] = (starts, prefix_max_ends)
        indexes[id(band)] = spacing_indexes
    return indexes


def _has_higher_spacing_overlap(channel, interval_index):
    starts, prefix_max_ends = interval_index
    channel_low = channel['low'] - channel['cs'] / 2
    channel_high = channel['low'] + channel['cs'] / 2
    last_candidate = bisect_right(starts, channel_high + 1e-9) - 1
    return (
        last_candidate >= 0
        and prefix_max_ends[last_candidate] >= channel_low - 1e-9
    )


def build_ota_upgrade_plan(
    source_freq_mhz, sink_freq_mhz, freq_key, plan, source_odu_range='',
    sink_odu_range='', current_cs=None, *, _overlap_indexes=None,
):
    """Find the current OTA channel and compatible higher-CS upgrades."""
    if _overlap_indexes is None:
        _overlap_indexes = _build_ota_overlap_indexes(plan)
    current_cs = normalize_ota_cs(current_cs) if current_cs is not None else None
    try:
        source_values = parse_frequency_values(source_freq_mhz)
        sink_values = parse_frequency_values(sink_freq_mhz)
        source_range_values = parse_frequency_values(source_odu_range)
        sink_range_values = parse_frequency_values(sink_odu_range)
        values_are_odu_fallback = (
            len(source_range_values) >= 2 and len(sink_range_values) >= 2
            and source_values and sink_values
            and (
                (
                    abs(source_values[0] - source_range_values[0]) <= 0.1
                    and abs(sink_values[0] - source_range_values[1]) <= 0.1
                )
                or (
                    abs(source_values[0] - sink_range_values[1]) <= 0.1
                    and abs(sink_values[0] - sink_range_values[0]) <= 0.1
                )
            )
        )
        if values_are_odu_fallback:
            source_values = []
            sink_values = []
        source_candidates = source_values or source_range_values
        sink_candidates = sink_values or sink_range_values
        if not source_candidates or not sink_candidates:
            return None
        frequencies = sorted([source_candidates[0], sink_candidates[0]])
        source_target = source_values[0] if source_values else sum(source_range_values) / len(source_range_values)
        sink_target = sink_values[0] if sink_values else sum(sink_range_values) / len(sink_range_values)
    except (TypeError, ValueError):
        return None
    if len(frequencies) != 2 or frequencies[0] == frequencies[1]:
        return None

    matching_bands = plan.get('bands', [])
    if freq_key:
        preferred = [band for band in matching_bands if str(freq_key) in band.get('name', '')]
        matching_bands = preferred + [band for band in matching_bands if band not in preferred]

    for band in matching_bands:
        band_overlap_indexes = _overlap_indexes.get(id(band), {})
        current = None
        candidate_spacings = sorted(band.get('cs', []))
        if current_cs is not None:
            candidate_spacings = [spacing for spacing in candidate_spacings if abs(spacing - current_cs) <= 0.1]
        for spacing in candidate_spacings:
            matching_channels = []
            for channel in band.get('rows', {}).get(f'{spacing:.1f}', []):
                source_match = frequency_value_matches(channel['high'], source_candidates) and frequency_value_matches(channel['low'], sink_candidates)
                reversed_match = frequency_value_matches(channel['low'], source_candidates) and frequency_value_matches(channel['high'], sink_candidates)
                if source_match or reversed_match:
                    direct_score = abs(channel['high'] - source_target) + abs(channel['low'] - sink_target)
                    reversed_score = abs(channel['low'] - source_target) + abs(channel['high'] - sink_target)
                    matching_channels.append((min(direct_score, reversed_score), channel))
            if matching_channels:
                current = min(matching_channels, key=lambda item: item[0])[1]
            if current:
                break
        if not current:
            continue

        current_cs = current['cs']

        def channel_key(spacing, channel):
            return spacing, channel['low'], channel['high']

        def occupied_range(channel):
            return (
                channel['low'] - channel['cs'] / 2,
                channel['low'] + channel['cs'] / 2,
            )

        def ranges_overlap(first, second):
            first_low, first_high = occupied_range(first)
            second_low, second_high = occupied_range(second)
            return first_high >= second_low - 1e-9 and second_high >= first_low - 1e-9

        def is_adjacent_pair(lower_channel, higher_channel):
            """Match the two lower-CS channels surrounding a higher-CS channel."""
            lower_spacing = lower_channel['cs']
            expected_low = higher_channel['low'] - lower_spacing / 2
            expected_high = higher_channel['low'] + lower_spacing / 2
            return (
                abs(lower_channel['low'] - expected_low) <= 0.1
                or abs(lower_channel['low'] - expected_high) <= 0.1
            )

        current_key = channel_key(current_cs, current)
        associated_keys = {current_key}
        direct_upgrade_keys = set()
        upgrades = []
        sorted_spacings = sorted(band.get('cs', []))

        def collect_lower_family(start_channel):
            family_keys = {channel_key(start_channel['cs'], start_channel)}
            downward_frontier = [start_channel]
            for spacing in reversed([value for value in sorted_spacings if value < start_channel['cs']]):
                higher_channels = downward_frontier
                candidates = band.get('rows', {}).get(f'{spacing:.1f}', [])
                matches = [
                    channel for channel in candidates
                    if any(is_adjacent_pair(channel, higher) for higher in higher_channels)
                ]
                family_keys.update(channel_key(spacing, channel) for channel in matches)
                downward_frontier = matches
            return family_keys

        # A currently used superior channel also occupies its lower-CS
        # constituents. Walk downward so those channels are highlighted.
        associated_keys.update(collect_lower_family(current))

        frontier = [current]

        for spacing in sorted_spacings:
            if spacing <= current_cs:
                continue
            candidates = band.get('rows', {}).get(f'{spacing:.1f}', [])
            lower_spacing = max((value for value in sorted_spacings if value < spacing), default=current_cs)
            lower_channels = list(frontier)
            matches = [channel for channel in candidates if any(is_adjacent_pair(base, channel) for base in lower_channels)]
            sibling_channels = [
                channel for channel in band.get('rows', {}).get(f'{lower_spacing:.1f}', [])
                if any(is_adjacent_pair(channel, match) for match in matches)
            ]
            lower_channels.extend(sibling_channels)
            matches = [channel for channel in candidates if any(is_adjacent_pair(base, channel) for base in lower_channels)]
            for channel in matches:
                associated_keys.add(channel_key(spacing, channel))
            for channel in sibling_channels:
                if any(is_adjacent_pair(channel, match) for match in matches):
                    associated_keys.add(channel_key(lower_spacing, channel))
            if abs(current_cs - 28.0) <= 0.1 and abs(spacing - 56.0) <= 0.1:
                direct_matches = [
                    channel for channel in candidates
                    if is_adjacent_pair(current, channel)
                ]
            else:
                direct_matches = [channel for channel in candidates if ranges_overlap(channel, current)]
            direct_upgrade_keys.update(channel_key(spacing, channel) for channel in direct_matches)
            upgrades.append({'cs': spacing, 'channels': direct_matches})
            frontier = matches

        layers = []
        for spacing in sorted(band.get('cs', [])):
            channels = []
            for channel in band.get('rows', {}).get(f'{spacing:.1f}', []):
                pair = (channel['low'], channel['high'])
                key = channel_key(spacing, channel)
                is_current = spacing == current_cs and pair == (current['low'], current['high'])
                is_upgrade = key in direct_upgrade_keys
                is_downgrade = spacing < current_cs and key in associated_keys
                is_associated = key in associated_keys
                is_associated_upgrade = (
                    key in associated_keys
                    and _has_higher_spacing_overlap(
                        channel, band_overlap_indexes[spacing]
                    )
                )
                channels.append({
                    **channel,
                    'isCurrent': is_current,
                    'isUpgrade': is_upgrade,
                    'isDowngrade': is_downgrade,
                    'isDowngradeable': is_downgrade,
                    'isAssociated': is_associated,
                    'isAssociatedUpgrade': is_associated_upgrade,
                })
            layers.append({'cs': spacing, 'channels': channels})

        return {
            'band': band['name'],
            'current': current,
            'used': {
                'source': source_candidates[0],
                'sink': sink_candidates[0],
            },
            'layers': layers,
            'upgrades': upgrades,
        }

    return None


def add_ota_upgrade_plans(links, csv_path=None, ota_plan=None):
    """Attach OTA upgrade data to parsed MLR links."""
    plan = ota_plan if ota_plan is not None else load_ota_frequency_plan(csv_path)
    overlap_indexes = _build_ota_overlap_indexes(plan)
    for link in links:
        source_frequency = link.get('srcFreqMHz')
        sink_frequency = link.get('skFreqMHz')
        current_cs = normalize_ota_cs(
            link.get('srcRadio', {}).get('bw') or link.get('skRadio', {}).get('bw')
        )
        selected_plan = build_ota_upgrade_plan(
            source_frequency, sink_frequency, link.get('freqKey'), plan,
            link.get('srcOduFreqRange'), link.get('skOduFreqRange'), current_cs,
            _overlap_indexes=overlap_indexes,
        )
        fallback_plan = None
        if current_cs is not None and (
            selected_plan is None
            or selected_plan.get('current', {}).get('cs') != current_cs
        ):
            fallback_plan = build_ota_upgrade_plan(
                source_frequency, sink_frequency, link.get('freqKey'), plan,
                link.get('srcOduFreqRange'), link.get('skOduFreqRange'),
                _overlap_indexes=overlap_indexes,
            )
        link['otaPlan'] = selected_plan or fallback_plan
        if current_cs is not None and (selected_plan is None or selected_plan.get('current', {}).get('cs') != current_cs):
            link['otaMismatch'] = {
                'mlrCs': current_cs,
                'otaCs': fallback_plan.get('current', {}).get('cs') if fallback_plan else None,
            }
        else:
            link['otaMismatch'] = None
    return links

# ---------- CONGESTION EXCEL PARSING ----------
def parse_congestion_excel(file_bytes):
    """
    Parse the congestion Excel file (bytes) and return a dict with:
      - 'links': list of dicts with wilaya, linkName, bwUtil, bwKbps, drop, rang, isNoTraffic
      - 'summary': dict with wilaya summary (counts per range including No traffic)
      - 'topUtil': list of top links by BW utilization (from Throughput statistic sheet)
      - 'topDrop': list of top links by Drop (from Throughput statistic sheet)
    
    Wilaya is derived from the link name by matching Site Codes from Wilayas.csv.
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
    # Prefer the report's ALL sheet, but support default worksheet names too.
    all_sheet = next((sheet for sheet in sheet_names if 'all' in sheet.lower()), sheet_names[0])

    if all_sheet:
        df_all = pd.read_excel(xl, sheet_name=all_sheet, dtype=str)
        # The report's column titles are unreliable, so use the documented
        # positional layout. Drop (%) is optional in five-column reports.
        if df_all.shape[1] < 5:
            raise ValueError(
                'The congestion sheet must contain at least five columns '
                '(Wilaya, link name, utilization, kbps, and range).'
            )

        has_drop_column = df_all.shape[1] >= 6

        def is_na_token(s):
            if s is None or pd.isna(s):
                return True
            cleaned = str(s).strip().upper()
            return cleaned in ('NA', 'N/A', '#N/A', 'NAN', 'NONE', '-', '', 'NO TRAFFIC', 'NO TRAFFIC RECORDED', '[NO TRAFFIC RECORDED]', '[NO TRAFFIC]', '[NA]')

        raw_rows = []
        for row in df_all.itertuples(index=False, name=None):
            link_name_raw = str(row[1] if pd.notna(row[1]) else '').strip()
            link_name = re.sub(r'\s+', '', link_name_raw)
            if not link_name:
                continue

            raw_wilaya = str(row[0] if pd.notna(row[0]) else '').strip()
            raw_util = str(row[2] if pd.notna(row[2]) else '').strip()
            raw_kbps = str(row[3] if pd.notna(row[3]) else '').strip()
            raw_drop = str(row[4] if has_drop_column and pd.notna(row[4]) else '').strip()
            raw_rang = str(row[5] if has_drop_column and pd.notna(row[5]) else (row[4] if pd.notna(row[4]) else '')).strip()

            parsed_util = parse_float(raw_util)
            parsed_kbps = parse_float(raw_kbps)
            parsed_drop = parse_float(raw_drop)

            is_no_traffic = parsed_util is None and parsed_kbps is None

            derived_wilaya = get_wilaya_from_link_name(link_name, wilayas_map) or (normalize_wilaya_name(raw_wilaya) if raw_wilaya else '—') or '—'

            if is_no_traffic:
                bw_util_val = 'NA'
                bw_kbps_val = 'NA'
                drop_val = 'NA'
                rang_val = 'No traffic recorded'
            else:
                bw_util_val = parsed_util
                bw_kbps_val = parsed_kbps
                if has_drop_column and parsed_drop is not None:
                    if parsed_drop <= 48:
                        drop_val = round(parsed_drop / 48 * 100, 2)
                    else:
                        drop_val = round(parsed_drop, 2)
                elif parsed_drop is not None:
                    drop_val = round(parsed_drop, 2)
                else:
                    drop_val = None

                if raw_rang and not is_na_token(raw_rang):
                    rang_val = raw_rang
                else:
                    rang_val = None

            raw_rows.append({
                'wilaya': derived_wilaya,
                'linkName': link_name,
                'bwUtil': bw_util_val,
                'bwKbps': bw_kbps_val,
                'drop': drop_val,
                'rang': rang_val,
                'isNoTraffic': is_no_traffic
            })

        links = deduplicate_by_link_name(raw_rows)

    # 2. Build summary from links (using the new wilaya assignments)
    summary_data = {}
    if links:
        # Group links by wilaya and congestion range
        wilaya_stats = {}
        for link in links:
            wilaya = link.get('wilaya', '—')
            bw_util = link.get('bwUtil')
            is_no_traffic = link.get('isNoTraffic', False)
            
            if wilaya not in wilaya_stats:
                wilaya_stats[wilaya] = {
                    'No traffic': 0, '70-80%': 0, '80-90%': 0,
                    '90-100%': 0, 'Utilization unavailable': 0, 'total': 0,
                }
            
            wilaya_stats[wilaya]['total'] += 1
            
            # Categorize by BW utilization range
            if is_no_traffic:
                wilaya_stats[wilaya]['No traffic'] += 1
            elif bw_util == 'NA' or bw_util is None:
                wilaya_stats[wilaya]['Utilization unavailable'] += 1
            else:
                try:
                    util = float(bw_util)
                    if 70 <= util < 80:
                        wilaya_stats[wilaya]['70-80%'] += 1
                    elif 80 <= util < 90:
                        wilaya_stats[wilaya]['80-90%'] += 1
                    elif 90 <= util <= 100:
                        wilaya_stats[wilaya]['90-100%'] += 1
                except (ValueError, TypeError):
                    wilaya_stats[wilaya]['Utilization unavailable'] += 1
        
        # Convert to summary_data format
        for wilaya, stats in wilaya_stats.items():
            summary_data[wilaya] = {
                'No traffic': stats.get('No traffic', 0),
                '70-80%': stats['70-80%'],
                '80-90%': stats['80-90%'],
                '90-100%': stats['90-100%'],
                'Utilization unavailable': stats['Utilization unavailable'],
                'total': stats['total']
            }
        
        # Calculate grand total if multiple wilayas exist
        if summary_data and len(summary_data) > 1:
            total_general = {
                'No traffic': 0, '70-80%': 0, '80-90%': 0,
                '90-100%': 0, 'Utilization unavailable': 0, 'total': 0,
            }
            for stats in summary_data.values():
                total_general['No traffic'] += stats.get('No traffic', 0)
                total_general['70-80%'] += stats.get('70-80%', 0)
                total_general['80-90%'] += stats.get('80-90%', 0)
                total_general['90-100%'] += stats.get('90-100%', 0)
                total_general['Utilization unavailable'] += stats.get('Utilization unavailable', 0)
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
