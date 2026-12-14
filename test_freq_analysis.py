from io import BytesIO
from pathlib import Path

import openpyxl
import pytest

from app import create_app
from parser import add_ota_upgrade_plans, build_ota_upgrade_plan, find_gne_routes, get_freq_key, infer_freq_from_mhz, load_ota_frequency_plan, parse_congestion_excel, parse_csv_to_links, parse_gne_in_service_excel, parse_nokia_congestion_excel, parse_nokia_link_table, resolve_link_frequency_pair, resolve_station_types

DATA_DIR = Path(__file__).resolve().parent / 'Links and congs'
MLR_REPORT = DATA_DIR / 'Microwave Link Report_11-09-2026_02-53-54.csv'
GNE_WORKBOOK = DATA_DIR / 'GNE global In service & Planned.xlsx'


def require_local_fixtures(*paths):
    missing = [path.name for path in paths if not path.is_file()]
    if missing:
        pytest.skip(f"Requires local-only report fixture(s): {', '.join(missing)}")


def test_create_app_sets_safe_default_config():
    app = create_app()
    assert app is not None
    assert app.config["JSON_SORT_KEYS"] is False
    assert app.config["MAX_CONTENT_LENGTH"] == 16 * 1024 * 1024
    assert app.config["APP_VERSION"] == "0.6.6-beta"
    html = app.test_client().get("/").get_data(as_text=True)
    assert "v0.6.6-beta" in html
    assert '<h2 class="backhaul-title">Backhaul Design Studio' in html
    assert 'title="Alpha version under testing">Alpha</span>' in html
    assert '<select id="wilayaChartVendorFilter"' in html
    assert 'title="Reset region, vendor and Wilaya filters"' in html


def test_ota_frequency_plan_matches_link_channels():
    plan = load_ota_frequency_plan('Frequencies_OTA.csv')
    links = [
        {'srcFreqMHz': '14812.5', 'skFreqMHz': '15232.5', 'freqKey': '15'},
        {'srcFreqMHz': '39410.0', 'skFreqMHz': '38150.0', 'freqKey': '38'},
    ]

    assert len(plan['bands']) > 0
    add_ota_upgrade_plans(links, 'Frequencies_OTA.csv')
    assert links[0]['otaPlan']['current']['cs'] == 7
    assert [upgrade['cs'] for upgrade in links[0]['otaPlan']['upgrades']] == [14, 28, 56]
    assert len(links[0]['otaPlan']['upgrades'][0]['channels']) == 2
    assert links[1]['otaPlan']['band'] == '38 Ghz'
    assert links[1]['otaPlan']['current']['cs'] == 56


    assert [upgrade['cs'] for upgrade in links[1]['otaPlan']['upgrades']] == [112]
    assert [layer['cs'] for layer in links[1]['otaPlan']['layers']] == [7, 14, 28, 56, 112]
    current_layer = next(layer for layer in links[1]['otaPlan']['layers'] if layer['cs'] == 56)
    assert sum(channel['isCurrent'] for channel in current_layer['channels']) == 1
    assert links[1]['otaPlan']['used'] == {'source': 39410.0, 'sink': 38150.0}

    seven_mhz = next(layer for layer in links[0]['otaPlan']['layers'] if layer['cs'] == 7)
    fourteen_mhz = next(layer for layer in links[0]['otaPlan']['layers'] if layer['cs'] == 14)
    assert any(channel['isAssociated'] for channel in seven_mhz['channels'])
    assert any(channel['isUpgrade'] for channel in fourteen_mhz['channels'])

    exact_42 = build_ota_upgrade_plan('40651.5', '42151.5', '42', plan)
    marked_7 = [channel['low'] for layer in exact_42['layers'] if layer['cs'] == 7 for channel in layer['channels'] if channel['isAssociated']]
    assert marked_7 == [40651.5, 40658.5]

    superior_42 = build_ota_upgrade_plan('40648', '42148', '42', plan)
    lower_14 = [channel['low'] for layer in superior_42['layers'] if layer['cs'] == 14 for channel in layer['channels'] if channel['isAssociated']]
    assert lower_14 == [40641.0, 40655.0]

    cs_28 = build_ota_upgrade_plan('15243', '14823', '15', plan, current_cs=28)
    assert cs_28['current']['cs'] == 28
    assert cs_28['current']['low'] == 14823.0
    assert cs_28['upgrades'][0]['channels'] == []

    cs_28_upgrade = build_ota_upgrade_plan('15271', '14851', '15', plan, current_cs=28)
    assert len(cs_28_upgrade['upgrades'][0]['channels']) == 1
    assert cs_28_upgrade['upgrades'][0]['channels'][0]['low'] == 14865.0

    eighteen = next(band for band in plan['bands'] if band['name'] == '18 GHz')
    assert eighteen['cs'] == [28.0, 56.0, 112.0]


def test_11ghz_frequency_normalization_uses_authoritative_ota_channels():
    plan = load_ota_frequency_plan('Frequencies_OTA.csv')
    assert get_freq_key('11') == '11'
    assert get_freq_key('10.7') == '11'
    assert infer_freq_from_mhz('10700') == '11'
    band = next(item for item in plan['bands'] if item['name'].startswith('11'))
    assert {40, 41, 42, 43, 44}.issubset(set(band['cs']))

    mlr_55 = build_ota_upgrade_plan('18930', '17920', '18', plan, current_cs=55)
    assert mlr_55['current']['cs'] == 56
    mlr_110 = build_ota_upgrade_plan('18930', '17920', '18', plan, current_cs=110)
    assert mlr_110['current']['cs'] == 112


def test_ota_mismatch_is_reported_when_mlr_cs_differs_from_same_frequency_csv_channel():
    links = [{
        'srcFreqMHz': '15229',
        'skFreqMHz': '14809',
        'freqKey': '15',
        'srcRadio': {'bw': 28},
        'skRadio': {'bw': 28},
    }]
    add_ota_upgrade_plans(links, 'Frequencies_OTA.csv')
    assert links[0]['otaMismatch'] == {'mlrCs': 28.0, 'otaCs': 14.0}


def test_resolve_link_frequency_pair_uses_odu_ranges_in_requested_order():
    plan = load_ota_frequency_plan('Frequencies_OTA.csv')
    assert resolve_link_frequency_pair(
        '—', '/', '[18695.000,19240.000]', '[17685.000,18230.000]'
    ) == (18695.0, 19240.0)
    assert resolve_link_frequency_pair(
        '—', '/', '/', '[17685.000,18230.000]'
    ) == (18230.0, 17685.0)
    assert resolve_station_types('TX high', 'TX high', '38864', '39452') == ('TX low', 'TX high')

    odu_only = build_ota_upgrade_plan(
        '—',
        '—',
        '18',
        plan,
        '[18695.000,19240.000]',
        '[17685.000,18230.000]',
    )
    assert 17685.0 <= odu_only['current']['low'] <= 18230.0
    assert 18695.0 <= odu_only['current']['high'] <= 19240.0


def test_resolve_link_frequency_pair_uses_ota_cs_before_odu_ranges():
    plan = load_ota_frequency_plan('Frequencies_OTA.csv')
    assert resolve_link_frequency_pair(
        '14812.5',
        '',
        '[18695.000,19240.000]',
        '[17685.000,18230.000]',
        7,
        '15',
        plan,
    ) == (14812.5, 15232.5)
    assert resolve_link_frequency_pair(
        '',
        '15232.5',
        '',
        '[17685.000,18230.000]',
        7,
        '15',
        plan,
    ) == (14812.5, 15232.5)
    assert resolve_link_frequency_pair(
        '14812.5', '', '', '', 14, '15', plan
    ) == ('14812.5', '')


