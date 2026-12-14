const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { test } = require('node:test');

const context = { window: {} };
vm.runInNewContext(fs.readFileSync('static/js/backhaul_data.js', 'utf8'), context);
const ENG = context.window.BackhaulEng;

function verifiedSdb(overrides = {}) {
    return {
        vendor: 'Huawei',
        commonBand: '18 GHz',
        siteA: 'A_SITE',
        siteB: 'B_SITE',
        ebandSiteA: 'A_SITE',
        ebandSiteB: 'B_SITE',
        commonEndpointA: 'XMC-5D',
        commonEndpointB: 'XMC-5D',
        ebandEndpointA: 'MXUF4',
        ebandEndpointB: 'MXUF4',
        commonChannelSelected: true,
        ebandChannelSelected: true,
        commonCapacityMbps: 400,
        commonCapacitySource: 'approved common-band design, release R1',
        commonCapacityVerified: true,
        ebandCapacityMbps: 3000,
        ebandCapacitySource: 'approved E-band design, release R1',
        ebandCapacityVerified: true,
        systemLimitMbps: 2500,
        systemLimitSource: 'approved platform guide, release R1',
        systemLimitVerified: true,
        ebandAllocationAvailable: true,
        allocationConfirmed: true,
        sdbPlatformVerified: true,
        aggregationVerified: true,
        qosVerified: true,
        masterEndpoint: 'A',
        commonFallbackRequiredMbps: 450,
        samePhysicalRoute: true,
        sharedAntenna: false,
        sharedAntennaVerified: false,
        ...overrides,
    };
}

test('BPSK and QPSK remain distinct modulation inputs', () => {
    assert.equal(ENG.parseModulation('BPSK').order, 2);
    assert.equal(ENG.parseModulation('BPSK').se, 1);
    assert.equal(ENG.parseModulation('QPSK').order, 4);
    assert.equal(ENG.parseModulation('QPSK').se, 2);
});

test('capacity-driven CS selection uses planning capacity rather than theoretical capacity', () => {
    const estimate = { aggregateTheoretical: 1000, planning: 750 };
    assert.equal(ENG.meetsPlanningCapacity(estimate, 800), false);
    assert.equal(ENG.meetsPlanningCapacity(estimate, 700), true);
    assert.equal(ENG.meetsPlanningCapacity({ aggregateTheoretical: 1000, planning: null }, 700), false);
});

test('TX-line loss uses exact company table values plus the fixed connector allowance', () => {
    const estimate = ENG.estimateTxLineLoss({ frequencyGHz: 7, antennaDiameterM: 1.2, model: 'Other radio' });
    assert.equal(estimate.status, 'complete');
    assert.equal(estimate.connectorLossDb, 0.5);
    assert.equal(estimate.antennaAttenuationDb, 0.4);
    assert.equal(estimate.totalLossDb, 0.9);
});

test('XMC-5D variants and E-band use connector-only TX-line loss', () => {
    for (const model of ['XMC-5D', 'XMC-5D Pro']) {
        const estimate = ENG.estimateTxLineLoss({ frequencyGHz: 42, antennaDiameterM: 0.9, model });
        assert.equal(estimate.status, 'connector-only');
        assert.equal(estimate.totalLossDb, 0.5);
    }
    const eband = ENG.estimateTxLineLoss({ frequencyGHz: 80, antennaDiameterM: 0.3, model: 'Other radio' });
    assert.equal(eband.status, 'connector-only');
    assert.equal(eband.totalLossDb, 0.5);
});

test('TX-line loss does not interpolate missing frequency and antenna combinations', () => {
    const estimate = ENG.estimateTxLineLoss({ frequencyGHz: 15, antennaDiameterM: 1.2, model: 'Other radio' });
    assert.equal(estimate.status, 'incomplete');
    assert.equal(estimate.connectorLossDb, 0.5);
    assert.equal(estimate.antennaAttenuationDb, null);
    assert.equal(estimate.totalLossDb, null);
});

test('protection, carrier aggregation and XPIC configurations are distinct', () => {
    assert.equal(ENG.carrierCountForConfig('1+1').carriers, 1);
    assert.equal(ENG.carrierCountForConfig('2+0').carriers, 2);
    assert.equal(ENG.carrierCountForConfig('XPIC').carriers, 2);
    assert.equal(ENG.carrierCountForConfig('4+0').carriers, 4);
    assert.equal(ENG.carrierCountForConfig('CA').carriers, null);
});

