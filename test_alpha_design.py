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