def test_parse_csv_to_links_infers_missing_ne_frequency_from_ota_cs():
    csv_text = (
        'Link Name,Source NE Name,Sink NE Name,Source Frequency(GHz),'
        'Sink Frequency(GHz),Source NE Frequency (MHz),Sink NE Frequency (MHz),'
        'Source NE Radio Work Mode,Sink NE Radio Work Mode\n'
        'A,SourceA,SinkA,15,15,14812.5,,'
        '"5E1,7MHz_ACCP,2048QAM","5E1,7MHz_ACCP,2048QAM"'
    )

    links = parse_csv_to_links(csv_text)

    assert links[0]['srcFreqMHz'] == 14812.5
    assert links[0]['skFreqMHz'] == 15232.5
    assert links[0]['srcFreqPredicted'] is False
    assert links[0]['skFreqPredicted'] is True


def test_parse_csv_to_links_separates_same_name_by_frequency():
    csv_text = (
        'Link Name,Source NE Name,Sink NE Name,Source Frequency(GHz),'
        'Sink Frequency(GHz),Source NE Frequency (MHz),Sink NE Frequency (MHz),'
        'Source NE Radio Work Mode,Sink NE Radio Work Mode\n'
        'A,SourceA,SinkA,15,15,14812.5,15232.5,,\n'
        'A,SourceA,SinkA,15,15,14812.5,15232.5,,\n'
        'A,SourceA,SinkA,18,18,18500,18000,,'
    )

    links = parse_csv_to_links(csv_text)

    assert len(links) == 2
    assert [link['freqKey'] for link in links] == ['15', '18']



def test_parse_csv_to_links_handles_short_link_name_and_frequency_inference():
    lines = [
        "Microwave Link Report,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,",
        "Save Time:08/17/2026 02:28:58,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,",
        "User Name:babid,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,",
        "Data Source:NM,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,",
        ",,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,",
        ",,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,",
        ",,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,",
        ",,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,",
        ",,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,",
        ",,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,",
        ",,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,",
        "Link Name,Source NE Name,Source Board,Sink NE Name,Sink Board,Level,Source Frequency(GHz),Sink Frequency(GHz),Source NE Frequency (MHz),Sink NE Frequency (MHz),Source NE Radio Work Mode,Sink NE Radio Work Mode,Source NE Current Value of Transmit Power,Sink NE Current Value of Transmit Power,Source NE Current Value of Receive Power,Sink NE Current Value of Receive Power,Source NE Guaranteed E1 Capacity,Sink NE Guaranteed E1 Capacity,Source PLA Type,Sink PLA Type,Source PLA ID,Sink PLA ID,Source Equipment Information,Sink Equipment Information,Source Station Type,Sink Station Type,Source XPIC Polarization Direction,Sink XPIC Polarization Direction",
        "A,SourceA,Board1,SinkA,Board2,Hybrid(100Mbit/s),18,18,18500,18000,\"5E1,112MHz_ACCP,2048QAM\",\"5E1,112MHz_ACCP,2048QAM\",19,19,-10,-10,5,5,PLA,PLA,ID1,ID2,EQ1,EQ2,TX high,TX low,H,H",
    ]
    csv_text = "\n".join(lines)

    links = parse_csv_to_links(csv_text)

    assert len(links) == 1
    assert links[0]["linkName"] == "SourceA-SinkA"
    assert links[0]["freqKey"] == "18"
    assert links[0]["type"] == "PLA"
    assert links[0]["srcPLAId"] == "ID1"
    assert links[0]["skPLAId"] == "ID2"
    assert links[0]["srcPLAType"] == "PLA"
    assert links[0]["skPLAType"] == "PLA"


def test_parse_gne_in_service_reads_only_service_fields_and_expands_short_codes():
    workbook = openpyxl.Workbook()
    service = workbook.active
    service.title = 'GNE In Service'
    service.append(['Vendor', 'Wilaya', 'Code Site', 'Site Name', 'Sites FO', 'Type of FO', 'Protection', 'MW', 'Remarks', 'Routeur', 'Date'])
    service.append(['NOKIA', 'Alger', 'A44S291 (X082)', 'GNE North', 'Yes', 'OTA FO', '2FO + MW', 'SDH', 'In service', 'OK', '2020'])
    planned = workbook.create_sheet('GNE Planned 2026-2027')
    planned.append(['Wilaya', 'Commune', 'Code Site', 'GNE Name', 'Type'])
    planned.append(['Alger', 'Commune', 'A44X099', 'Future GNE', 'MW'])
    output = BytesIO()
    workbook.save(output)

    gnes = parse_gne_in_service_excel(output.getvalue())

    assert len(gnes) == 1
    assert gnes[0]['codeSite'] == 'A44S291 (X082)'
    assert gnes[0]['codes'] == ['A44S291', 'A44X082']
    assert 'date' not in gnes[0]


def test_parse_gne_in_service_accepts_core_site_header_typo():
    workbook = openpyxl.Workbook()
    service = workbook.active
    service.title = 'GNE In Service'
    service.append(['Vendor', 'Wilaya', 'Core Site', 'Site Name'])
    service.append(['NOKIA', 'Saida', 'O20S293', 'Relais Sfid'])
    output = BytesIO()
    workbook.save(output)

    gnes = parse_gne_in_service_excel(output.getvalue())

    assert gnes[0]['codeSite'] == 'O20S293'
    assert gnes[0]['codes'] == ['O20S293']


def test_gne_routes_find_the_supplied_o29x004_to_o29t112_path():
    require_local_fixtures(MLR_REPORT, GNE_WORKBOOK)
    links = parse_csv_to_links(MLR_REPORT.read_text(encoding='utf-8-sig'))
    gnes = parse_gne_in_service_excel(GNE_WORKBOOK.read_bytes())

    routes = find_gne_routes(links, gnes, 'O29X004', 'O29T112')

    assert len(routes) == 1
    assert routes[0]['gne']['codeSite'] == 'O29T112R'
    assert routes[0]['hops'] == 2
    assert routes[0]['avgUtilization'] is None
    assert not routes[0].get('isLeastUtilized', False)
    assert {edge['link']['linkName'] for edge in routes[0]['links']} == {
        'O29X051-O29X004-HW',
        'O29T112R-O29X051-SW4',
    }


def test_gne_route_ranks_measured_bandwidth_utilization():
    links = [
        {'linkName': 'O29X004-O29X051', 'srcNE': 'O29X004', 'sinkNE': 'O29X051', 'congestion': {'bwUtil': 32}},
        {'linkName': 'O29X051-O29T112', 'srcNE': 'O29X051', 'sinkNE': 'O29T112', 'congestion': {'bwUtil': 68}},
    ]
    gnes = [{'codeSite': 'O29T112', 'codes': ['O29T112']}]

    routes = find_gne_routes(links, gnes, 'O29X004')

    assert routes[0]['avgUtilization'] == 50
    assert routes[0]['isShortest'] is True
    assert routes[0]['isLeastUtilized'] is True


def test_gne_path_api_returns_rx_values_in_route_direction():
    links = [{
        'gneIndex': 0,
        'linkName': 'A01T001-A01X001',
        'srcNE': 'A01T001',
        'sinkNE': 'A01X001',
        'srcRx': -29.0,
        'skRx': -61.0,
        'congestion': {'bwUtil': 42.0},
    }]
    gnes = [{'codeSite': 'A01T001', 'siteName': 'Test GNE', 'codes': ['A01T001']}]

    response = create_app().test_client().post('/gne_paths', json={
        'siteCode': 'A01X001',
        'gnes': gnes,
        'links': links,
    })
    route_link = response.get_json()[0]['links'][0]

    assert response.status_code == 200
    assert route_link['source'] == 'A01X001'
    assert route_link['target'] == 'A01T001'
    assert route_link['rslSource'] == -61.0
    assert route_link['rslTarget'] == -29.0
    assert route_link['bwUtil'] == 42.0


def test_gne_path_api_requires_gne_workbook():
    response = create_app().test_client().post('/gne_paths', json={
        'siteCode': 'A01X001',
        'links': [{'linkName': 'A01X001-A01T001', 'srcNE': 'A01X001', 'sinkNE': 'A01T001'}],
    })

    assert response.status_code == 400
    assert response.get_json()['error'] == 'Upload a GNE workbook before searching routes'