test('Nokia XPIC detection uses its explicit configuration rather than a non-XPIC config string', () => {
    for (const configuration of ['1+0', '1+1', '2+0']) {
        assert.equal(ENG.hasXpicConfiguration({
            vendor: 'Nokia',
            configuration,
            sourcePolarization: null,
            sinkPolarization: null,
        }), false);
    }
    assert.equal(ENG.hasXpicConfiguration({
        vendor: 'Nokia',
        configuration: '2+0 XPIC',
        sourcePolarization: null,
        sinkPolarization: null,
    }), true);
    assert.equal(ENG.hasXpicConfiguration({
        vendor: 'Huawei',
        configuration: '1+0',
        sourcePolarization: ' ',
        sinkPolarization: 'N/A',
    }), false);
});

test('unknown software and license dependencies prevent a GREEN configuration', () => {
    const result = ENG.checkConfiguration({
        vendor: 'Huawei', model: 'XMC-2', board: 'ISM 10', ifMode: '',
        bandName: '18 GHz', cs: 28, modulation: 'QPSK', config: '1+0', bandCs: [28],
    });
    assert.notEqual(result.status, 'GREEN');
    assert.ok(result.checks.some(check => check.label === 'Software release' && check.result === 'unknown'));
    assert.ok(result.checks.some(check => check.label === 'Feature licenses' && check.result === 'unknown'));
    assert.ok(result.checks.some(check => check.label === 'Pathloss RF validation' && check.result === 'unknown'));
});

test('Huawei equipment without a band matrix is unknown, and conventional ODU is rejected on E-band', () => {
    const common = ENG.checkConfiguration({
        vendor: 'Huawei', model: 'XMC-5D', board: 'ISM 8', ifMode: 'IS8',
        bandName: '18 GHz', cs: 28, modulation: 'QPSK', config: '1+0', bandCs: [28],
    });
    assert.equal(common.checks.find(check => check.label === 'RF band / hardware match').result, 'unknown');
    const mismatch = ENG.checkConfiguration({
        vendor: 'Huawei', model: 'XMC-5D', board: 'ISM 8', ifMode: 'IS8',
        bandName: '80 GHz E-band', cs: 250, modulation: 'QPSK', config: '1+0', bandCs: [250],
    });
    assert.equal(mismatch.checks.find(check => check.label === 'RF band / hardware match').result, 'fail');
});

test('Nokia is not silently declared compatible with Huawei SDB', () => {
    assert.equal(ENG.evaluateSdb(verifiedSdb({ vendor: 'Nokia' })).status, 'SDB_UNSUPPORTED');
});

test('SDB reports common-band fallback shortfall and caps usable aggregate', () => {
    const result = ENG.evaluateSdb(verifiedSdb());
    assert.equal(result.capacity.memberSumMbps, 3400);
    assert.equal(result.capacity.combinedMbps, 2500);
    assert.equal(result.capacity.ebandDegradedMbps, 400);
    assert.equal(result.checks.find(check => check.code === 'SDB_FALLBACK').result, 'fail');
    assert.match(result.checks.find(check => check.code === 'SDB_FALLBACK').detail, /insufficient/);
    assert.notEqual(result.status, 'SDB_VERIFIED_WITH_INPUTS');
});

test('SDB cannot calculate usable capacity without source-backed member and system values', () => {
    const result = ENG.evaluateSdb(verifiedSdb({
        commonCapacitySource: '',
        ebandCapacityVerified: false,
        systemLimitSource: '',
    }));
    assert.equal(result.capacity.memberSumMbps, null);
    assert.equal(result.capacity.combinedMbps, null);
    assert.equal(result.capacity.ebandDegradedMbps, null);
    assert.equal(result.checks.find(check => check.code === 'SDB_CAPACITY').result, 'unknown');
});

test('SDB requires matching endpoint pair and rejects unverified shared antenna', () => {
    const wrongRoute = ENG.evaluateSdb(verifiedSdb({
        ebandSiteB: 'OTHER_SITE', samePhysicalRoute: false, sharedAntenna: true,
    }));
    assert.equal(wrongRoute.checks.find(check => check.code === 'SDB_MEMBER_ENDPOINTS').result, 'fail');
    assert.equal(wrongRoute.checks.find(check => check.code === 'SDB_ROUTE').result, 'fail');
    assert.equal(wrongRoute.checks.find(check => check.code === 'SDB_ANTENNA').result, 'fail');
    const missingEndpoints = ENG.evaluateSdb(verifiedSdb({ ebandSiteA: '', ebandSiteB: '' }));
    assert.equal(missingEndpoints.checks.find(check => check.code === 'SDB_MEMBER_ENDPOINTS').result, 'unknown');
});

test('SDB rejects an E-band-only member in place of its required common band', () => {
    const result = ENG.evaluateSdb(verifiedSdb({ commonBand: '80 GHz E-band' }));
    assert.equal(result.checks.find(check => check.code === 'SDB_COMMON_BAND').result, 'fail');
    assert.equal(result.capacity.combinedMbps, null);
});
