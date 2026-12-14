"""
Flask web app for Huawei Microwave Link Report analysis with congestion data.
"""

import os
import secrets
import threading
import time
from io import BytesIO

import pandas as pd
from flask import Flask, jsonify, render_template, request, send_file

from parser import (
    add_ota_upgrade_plans,
    find_gne_routes,
    load_ota_frequency_plan,
    parse_congestion_excel,
    parse_csv_to_links,
    parse_gne_in_service_excel,
    parse_nokia_congestion_excel,
    parse_nokia_link_table,
)


APP_VERSION = '0.6.6-beta'


def create_app() -> Flask:
    """Create and configure the Flask application."""
    app = Flask(__name__)
    app.config.from_mapping(
        JSON_SORT_KEYS=False,
        MAX_CONTENT_LENGTH=16 * 1024 * 1024,
        DEBUG=os.environ.get("FLASK_DEBUG", "0") == "1",
        APP_VERSION=APP_VERSION,
    )
    # Keep uploaded analysis data server-side; the browser sends only an opaque
    # key and source site for route lookups.
    route_sessions = {}
    route_sessions_lock = threading.Lock()

    def save_route_session(links, gnes):
        now = time.monotonic()
        with route_sessions_lock:
            expired = [key for key, value in route_sessions.items() if now - value['updated'] > 3600]
            for key in expired:
                route_sessions.pop(key, None)
            token = secrets.token_urlsafe(24)
            if len(route_sessions) >= 100:
                oldest = min(route_sessions, key=lambda key: route_sessions[key]['updated'])
                route_sessions.pop(oldest, None)
            compact_links = [{
                'gneIndex': index,
                'linkName': link.get('linkName'),
                'srcNE': link.get('srcNE'),
                'sinkNE': link.get('sinkNE'),
                'srcRx': link.get('srcRx'),
                'skRx': link.get('skRx'),
                'freqKey': link.get('freqKey'),
                'vendor': link.get('vendor'),
                'protection': link.get('protection') or link.get('nokiaConfig'),
                'congestion': ({'bwUtil': (link.get('congestion') or {}).get('bwUtil'), 'isDefault': (link.get('congestion') or {}).get('isDefault')} if link.get('congestion') else None),
            } for index, link in enumerate(links)]
            route_sessions[token] = {'links': compact_links, 'gnes': gnes, 'updated': now}
        return token

    @app.route('/')
    def index():
        """Serve the main dashboard page."""
        return render_template('index.html', app_version=APP_VERSION)

    @app.route('/alpha/frequency-plan')
    def alpha_frequency_plan():
        """Return the OTA frequency plan used by the Alpha design workspace."""
        try:
            plan_path = os.path.join(app.root_path, 'Frequencies_OTA.csv')
            return jsonify(load_ota_frequency_plan(plan_path))
        except (OSError, ValueError, KeyError) as e:
            app.logger.exception('Could not load the OTA frequency plan')
            return jsonify({'error': 'Could not load Frequencies_OTA.csv: ' + str(e)}), 500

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
            ota_plan = load_ota_frequency_plan(
                os.path.join(app.root_path, 'Frequencies_OTA.csv')
            )
            links = parse_csv_to_links(csv_text, ota_plan=ota_plan)
            add_ota_upgrade_plans(links, ota_plan=ota_plan)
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
            for link in data.get('links', []):
                link['vendor'] = 'Huawei'
            return jsonify(data)
        except ImportError as e:
            if 'openpyxl' in str(e):
                return jsonify({'error': 'Missing dependency: openpyxl. Please run: pip install openpyxl'}), 500
            return jsonify({'error': str(e)}), 500
        except Exception as e:
            return jsonify({'error': str(e)}), 500

    @app.route('/upload_nokia_link_table', methods=['POST'])
    def upload_nokia_link_table():
        """Upload Nokia's Link Table workbook and return normalized links."""
        if 'file' not in request.files:
            return jsonify({'error': 'No file part'}), 400
        file = request.files['file']
        if file.filename == '':
            return jsonify({'error': 'No selected file'}), 400
        if not file.filename.lower().endswith(('.xlsx', '.xls')):
            return jsonify({'error': 'File must be Excel (.xlsx or .xls)'}), 400
        try:
            links = parse_nokia_link_table(file.read())
            add_ota_upgrade_plans(links, os.path.join(app.root_path, 'Frequencies_OTA.csv'))
            return jsonify(links)
        except ImportError as e:
            return jsonify({'error': str(e)}), 500
        except Exception as e:
            return jsonify({'error': str(e)}), 500

    @app.route('/upload_nokia_congestion', methods=['POST'])
    def upload_nokia_congestion():
        """Upload Nokia's NFM-P Link Table congestion workbook."""
        if 'file' not in request.files:
            return jsonify({'error': 'No file part'}), 400
        file = request.files['file']
        if file.filename == '':
            return jsonify({'error': 'No selected file'}), 400
        if not file.filename.lower().endswith(('.xlsx', '.xls')):
            return jsonify({'error': 'File must be Excel (.xlsx or .xls)'}), 400
        try:
            return jsonify(parse_nokia_congestion_excel(file.read()))
        except ImportError as e:
            return jsonify({'error': str(e)}), 500
        except Exception as e:
            return jsonify({'error': str(e)}), 500

    @app.route('/upload_gne', methods=['POST'])
    def upload_gne():
        """Upload the active GNE inventory workbook."""
        if 'file' not in request.files:
            return jsonify({'error': 'No file part'}), 400
        file = request.files['file']
        if file.filename == '':
            return jsonify({'error': 'No selected file'}), 400
        if not file.filename.lower().endswith(('.xlsx', '.xls')):
            return jsonify({'error': 'File must be Excel (.xlsx or .xls)'}), 400
        try:
            gnes = parse_gne_in_service_excel(file.read())
            if not gnes:
                return jsonify({'error': 'The workbook contains no in-service GNE records'}), 400
            return jsonify(gnes)
        except ImportError as e:
            return jsonify({'error': str(e)}), 500
        except Exception as e:
            return jsonify({'error': str(e)}), 400

    @app.route('/route_session', methods=['POST'])
    def create_route_session():
        """Store current browser link inventory and GNE records for path queries."""
        payload = request.get_json(silent=True) or {}
        links = payload.get('links') or []
        gnes = payload.get('gnes') or []
        if not links or not gnes:
            return jsonify({'error': 'Load link inventory and GNE data first'}), 400
        return jsonify({'routeSession': save_route_session(links, gnes)})

    @app.route('/gne_paths', methods=['POST'])
    def gne_paths():
        """Return shortest routes from a selected site to reachable GNEs."""
        payload = request.get_json(silent=True) or {}
        if not payload.get('siteCode'):
            return jsonify({'error': 'Select a source site'}), 400
        try:
            token = payload.get('routeSession')
            if token:
                with route_sessions_lock:
                    session = route_sessions.get(token)
                    if session:
                        session['updated'] = time.monotonic()
                if not session:
                    return jsonify({'error': 'Route session expired. Reload the link and GNE data.'}), 410
                links, gnes = session['links'], session['gnes']
            else:
                # Backwards compatible fallback for clients without session support.
                links, gnes = payload.get('links') or [], payload.get('gnes') or []
            if not gnes:
                return jsonify({'error': 'Upload a GNE workbook before searching routes'}), 400
            routes = find_gne_routes(
                links,
                gnes,
                payload['siteCode'],
                payload.get('selectedGne') or '',
            )

            def serialize_route_edge(edge):
                link = edge['link']
                congestion = link.get('congestion') or {}
                return {
                    'source': edge.get('sourceLabel', edge['source']),
                    'target': edge.get('targetLabel', edge['target']),
                    'linkIndex': link.get('gneIndex'),
                    'linkName': link.get('linkName'),
                    'bwUtil': None if congestion.get('isDefault') else congestion.get('bwUtil'),
                    'rslSource': edge.get('sourceRx'),
                    'rslTarget': edge.get('targetRx'),
                    'freqKey': link.get('freqKey'),
                    'vendor': link.get('vendor'),
                    'protection': link.get('protection') or link.get('nokiaConfig'),
                }

            compact_routes = []
            for route in routes:
                compact_routes.append({
                    'gne': route['gne'],
                    'hops': route['hops'],
                    'avgUtilization': route['avgUtilization'],
                    'peakUtilization': route.get('peakUtilization'),
                    'pathNeighborTotal': route.get('pathNeighborTotal'),
                    'isShortest': route.get('isShortest', False),
                    'isLeastUtilized': route.get('isLeastUtilized', False),
                    'links': [{
                        **serialize_route_edge(edge),
                        'parallelLinks': [serialize_route_edge(parallel_edge) for parallel_edge in edge.get('parallelLinks', [edge])],
                    } for edge in route['links']],
                })
            return jsonify(compact_routes)
        except Exception as e:
            return jsonify({'error': str(e)}), 400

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

            df = pd.DataFrame(links)
            columns = [
                'linkName', 'vendor', 'wilaya', 'protection', 'srcNE', 'srcBoard', 'sinkNE', 'sinkBoard',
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

            export_columns = [col for col in columns if col in df.columns]
            df_export = df[export_columns].copy()

            if 'congestion' in df_export.columns:
                for key in ['wilaya', 'bwUtil', 'bwKbps', 'drop', 'rang']:
                    df_export[key] = df_export['congestion'].apply(
                        lambda x: x.get(key) if x and isinstance(x, dict) else None
                    )
                df_export = df_export.drop(columns=['congestion'])

            rename_map = {
                'linkName': 'Link Name',
                'vendor': 'Vendor',
                'wilaya': 'Wilaya',
                'protection': 'Protection',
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
                'bwUtil': 'BW Utilization (%)',
                'bwKbps': 'BW Utilization (kbps)',
                'drop': 'Drop (%)',
                'rang': 'Rang(%)'
            }
            df_export = df_export.rename(columns=rename_map)

            output = BytesIO()
            with pd.ExcelWriter(output, engine='openpyxl') as writer:
                df_export.to_excel(writer, sheet_name='Merged Data', index=False)

                summary_data = data.get('summary', {})
                if summary_data:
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
                        pd.DataFrame(summary_rows).to_excel(writer, sheet_name='Congestion Summary', index=False)

            output.seek(0)
            return send_file(
                output,
                mimetype='application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
                as_attachment=True,
                download_name='microwave_links_export.xlsx'
            )

        except Exception as e:
            return jsonify({'error': str(e)}), 500

    return app


app = create_app()


if __name__ == '__main__':
    app.run(debug=app.config['DEBUG'], host='0.0.0.0', port=41007)