def test_gne_upload_rejects_workbooks_without_in_service_records():
    workbook = openpyxl.Workbook()
    sheet = workbook.active
    sheet.title = 'GNE In Service'
    sheet.append(['Code Site'])
    workbook_bytes = BytesIO()
    workbook.save(workbook_bytes)
    workbook_bytes.seek(0)

    response = create_app().test_client().post('/upload_gne', data={
        'file': (workbook_bytes, 'gne.xlsx'),
    }, content_type='multipart/form-data')

    assert response.status_code == 400
    assert response.get_json()['error'] == 'The workbook contains no in-service GNE records'


def test_gne_api_keeps_parallel_circuits_with_independent_performance_and_frequency():
    links = [
        {
            'gneIndex': 0,
            'linkName': 'O29S471-O29X124-Exp-ISM8',
            'srcNE': 'O29S471_Sig (29X104)',
            'sinkNE': 'O29X124',
            'srcRx': -38.1,
            'skRx': -37.9,
            'freqKey': '15',
            'vendor': 'Huawei',
            'congestion': {'bwUtil': 49.0},
        },
        {
            'gneIndex': 1,
            'linkName': 'O29S471-O29X124-HW',
            'srcNE': 'O29X124',
            'sinkNE': 'O29S471_Sig (29X104)',
            'srcRx': -41.0,
            'skRx': -40.6,
            'freqKey': '18',
            'vendor': 'Huawei',
            'congestion': {'bwUtil': 76.0},
        },
    ]
    gnes = [{'codeSite': 'O29X124', 'siteName': 'Parallel test GNE', 'codes': ['O29X124']}]

    response = create_app().test_client().post('/gne_paths', json={
        'siteCode': 'O29S471',
        'gnes': gnes,
        'links': links,
    })
    route_link = response.get_json()[0]['links'][0]
    circuits = route_link['parallelLinks']

    assert response.status_code == 200
    assert [circuit['linkName'] for circuit in circuits] == [
        'O29S471-O29X124-Exp-ISM8',
        'O29S471-O29X124-HW',
    ]
    assert [(circuit['source'], circuit['target']) for circuit in circuits] == [
        ('O29S471_Sig (29X104)', 'O29X124'),
        ('O29S471_Sig (29X104)', 'O29X124'),
    ]
    assert [(circuit['freqKey'], circuit['bwUtil']) for circuit in circuits] == [('15', 49.0), ('18', 76.0)]
    assert [(circuit['rslSource'], circuit['rslTarget']) for circuit in circuits] == [
        (-38.1, -37.9),
        (-40.6, -41.0),
    ]
    assert [circuit['linkIndex'] for circuit in circuits] == [0, 1]


def test_gne_api_supports_more_than_two_parallel_circuits():
    frequencies = ['15', '18', '38']
    links = [{
        'gneIndex': index,
        'linkName': f'A01X001-A01X002-{frequency}',
        'srcNE': 'A01X001',
        'sinkNE': 'A01X002',
        'freqKey': frequency,
        'vendor': 'Huawei',
        'congestion': {'bwUtil': 20 + index},
    } for index, frequency in enumerate(frequencies)]
    gnes = [{'codeSite': 'A01T001', 'siteName': 'Parallel endpoint', 'codes': ['A01T001']}]
    links.extend([{
        'gneIndex': len(links),
        'linkName': 'A01X002-A01T001',
        'srcNE': 'A01X002',
        'sinkNE': 'A01T001',
        'freqKey': '15',
        'vendor': 'Huawei',
    }])

    response = create_app().test_client().post('/gne_paths', json={
        'siteCode': 'A01X001',
        'gnes': gnes,
        'links': links,
    })
    route = response.get_json()[0]

    assert response.status_code == 200
    assert route['hops'] == 2
    assert len(route['links'][0]['parallelLinks']) == 3
    assert [circuit['freqKey'] for circuit in route['links'][0]['parallelLinks']] == frequencies


def test_gne_route_stops_at_first_gne_instead_of_continuing_downstream():
    links = [
        {'linkName': 'A01X001-A01T001', 'srcNE': 'A01X001', 'sinkNE': 'A01T001'},
        {'linkName': 'A01T001-A01X002', 'srcNE': 'A01T001', 'sinkNE': 'A01X002'},
        {'linkName': 'A01X002-A01T002', 'srcNE': 'A01X002', 'sinkNE': 'A01T002'},
        {'linkName': 'A01X001-A01X003', 'srcNE': 'A01X001', 'sinkNE': 'A01X003'},
        {'linkName': 'A01X003-A01T003', 'srcNE': 'A01X003', 'sinkNE': 'A01T003'},
    ]
    gnes = [
        {'codeSite': 'A01T001', 'codes': ['A01T001']},
        {'codeSite': 'A01T002', 'codes': ['A01T002']},
        {'codeSite': 'A01T003', 'codes': ['A01T003']},
    ]

    routes = find_gne_routes(links, gnes, 'A01X001')

    assert [route['gne']['codeSite'] for route in routes] == ['A01T001', 'A01T003']
    assert [edge['link']['linkName'] for edge in routes[0]['links']] == ['A01X001-A01T001']
    assert [edge['link']['linkName'] for edge in routes[1]['links']] == [
        'A01X001-A01X003',
        'A01X003-A01T003',
    ]


def test_o29x051_stops_at_direct_gne_and_uses_supplied_congestion():
    require_local_fixtures(MLR_REPORT, GNE_WORKBOOK, Path('cong.xlsx'))
    links = parse_csv_to_links(MLR_REPORT.read_text(encoding='utf-8-sig'))
    congestion = parse_congestion_excel(Path('cong.xlsx').read_bytes())
    congestion_by_name = {
        str(link.get('linkName', '')).replace(' ', '').casefold(): link
        for link in congestion['links']
    }
    for link in links:
        key = str(link.get('linkName', '')).replace(' ', '').casefold()
        link['congestion'] = congestion_by_name.get(key)
    gnes = parse_gne_in_service_excel(GNE_WORKBOOK.read_bytes())

    routes = find_gne_routes(links, gnes, 'O29X051')
    target = next(route for route in routes if 'O29T112' in route['gne']['codes'])

    assert target['hops'] == 1
    assert target['avgUtilization'] == 53.54
    assert target['links'][0]['link']['linkName'] == 'O29T112R-O29X051-SW4'
    assert (target['links'][0]['source'], target['links'][0]['target']) == ('O29X051', 'O29T112')


def test_o29s471_to_o29x124_parallel_links_keep_separate_metrics_and_frequency():
    require_local_fixtures(MLR_REPORT, Path('cong.xlsx'))
    links = parse_csv_to_links(MLR_REPORT.read_text(encoding='utf-8-sig'))
    parallel_links = [
        link for link in links
        if 'O29S471' in link['linkName'] and 'O29X124' in link['linkName']
    ]
    congestion = parse_congestion_excel(Path('cong.xlsx').read_bytes())
    congestion_by_name = {
        str(item.get('linkName', '')).replace(' ', '').casefold(): item
        for item in congestion['links']
    }
    for index, link in enumerate(parallel_links):
        link['gneIndex'] = index
        link['congestion'] = congestion_by_name.get(link['linkName'].replace(' ', '').casefold())
    gnes = [{'codeSite': 'O29X124', 'siteName': 'Parallel test endpoint', 'codes': ['O29X124']}]
    payload_links = [{
        'gneIndex': link['gneIndex'],
        'linkName': link['linkName'],
        'srcNE': link['srcNE'],
        'sinkNE': link['sinkNE'],
        'srcRx': link['srcRx'],
        'skRx': link['skRx'],
        'freqKey': link['freqKey'],
        'vendor': link['vendor'],
        'protection': link['protection'],
        'congestion': {'bwUtil': link['congestion']['bwUtil']},
    } for link in parallel_links]

    response = create_app().test_client().post('/gne_paths', json={
        'siteCode': 'O29S471',
        'gnes': gnes,
        'links': payload_links,
    })
    circuits = response.get_json()[0]['links'][0]['parallelLinks']

    assert response.status_code == 200
    assert [circuit['linkName'] for circuit in circuits] == [
        'O29S471-O29X124-Exp-ISM8',
        'O29S471-O29X124-HW',
    ]
    assert [circuit['freqKey'] for circuit in circuits] == ['15', '18']
    assert [circuit['bwUtil'] for circuit in circuits] == [54.36, 54.36]
    assert [(circuit['rslSource'], circuit['rslTarget']) for circuit in circuits] == [
        (-38.1, -37.9),
        (-40.6, -41.0),
    ]
    assert [circuit['linkIndex'] for circuit in circuits] == [0, 1]


