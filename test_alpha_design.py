from app import create_app


def test_alpha_frequency_plan_uses_ota_csv():
    response = create_app().test_client().get('/alpha/frequency-plan')

    assert response.status_code == 200
    plan = response.get_json()
    band = next(item for item in plan['bands'] if item['name'] == '42GHz')
    assert 112.0 in band['cs']
    assert {
        'low': 40606.0,
        'high': 42106.0,
        'cs': 112.0,
    } in band['rows']['112.0']


def test_alpha_workspace_is_integrated_and_work_order_is_disabled():
    response = create_app().test_client().get('/')

    assert response.status_code == 200
    assert b'id="backhaulTab"' in response.data
    assert b'id="backhaulWorkspace"' in response.data
    assert b'id="backhaulWorkOrderBtn" disabled' in response.data


def test_sdb_mode_is_integrated_with_member_inputs_and_conditional_status():
    response = create_app().test_client().get('/')

    assert response.status_code == 200
    assert b'id="backhaulDesignMode"' in response.data
    assert b'value="sdb">SDB' in response.data
    assert b'id="backhaulEbandOnlyNotice"' in response.data
    assert b'not a standalone recommendation' in response.data
    assert b'id="backhaulSdbEbandA"' in response.data
    assert b'id="backhaulSdbEbandB"' in response.data
    assert b'id="backhaulSdbCommonA"' in response.data
    assert b'id="backhaulSdbCommonB"' in response.data
    assert b'id="backhaulSdbCommonCapacityVerified"' in response.data
    assert b'id="backhaulSdbCommonCapacitySource"' in response.data
    assert b'id="backhaulSdbEbandCapacitySource"' in response.data
    assert b'id="backhaulSdbSystemLimitVerified"' in response.data
    assert b'id="backhaulSdbQosVerified"' in response.data
    assert b'id="backhaulSdbSummary"' in response.data
    assert b'Verify both member links' in response.data
    assert b'class="backhaul-sdb-fields"' in response.data
    assert b'Common band + E-band' in response.data


def test_alpha_frequency_plan_exposes_inventory_eband_separately():
    response = create_app().test_client().get('/alpha/frequency-plan')

    assert response.status_code == 200
    plan = response.get_json()
    eband = next(item for item in plan['bands'] if 'eband' in item['name'].lower())
    assert eband['cs']
    assert any(channel['low'] >= 71000 and channel['high'] >= 81000
               for channels in eband['rows'].values() for channel in channels)
