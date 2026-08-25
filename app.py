"""
Flask web app for Huawei Microwave Link Report analysis with congestion data.
"""

from flask import Flask, render_template, request, jsonify, send_file
from parser import parse_csv_to_links, parse_congestion_excel
import pandas as pd
from io import BytesIO

app = Flask(__name__)

@app.route('/')
def index():
    """Serve the main dashboard page."""
    return render_template('index.html')

@app.route('/upload', methods=['POST'])
def upload():
    """Upload a CSV file and return parsed links as JSON."""
    if 'file' not in request.files:
        return jsonify({'error': 'No file part'}), 400
    file = request.files['file']
    if file.filename == '':
        return jsonify({'error': 'No selected file'}), 400
    if not file.filename.lower().endswith('.csv'):
        return jsonify({'error': 'File must be CSV'}), 400
    try:
        csv_text = file.read().decode('utf-8-sig')
        links = parse_csv_to_links(csv_text)
        return jsonify(links)
    except Exception as e:
        return jsonify({'error': str(e)}), 500

@app.route('/upload_congestion', methods=['POST'])
def upload_congestion():
    """Upload a congestion Excel file and return parsed data as JSON."""
    if 'file' not in request.files:
        return jsonify({'error': 'No file part'}), 400
    file = request.files['file']
    if file.filename == '':
        return jsonify({'error': 'No selected file'}), 400
    if not file.filename.lower().endswith(('.xlsx', '.xls')):
        return jsonify({'error': 'File must be Excel (.xlsx or .xls)'}), 400
    try:
        excel_bytes = file.read()
        data = parse_congestion_excel(excel_bytes)
        return jsonify(data)
    except ImportError as e:
        if 'openpyxl' in str(e):
            return jsonify({'error': 'Missing dependency: openpyxl. Please run: pip install openpyxl'}), 500
        return jsonify({'error': str(e)}), 500
    except Exception as e:
        return jsonify({'error': str(e)}), 500

@app.route('/export', methods=['POST'])
def export_data():
    """Export merged data to Excel."""
    try:
        data = request.get_json()
        if not data or 'links' not in data:
            return jsonify({'error': 'No data to export'}), 400

        links = data['links']
        if not links:
            return jsonify({'error': 'No links to export'}), 400

        # Convert to DataFrame
        df = pd.DataFrame(links)

        # Select and reorder columns for export
        columns = [
            'linkName', 'srcNE', 'srcBoard', 'sinkNE', 'sinkBoard',
            'level', 'levelRaw', 'srcFreq', 'skFreq', 'freqKey',
            'freqMismatch', 'type', 'plaId',
            'srcEquip', 'skEquip', 'srcStation', 'skStation',
            'srcFreqMHz', 'skFreqMHz',
            'srcXPICPolarization', 'skXPICPolarization',
            'srcRadio', 'skRadio',
            'srcTx', 'skTx', 'srcRx', 'skRx',
            'srcGuarE1', 'skGuarE1',
            'congestion'
        ]

        # Keep only existing columns
        export_columns = [col for col in columns if col in df.columns]
        df_export = df[export_columns].copy()

        # Flatten congestion data if present
        if 'congestion' in df_export.columns:
            # Extract congestion fields
            congestion_cols = []
            for idx, row in df_export.iterrows():
                if row['congestion'] and isinstance(row['congestion'], dict):
                    for key in ['wilaya', 'bwUtil', 'bwKbps', 'drop', 'rang']:
                        if key not in congestion_cols:
                            congestion_cols.append(key)
            # Expand congestion dict into separate columns
            for key in ['wilaya', 'bwUtil', 'bwKbps', 'drop', 'rang']:
                df_export[key] = df_export['congestion'].apply(
                    lambda x: x.get(key) if x and isinstance(x, dict) else None
                )
            # Drop the original congestion column
            df_export = df_export.drop(columns=['congestion'])

        # Rename columns for readability
        rename_map = {
            'linkName': 'Link Name',
            'srcNE': 'Source NE',
            'srcBoard': 'Source Board',
            'sinkNE': 'Sink NE',
            'sinkBoard': 'Sink Board',
            'level': 'Level (Mbit/s)',
            'levelRaw': 'Level Raw',
            'srcFreq': 'Source Frequency (GHz)',
            'skFreq': 'Sink Frequency (GHz)',
            'freqKey': 'Frequency Band',
            'freqMismatch': 'Frequency Mismatch',
            'type': 'Link Type',
            'plaId': 'PLA ID',
            'srcEquip': 'Source Equipment',
            'skEquip': 'Sink Equipment',
            'srcStation': 'Source Station Type',
            'skStation': 'Sink Station Type',
            'srcFreqMHz': 'Source NE Frequency (MHz)',
            'skFreqMHz': 'Sink NE Frequency (MHz)',
            'srcXPICPolarization': 'Source XPIC Polarization',
            'skXPICPolarization': 'Sink XPIC Polarization',
            'srcRadio': 'Source Radio Mode',
            'skRadio': 'Sink Radio Mode',
            'srcTx': 'Source Tx Power (dBm)',
            'skTx': 'Sink Tx Power (dBm)',
            'srcRx': 'Source Rx Power (dBm)',
            'skRx': 'Sink Rx Power (dBm)',
            'srcGuarE1': 'Source Guaranteed E1',
            'skGuarE1': 'Sink Guaranteed E1',
            'wilaya': 'Wilaya',
            'bwUtil': 'BW Utilization (%)',
            'bwKbps': 'BW Utilization (kbps)',
            'drop': 'Drop (%)',
            'rang': 'Rang(%)'
        }
        df_export = df_export.rename(columns=rename_map)

        # Create Excel file
        output = BytesIO()
        with pd.ExcelWriter(output, engine='openpyxl') as writer:
            df_export.to_excel(writer, sheet_name='Merged Data', index=False)

            # Add a second sheet with summary stats if available
            summary_data = data.get('summary', {})
            if summary_data:
                # Convert summary to DataFrame
                summary_rows = []
                for wilaya, stats in summary_data.items():
                    summary_rows.append({
                        'Wilaya': wilaya,
                        '70-80%': stats.get('70-80%', 0),
                        '80-90%': stats.get('80-90%', 0),
                        '90-100%': stats.get('90-100%', 0),
                        'Total': stats.get('total', 0)
                    })
                if summary_rows:
                    df_summary = pd.DataFrame(summary_rows)
                    df_summary.to_excel(writer, sheet_name='Congestion Summary', index=False)

        output.seek(0)
        return send_file(
            output,
            mimetype='application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
            as_attachment=True,
            download_name='microwave_links_export.xlsx'
        )

    except Exception as e:
        return jsonify({'error': str(e)}), 500

if __name__ == '__main__':
    app.run(debug=True, host='0.0.0.0', port=5000)