def test_o45x060_long_route_includes_the_expected_naama_relays():
    require_local_fixtures(MLR_REPORT, GNE_WORKBOOK)
    links = parse_csv_to_links(MLR_REPORT.read_text(encoding='utf-8-sig'))
    gnes = parse_gne_in_service_excel(GNE_WORKBOOK.read_bytes())

    routes = find_gne_routes(links, gnes, 'O45X060')
    target = next(route for route in routes if 'O45S296' in route['gne']['codes'])
    nodes = [target['links'][0]['source'], *(edge['target'] for edge in target['links'])]

    assert nodes == [
        'O45X060', 'O45X041', 'O45X043', 'O45X042', 'O45X044',
        'O45X049', 'O45X001', 'O45X006', 'O45X007', 'O45S296',
    ]


def test_parse_csv_to_links_reads_source_and_sink_pla_ids_from_tab_delimited_mlr():
    lines = [
        "Link Name\tSource Physical Location\tSource NE Name\tSource NE ID\tSource Board\tSource Port\tSink Physical Location\tSink NE Name\tSink NE ID\tSink Board\tSink Port\tLevel\tUp and down Rate Ratio(TX:RX)\tSource Protect Type\tSink Protect Type\tSource Protection Group ID\tSink Protection Group ID\tSource Protect Unit Type\tSink Protect Unit Type\tSource Revertive Mode\tSink Revertive Mode\tSource Protection Group Active Work Unit\tSink Protection Group Active Work Unit\tSource XPIC Group ID\tSink XPIC Group ID\tSource XPIC Group Capacity (Mbit/s)\tSink XPIC Group Capacity (Mbit/s)\tSource XPIC Polarization Direction\tSink XPIC Polarization Direction\tSource XPIC Adjoin NEID\tSink XPIC Adjoin NEID\tSource XPIC Adjoin LinkID\tSink XPIC Adjoin LinkID\tSource Frequency(GHz)\tSink Frequency(GHz)\tSource ODU Frequency Range(MHz)\tSink ODU Frequency Range(MHz)\tSource Equipment Information\tSink Equipment Information\tSource Station Type\tSink Station Type\tSource NE Frequency (MHz)\tSink NE Frequency (MHz)\tSource NE Radio Work Mode\tSink NE Radio Work Mode\tSource NE Preset Value of Transmit Power\tSink NE Preset Value of Transmit Power\tSource NE Current Value of Transmit Power\tSink NE Current Value of Transmit Power\tSource NE Preset Value of Receive Power\tSink NE Preset Value of Receive Power\tSource NE Current Value of Receive Power\tSink NE Current Value of Receive Power\tSource NE Max Value of Transmit Power of 24-Hour PM\tSink NE Max Value of Transmit Power of 24-Hour PM\tSource NE Min Value of Transmit Power of 24-Hour PM\tSink NE Min Value of Transmit Power of 24-Hour PM\tSource NE Max Value of Receive Power of 24-Hour PM\tSink NE Max Value of Receive Power of 24-Hour PM\tSource NE Min Value of Receive Power of 24-Hour PM\tSink NE Min Value of Receive Power of 24-Hour PM\tSource NE Guaranteed E1 Capacity\tSink NE Guaranteed E1 Capacity\tSource NE Occupied E1 Capacity\tSink NE Occupied E1 Capacity\tSource NE E1 Capacity Usage (%)\tSink NE E1 Capacity Usage (%)\tSource NE Ethernet Capacity (Mbit/s)\tSink NE Ethernet Capacity (Mbit/s)\tSource NE Max. Ethernet Throughput (kbps)\tSink NE Max. Ethernet Throughput (kbps)\tSource NE Min. Ethernet Throughput (kbps)\tSink NE Min. Ethernet Throughput (kbps)\tSource NE Average Ethernet Throughput (kbps)\tSink NE Average Ethernet Throughput (kbps)\tSource NE ATPC Enable Status\tSink NE ATPC Enable Status\tSource NE ATPC Upper Threshold\tSink NE ATPC Upper Threshold\tSource NE ATPC Lower Threshold\tSink NE ATPC Lower Threshold\tSource NE ATPC Automatic Threshold Enable Status\tSink NE ATPC Automatic Threshold Enable Status\tSource NE ATPC Upper Automatic Threshold\tSink NE ATPC Upper Automatic Threshold\tSource NE ATPC Lower Automatic Threshold\tSink NE ATPC Lower Automatic Threshold\tSource NE AM Status\tSink NE AM Status\tSource AM Full Capacity Modulation Format\tSink AM Full Capacity Modulation Format\tSource AM Guaranteed Capacity Modulation Format\tSink AM Guaranteed Capacity Modulation Format\tHighest-Order AM Scheme for Source NE\tHighest-Order AM Scheme for Sink NE\tLowest-Order AM Scheme for Source NE\tLowest-Order AM Scheme for Sink NE\tLink ID\tSite Distance\tSource PLA ID\tSink PLA ID\tSource PLA Type\tSink PLA Type\tSource PLA Port Type\tSink PLA Port Type\tSource ODU Board/Port/Path\tSink ODU Board/Port/Path",
        "A16X1607-A16X117-sw-112M\t\tA16X117D IDU1_Medina _djadida\t196-43445\t5-ISM8\t2(TO A16X1607 H)\t\tA16X1607\t221-40262\t3-ISM8\t2(TO A16X117D H)\tHybrid(1026Mbit/s)\t-\tNone\tNone\t-\t-\t-\t-\t-\t-\t-\t-\t4\t2\t2052\t2052\tH\tH\t-\t-\t-\t-\t18\t18\t[18695.000,19240.000]\t[17685.000,18230.000]\tXMC-5D\tXMC-5D\tTX high\tTX low\t18930\t17920\t5E1,112MHz_ACCP,2048QAM\t5E1,112MHz_ACCP,2048QAM\t19\t19\t18.8\t18.9\t-10\t-10\t-30.2\t-30.4\t19.2\t19.2\t18.7\t18.7\t-29.5\t-29.7\t-30.9\t-31.4\t5\t5\t0\t0\t0\t0\t1013.852\t1013.852\t/\t/\t/\t/\t/\t/\tDisabled\tDisabled\t-\t-\t-\t-\tDisabled\tDisabled\t-\t-\t-\t-\tEnabled\tEnabled\t2048QAM\t2048QAM\t32QAM\t32QAM\t8192QAM\t8192QAM\tQPSKStrong\tQPSKStrong\t27170\t-\t4\t1\tPLA\tPLA\tSlave\tSlave\t55-MODU-2(RTNRF-2)-1\t23-MODU-2(RTNRF-2)-1",
    ]
    csv_text = '\n'.join(lines)

    links = parse_csv_to_links(csv_text)

    assert len(links) == 1
    assert links[0]['srcPLAId'] == '4'
    assert links[0]['skPLAId'] == '1'
    assert links[0]['srcPLAType'] == 'PLA'
    assert links[0]['skPLAType'] == 'PLA'


def make_congestion_workbook(rows, sheet_title='ALL'):
    workbook = openpyxl.Workbook()
    sheet = workbook.active
    sheet.title = sheet_title
    for row in rows:
        sheet.append(row)

    output = BytesIO()
    workbook.save(output)
    return output.getvalue()


