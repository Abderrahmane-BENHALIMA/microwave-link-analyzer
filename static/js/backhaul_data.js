/*
 * Backhaul Engineering Data Layer
 * ----------------------------
 * Equipment database, confidence levels, capacity engine and configuration
 * compatibility rules for the MW Backhaul Design Studio.
 *
 * This module is deliberately data-driven so that equipment specifications,
 * compatibility rules, frequency data and capacity rules can be maintained
 * independently of the UI logic in backhaul.js.
 *
 * Confidence levels (per equipment record / rule):
 *   VERIFIED                  - supported by manufacturer documentation or confirmed company data
 *   VERIFIED_WITH_CONDITIONS  - documented but depends on hardware/mode/license/config
 *   COMPANY_DATA              - comes from Djezzy inventory or Frequencies_OTA.csv
 *   ASSUMPTION                - explicit planning assumption, NOT a manufacturer spec
 *   REQUIRES_VERIFICATION     - identifier known, capabilities not established
 *   NOT_SUPPORTED             - combination known to be unsupported
 *
 * IMPORTANT: this file does not calculate propagation, rain-fade, RSL,
 * fade-margin or availability. The TX-line-loss helper is limited to the
 * supplied per-path allowance table; end-to-end budgets belong to Pathloss.
 */
window.BackhaulEng = (() => {

    const CONFIDENCE = {
        VERIFIED: 'VERIFIED',
        VERIFIED_WITH_CONDITIONS: 'VERIFIED_WITH_CONDITIONS',
        COMPANY_DATA: 'COMPANY_DATA',
        ASSUMPTION: 'ASSUMPTION',
        REQUIRES_VERIFICATION: 'REQUIRES_VERIFICATION',
        NOT_SUPPORTED: 'NOT_SUPPORTED',
    };

    /* ------------------------------------------------------------------ *
     *  Capacity engine constants (all ASSUMPTION unless noted)            *
     * ------------------------------------------------------------------ */

    // Raw spectral efficiency in bit/s/Hz per modulation order.
    // ASSUMPTION: planning table, not a manufacturer specification.
    const MOD_SE = {
        'BPSK': 1, 'QPSK': 2, '8PSK': 3, '16QAM': 4, '32QAM': 5,
        '64QAM': 6, '128QAM': 7, '256QAM': 8, '512QAM': 9,
        '1024QAM': 10, '2048QAM': 11, '4096QAM': 12, '8192QAM': 13,
        '16384QAM': 14,
    };

    // "QAM Light" variants are treated as +1 bit/s/Hz vs the same order.
    // ASSUMPTION per company planning note (Light > normal at same order).
    const LIGHT_SE_BONUS = 1;

    // Ethernet efficiency factor applied to raw symbol capacity.
    // ASSUMPTION: typical MW Ethernet throughput is ~55-70% of raw capacity.
    const EFFICIENCY = 0.6;

    // Planning headroom applied to the theoretical value for the
    // "planning capacity" figure. ASSUMPTION.
    const PLANNING_HEADROOM = 0.75;

    const TX_LINE_ATTENUATION_DB = {
        6: { 0.9: 0.2, 1.2: 0.3, 1.8: 0.4 },
        7: { 0.9: 0.3, 1.2: 0.4, 1.8: 0.6 },
        8: { 0.9: 0.3, 1.2: 0.4, 1.8: 0.6 },
        10: { 0.6: 0.24, 0.9: 0.4, 1.2: 0.5, 1.8: 0.8 },
        11: { 0.6: 0.24, 0.9: 0.4, 1.2: 0.5, 1.8: 0.8 },
        15: { 0.6: 0.4, 0.9: 0.8 },
        18: { 0.6: 0.75, 0.9: 1.2 },
        23: { 0.6: 0.75, 0.9: 1.2 },
        26: { 0.6: 0.75, 0.9: 1.2 },
        28: { 0.6: 1.2, 0.9: 1.8 },
        32: { 0.6: 1.2, 0.9: 1.8 },
        38: { 0.6: 1.2, 0.9: 1.8 },
        42: { 0.6: 2.1, 0.9: 2.4 },
    };

    function estimateTxLineLoss({ frequencyGHz, antennaDiameterM, model } = {}) {
        const frequency = Number(frequencyGHz);
        const diameter = Number(antennaDiameterM);
        const connectorLossDb = 0.5;
        const modelKey = String(model || '').replace(/\s+/g, '').toUpperCase();
        const isXmc5d = modelKey === 'XMC-5D' || modelKey === 'XMC-5DPRO';

        if (!Number.isFinite(frequency) || frequency <= 0) {
            return { status: 'unknown', connectorLossDb, antennaAttenuationDb: null, totalLossDb: null };
        }
        if (frequency >= 70) {
            return {
                status: 'connector-only',
                connectorLossDb,
                antennaAttenuationDb: 0,
                totalLossDb: connectorLossDb,
                note: 'E-band is excluded from the supplied antenna attenuation table.',
            };
        }
        if (isXmc5d) {
            return {
                status: 'connector-only',
                connectorLossDb,
                antennaAttenuationDb: 0,
                totalLossDb: connectorLossDb,
                note: 'XMC-5D / XMC-5D Pro exception: connector allowance only.',
            };
        }

        const frequencyTable = TX_LINE_ATTENUATION_DB[frequency];
        const antennaAttenuationDb = frequencyTable && Number.isFinite(diameter)
            ? frequencyTable[diameter]
            : undefined;
        if (antennaAttenuationDb === undefined) {
            return {
                status: 'incomplete',
                connectorLossDb,
                antennaAttenuationDb: null,
                totalLossDb: null,
                note: 'No exact frequency/antenna-size entry is available; no interpolation is applied.',
            };
        }
        return {
            status: 'complete',
            connectorLossDb,
            antennaAttenuationDb,
            totalLossDb: connectorLossDb + antennaAttenuationDb,
        };
    }

    /* ------------------------------------------------------------------ *
     *  Equipment database                                                 *
     * ------------------------------------------------------------------ */

    const EQUIPMENT = {
        Huawei: {
            odus: {
                'XMC-2': {
                    category: 'odu', carriers: 1,
                    confidence: CONFIDENCE.REQUIRES_VERIFICATION,
                    bands: null, cs: null, modMax: null, xpic: null, ca: false,
                    notes: 'Conventional XMC-series ODU. Supported frequency range, channel spacing and modulation are variant/configuration specific and are NOT established in company data. Do not inherit capabilities from other XMC models.',
                },
                'XMC-3': {
                    category: 'odu', carriers: 1,
                    confidence: CONFIDENCE.VERIFIED_WITH_CONDITIONS,
                    bands: null, cs: null, modMax: null, xpic: null, ca: false,
                    notes: 'Single-channel high-power ODU. The standard XMC-3 and the 112 MHz-capable XMC-3 variant are NOT identical: the standard version has different channel-spacing limitations. Do not assume every XMC-3 supports 112 MHz.',
                    cs112: 'variant-dependent',
                },
                'XMC-3E': {
                    category: 'odu', carriers: 1,
                    confidence: CONFIDENCE.VERIFIED_WITH_CONDITIONS,
                    bands: null, cs: null, modMax: null, xpic: null, ca: false,
                    notes: 'Single-channel high-power ODU. Some 112 MHz operation is conditional on the supported IF-board mode (including IS8). Some narrow channel-spacing configurations have modulation restrictions. No universal modulation/CS capability may be assumed without the IF-board combination.',
                    cs112: 'conditional-on-if-mode',
                },
                'XMC-5D': {
                    category: 'odu', carriers: 2,
                    confidence: CONFIDENCE.VERIFIED_WITH_CONDITIONS,
                    bands: null, cs: null, modMax: '4096QAM', xpic: null, ca: false,
                    notes: 'Dual-channel high-power ODU. Documented modulation up to 4096QAM in applicable configurations only. Supported bands, channel spacing, IF-board requirements and operating mode must be checked together. 18 GHz has specific channel-spacing conventions that differ from other bands.',
                    band18Special: true,
                },
                'XMC-5D Pro': {
                    category: 'odu', carriers: 2,
                    confidence: CONFIDENCE.VERIFIED_WITH_CONDITIONS,
                    bands: null, cs: null, modMax: '4096QAM', xpic: null, ca: true,
                    notes: 'Distinct model from XMC-5D. Huawei documents Carrier Aggregation for XMC-5D Pro (e.g. 23 GHz 4+0 with four 112 MHz channels up to 5 Gbit/s). That example is specific to 23 GHz and MUST NOT be transferred to 18/26/38/42 GHz plans. CA requires exact hardware, platform, software, licenses and channel configuration.',
                    caNote: 'CA documented for XMC-5D Pro; per-band support requires verification.',
                },
            },
            boards: {
                'ISV 3': {
                    category: 'if-board',
                    confidence: CONFIDENCE.VERIFIED_WITH_CONDITIONS,
                    modes: ['IS3', 'IS2'],
                    dualChannel: false,
                    xpic: 'subject-to-license',
                    modCeilings: {}, // mode ceilings not established in company data
                    notes: 'Multipurpose IF board for integrated IP microwave and SDH radio applications. XPIC subject to required licenses/configuration. Do NOT assign ISM8 capabilities.',
                },
                'ISM 6': {
                    category: 'if-board',
                    confidence: CONFIDENCE.VERIFIED_WITH_CONDITIONS,
                    modes: ['IS3', 'IS6', 'IS2'],
                    dualChannel: true,
                    xpic: null,
                    modCeilings: {},
                    notes: 'Dual-channel IF board. Supports applicable IS3/IS6/IS2 modes. Supported configurations differ from ISV3 and ISM8; do not assume every CS/modulation on the RTN platform.',
                },
                'ISM 8': {
                    category: 'if-board',
                    confidence: CONFIDENCE.VERIFIED_WITH_CONDITIONS,
                    modes: ['IS8', 'IS6', 'IS3'],
                    dualChannel: true,
                    ifPorts: 2,
                    cascade10GE: true,
                    xpic: null,
                    modCeilings: { IS8: '8192QAM', IS6: '4096QAM', IS3: '2048QAM' },
                    notes: 'Dual-channel IF board, two IF ports and a 10GE cascading port (RTN 950A description). Mode-level modulation ceilings are documented but are operating-mode capabilities, NOT a guarantee that every connected ODU supports those levels.',
                },
                'ISM 10': {
                    category: 'if-board',
                    confidence: CONFIDENCE.REQUIRES_VERIFICATION,
                    modes: [],
                    dualChannel: null,
                    xpic: null,
                    modCeilings: {},
                    notes: 'Present in company inventory. Exact modes, interfaces and compatibility are NOT sufficiently established. Do NOT copy ISM8 capabilities.',
                },
            },
            eband: {
                'MXUF4': {
                    category: 'system-board',
                    confidence: CONFIDENCE.VERIFIED_WITH_CONDITIONS,
                    notes: 'Documented as an RTN 380 R2 system-board identifier. NOT automatically an ODU/outdoor radio. Role confirmed; RF capabilities not established here.',
                },
                'MXXI4B': {
                    category: 'unverified',
                    confidence: CONFIDENCE.REQUIRES_VERIFICATION,
                    notes: 'E-band-related identifier in company inventory. Exact hardware role (radio / board / other) and capabilities require verification. Not interchangeable with other MX* identifiers.',
                },
                'MXXI5E': {
                    category: 'unverified',
                    confidence: CONFIDENCE.REQUIRES_VERIFICATION,
                    notes: 'E-band-related identifier in company inventory. Exact hardware role and capabilities require verification.',
                },
                'MXUG4': {
                    category: 'unverified',
                    confidence: CONFIDENCE.REQUIRES_VERIFICATION,
                    notes: 'E-band-related identifier in company inventory. Exact hardware role and capabilities require verification.',
                },
            },
        },
        Nokia: {
            // Only the six models present in the Djezzy OTA inventory.
            // No other Nokia model may be added to selection or recommendations.
            radios: {
                'MPT-HC': {
                    category: 'MPT microwave radio',
                    architecture: 'outdoor',
                    generation: 'unconfirmed - MPT-HCv2 is documented separately (outdoor radio, Ethernet, XPIC-ready via dedicated module); do NOT inherit v2 specifications unless the generation is confirmed',
                    carriers: 1,
                    confidence: CONFIDENCE.REQUIRES_VERIFICATION,
                    modulation: { adaptive: null, max: null },
                    xpic: 'unverified - MPT-HCv2 XPIC requires a dedicated module; generation unconfirmed',
                    frequencyRanges: null, // per-variant tuning range not established
                    channelSpacing: null,
                    platform: 'Nokia MSS platform - exact shelf compatibility requires verification',
                    ethernet: null,
                    power: null,
                    notes: 'Conventional Nokia microwave radio. Keep distinct from MPT-HQAM. Frequency range, CS, modulation, capacity and platform compatibility must be tied to the exact hardware generation - none are established in company data.',
                },
                'MPT-HLS': {
                    category: 'indoor long-haul radio system',
                    architecture: 'indoor rack/subrack - NOT a conventional outdoor ODU',
                    generation: 'unconfirmed',
                    carriers: null, // multiple transceivers per documented architecture
                    confidence: CONFIDENCE.REQUIRES_VERIFICATION,
                    modulation: { adaptive: null, max: null },
                    xpic: 'requires verification',
                    frequencyRanges: null,
                    channelSpacing: null,
                    platform: 'indoor rack/subrack architecture - platform, interface and protection compatibility must be checked',
                    ethernet: null,
                    power: null,
                    notes: 'Fully indoor long-haul radio system. Do NOT classify as an outdoor ODU and do NOT copy MPT-HQAM specifications. Supported modulation/capacity depend on the exact transceiver, band, CS and configuration.',
                },
                'MPT-HQAM': {
                    category: 'MPT RF transceiver',
                    architecture: 'outdoor',
                    generation: 'unconfirmed',
                    carriers: 1,
                    confidence: CONFIDENCE.VERIFIED_WITH_CONDITIONS,
                    modulation: {
                        adaptive: true, // fixed and adaptive modulation documented
                        max: '2048QAM', // documented for applicable MPT configurations only - NOT every variant/band/CS/mode
                        maxNote: '2048QAM is a family-level documented maximum; apply only when hardware, band, CS, mode and configuration support it.',
                    },
                    xpic: 'integrated (documented configurations)',
                    rps: true, // RPS documented in applicable configurations
                    modes: ['Standard', 'MPT-HC Compatibility'],
                    frequencyRanges: null,
                    channelSpacing: null,
                    platform: 'supported Nokia MSS shelves/platforms - exact platform requires verification',
                    ethernet: null,
                    power: null,
                    notes: 'Nokia outdoor RF transceiver with fixed and adaptive modulation, integrated XPIC and RPS in documented configurations. Operating mode is critical: Standard and MPT-HC Compatibility modes have different endpoint-compatibility rules.',
                },
                'MPT-MC': {
                    category: 'medium-capacity MPT radio',
                    architecture: 'outdoor',
                    generation: 'unconfirmed - architecture has similarities to MPT-HCv2',
                    carriers: 1,
                    confidence: CONFIDENCE.REQUIRES_VERIFICATION,
                    modulation: { adaptive: null, max: null },
                    xpic: 'requires exact model-specific confirmation',
                    frequencyRanges: null,
                    channelSpacing: null,
                    platform: 'supported Nokia platform - requires verification',
                    ethernet: 'Power over Ethernet (PFoE) arrangement documented; optical cable length limitation 100 m',
                    power: 'PFoE - verify power budget and cable length',
                    notes: 'Medium-capacity microwave radio. Keep separate from MPT-HC and MPT-HQAM. Do NOT assign MPT-HC/MPT-HQAM throughput specifications. PFoE power arrangement and 100 m optical limit are documented constraints.',
                },
                'UBT-m': {
                    category: 'E-band radio',
                    architecture: 'outdoor',
                    generation: 'unconfirmed - not every hardware variant supports every Djezzy E-band CS',
                    carriers: 1, // single radio carrier - documented
                    confidence: CONFIDENCE.VERIFIED_WITH_CONDITIONS,
                    modulation: { adaptive: true, max: null, maxNote: 'adaptive modulation documented; maximum depends on variant/band/CS' },
                    xpic: 'requires verification',
                    frequencyRanges: 'E-band only - must be associated with the Djezzy E-band frequency plan',
                    channelSpacing: null, // per-variant E-band CS support requires verification
                    platform: 'Nokia UBT platform - requires verification',
                    ethernet: null,
                    power: null,
                    notes: 'Nokia Ultra Broadband Transceiver. E-band equipment with a single radio carrier. Do NOT treat as conventional microwave and do NOT assume all Djezzy E-band CS values are supported by every variant.',
                },
                'UBT-T': {
                    category: 'conventional microwave radio',
                    architecture: 'outdoor',
                    generation: 'unconfirmed',
                    carriers: 2, // two radio carriers in one equipment unit
                    carrierModes: ['single-carrier', 'dual-carrier', 'Twin Aggregated Radio', 'XPIC', 'protection'],
                    carrierModeNote: 'Carrier mode is selected during commissioning and cannot be changed later (documented product behavior). Two carriers do NOT automatically mean doubled usable traffic capacity.',
                    confidence: CONFIDENCE.REQUIRES_VERIFICATION,
                    modulation: { adaptive: null, max: null },
                    xpic: 'requires exact variant confirmation',
                    frequencyRanges: '5.8-42 GHz (family-level documented range - per-variant RF tuning range requires verification)',
                    channelSpacing: null,
                    platform: 'Nokia platform - requires verification',
                    ethernet: null,
                    power: null,
                    notes: 'Nokia dual-carrier conventional microwave radio - NOT E-band. Distinguish single-carrier, dual-carrier, Twin Aggregated Radio, XPIC and protection; check the actual commissioned carrier mode before estimating capacity.',
                },
            },
            boards: {},
            eband: {},
        },
    };

    /* ------------------------------------------------------------------ *
     *  Helpers                                                            *
     * ------------------------------------------------------------------ */

    function bandGHz(bandName) {
        const match = String(bandName || '').match(/\d+(?:\.\d+)?/);
        return match ? Number(match[0]) : null;
    }

    /* ------------------------------------------------------------------ *
     *  Nokia frequency families (preliminary, family-level references)     *
     *                                                                     *
     *  These ranges are NOT universal specifications for every Nokia      *
     *  model. They are used only to flag obvious band mismatches; the     *
     *  per-variant RF tuning range always requires verification.          *
     * ------------------------------------------------------------------ */
    const NOKIA_FREQ_FAMILIES = [
        { label: '6 GHz family',   min: 5.92,  max: 6.42 },
        { label: '6/7 GHz family', min: 6.42,  max: 7.11 },
        { label: '7 GHz family',   min: 7.10,  max: 7.91 },
        { label: '8 GHz family',   min: 7.72,  max: 8.49 },
        { label: '10 GHz family',  min: 10.0,  max: 10.68 },
        { label: '11 GHz family',  min: 10.69, max: 11.70 },
        { label: '13 GHz family',  min: 12.75, max: 13.24 },
        { label: '15 GHz family',  min: 14.4,  max: 15.36 },
        { label: '18 GHz family',  min: 17.69, max: 19.70 },
        { label: '23 GHz family',  min: 21.19, max: 23.60 },
        { label: '26 GHz family',  min: 24.54, max: 26.45 },
        { label: '28 GHz family',  min: 27.54, max: 29.45 },
        { label: '38 GHz family',  min: 37.05, max: 39.44 },
    ];

    // Map a Djezzy band name to its preliminary Nokia frequency family.
    function nokiaFamilyForBand(bandName) {
        const ghz = bandGHz(bandName);
        if (ghz == null) return null;
        if (ghz >= 70) return { label: 'E-band', min: 71, max: 86, eband: true };
        // Djezzy band -> family whose range covers the band centre frequency
        const centre = { 7: 7.5, 11: 11.2, 15: 14.9, 18: 18.7, 26: 25.5, 38: 38.2, 42: 42.0 }[ghz];
        if (centre == null) return null;
        return NOKIA_FREQ_FAMILIES.find(f => centre >= f.min && centre <= f.max) || null;
    }

    // Frequency compatibility for a Nokia model vs a Djezzy band.
    // Returns { result: 'pass'|'warn'|'fail'|'unknown', detail }.
    function checkNokiaFrequency(model, bandName) {
        const rec = getRadio('Nokia', model);
        if (!rec) return { result: 'unknown', detail: 'No Nokia equipment record.' };
        const ghz = bandGHz(bandName);
        const isEband = ghz != null && ghz >= 70;

        if (model === 'UBT-m') {
            return isEband
                ? { result: 'warn', detail: 'UBT-m is E-band equipment; band matches the E-band plan, but per-variant tuning range and CS support require verification.' }
                : { result: 'fail', detail: 'UBT-m is an E-band single-carrier radio - it cannot be used on conventional microwave bands.' };
        }
        if (isEband) {
            return { result: 'fail', detail: `${model} is not an E-band radio - E-band requires UBT-m (or verified E-band hardware).` };
        }
        if (model === 'UBT-T') {
            const fam = nokiaFamilyForBand(bandName);
            if (ghz != null && ghz > 42) {
                return { result: 'warn', detail: 'UBT-T family range is documented as 5.8-42 GHz - this band is outside it; requires verification.' };
            }
            if (!fam) {
                return { result: 'warn', detail: '42 GHz (or this band) is not covered by the preliminary Nokia family ranges - frequency compatibility requires verification for this hardware variant.' };
            }
            return { result: 'warn', detail: `Band falls in the preliminary ${fam.label} (${fam.min}-${fam.max} GHz); UBT-T per-variant RF tuning range requires verification.` };
        }
        // MPT family
        const fam = nokiaFamilyForBand(bandName);
        if (!fam) {
            return { result: 'warn', detail: 'This band is not covered by the preliminary Nokia family frequency ranges - frequency compatibility requires verification for this hardware variant.' };
        }
        return { result: 'warn', detail: `Band falls in the preliminary ${fam.label} (${fam.min}-${fam.max} GHz); ${model} per-variant RF tuning range requires verification.` };
    }

    // Channel-spacing compatibility for a Nokia model.
    // Per-model CS tables are not established in company data -> mostly 'unknown'.
    function checkNokiaChannelSpacing(model, cs) {
        const rec = getRadio('Nokia', model);
        if (!rec) return { result: 'unknown', detail: 'No Nokia equipment record.' };
        const csNum = Number(cs);
        if (!Number.isFinite(csNum) || csNum <= 0) {
            return { result: 'unknown', detail: 'Channel spacing not selected - CS check pending.' };
        }
        if (model === 'UBT-m') {
            return { result: 'unknown', detail: 'UBT-m E-band CS support is variant-specific - not every Djezzy E-band CS is supported by every variant; requires verification.' };
        }
        return { result: 'unknown', detail: `${model} channel-spacing support for ${csNum} MHz is not established in company data - requires verification (do not assume parity with other models).` };
    }

    // Modulation compatibility for a Nokia model.
    function checkNokiaModulation(model, modulation) {
        const rec = getRadio('Nokia', model);
        if (!rec) return { result: 'unknown', detail: 'No Nokia equipment record.' };
        const mod = parseModulation(modulation);
        if (!modulation || mod.order == null) {
            return { result: 'unknown', detail: 'Modulation not selected - check pending.' };
        }
        if (model === 'MPT-HQAM' && rec.modulation?.max) {
            const ceiling = modulationOrder(rec.modulation.max);
            if (mod.order > ceiling) {
                return { result: 'fail', detail: `${modulation} exceeds the documented MPT-HQAM family maximum (${rec.modulation.max}) - NOT SUPPORTED.` };
            }
            return { result: 'warn', detail: `${modulation} is within the documented MPT-HQAM family range, but 2048QAM-class levels apply only to applicable hardware/band/CS/mode configurations - verify.` };
        }
        if (rec.modulation?.adaptive === true) {
            return { result: 'unknown', detail: `${model} supports adaptive modulation, but the supported range for this band/CS/configuration is not established - requires verification.` };
        }
        return { result: 'unknown', detail: `${model} modulation capabilities are not established in company data - "${modulation}" requires verification.` };
    }

    // Endpoint compatibility between two Nokia radios (both link ends).
    // modelA/modeA = one endpoint, modelB/modeB = the other.
    // Returns { result, detail }.
    function checkNokiaEndpoints(modelA, modeA, modelB, modeB) {
        const recA = getRadio('Nokia', modelA);
        const recB = getRadio('Nokia', modelB);
        if (!recA || !recB) {
            return { result: 'unknown', detail: 'One or both endpoint models are not in the Nokia equipment database.' };
        }
        const modeOf = (rec, mode) => rec.modes?.includes(mode) ? mode : null;

        if (modelA === modelB) {
            if (modelA === 'MPT-HQAM') {
                const mA = modeOf(recA, modeA), mB = modeOf(recB, modeB);
                if (!mA || !mB) {
                    return { result: 'unknown', detail: 'MPT-HQAM operating mode not specified for one or both endpoints - Standard vs MPT-HC Compatibility compatibility cannot be assessed.' };
                }
                if (mA === mB) {
                    return { result: 'warn', detail: `Both endpoints are MPT-HQAM in ${mA} mode - compatible in principle; confirm exact hardware variant, platform and licenses.` };
                }
                return { result: 'warn', detail: `MPT-HQAM endpoints use different modes (${mA} vs ${mB}) - do NOT assume compatibility; verify with Nokia documentation.` };
            }
            return { result: 'warn', detail: `Both endpoints are ${modelA} - same model, but hardware generation/variant compatibility still requires verification.` };
        }

        // MPT-HQAM mode vs MPT-HC rules
        const hqamA = modelA === 'MPT-HQAM', hqamB = modelB === 'MPT-HQAM';
        const hcA = modelA === 'MPT-HC', hcB = modelB === 'MPT-HC';
        if ((hqamA && hcB) || (hqamB && hcA)) {
            const hqamMode = hqamA ? modeA : modeB;
            if (hqamMode === 'MPT-HC Compatibility') {
                return { result: 'warn', detail: 'MPT-HQAM (MPT-HC Compatibility mode) with MPT-HC is compatible subject to the exact MPT-HC hardware generation - confirm generation.' };
            }
            if (hqamMode === 'Standard') {
                return { result: 'warn', detail: 'MPT-HQAM Standard mode with MPT-HC - do NOT assume compatibility; verify mode/platform combination.' };
            }
            return { result: 'unknown', detail: 'MPT-HQAM operating mode not specified - MPT-HC Compatibility vs Standard determines compatibility with MPT-HC.' };
        }
        if (hqamA || hqamB) {
            const other = hqamA ? modelB : modelA;
            const mode = hqamA ? modeA : modeB;
            return { result: 'unknown', detail: `MPT-HQAM (${mode || 'mode unspecified'}) with ${other} - cross-model platform/interface compatibility requires verification.` };
        }
        return { result: 'unknown', detail: `${modelA} with ${modelB} - different Nokia models; platform, interface and protection compatibility requires verification.` };
    }

    function getOdu(vendor, name) {
        return EQUIPMENT[vendor]?.odus?.[name] || null;
    }

    function getBoard(vendor, name) {
        return EQUIPMENT[vendor]?.boards?.[name] || null;
    }

    function getRadio(vendor, name) {
        return EQUIPMENT[vendor]?.radios?.[name] || null;
    }

    function equipmentNames(vendor) {
        const group = vendor === 'Huawei' ? 'odus' : 'radios';
        return Object.keys(EQUIPMENT[vendor]?.[group] || {});
    }

    function boardNames(vendor) {
        return Object.keys(EQUIPMENT[vendor]?.boards || {});
    }

    function ebandNames(vendor) {
        return Object.keys(EQUIPMENT[vendor]?.eband || {});
    }

    /* ------------------------------------------------------------------ *
     *  Modulation helpers                                                  *
     * ------------------------------------------------------------------ */

    function parseModulation(mode) {
        const text = String(mode || '');
        const light = /light|qam[\s-]*l\b/i.test(text);
        const qam = text.match(/(\d+)\s*QAM/i);
        if (qam) {
            const order = Number(qam[1]);
            return { order, se: MOD_SE[`${order}QAM`] != null ? MOD_SE[`${order}QAM`] + (light ? LIGHT_SE_BONUS : 0) : null, light, raw: text };
        }
        const bpsk = text.match(/B\s*PSK/i);
        if (bpsk) return { order: 2, se: MOD_SE.BPSK, light: false, raw: text };
        const psk = text.match(/(\d*)\s*(Q?PSK)/i);
        if (psk) {
            const order = psk[1] ? Number(psk[1]) : 4; // bare "PSK" treated as QPSK
            const key = order === 4 ? 'QPSK' : order === 8 ? '8PSK' : order === 2 ? 'BPSK' : null;
            return { order, se: key ? MOD_SE[key] : null, light: false, raw: text };
        }
        return { order: null, se: null, light: false, raw: text };
    }

    function modulationOrder(mode) {
        return parseModulation(mode).order;
    }

    /* ------------------------------------------------------------------ *
     *  Capacity engine                                                    *
     *                                                                     *
     *  Returns three clearly separated values:                            *
     *    perCarrierTheoretical  - CS x spectral efficiency x efficiency   *
     *    aggregateTheoretical   - per-carrier x effective carriers        *
     *    documentedEthernet     - manufacturer-documented throughput      *
     *                             (null: no manufacturer tables in company*
     *                              data -> never invented)                *
     *    planning                - theoretical x planning headroom        *
     * ------------------------------------------------------------------ */

    function carrierCountForConfig(config, odu) {
        switch (String(config || '1+0')) {
            case '1+0': return { carriers: 1, note: 'Single carrier, unprotected.' };
            case '1+1': return { carriers: 1, note: '1+1 is a PROTECTION configuration: the second channel carries protection traffic, not additional usable capacity.' };
            case '2+0': return { carriers: 2, note: 'Two carriers aggregated; actual throughput depends on radio configuration and Ethernet interfaces.' };
            case 'XPIC': return { carriers: 2, note: 'XPIC uses two polarizations in the same channel; capacity gain is conditional on equipment, licenses and configuration - not an automatic doubling.' };
            case '4+0': return { carriers: 4, note: 'Four-carrier configuration; only valid where equipment and platform support it.' };
            case 'CA':   return { carriers: null, note: 'Carrier Aggregation: only where the exact equipment/software/licenses support it.' };
            default:     return { carriers: 1, note: 'Unknown configuration treated as 1+0.' };
        }
    }

    function hasXpicConfiguration({ vendor, configuration, sourcePolarization, sinkPolarization } = {}) {
        if (/\bXPIC\b/i.test(String(configuration || ''))) return true;
        if (String(vendor || '').toLowerCase() === 'nokia') return false;
        return [sourcePolarization, sinkPolarization].some(value => {
            const polarization = String(value || '').trim().toUpperCase();
            return Boolean(polarization) && !['—', '-', 'N/A', 'NA'].includes(polarization);
        });
    }

    function estimateCapacity({ csMHz, modulation, config, odu, xpicEnabled, caEnabled, vendor, model }) {
        const cs = Number(csMHz);
        const mod = parseModulation(modulation);
        const result = {
            perCarrierTheoretical: null,
            aggregateTheoretical: null,
            documentedEthernet: null, // no manufacturer tables in company data
            planning: null,
            notes: [],
        };
        if (!Number.isFinite(cs) || cs <= 0) {
            result.notes.push('Channel spacing missing - capacity cannot be estimated.');
            return result;
        }
        if (mod.se == null) {
            result.notes.push(`Modulation "${mod.raw || 'not selected'}" has no spectral-efficiency entry - capacity cannot be estimated.`);
            return result;
        }
        result.perCarrierTheoretical = Math.round(cs * mod.se * EFFICIENCY);
        result.notes.push(`Theoretical per-carrier = ${cs} MHz x ${mod.se} bit/s/Hz x ${EFFICIENCY} efficiency (ASSUMPTION, not a manufacturer figure).`);

        const cfg = carrierCountForConfig(config, odu);
        result.notes.push(cfg.note);
        let carriers = cfg.carriers;

        // --- Nokia carrier-mode rules ---
        if (vendor === 'Nokia' && model) {
            if (model === 'UBT-m' && carriers !== 1) {
                carriers = 1;
                result.notes.push('UBT-m is a single-carrier E-band radio - multi-carrier/XPIC/CA configurations do not apply.');
            }
            if (model === 'UBT-T') {
                if (config === 'CA') {
                    carriers = 2;
                    result.notes.push('Twin Aggregated Radio: dual-carrier aggregation counted as 2 carriers - the commissioned carrier mode (set at commissioning, not changeable) MUST be verified; usable capacity is not automatically doubled.');
                } else if (config === '2+0') {
                    carriers = 2;
                    result.notes.push('UBT-T dual-carrier operation counted as 2 carriers - distinguish from single-carrier, TAR, XPIC and protection; verify commissioned mode.');
                } else if (config === 'XPIC') {
                    carriers = 1;
                    result.notes.push('UBT-T XPIC requires exact variant confirmation - counted as single carrier.');
                } else if (config === '1+1') {
                    carriers = 1;
                    result.notes.push('UBT-T 1+1 protection uses the second carrier as standby - usable traffic capacity is NOT doubled.');
                }
            }
            if (model === 'MPT-HLS') {
                result.notes.push('MPT-HLS is an indoor multi-transceiver system - capacity depends on the exact transceiver/band/CS/configuration; treat any estimate as theoretical only.');
            }
        }

        if (config === 'XPIC' && xpicEnabled !== true) {
            carriers = 1;
            result.notes.push('XPIC not confirmed (equipment/license/configuration) - counted as single polarization.');
        }
        if (config === 'CA' && !(vendor === 'Nokia' && model === 'UBT-T')) {
            if (caEnabled) {
                carriers = 4; // documented example shape; still requires per-band verification
                result.notes.push('CA counted with 4 aggregated carriers per the documented XMC-5D Pro example shape - per-band support MUST be verified.');
            } else {
                carriers = 1;
                result.notes.push('CA not confirmed for selected equipment - counted as single carrier.');
            }
        }
        if (carriers != null) {
            result.aggregateTheoretical = result.perCarrierTheoretical * carriers;
            result.planning = Math.round(result.aggregateTheoretical * PLANNING_HEADROOM);
            result.notes.push(`Planning capacity = theoretical x ${PLANNING_HEADROOM} headroom (ASSUMPTION).`);
        } else {
            result.notes.push('Aggregate capacity not computed - carrier count unresolved.');
        }
        result.notes.push('Manufacturer-documented Ethernet throughput is not available in company data - value left empty rather than invented.');
        return result;
    }

    /* ------------------------------------------------------------------ *
     *  Compatibility / validation engine                                  *
     * ------------------------------------------------------------------ */

    // Returns { status, checks:[{label,result,detail}], capacity }
    // status: GREEN | AMBER | RED | GREY
    function checkConfiguration({ vendor, model, board, ifMode, bandName, cs, modulation, config, bandCs, mode, peerModel, peerMode }) {
        const checks = [];
        const push = (label, result, detail) => checks.push({ label, result, detail });
        const odu = vendor === 'Huawei' ? getOdu(vendor, model) : getRadio(vendor, model);
        const boardRec = vendor === 'Huawei' ? getBoard(vendor, board) : null;
        const ghz = bandGHz(bandName);
        const csNum = Number(cs);
        const isEband = ghz != null && ghz >= 70;

        // These dependencies are not represented by the imported inventory.
        // Keep them visible so the shared result cannot be GREEN on radio fields alone.
        push('Software release', 'unknown', 'Exact installed/proposed software release and model-specific interoperability matrix are not provided by the loaded inventory.');
        push('Feature licenses', 'unknown', 'Feature licenses and entitlement state are not present in the loaded inventory and require approved vendor confirmation.');
        push('Pathloss RF validation', 'unknown', 'Receiver sensitivity, path loss, fade margin, rain, interference and availability have not been validated in Pathloss.');

        // --- Djezzy frequency plan check ---
        if (bandName && Array.isArray(bandCs) && bandCs.length) {
            if (Number.isFinite(csNum) && csNum > 0) {
                const inPlan = bandCs.some(value => Math.abs(Number(value) - csNum) < 0.1);
                push('Djezzy frequency plan', inPlan ? 'pass' : 'fail',
                    inPlan ? `${csNum} MHz CS exists in ${bandName} plan (Frequencies_OTA.csv).`
                           : `${csNum} MHz CS is NOT in the ${bandName} Djezzy plan (${bandCs.join(', ')} MHz).`);
            } else {
                push('Djezzy frequency plan', 'unknown', 'Channel spacing not selected - plan check pending.');
            }
        } else {
            push('Djezzy frequency plan', 'unknown', 'No band/CS context supplied.');
        }

        // --- 11 GHz OTA coordination note ---
        if (ghz === 11) {
            push('11 GHz channel spacing', 'warn',
                '11 GHz OTA CS values are loaded from Frequencies_OTA.csv; confirm the selected duplex pair remains coordinated at both endpoints.');
        }

        // --- Equipment record ---
        if (!model) {
            push('Equipment', 'unknown', 'No radio/ODU selected - compatibility cannot be assessed.');
        } else if (!odu) {
            push('Equipment', 'fail', `"${model}" is not in the ${vendor} equipment database.`);
        } else {
            push('Equipment record', odu.confidence === CONFIDENCE.REQUIRES_VERIFICATION ? 'warn' : 'pass',
                `${model} (${odu.category}) - confidence ${odu.confidence}. ${odu.notes}`);
        }

        if (vendor === 'Huawei' && model) {
            const isEbandIdentifier = Boolean(EQUIPMENT.Huawei.eband[model]);
            if (isEband && !isEbandIdentifier) {
                push('RF band / hardware match', 'fail', `${model} is catalogued as conventional equipment, not an E-band radio. Select a separately verified E-band radio/component; inventory identifiers alone do not establish E-band RF capability.`);
            } else if (!isEband && isEbandIdentifier) {
                push('RF band / hardware match', 'fail', `${model} is catalogued as an E-band-related component and cannot be treated as a conventional-band ODU.`);
            } else {
                push('RF band / hardware match', 'unknown', `${model} does not have an authoritative supported-band/tuning-range matrix in the loaded inventory. Verify this exact hardware variant against approved vendor data.`);
            }
        }

        // --- Huawei ODU + IF board + mode ---
        if (vendor === 'Huawei' && odu) {
            if (!board) {
                push('IF board', 'unknown', 'No IF board selected - ODU-only capability cannot be confirmed.');
            } else if (!boardRec) {
                push('IF board', 'fail', `"${board}" is not in the Huawei IF-board database.`);
            } else {
                push('IF board record', boardRec.confidence === CONFIDENCE.REQUIRES_VERIFICATION ? 'warn' : 'pass',
                    `${board} - confidence ${boardRec.confidence}. ${boardRec.notes}`);
                if (ifMode && boardRec.modes.length && !boardRec.modes.includes(ifMode)) {
                    push('IF operating mode', 'fail', `Mode "${ifMode}" is not listed for ${board} (documented modes: ${boardRec.modes.join(', ')}).`);
                } else if (ifMode && boardRec.modes.length) {
                    push('IF operating mode', 'pass', `${board} mode ${ifMode} is a documented mode.`);
                } else {
                    push('IF operating mode', 'unknown', 'Operating mode not selected - mode-dependent capabilities cannot be confirmed.');
                }
            }

            // CS support rules
            if (Number.isFinite(csNum)) {
                if (model === 'XMC-3' && csNum >= 100) {
                    push('ODU channel spacing', 'warn',
                        'XMC-3 112 MHz operation requires the 112 MHz-capable variant - confirm the exact hardware variant before use.');
                } else if (model === 'XMC-3E' && csNum >= 100) {
                    const ok = ifMode === 'IS8';
                    push('ODU channel spacing', ok ? 'warn' : 'warn',
                        ok ? 'XMC-3E 112 MHz is conditional on IS8 IF-board mode - confirm board/mode combination.'
                           : 'XMC-3E 112 MHz is conditional on the IF-board mode (incl. IS8) - select/confirm the IF mode.');
                } else if (model === 'XMC-2') {
                    push('ODU channel spacing', 'unknown',
                        'XMC-2 supported CS is variant/configuration specific and not established - requires verification.');
                } else if (model === 'XMC-5D' && ghz === 18) {
                    push('ODU channel spacing', 'warn',
                        '18 GHz has specific channel-spacing conventions on XMC-5D - do not assume parity with other bands; verify.');
                } else if (['XMC-5D', 'XMC-5D Pro'].includes(model)) {
                    push('ODU channel spacing', 'warn',
                        `${model} band/CS/IF-board/mode combination must be verified against Huawei documentation.`);
                }
            }
        }

        // --- Nokia model-specific checks ---
        if (vendor === 'Nokia' && odu) {
            // Operating mode (MPT-HQAM)
            if (model === 'MPT-HQAM') {
                if (mode && odu.modes?.includes(mode)) {
                    push('Operating mode', 'pass', `MPT-HQAM mode "${mode}" is a documented operating mode.`);
                } else if (mode) {
                    push('Operating mode', 'fail', `Mode "${mode}" is not a documented MPT-HQAM mode (${odu.modes.join(', ')}).`);
                } else {
                    push('Operating mode', 'unknown', 'MPT-HQAM operating mode not selected - Standard vs MPT-HC Compatibility determines endpoint compatibility.');
                }
            } else if (mode) {
                push('Operating mode', 'unknown', `Operating mode "${mode}" is not applicable to ${model}.`);
            }

            // Frequency compatibility vs Djezzy band
            if (bandName) {
                const freq = checkNokiaFrequency(model, bandName);
                push('RF tuning range', freq.result, freq.detail);
            }

            // Channel spacing
            if (Number.isFinite(csNum) && csNum > 0) {
                const csCheck = checkNokiaChannelSpacing(model, cs);
                push('Channel spacing support', csCheck.result, csCheck.detail);
            }

            // Architecture flags
            if (model === 'MPT-HLS') {
                push('Architecture', 'warn', 'MPT-HLS is an indoor rack/subrack long-haul system - NOT a conventional outdoor ODU; platform/interface/protection compatibility must be checked.');
            }
            if (model === 'MPT-MC') {
                push('Power / interface', 'warn', 'MPT-MC uses a PFoE power arrangement with a documented 100 m optical cable limitation - verify power budget and cabling.');
            }
            if (model === 'UBT-T') {
                push('Carrier configuration', 'warn', 'UBT-T is a dual-carrier conventional microwave radio (NOT E-band). Carrier mode (single/dual/Twin Aggregated Radio/XPIC/protection) is set at commissioning and cannot be changed later - verify the commissioned mode before estimating capacity.');
            }
            if (model === 'UBT-m') {
                push('Carrier configuration', 'pass', 'UBT-m is a single-carrier E-band radio - multi-carrier configurations do not apply.');
            }

            // Endpoint compatibility (both link ends)
            if (peerModel) {
                const ep = checkNokiaEndpoints(model, mode, peerModel, peerMode);
                push('Endpoint compatibility', ep.result === 'warn' ? 'warn' : ep.result, ep.detail);
            }
        }

        // --- Modulation ceiling ---
        if (modulation) {
            const mod = parseModulation(modulation);
            let ceiling = null, ceilingBasis = null;
            if (vendor === 'Huawei' && boardRec && ifMode && boardRec.modCeilings?.[ifMode]) {
                ceiling = modulationOrder(boardRec.modCeilings[ifMode]);
                ceilingBasis = `${board} ${ifMode} mode ceiling (${boardRec.modCeilings[ifMode]})`;
            } else if (vendor === 'Huawei' && odu?.modMax) {
                ceiling = modulationOrder(odu.modMax);
                ceilingBasis = `${model} documented max (${odu.modMax}) - applicable configurations only`;
            }
            if (mod.order != null && ceiling != null) {
                if (mod.order > ceiling) {
                    push('Modulation', 'fail',
                        `${modulation} exceeds the ${ceilingBasis} ceiling - NOT SUPPORTED in this configuration.`);
                } else {
                    push('Modulation', 'warn',
                        `${modulation} is within the ${ceilingBasis}, but ODU+board+mode+band combination still requires confirmation.`);
                }
            } else if (vendor === 'Nokia') {
                const nokiaMod = checkNokiaModulation(model, modulation);
                push('Modulation', nokiaMod.result, nokiaMod.detail);
            } else {
                push('Modulation', 'unknown',
                    `No established modulation ceiling for this configuration - "${modulation}" requires verification (do not assume family maximums).`);
            }
        }

        // --- Radio configuration ---
        if (config === 'CA' && !(vendor === 'Nokia' && model === 'UBT-T')) {
            const caOk = vendor === 'Huawei' && odu?.ca === true;
            push('Carrier Aggregation', caOk ? 'warn' : 'fail',
                caOk ? 'CA documented for this ODU family - per-band hardware/software/license/channel support MUST be verified.'
                     : 'CA is not established for the selected equipment - do not recommend.');
        }
        if (config === '4+0' && !(vendor === 'Huawei' && ['XMC-5D', 'XMC-5D Pro'].includes(model))) {
            push('4+0 configuration', 'warn', '4+0 requires platform/equipment support - verify before recommending.');
        }
        if (config === 'XPIC') {
            const xpicNote = vendor === 'Nokia'
                ? (model === 'MPT-HQAM' ? 'MPT-HQAM has documented integrated XPIC - confirm configuration/license.'
                   : model === 'MPT-HC' ? 'MPT-HC XPIC requires the dedicated module on confirmed MPT-HCv2 hardware - generation unconfirmed.'
                   : 'XPIC requires exact model-specific confirmation for this Nokia model.')
                : 'XPIC requires equipment, license and configuration support - not an automatic capacity doubling.';
            push('XPIC', 'warn', xpicNote);
        }
        if (config === '1+1') {
            push('1+1 protection', 'pass', '1+1 is a protection configuration - the standby channel does not add usable traffic capacity.');
        }

        // --- Aggregate status ---
        const fails = checks.filter(c => c.result === 'fail');
        const warns = checks.filter(c => c.result === 'warn');
        const unknowns = checks.filter(c => c.result === 'unknown');
        let status;
        if (fails.length) status = 'RED';
        else if (warns.length) status = 'AMBER';
        else if (unknowns.length) status = 'GREY';
        else status = 'GREEN';

        const capacity = estimateCapacity({ csMHz: cs, modulation, config, odu, vendor, model });
        return { status, checks, capacity, confidence: odu?.confidence || null };
    }

    /**
     * Evaluate a Huawei SDB proposal. Capacity inputs are only accepted when
     * their member capacity is explicitly marked verified; no member capacity
     * is inferred from frequency or equipment names.
     */
    function evaluateSdb({ vendor, commonBand, siteA, siteB, ebandSiteA, ebandSiteB, commonEndpointA,
        commonEndpointB, ebandEndpointA, ebandEndpointB, commonChannelSelected,
        ebandChannelSelected, commonCapacityMbps, commonCapacitySource,
        commonCapacityVerified, ebandCapacityMbps, ebandCapacityVerified,
        ebandCapacitySource, systemLimitMbps, systemLimitSource, systemLimitVerified, ebandAllocationAvailable,
        allocationConfirmed, sdbPlatformVerified, aggregationVerified,
        qosVerified, masterEndpoint, commonFallbackRequiredMbps, samePhysicalRoute,
        sharedAntenna, sharedAntennaVerified }) {
        const checks = [];
        const push = (code, result, detail) => checks.push({ code, result, detail });
        const validVendor = vendor === 'Huawei';
        push('SDB_VENDOR', validVendor ? 'pass' : 'fail', validVendor
            ? 'Huawei SDB is a vendor-specific architecture; Nokia compatibility is not inferred.'
            : 'No vendor interoperability is established for this SDB plan.');
        const endpointsMatch = Boolean(siteA && siteB && String(siteA).trim().toLowerCase() !== String(siteB).trim().toLowerCase());
        push('SDB_ENDPOINTS', endpointsMatch ? 'pass' : 'unknown', endpointsMatch
            ? `Member endpoints are ${siteA} and ${siteB}. Common member equipment: ${commonEndpointA || 'unknown'} / ${commonEndpointB || 'unknown'}; E-band components: ${ebandEndpointA || 'unknown'} / ${ebandEndpointB || 'unknown'}. Exact endpoint compatibility still depends on the verified platform matrix.`
            : 'Enter two distinct endpoint sites for both member links.');
        const pairKey = (a, b) => [String(a || '').trim().toLowerCase(), String(b || '').trim().toLowerCase()].sort().join('|');
        const ebandPairPresent = Boolean(String(ebandSiteA || '').trim() && String(ebandSiteB || '').trim());
        const ebandPairMatches = ebandPairPresent && endpointsMatch && pairKey(siteA, siteB) === pairKey(ebandSiteA, ebandSiteB);
        const ebandPairConflicts = ebandPairPresent && endpointsMatch && !ebandPairMatches;
        push('SDB_MEMBER_ENDPOINTS', ebandPairConflicts ? 'fail' : ebandPairMatches ? 'pass' : 'unknown', ebandPairConflicts
            ? `E-band member endpoints ${ebandSiteA} / ${ebandSiteB} do not match common-band endpoints ${siteA} / ${siteB}.`
            : ebandPairMatches ? 'E-band member uses the same endpoint pair as the common-band member.'
                : 'Enter both E-band member sites to verify the member endpoint pair.');
        const endpointModelsPresent = Boolean(commonEndpointA && commonEndpointB && ebandEndpointA && ebandEndpointB);
        push('SDB_ENDPOINT_EQUIPMENT', 'unknown', endpointModelsPresent
            ? 'Both endpoint selections are present, but the inventory identifiers do not establish radio roles or endpoint interoperability.'
            : 'Select and verify the common-band radio and E-band component independently at both endpoints.');
        const commonBandGhz = bandGHz(commonBand);
        const commonBandValid = Boolean(commonBand && commonBandGhz != null && commonBandGhz < 70);
        push('SDB_COMMON_BAND', commonBandGhz != null && commonBandGhz >= 70 ? 'fail' : commonBandValid ? 'unknown' : 'unknown', commonBandGhz != null && commonBandGhz >= 70
            ? 'SDB requires a common microwave band plus E-band; E-band cannot serve as both members.'
            : commonBandValid
                ? `Common-band ${commonBand} is selected; channel coordination and RF feasibility still require validation.`
                : 'Select a common-band microwave member from the OTA frequency plan.');
        push('SDB_MEMBER_CHANNELS', commonChannelSelected && ebandChannelSelected ? 'unknown' : 'unknown',
            commonChannelSelected && ebandChannelSelected
                ? 'Both member duplex pairs are selected from the OTA raster; site assignment and RF feasibility still require verification.'
                : 'Select a common-band and E-band duplex pair from the OTA raster.');
        const allocationOk = Boolean(ebandAllocationAvailable && allocationConfirmed && ebandPairMatches && ebandChannelSelected);
        push('SDB_EBAND_ALLOCATION', allocationOk ? 'pass' : 'unknown', allocationOk
            ? 'Operator-confirmed E-band route allocation and OTA raster entry are both present.'
            : (ebandAllocationAvailable
                ? 'REQUIRES_VERIFICATION: OTA raster exists, but site allocation has not been operator-confirmed.'
                : 'REQUIRES_VERIFICATION: no authoritative E-band frequency/channel raster is loaded.'));
        push('SDB_EBAND_MEMBER', ebandCapacityVerified ? 'pass' : 'unknown', ebandCapacityVerified
            ? 'E-band capacity is marked verified by supplied engineering data.'
            : 'E-band equipment, channel, member capacity and RF feasibility are not verified.');
        push('SDB_PLATFORM', sdbPlatformVerified ? 'pass' : 'unknown', sdbPlatformVerified
            ? 'SDB platform compatibility was externally verified for the exact hardware and software.'
            : 'REQUIRES_VERIFICATION: selected inventory identifiers do not establish Huawei SDB platform compatibility.');
        push('SDB_AGGREGATION', aggregationVerified ? 'pass' : 'unknown', aggregationVerified
            ? `Aggregation group, service interfaces and master Site ${masterEndpoint || 'unspecified'} / slave peer roles are marked verified.`
            : `Super EPLA/aggregation group, master Site ${masterEndpoint || 'unspecified'} / slave peer roles and service interfaces require platform-specific verification.`);
        push('SDB_QOS', qosVerified ? 'pass' : 'unknown', qosVerified
            ? 'QoS scheduling and service distribution are marked verified.'
            : 'QoS policy, scheduling behavior and traffic distribution are not configured or verified.');
        const routeMatches = Boolean(samePhysicalRoute && ebandPairMatches && endpointsMatch);
        push('SDB_ROUTE', ebandPairConflicts ? 'fail' : routeMatches ? 'pass' : 'unknown', ebandPairConflicts
            ? 'The E-band member endpoint pair differs from the common-band pair; the SDB route is invalid.' : routeMatches
            ? 'User has confirmed both members use the same physical route; field survey still required.'
            : 'Standard point-to-point SDB requires both member links to connect the same endpoint pair/route.');
        if (sharedAntenna) push('SDB_ANTENNA', sharedAntennaVerified ? 'unknown' : 'fail', sharedAntennaVerified
            ? 'Shared dual-band antenna is marked compatible; confirm exact antenna and radio combination.'
            : 'Shared-antenna SDB is unsupported until the exact dual-band antenna and radio combination is verified.');
        else push('SDB_ANTENNA', 'unknown', 'Separate common-band and E-band antenna models, mounting, clearance, alignment and cabling require independent installation review.');
        const c = commonCapacityVerified && String(commonCapacitySource || '').trim() && Number.isFinite(Number(commonCapacityMbps)) && Number(commonCapacityMbps) > 0 ? Number(commonCapacityMbps) : null;
        const e = ebandCapacityVerified && String(ebandCapacitySource || '').trim() && Number.isFinite(Number(ebandCapacityMbps)) && Number(ebandCapacityMbps) > 0 ? Number(ebandCapacityMbps) : null;
        const memberSum = c != null && e != null ? c + e : null;
        const limit = systemLimitVerified && String(systemLimitSource || '').trim() && Number.isFinite(Number(systemLimitMbps)) && Number(systemLimitMbps) > 0 ? Number(systemLimitMbps) : null;
        const proposalInputsVerified = commonBandValid && commonChannelSelected && ebandChannelSelected
            && ebandPairMatches && allocationOk && samePhysicalRoute && endpointsMatch;
        const combined = memberSum != null && limit != null && aggregationVerified && qosVerified && sdbPlatformVerified && proposalInputsVerified
            ? Math.min(memberSum, limit) : null;
        const fallback = c;
        const fallbackTarget = Number(commonFallbackRequiredMbps);
        push('SDB_CAPACITY', combined != null ? 'pass' : 'unknown', combined != null
            ? `Conditional supported aggregate ceiling is ${combined} Mbit/s: min(verified member sum ${memberSum}, verified system limit ${limit}).`
            : memberSum != null
                ? `Verified member sum is ${memberSum} Mbit/s, but usable aggregate remains unknown until both member channels/allocation/route and the system limit, platform, aggregation and QoS are verified.`
                : 'Aggregate capacity unavailable until both member net capacities are verified.');
        const fallbackReady = fallback != null && Number.isFinite(fallbackTarget) && fallbackTarget > 0;
        const fallbackResult = !fallbackReady ? 'unknown' : fallback < fallbackTarget ? 'fail'
            : (aggregationVerified && qosVerified && sdbPlatformVerified && proposalInputsVerified ? 'pass' : 'unknown');
        push('SDB_FALLBACK', fallbackResult,
            !fallbackReady
                ? 'Common-band fallback capacity or protected traffic requirement is missing.'
                : `Common-band member provides ${fallback} Mbit/s against required ${fallbackTarget} Mbit/s when E-band is unavailable${fallback < fallbackTarget ? ' (insufficient)' : (aggregationVerified && qosVerified && sdbPlatformVerified && proposalInputsVerified ? ' (scheduling and member route marked verified)' : ' (raw member capacity meets target; service failover remains unverified)')}.`);
        const status = checks.some(item => item.result === 'fail') ? 'SDB_UNSUPPORTED'
            : checks.every(item => item.result === 'pass') ? 'SDB_VERIFIED_WITH_INPUTS'
                : 'SDB_COMPATIBILITY_UNKNOWN';
        return { status, checks, capacity: { combinedMbps: combined, memberSumMbps: memberSum,
            commonFallbackMbps: fallback, ebandDegradedMbps: aggregationVerified && qosVerified && sdbPlatformVerified && proposalInputsVerified ? fallback : null,
            commonMemberVerified: c != null, ebandMemberVerified: e != null } };
    }

    /* ------------------------------------------------------------------ *
     *  Public API                                                         *
     * ------------------------------------------------------------------ */

    function meetsPlanningCapacity(estimate, requiredCapacity) {
        if (!estimate || estimate.planning === null || estimate.planning === undefined) return false;
        const planningCapacity = Number(estimate.planning);
        return Number.isFinite(requiredCapacity)
            && requiredCapacity > 0
            && Number.isFinite(planningCapacity)
            && planningCapacity >= requiredCapacity;
    }

    return {
        CONFIDENCE,
        EQUIPMENT,
        bandGHz,
        getOdu, getBoard, getRadio,
        equipmentNames, boardNames, ebandNames,
        parseModulation, modulationOrder,
        estimateCapacity, carrierCountForConfig, hasXpicConfiguration, meetsPlanningCapacity,
        estimateTxLineLoss,
        checkConfiguration,
        evaluateSdb,
        checkNokiaFrequency, checkNokiaChannelSpacing, checkNokiaModulation, checkNokiaEndpoints,
        nokiaFamilyForBand, NOKIA_FREQ_FAMILIES,
        // exposed constants for UI labels
        EFFICIENCY, PLANNING_HEADROOM, LIGHT_SE_BONUS,
    };
})();