def test_parse_congestion_excel_uses_positions_for_five_columns_and_defaults_drop():
    file_bytes = make_congestion_workbook([
        ['wilaya', 'Link Name', ' % Max', ' Thr Max', 'Marge'],
        ['Alger', 'A16X746-A16X055', '100', '0', '[90%-100%]'],
        ['Alger', 'A16X071-A16X764-HW', '100', '385893', '[90%-100%]'],
        ['Alger', 'A16T048-A16X975', '100', '413387', '[90%-100%]'],
        ['Alger', 'A16X919-A16X130R', '100', '946429', '[90%-100%]'],
        ['Alger', 'A16X589-A16X726', '100', '1491453', '[90%-100%]'],
    ])

    data = parse_congestion_excel(file_bytes)

    assert len(data['links']) == 5
    assert data['links'][0]['linkName'] == 'A16X746-A16X055'
    assert data['links'][0]['bwUtil'] == 100
    assert data['links'][0]['drop'] is None
    assert data['links'][0]['rang'] == '[90%-100%]'


def test_parse_congestion_excel_falls_back_to_first_sheet():
    file_bytes = make_congestion_workbook([
        ['wilaya', 'Link Name', ' % Max', ' Thr Max', 'Marge'],
        ['Alger', 'A16X746-A16X055', '100', '0', '[90%-100%]'],
    ], sheet_title='Sheet1')

    data = parse_congestion_excel(file_bytes)

    assert len(data['links']) == 1
    assert data['links'][0]['linkName'] == 'A16X746-A16X055'


def test_parse_congestion_excel_uses_positions_for_six_columns():
    file_bytes = make_congestion_workbook([
        ['Wilaya typo', 'Link typo', 'BW typo', 'Kbps typo', 'Drop typo', 'Range typo'],
        ['Algiers', 'A01-LINK', '95', '2400', '3', '90-100%'],
    ])

    data = parse_congestion_excel(file_bytes)

    assert data['links'][0]['bwKbps'] == 2400
    assert data['links'][0]['drop'] == 6.25
    assert data['links'][0]['rang'] == '90-100%'


def test_parse_congestion_excel_five_columns_preserves_active_data_with_missing_range():
    file_bytes = make_congestion_workbook([
        ['Wilaya', 'Link Name', 'BW', 'Kbps', 'Range'],
        ['Algiers', 'A01-LINK', '85', '2400', ''],
    ])

    data = parse_congestion_excel(file_bytes)
    link = data['links'][0]

    assert link['isNoTraffic'] is False
    assert link['bwUtil'] == 85
    assert link['bwKbps'] == 2400
    assert link['drop'] is None
    assert link['rang'] is None
    summary = next(iter(data['summary'].values()))
    assert summary['80-90%'] == 1
    assert summary['No traffic'] == 0


def test_parse_congestion_excel_six_columns_keeps_missing_drop_and_range_unknown():
    file_bytes = make_congestion_workbook([
        ['Wilaya', 'Link Name', 'BW', 'Kbps', 'Drop', 'Range'],
        ['Algiers', 'A02-LINK', '85', '2400', '', ''],
    ])

    data = parse_congestion_excel(file_bytes)
    link = data['links'][0]

    assert link['isNoTraffic'] is False
    assert link['bwUtil'] == 85
    assert link['bwKbps'] == 2400
    assert link['drop'] is None
    assert link['rang'] is None
    summary = next(iter(data['summary'].values()))
    assert summary['80-90%'] == 1
    assert summary['No traffic'] == 0


def test_parse_congestion_excel_keeps_utilization_unavailable_separate_from_no_traffic():
    file_bytes = make_congestion_workbook([
        ['Wilaya', 'Link Name', 'BW', 'Kbps', 'Drop', 'Range'],
        ['Algiers', 'A03-LINK', '', '2400', '', ''],
    ])

    data = parse_congestion_excel(file_bytes)
    link = data['links'][0]

    assert link['isNoTraffic'] is False
    assert link['bwUtil'] is None
    assert link['bwKbps'] == 2400
    assert link['rang'] is None
    summary = next(iter(data['summary'].values()))
    assert summary['Utilization unavailable'] == 1
    assert summary['No traffic'] == 0


def test_parse_nokia_link_table_filters_empty_sub_links_and_deduplicates_variants():
    workbook = openpyxl.Workbook()
    sheet = workbook.active
    sheet.title = 'link TABLE'
    headers = ['Zone', 'Link Name', 'Sub Link Name', 'Site Name A', 'Site Name B',
               'Frequency Bands', 'ODU Type', 'Radio Capacity Mbps',
               'Reference Channel Spacing (MHz)', 'Tx Frequency (KHz)',
               'Rx Frequency (KHz)', 'Interface Type', 'Link Configuration',
               'Enabled Modulations']
    sheet.append(headers)
    row = ['Biskra', 'Chebika<>R.Biskra', 'Chebika<>R.Biskra - 38 Ghz', 'Chebika', 'R.Biskra',
           '38 Ghz', 'MPT-HLs', '157.739', '56', '38094000', '39354000', 'Port', '2+0 XPIC',
           '128 | 256 | 512 | 1K | QAM']
    sheet.append(row)
    sheet.append(row)
    sheet.append(['Biskra', 'Chebika<>R.Biskra', '', 'Chebika', 'R.Biskra', '38 Ghz', 'MPT-HLs', '157.739', '56', '38094000', '39354000', 'Port', '2+0 XPIC', 'QAM'])
    variant = row.copy()
    variant[8] = '112'
    variant[9] = '38122000'
    variant[13] = '16 | 32 | 64 | 128 | 256 | 512 | 1K | QAM'
    sheet.append(variant)
    output = BytesIO()
    workbook.save(output)

    links = parse_nokia_link_table(output.getvalue())

    assert len(links) == 2
    assert all(link['vendor'] == 'Nokia' for link in links)
    assert links[0]['srcFreqMHz'] == 38094.0
    assert links[0]['srcRadio']['mod'] == '1K QAM'
    assert links[1]['srcRadio']['mod'] == '1K QAM'
    assert links[1]['srcRadio']['bw'] == 112.0
    add_ota_upgrade_plans(links, 'Frequencies_OTA.csv')
    assert links[0]['otaPlan']['current'] == {'low': 38094.0, 'high': 39354.0, 'cs': 56.0}


def test_parse_nokia_link_table_does_not_treat_link_configuration_as_xpic_polarization():
    workbook = openpyxl.Workbook()
    sheet = workbook.active
    sheet.title = 'Link Table'
    sheet.append([
        'Zone', 'Link Name', 'Sub Link Name', 'Site Name A', 'Site Name B',
        'Frequency Bands', 'ODU Type', 'Radio Capacity Mbps',
        'Reference Channel Spacing (MHz)', 'Tx Frequency (KHz)',
        'Rx Frequency (KHz)', 'Interface Type', 'Link Configuration',
        'Enabled Modulations',
    ])
    for index, configuration in enumerate(['1+0', '1+1', '2+0', '2+0 XPIC']):
        sheet.append([
            'Laghouat', f'L{index}<>L{index + 1}', f'Sublink {index}',
            f'L{index}', f'L{index + 1}', '38 Ghz', 'MPT-HLs', '157.739',
            '56', '38094000', '39354000', 'Port', configuration, 'QAM',
        ])
    output = BytesIO()
    workbook.save(output)

    links = parse_nokia_link_table(output.getvalue())

    assert [link['nokiaConfig'] for link in links] == ['1+0', '1+1', '2+0', '2+0 XPIC']
    assert [link['protection'] for link in links] == ['1+0', '1+1', '2+0', '2+0 XPIC']
    assert all(link['srcXPICPolarization'] is None for link in links)
    assert all(link['skXPICPolarization'] is None for link in links)


def test_parse_nokia_link_table_treats_25ghz_as_26ghz_band():
    workbook = openpyxl.Workbook()
    sheet = workbook.active
    sheet.title = 'Link Table'
    headers = ['Zone', 'Link Name', 'Sub Link Name', 'Site Name A', 'Site Name B',
               'Frequency Bands', 'ODU Type', 'Radio Capacity Mbps',
               'Reference Channel Spacing (MHz)', 'Tx Frequency (KHz)',
               'Rx Frequency (KHz)', 'Interface Type', 'Link Configuration',
               'Enabled Modulations']
    sheet.append(headers)
    sheet.append(['Laghouat', 'L01<>L02', 'L01<>L02 - 25 Ghz', 'L01', 'L02', '25 GHz', 'MPT-HLs', '157.739', '56', '25110000', '26420000', 'Port', '2+0 XPIC', '128 | 256 | 512 | 1K | QAM'])

    output = BytesIO()
    workbook.save(output)
    links = parse_nokia_link_table(output.getvalue())

    assert len(links) == 1
    assert links[0]['freqKey'] == '26'


def test_parse_nokia_link_table_normalizes_wilaya_aliases():
    workbook = openpyxl.Workbook()
    sheet = workbook.active
    sheet.title = 'Link Table'
    headers = ['Zone', 'Link Name', 'Sub Link Name', 'Site Name A', 'Site Name B',
               'Frequency Bands', 'ODU Type', 'Radio Capacity Mbps',
               'Reference Channel Spacing (MHz)', 'Tx Frequency (KHz)',
               'Rx Frequency (KHz)', 'Interface Type', 'Link Configuration',
               'Enabled Modulations']
    sheet.append(headers)
    sheet.append(['O.E.Bouaghi', 'L01<>L02', 'L01<>L02 - 38 Ghz', 'L01', 'L02', '38 Ghz', 'MPT-HLs', '157.739', '56', '38094000', '39354000', 'Port', '2+0 XPIC', 'QAM'])
    sheet.append(['B.B.Arreridj', 'L03<>L04', 'L03<>L04 - 38 Ghz', 'L03', 'L04', '38 Ghz', 'MPT-HLs', '157.739', '56', '38094000', '39354000', 'Port', '2+0 XPIC', 'QAM'])

    output = BytesIO()
    workbook.save(output)
    links = parse_nokia_link_table(output.getvalue())

    assert [link['wilaya'] for link in links] == ['Oum El Bouaghi', 'Bordj Bou Arreridj']


def test_parse_nokia_link_table_prefers_matching_endpoint_wilaya_over_zone():
    workbook = openpyxl.Workbook()
    sheet = workbook.active
    sheet.title = 'Link Table'
    sheet.append([
        'Zone', 'Link Name', 'Sub Link Name', 'Site Name A', 'Site Name B',
        'Frequency Bands', 'ODU Type', 'Radio Capacity Mbps',
        'Reference Channel Spacing (MHz)', 'Tx Frequency (KHz)',
        'Rx Frequency (KHz)', 'Interface Type', 'Link Configuration',
        'Enabled Modulations',
    ])
    sheet.append([
        'Tiaret', 'O29X116<>O29X101', 'O29X116<>O29X101 - 15 Ghz',
        'O29X116', 'O29X101', '15 Ghz', 'MPT-HC', '85.885', '28',
        '15299000', '14879000', 'Port', '1+0', 'QAM',
    ])
    sheet.append([
        'Tiaret', 'O14X001<>O29X101', 'O14X001<>O29X101 - 15 Ghz',
        'O14X001', 'O29X101', '15 Ghz', 'MPT-HC', '85.885', '28',
        '15299000', '14879000', 'Port', '1+0', 'QAM',
    ])
    sheet.append([
        'Tiaret', 'O29X101<>O20S236', 'O29X101<>O20S236 - 15 Ghz',
        'O29X101', 'O20S236', '15 Ghz', 'MPT-HC', '85.885', '28',
        '15299000', '14879000', 'Port', '1+0', 'QAM',
    ])
    sheet.append([
        'Saida', 'O20S236<>O29X101', 'O20S236<>O29X101 - 15 Ghz',
        'Site 236', 'Site 101', '15 Ghz', 'MPT-HC', '85.885', '28',
        '15299000', '14879000', 'Port', '1+0', 'QAM',
    ])
    output = BytesIO()
    workbook.save(output)

    links = parse_nokia_link_table(output.getvalue())

    assert [link['wilaya'] for link in links] == ['Mascara', 'Tiaret', 'Mascara', 'Saida']


def test_parse_nokia_link_table_keeps_board_fields_blank_when_not_available():
    workbook = openpyxl.Workbook()
    sheet = workbook.active
    sheet.title = 'Link Table'
    headers = ['Zone', 'Link Name', 'Sub Link Name', 'Site Name A', 'Site Name B',
               'Frequency Bands', 'ODU Type', 'Radio Capacity Mbps',
               'Reference Channel Spacing (MHz)', 'Tx Frequency (KHz)',
               'Rx Frequency (KHz)', 'Interface Type', 'Link Configuration',
               'Enabled Modulations']
    sheet.append(headers)
    sheet.append(['Laghouat', 'L01<>L02', 'L01<>L02 - 38 Ghz', 'L01', 'L02', '38 Ghz', 'MPT-HLs', '157.739', '56', '38094000', '39354000', '', '2+0 XPIC', 'QAM'])

    output = BytesIO()
    workbook.save(output)
    links = parse_nokia_link_table(output.getvalue())

    assert len(links) == 1
    assert links[0]['srcBoard'] == '—'
    assert links[0]['sinkBoard'] == '—'


def test_parse_nokia_congestion_uses_count_column_for_drop_percentage():
    workbook = openpyxl.Workbook()
    sheet = workbook.active
    sheet.title = 'nfm-p LINK TABLE'
    for row in [['report'], ['generated'], ['metadata'], ['export metadata'],
                ['Link_ID', 'Network', 'Zone', 'Link_Name', 'Link_Capacity_MBPS', 'Radio Interface', 'Interface_Type', 'Operational State', 'Site_Name_A', 'Site_Name_B', 'Max_Throughput', 'Max_BW', 'Count', 'Count_Congestion'],
                ['LK-0013', 'Backhaul', 'Laghouat', 'A03X001<>A03X008', '425.308', 'Radio_Interface_B', 'Port', 'In Service', 'A03X001', 'A03X008', '349.82', '91', '12', '3']]:
        sheet.append(row)
    output = BytesIO()
    workbook.save(output)

    data = parse_nokia_congestion_excel(output.getvalue())

    assert len(data['links']) == 1
    assert data['links'][0]['drop'] == 25.0


def test_parse_nokia_congestion_prefers_matching_endpoint_wilaya_over_zone():
    workbook = openpyxl.Workbook()
    sheet = workbook.active
    sheet.title = 'nfm-p LINK TABLE'
    for row in [
        ['report'],
        ['generated'],
        ['metadata'],
        ['Link_ID', 'Network', 'Zone', 'Link_Name', 'Link_Capacity_MBPS',
         'Radio Interface', 'Interface_Type', 'Operational State',
         'Site_Name_A', 'Site_Name_B', 'Max_Throughput', 'Max_BW',
         'Count', 'Count_Congestion'],
        ['LK-001', 'Backhaul', 'Tiaret', 'O29X116<>O29X101', '', '', '',
         '', 'O29X116', 'O29X101', '100', '75', '48', '1'],
        ['LK-002', 'Backhaul', 'Tiaret', 'O14X001<>O29X101', '', '', '',
         '', 'O14X001', 'O29X101', '100', '75', '48', '1'],
        ['LK-003', 'Backhaul', 'Tiaret', 'O29X101<>O20S236', '', '', '',
         '', 'O29X101', 'O20S236', '100', '75', '48', '1'],
        ['LK-004', 'Backhaul', 'Saida', 'O20S236<>O29X101', '', '', '',
         '', 'Site 236', 'Site 101', '100', '75', '48', '1'],
    ]:
        sheet.append(row)
    output = BytesIO()
    workbook.save(output)

    data = parse_nokia_congestion_excel(output.getvalue())

    assert [link['wilaya'] for link in data['links']] == [
        'Mascara', 'Tiaret', 'Mascara', 'Saida'
    ]


def test_global_gne_routes_over_nokia_name_only_links_with_nokia_congestion():
    link_workbook = openpyxl.Workbook()
    link_sheet = link_workbook.active
    link_sheet.title = 'Link Table'
    headers = ['Zone', 'Link Name', 'Sub Link Name', 'Site Name A', 'Site Name B',
               'Frequency Bands', 'ODU Type', 'Radio Capacity Mbps',
               'Reference Channel Spacing (MHz)', 'Tx Frequency (KHz)',
               'Rx Frequency (KHz)', 'Interface Type', 'Link Configuration',
               'Enabled Modulations']
    link_sheet.append(headers)
    link_rows = [
        ['Naama', 'Nokia Source<>Nokia Relay', 'Nokia Source<>Nokia Relay - 18 Ghz', 'Nokia Source', 'Nokia Relay', '18 Ghz', 'MPT-HLs', '500', '56', '18000000', '19000000', 'Port', '1+0', '128 | 256 | QAM'],
        ['Naama', 'Nokia Relay<>Nokia GNE', 'Nokia Relay<>Nokia GNE - 18 Ghz', 'Nokia Relay', 'Nokia GNE', '18 Ghz', 'MPT-HLs', '500', '56', '18000000', '19000000', 'Port', '1+0', '128 | 256 | QAM'],
    ]
    for row in link_rows:
        link_sheet.append(row)
    link_output = BytesIO()
    link_workbook.save(link_output)

    congestion_workbook = openpyxl.Workbook()
    congestion_sheet = congestion_workbook.active
    congestion_sheet.title = 'NFM-P Link Table'
    for row in [
        ['report'], ['generated'], ['metadata'], ['export metadata'],
        ['Link_ID', 'Network', 'Zone', 'Link_Name', 'Link_Capacity_MBPS', 'Radio Interface', 'Interface_Type', 'Operational State', 'Site_Name_A', 'Site_Name_B', 'Max_Throughput', 'Max_BW', 'Count', 'Count_Congestion'],
        ['LK-1001', 'Backhaul', 'Naama', 'NokiaSource<>NokiaRelay', '500', 'Radio_Interface_A', 'Port', 'In Service', 'Nokia Source', 'Nokia Relay', '240', '72', '100', '12'],
        ['LK-1002', 'Backhaul', 'Naama', 'NokiaRelay<>NokiaGNE', '500', 'Radio_Interface_A', 'Port', 'In Service', 'Nokia Relay', 'Nokia GNE', '120', '24', '100', '6'],
    ]:
        congestion_sheet.append(row)
    congestion_output = BytesIO()
    congestion_workbook.save(congestion_output)

    links = parse_nokia_link_table(link_output.getvalue())
    congestion = parse_nokia_congestion_excel(congestion_output.getvalue())
    congestion_by_name = {item['linkName'].casefold(): item for item in congestion['links']}
    for link in links:
        link['congestion'] = congestion_by_name[link['linkName'].casefold()]
    global_gne = [{
        'vendor': 'Huawei',
        'codeSite': 'A01T001',
        'siteName': 'Nokia GNE',
        'codes': ['A01T001'],
    }]

    routes = find_gne_routes(links, global_gne, 'Nokia Source')

    assert len(routes) == 1
    assert routes[0]['gne']['codeSite'] == 'A01T001'
    assert routes[0]['hops'] == 2
    assert routes[0]['avgUtilization'] == 48
    assert [edge['link']['vendor'] for edge in routes[0]['links']] == ['Nokia', 'Nokia']
    assert [(edge['sourceLabel'], edge['targetLabel']) for edge in routes[0]['links']] == [
        ('Nokia Source', 'Nokia Relay'),
        ('Nokia Relay', 'Nokia GNE'),
    ]

    payload_links = [{
        'gneIndex': index,
        'linkName': link['linkName'],
        'srcNE': link['srcNE'],
        'sinkNE': link['sinkNE'],
        'congestion': {'bwUtil': link['congestion']['bwUtil']},
    } for index, link in enumerate(links)]
    response = create_app().test_client().post('/gne_paths', json={
        'siteCode': 'Nokia Source',
        'gnes': global_gne,
        'links': payload_links,
    })
    api_route = response.get_json()[0]

    assert response.status_code == 200
    assert api_route['gne']['codeSite'] == 'A01T001'
    assert [(edge['source'], edge['target'], edge['bwUtil']) for edge in api_route['links']] == [
        ('Nokia Source', 'Nokia Relay', 72.0),
        ('Nokia Relay', 'Nokia GNE', 24.0),
    ]


def test_parse_nokia_congestion_skips_first_three_rows_and_maps_columns():
    workbook = openpyxl.Workbook()
    sheet = workbook.active
    sheet.title = 'nfm-p LINK TABLE'
    for row in [['report'], ['generated'], ['metadata'], ['export metadata'],
                ['Link_ID', 'Network', 'Zone', 'Link_Name', 'Link_Capacity_MBPS', 'Radio Interafce ID', 'Radio Interface', 'Interface_Type', 'Operational State', 'Site_Name_A', 'Site_Name_B', 'Max_Throughput', 'Max_BW', 'Count_Congestion'],
                ['LK-0013', 'Backhaul', 'Laghouat', 'A03X001<>A03X008', '425.308', 'id', 'Radio_Interface_B', 'Port', 'In Service', 'A03X001', 'A03X008', '349.82', '91', '3']]:
        sheet.append(row)
    output = BytesIO()
    workbook.save(output)

    data = parse_nokia_congestion_excel(output.getvalue())

    assert len(data['links']) == 1
    assert data['links'][0]['vendor'] == 'Nokia'
    assert data['links'][0]['bwKbps'] == 349.82
    assert data['links'][0]['bwUtil'] == 91
    assert data['links'][0]['drop'] == 6.25
    assert data['links'][0]['rang'] == '[90%-100%]'


def test_parse_csv_to_links_extracts_wilaya_from_huawei_link_names():
    lines = [
        "Microwave Link Report,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,",
        "Save Time:08/17/2026 02:28:58,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,",
        "User Name:babid,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,",
        "Data Source:NM,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,",
        ",,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,",
        ",,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,",
        ",,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,",
        ",,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,",
        ",,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,",
        ",,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,",
        ",,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,",
        "Link Name,Source NE Name,Source Board,Sink NE Name,Sink Board,Level,Source Frequency(GHz),Sink Frequency(GHz),Source NE Frequency (MHz),Sink NE Frequency (MHz),Source Station Type,Sink Station Type,Source Equipment Information,Sink Equipment Information,Source PLA Type,Sink PLA Type,Source PLA ID,Sink PLA ID,Source XPIC Polarization Direction,Sink XPIC Polarization Direction,Source NE Radio Work Mode,Sink NE Radio Work Mode,Source NE Current Value of Transmit Power,Sink NE Current Value of Transmit Power,Source NE Current Value of Receive Power,Sink NE Current Value of Receive Power,Source NE Guaranteed E1 Capacity,Sink NE Guaranteed E1 Capacity",
        "A16X1607-A16X117-sw,A16X117D,5-ISM8,A16X1607,3-ISM8,Hybrid(1026Mbit/s),18,18,18930,17920,TX high,TX low,XMC-5D,XMC-5D,PLA,PLA,55-MODU-2,23-MODU-2,H,H,\"5E1,112MHz_ACCP,2048QAM\",\"5E1,112MHz_ACCP,2048QAM\",19,19,-30.2,-30.4,5,5",
        "O31X100-O31X200,O31X100,1-ISV3,O31X200,2-ISV3,189Mbit/s,42,42,40592,42092,TX low,TX high,XMC-2,XMC-2,Port,Port,-,-,V,V,\"7E1,28MHz,512QAM\",\"7E1,28MHz,512QAM\",6,6,-29.1,-33.1,7,7",
        "C25X001-C25X002,C25X001,1-ISV3,C25X002,2-ISV3,189Mbit/s,15,15,14812.5,15232.5,TX low,TX high,XMC-2,XMC-2,Port,Port,-,-,V,V,\"7E1,28MHz,512QAM\",\"7E1,28MHz,512QAM\",6,6,-29.1,-33.1,7,7",
        "A09X300-A09X400,A09X300,1-ISV3,A09X400,2-ISV3,189Mbit/s,18,18,18930,17920,TX low,TX high,XMC-2,XMC-2,Port,Port,-,-,V,V,\"7E1,28MHz,512QAM\",\"7E1,28MHz,512QAM\",6,6,-29.1,-33.1,7,7",
    ]
    csv_text = "\n".join(lines)
    links = parse_csv_to_links(csv_text)

    assert len(links) == 4
    assert links[0]['wilaya'] == 'Alger'
    assert links[1]['wilaya'] == 'Oran'
    assert links[2]['wilaya'] == 'Constantine'
    assert links[3]['wilaya'] == 'Blida'


def test_parse_nokia_link_table_derives_wilaya_when_zone_is_empty():
    workbook = openpyxl.Workbook()
    sheet = workbook.active
    sheet.title = 'Link Table'
    headers = ['Zone', 'Link Name', 'Sub Link Name', 'Site Name A', 'Site Name B',
               'Frequency Bands', 'ODU Type', 'Radio Capacity Mbps',
               'Reference Channel Spacing (MHz)', 'Tx Frequency (KHz)',
               'Rx Frequency (KHz)', 'Interface Type', 'Link Configuration',
               'Enabled Modulations']
    sheet.append(headers)
    sheet.append(['', 'O31X001<>O31X002', 'Sublink 1', 'O31X001', 'O31X002', '38 Ghz', 'MPT-HLs', '157.739', '56', '38094000', '39354000', 'Port', '2+0 XPIC', 'QAM'])
    sheet.append(['—', 'C25X010<>C25X020', 'Sublink 2', 'C25X010', 'C25X020', '38 Ghz', 'MPT-HLs', '157.739', '56', '38094000', '39354000', 'Port', '2+0 XPIC', 'QAM'])

    output = BytesIO()
    workbook.save(output)
    links = parse_nokia_link_table(output.getvalue())

    assert len(links) == 2
    assert links[0]['wilaya'] == 'Oran'
    assert links[1]['wilaya'] == 'Constantine'


def test_link_protection_calculation_huawei_and_nokia():
    lines = [
        "Microwave Link Report,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,",
        "Save Time:08/17/2026 02:28:58,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,",
        "User Name:babid,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,",
        "Data Source:NM,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,",
        ",,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,",
        ",,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,",
        ",,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,",
        ",,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,",
        ",,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,",
        ",,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,",
        ",,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,",
        "Link Name,Source NE Name,Source Board,Sink NE Name,Sink Board,Level,Source Frequency(GHz),Sink Frequency(GHz),Source NE Frequency (MHz),Sink NE Frequency (MHz),Source Station Type,Sink Station Type,Source Equipment Information,Sink Equipment Information,Source PLA Type,Sink PLA Type,Source PLA ID,Sink PLA ID,Source XPIC Polarization Direction,Sink XPIC Polarization Direction,Source NE Radio Work Mode,Sink NE Radio Work Mode,Source NE Current Value of Transmit Power,Sink NE Current Value of Transmit Power,Source NE Current Value of Receive Power,Sink NE Current Value of Receive Power,Source NE Guaranteed E1 Capacity,Sink NE Guaranteed E1 Capacity",
        "A16X100-A16X200,A16X100,1-ISM8,A16X200,1-ISM8,Hybrid(1026Mbit/s),18,18,18930,17920,TX high,TX low,XMC-5D,XMC-5D,PLA,PLA,55-MODU-1,23-MODU-1,H,H,\"5E1,112MHz_ACCP,2048QAM\",\"5E1,112MHz_ACCP,2048QAM\",19,19,-30.2,-30.4,5,5",
        "A16X100-A16X200,A16X100,2-ISM8,A16X200,2-ISM8,Hybrid(1026Mbit/s),18,18,19040,18030,TX high,TX low,XMC-5D,XMC-5D,PLA,PLA,55-MODU-2,23-MODU-2,V,V,\"5E1,112MHz_ACCP,2048QAM\",\"5E1,112MHz_ACCP,2048QAM\",19,19,-30.2,-30.4,5,5",
        "O31X100-O31X200,O31X100,1-ISV3,O31X200,1-ISV3,189Mbit/s,42,42,40592,42092,TX low,TX high,XMC-2,XMC-2,Port,Port,-,-,V,V,\"7E1,28MHz,512QAM\",\"7E1,28MHz,512QAM\",6,6,-29.1,-33.1,7,7",
    ]
    links = parse_csv_to_links("\n".join(lines))
    assert len(links) == 2
    assert links[0]['protection'] == '2+0'
    assert links[1]['protection'] == '1+0'


def test_ota_downgradeable_flag_in_lower_cs():
    plan = load_ota_frequency_plan('Frequencies_OTA.csv')
    superior_42 = build_ota_upgrade_plan('40648', '42148', '42', plan)
    layer_14 = next(l for l in superior_42['layers'] if l['cs'] == 14)
    downgradeable = [ch['low'] for ch in layer_14['channels'] if ch.get('isDowngrade')]
    assert downgradeable == [40641.0, 40655.0]


def test_parse_congestion_excel_handles_na_values_as_no_traffic():
    file_bytes = make_congestion_workbook([
        ['wilaya', 'Link Name', ' % Max', ' Thr Max', 'Marge'],
        ['Alger', 'A16X746-A16X055', 'NA', 'NA', 'NA'],
        ['Alger', 'A16X071-A16X764', 'N/A', 'N/A', 'N/A'],
        ['Oran', 'O31X100-O31X200', '85', '1200', '[80%-90%]'],
    ])

    data = parse_congestion_excel(file_bytes)

    assert len(data['links']) == 3
    na_link_1 = next(l for l in data['links'] if l['linkName'] == 'A16X746-A16X055')
    assert na_link_1['isNoTraffic'] is True
    assert na_link_1['bwUtil'] == 'NA'
    assert na_link_1['bwKbps'] == 'NA'
    assert na_link_1['drop'] == 'NA'
    assert na_link_1['rang'] == 'No traffic recorded'

    na_link_2 = next(l for l in data['links'] if l['linkName'] == 'A16X071-A16X764')
    assert na_link_2['isNoTraffic'] is True
    assert na_link_2['rang'] == 'No traffic recorded'

    valid_link = next(l for l in data['links'] if l['linkName'] == 'O31X100-O31X200')
    assert valid_link['isNoTraffic'] is False
    assert valid_link['bwUtil'] == 85.0
    assert valid_link['rang'] == '[80%-90%]'

    assert data['summary']['Alger']['No traffic'] == 2
    assert data['summary']['Oran']['80-90%'] == 1
    assert data['summary']['Total général']['No traffic'] == 2


def test_parse_congestion_excel_six_columns_handles_na():
    file_bytes = make_congestion_workbook([
        ['Wilaya', 'Link Name', 'BW', 'Kbps', 'Drop', 'Rang'],
        ['Constantine', 'C25X100-C25X200', 'NA', 'NA', 'NA', 'NA'],
    ])

    data = parse_congestion_excel(file_bytes)

    assert len(data['links']) == 1
    link = data['links'][0]
    assert link['isNoTraffic'] is True
    assert link['bwUtil'] == 'NA'
    assert link['bwKbps'] == 'NA'
    assert link['drop'] == 'NA'
    assert link['rang'] == 'No traffic recorded'


def test_parse_nokia_congestion_handles_na_values():
    workbook = openpyxl.Workbook()
    sheet = workbook.active
    sheet.title = 'nfm-p LINK TABLE'
    for row in [['report'], ['generated'], ['metadata'], ['export metadata'],
                ['Link_ID', 'Network', 'Zone', 'Link_Name', 'Link_Capacity_MBPS', 'Radio Interface', 'Interface_Type', 'Operational State', 'Site_Name_A', 'Site_Name_B', 'Max_Throughput', 'Max_BW', 'Count', 'Count_Congestion'],
                ['LK-0014', 'Backhaul', 'Oran', 'O31X001<>O31X008', '425.308', 'Radio_Interface_B', 'Port', 'In Service', 'O31X001', 'O31X008', 'NA', 'NA', 'NA', 'NA']]:
        sheet.append(row)
    output = BytesIO()
    workbook.save(output)

    data = parse_nokia_congestion_excel(output.getvalue())

    assert len(data['links']) == 1
    link = data['links'][0]
    assert link['isNoTraffic'] is True
    assert link['bwUtil'] == 'NA'
    assert link['rang'] == 'No traffic recorded'
