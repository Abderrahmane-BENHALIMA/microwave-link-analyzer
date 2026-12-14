(() => {
    const ENG = window.BackhaulEng || null;
    const equipment = ENG ? {
        Huawei: {
            radios: ENG.equipmentNames('Huawei'),
            boards: ENG.boardNames('Huawei'),
            eband: ENG.ebandNames('Huawei'),
        },
        Nokia: {
            radios: ENG.equipmentNames('Nokia'),
            boards: [],
            eband: [],
        },
    } : {
        Huawei: {
            radios: ['XMC-2', 'XMC-3', 'XMC-3E', 'XMC-5D', 'XMC-5D Pro'],
            boards: ['ISV 3', 'ISM 6', 'ISM 8', 'ISM 10'],
            eband: ['MXUF4', 'MXXI4B', 'MXXI5E', 'MXUG4'],
        },
        Nokia: {
            radios: ['MPT-HC', 'MPT-HLS', 'MPT-HQAM', 'MPT-MC', 'UBT-m', 'UBT-T'],
            boards: [],
            eband: [],
        },
    };
    // Planning modulation candidates for new designs, highest capacity first.
    const MODULATION_OPTIONS = ['8192QAM', '4096QAM', '2048QAM', '1024QAM', '512QAM', '256QAM', '128QAM', '64QAM', '32QAM', '16QAM', '8PSK', 'QPSK'];
    const antennaReference = {
        15: [{ size: 0.6, maxKm: 5 }, { size: 0.9, maxKm: 10 }, { size: 1.2, maxKm: 15 }, { size: 1.8, maxKm: 30 }],
        18: [{ size: 0.6, maxKm: 4 }, { size: 0.9, maxKm: 8 }, { size: 1.2, maxKm: 12 }, { size: 1.8, maxKm: 18 }],
        26: [{ size: 0.3, maxKm: 2 }, { size: 0.6, maxKm: 4 }, { size: 0.9, maxKm: 6 }],
        38: [{ size: 0.3, maxKm: 1 }, { size: 0.6, maxKm: 2 }],
        42: [{ size: 0.3, maxKm: 1 }, { size: 0.6, maxKm: 2 }],
        80: [{ size: 0.3, maxKm: 1 }, { size: 0.6, maxKm: 3 }, { size: 0.9, maxKm: 5 }],
    };
    const trafficClasses = {
        Terminal: { cs: 28, capacity: 450, description: 'Terminal · 1 site · 450 Mbit/s' },
        Medium: { cs: 56, capacity: 1000, description: 'Medium · 2–3 sites · 1 Gbit/s' },
        High: { cs: Infinity, capacity: 2000, description: 'High · 5+ sites · 2–4 Gbit/s' },
    };
    const mwEquipmentByBand = {
        15: 'XMC-5D Pro',
        18: 'XMC-5D Pro',
        26: 'XMC-3E',
        38: 'XMC-5D Pro',
        42: 'XMC-5D Pro',
        80: 'AXH 380',
    };

    const $backhaul = id => document.getElementById(id);
    const frequencyPlan = [];
    let softwareCandidates = [];
    let softwareRecommendations = [];
    let designSelectionTouched = false;
    let autoApplyingDesign = false;

    function backhaulEscape(value) {
        return String(value ?? '').replace(/[&<>"']/g, character => ({
            '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
        })[character]);
    }

    const BACKHAUL_FREQ_CLS = { 7: 'seven', 11: 'eleven', 15: 'dark', 18: 'green', 26: 'sky', 38: 'purple', 42: 'brown', 80: 'yellow', 81: 'yellow' };
    function backhaulFreqChip(text) {
        const match = String(text ?? '').match(/[0-9]+(?:\.[0-9]+)?/);
        if (!match) return backhaulEscape(text);
        const ghz = Number(match[0]);
        const cls = BACKHAUL_FREQ_CLS[ghz >= 79 ? 81 : ghz];
        if (!cls) return backhaulEscape(text);
        const label = ghz >= 79 ? '80 GHz' : `${ghz} GHz`;
        return `<span class="backhaul-freq-chip freq-${cls}">${backhaulEscape(label)}</span>`;
    }

    function backhaulLinks() {
        return (mergedData.length ? mergedData : allData) || [];
    }

    function backhaulSites() {
        return [...new Set(backhaulLinks().flatMap(link => [link.srcNE, link.sinkNE])
            .filter(site => site && !['—', '-', '/', 'n/a'].includes(String(site).trim().toLowerCase())))]
            .sort((a, b) => String(a).localeCompare(String(b)));
    }

    function setOptions(select, options, placeholder, selectedValue) {
        const previous = selectedValue ?? select.value;
        select.replaceChildren(new Option(placeholder, ''));
        options.forEach(option => {
            const value = typeof option === 'string' ? option : option.value;
            const label = typeof option === 'string' ? option : option.label;
            select.add(new Option(label, value));
        });
        if (previous && [...select.options].some(option => option.value === previous)) {
            select.value = previous;
        }
    }

    function linkWilaya(link) {
        return String(link?.congestion?.wilaya || link?.wilaya || '').trim();
    }

    function linkRegion(link) {
        return typeof getLinkRegion === 'function'
            ? getLinkRegion(link?.linkName)
            : String(link?.region || 'Unknown');
    }

    function linkProtection(link) {
        return String(link?.protection || link?.nokiaConfig || '1+0').trim();
    }

    function linkHasXpicConfiguration(link) {
        return ENG?.hasXpicConfiguration({
            vendor: link?.vendor,
            configuration: [link?.protection, link?.nokiaConfig].filter(Boolean).join(' ') || '1+0',
            sourcePolarization: link?.srcXPICPolarization,
            sinkPolarization: link?.skXPICPolarization,
        }) || false;
    }

    function linkCongestion(link) {
        const congestion = link?.congestion;
        if (!congestion) return 'No report';
        if (typeof isNoTrafficLink === 'function' && isNoTrafficLink(congestion)) return 'No traffic recorded';
        return String(congestion.rang || '00%-70%').replace(/^\[|\]$/g, '');
    }

    function linkUtilization(link) {
        const value = numericValue(link?.congestion?.bwUtil);
        return value;
    }

    function numericValue(value) {
        if (value === null || value === undefined || String(value).trim() === '') return null;
        const number = Number(value);
        return Number.isFinite(number) ? number : null;
    }

    function updatePlannerSteps(flow, completed, activeIndex, labels) {
        document.querySelectorAll(`[data-backhaul-flow-step="${flow}"]`).forEach((step, index) => {
            step.classList.toggle('is-complete', Boolean(completed[index]));
            step.classList.toggle('is-current', index === activeIndex);
            if (index === activeIndex) step.setAttribute('aria-current', 'step');
            else step.removeAttribute('aria-current');
            const state = step.querySelector('.backhaul-planner-state');
            if (state) state.textContent = labels[index];
        });
    }

    function renderPlannerProgress() {
        const distance = numericValue($backhaul('backhaulDistance')?.value);
        const capacity = numericValue($backhaul('backhaulCapacity')?.value);
        const pathReady = distance !== null && distance > 0 && capacity !== null && capacity > 0;
        const designBand = selectedBand();
        const designRadioReady = Boolean(
            designBand
            && $backhaul('backhaulCs').value
            && $backhaul('backhaulChannel').value
            && $backhaul('backhaulEquipment').value
            && $backhaul('backhaulModulation').value
            && ($backhaul('backhaulVendor').value !== 'Huawei' || $backhaul('backhaulBoard').value)
            && ($backhaul('backhaulNokiaMode').disabled || $backhaul('backhaulNokiaMode').value)
        );
        updatePlannerSteps('design', [pathReady, designRadioReady, false],
            pathReady ? (designRadioReady ? 2 : 1) : 0,
            [pathReady ? 'Ready' : 'Required', designRadioReady ? 'Ready' : (pathReady ? 'Next' : 'Waiting'),
                pathReady && designRadioReady ? 'Ready to review' : 'Pending']);

        const hardwareLink = selectedHwLink();
        const hardwareVendor = $backhaul('backhaulHwVendor').value;
        const hardwareRadioReady = Boolean(hardwareLink
            && $backhaul('backhaulHwEquipment').value
            && $backhaul('backhaulHwBand').value
            && $backhaul('backhaulHwCs').value
            && $backhaul('backhaulHwChannel').value
            && $backhaul('backhaulHwModulation').value
            && (hardwareVendor !== 'Huawei' || $backhaul('backhaulHwBoard').value)
            && ($backhaul('backhaulHwNokiaMode').disabled || $backhaul('backhaulHwNokiaMode').value));
        updatePlannerSteps('hardware', [Boolean(hardwareLink), hardwareRadioReady, false],
            !hardwareLink ? 0 : (hardwareRadioReady ? 2 : 1),
            [hardwareLink ? 'Link loaded' : 'Required', hardwareRadioReady ? 'Proposal ready' : (hardwareLink ? 'Next' : 'Waiting'),
                hardwareRadioReady ? 'Ready to review' : 'Pending']);
    }

    function softwareLinkKey(link) {
        return JSON.stringify([
            link?.linkName, link?.subLinkName, link?.vendor, link?.srcNE, link?.sinkNE,
            link?.srcFreqMHz, link?.skFreqMHz, link?.levelRaw,
            link?.srcBoard, link?.sinkBoard, link?.srcEquip, link?.skEquip,
            link?.srcRadio?.bw, link?.srcRadio?.mod, link?.nokiaModulation,
        ]);
    }

    function selectedSoftwareLink() {
        const key = $backhaul('backhaulSoftwareLink').value;
        return key ? backhaulLinks().find(link => softwareLinkKey(link) === key) || null : null;
    }

    function filteredSoftwareLinks() {
        const search = $backhaul('backhaulUpgradeSearch').value.trim().toLowerCase();
        const filters = {
            region: $backhaul('backhaulUpgradeRegion').value,
            wilaya: $backhaul('backhaulUpgradeWilaya').value,
            vendor: $backhaul('backhaulUpgradeVendor').value,
            frequency: $backhaul('backhaulUpgradeFrequency').value,
            type: $backhaul('backhaulUpgradeType').value,
            protection: $backhaul('backhaulUpgradeProtection').value,
            congestion: $backhaul('backhaulUpgradeCongestion').value,
            mismatches: $backhaul('backhaulUpgradeMismatch').checked,
        };
        const matches = backhaulLinks().filter(link => {
            const searchText = [link.linkName, link.srcNE, link.sinkNE, link.subLinkName].join(' ').toLowerCase();
            return (!search || searchText.includes(search))
                && (!filters.region || linkRegion(link) === filters.region)
                && (!filters.wilaya || linkWilaya(link) === filters.wilaya)
                && (!filters.vendor || (link.vendor || 'Huawei') === filters.vendor)
                && (!filters.frequency || String(link.freqKey || '') === filters.frequency)
                && (!filters.type || String(link.type || '') === filters.type)
                && (!filters.protection || linkProtection(link) === filters.protection)
                && (!filters.congestion || linkCongestion(link) === filters.congestion)
                && (!filters.mismatches || Boolean(link.freqMismatch || link.otaMismatch));
        });
        const sort = $backhaul('backhaulUpgradeSort').value;
        matches.sort((a, b) => {
            if (sort === 'util-desc') return (linkUtilization(b) ?? -1) - (linkUtilization(a) ?? -1);
            if (sort === 'util-asc') return (linkUtilization(a) ?? Infinity) - (linkUtilization(b) ?? Infinity);
            return String(a.linkName || '').localeCompare(String(b.linkName || ''));
        });
        return matches;
    }

    function populateUpgradeFilters() {
        const links = backhaulLinks();
        const options = [
            ['backhaulUpgradeRegion', [...new Set(links.map(linkRegion))].sort(), 'All regions'],
            ['backhaulUpgradeWilaya', [...new Set(links.map(linkWilaya).filter(Boolean))].sort(), 'All Wilayas'],
            ['backhaulUpgradeVendor', [...new Set(links.map(link => link.vendor || 'Huawei'))].sort(), 'All vendors'],
            ['backhaulUpgradeFrequency', [...new Set(links.map(link => String(link.freqKey || '')).filter(Boolean))].sort((a, b) => Number(a) - Number(b)), 'All frequencies'],
            ['backhaulUpgradeType', [...new Set(links.map(link => String(link.type || '')).filter(Boolean))].sort(), 'All types'],
            ['backhaulUpgradeProtection', [...new Set(links.map(linkProtection))].sort(), 'All protection'],
            ['backhaulUpgradeCongestion', [...new Set(links.map(linkCongestion))].sort(), 'All utilization'],
        ];
        options.forEach(([id, values, placeholder]) => {
            const select = $backhaul(id);
            const oldValue = select.value;
            setOptions(select, values, placeholder, oldValue);
        });
    }

    function formatUpgradeLink(link) {
        const band = link.freqKey
            ? (typeof getFreqDisplay === 'function' ? getFreqDisplay(link.freqKey).label : `${link.freqKey} GHz`)
            : 'Band n/a';
        return `${link.linkName || 'Unnamed link'} · ${link.vendor || 'Huawei'} · ${link.srcNE || '?'} → ${link.sinkNE || '?'} · ${linkWilaya(link) || 'Wilaya n/a'} · ${band}`;
    }

    function renderSoftwareLinkOptions(forceRefresh = false) {
        const select = $backhaul('backhaulSoftwareLink');
        const previous = select.value;
        const allLinks = backhaulLinks();
        const matches = filteredSoftwareLinks();
        const options = matches.map(link => ({ value: softwareLinkKey(link), label: formatUpgradeLink(link) }));
        setOptions(select, options, matches.length ? `Select a link (${matches.length} found)` : 'No links match these filters', previous);
        $backhaul('backhaulUpgradeLinkCount').textContent = allLinks.length
            ? `Showing ${matches.length} of ${allLinks.length} links${matches.length ? '. Select a link to inspect its current configuration.' : '.'}`
            : 'Load a link inventory to filter upgrade candidates.';
        if (forceRefresh || select.value !== previous) renderSoftwarePlan();
    }

    function selectedBand() {
        return frequencyPlan.find(band => band.name === $backhaul('backhaulBand').value);
    }

    function bandFrequency(band) {
        const match = band?.name.match(/\d+(?:\.\d+)?/);
        return match ? Number(match[0]) : null;
    }

    function recommendationChannelConflict(channel) {
        const sites = [$backhaul('backhaulSiteA').value, $backhaul('backhaulSiteB').value]
            .map(site => site.trim().toLowerCase())
            .filter(Boolean);
        if (!sites.length) return false;
        const existing = selectedDesignLink();
        return backhaulLinks().some(link => link !== existing
            && [link.srcNE, link.sinkNE].some(endpoint => sites.includes(String(endpoint || '').trim().toLowerCase()))
            && [link.srcFreqMHz, link.skFreqMHz].some(value =>
                Number.isFinite(Number(value))
                && (Math.abs(Number(value) - channel.low) < 0.1 || Math.abs(Number(value) - channel.high) < 0.1)));
    }

    function designCapacityContext() {
        const vendor = $backhaul('backhaulVendor').value;
        const model = $backhaul('backhaulEquipment').value;
        return {
            vendor,
            model,
            board: $backhaul('backhaulBoard').value,
            ifMode: $backhaul('backhaulIfMode').value,
            modulation: $backhaul('backhaulModulation').value,
            config: $backhaul('backhaulRadioConfig').value,
            mode: $backhaul('backhaulNokiaMode')?.value || '',
            odu: ENG && model ? (vendor === 'Huawei' ? ENG.getOdu(vendor, model) : ENG.getRadio(vendor, model)) : null,
        };
    }

    function pickChannelSpacing(band, ctx, requiredCapacity, traffic) {
        const spacings = [...new Set((band.cs || []).map(Number))]
            .filter(cs => (band.rows?.[cs.toFixed(1)] || []).length)
            .sort((a, b) => a - b);
        if (!spacings.length) return { cs: null, spacings: [], est: null, meets: null, capacityDriven: false };

        // Capacity-driven selection: smallest CS whose estimated capacity meets demand.
        if (ENG && ctx.modulation && Number.isFinite(requiredCapacity) && requiredCapacity > 0) {
            let pick = { cs: spacings[spacings.length - 1], est: null, meets: false };
            for (const cs of spacings) {
                const est = ENG.estimateCapacity({ csMHz: cs, modulation: ctx.modulation, config: ctx.config, odu: ctx.odu, vendor: ctx.vendor, model: ctx.model });
                const meets = ENG.meetsPlanningCapacity(est, requiredCapacity);
                pick = { cs, est, meets };
                if (pick.meets) break;
            }
            return { ...pick, spacings, capacityDriven: true };
        }

        // Fallback: traffic-class heuristic (Terminal prefers 28 MHz, others widest allowed).
        const allowed = spacings.filter(cs => cs <= traffic.cs);
        const pool = allowed.length ? allowed : spacings;
        const terminalCs = traffic.cs === 28 ? pool.find(value => Math.abs(value - 28) < 0.1) : null;
        const cs = terminalCs ?? pool[pool.length - 1];
        return { cs, est: null, meets: null, spacings, capacityDriven: false };
    }

    function distanceDesignRows() {
        const distance = Number($backhaul('backhaulDistance').value);
        const traffic = trafficClasses[$backhaul('backhaulTrafficClass').value] || trafficClasses.Medium;
        if (!Number.isFinite(distance) || distance <= 0) return { distance: null, traffic, rows: [], requiredCapacity: null, ctx: null };

        const requiredCapacity = Number($backhaul('backhaulCapacity').value);
        const ctx = designCapacityContext();
        const vendor = $backhaul('backhaulVendor').value;
        const rows = frequencyPlan.flatMap(band => {
            const frequency = bandFrequency(band);
            // E-band is an SDB member, never a standalone distance recommendation.
            if (frequency == null || frequency >= 70) return [];
            const antennaSizes = antennaReference[frequency] || [];
            const dish = antennaSizes.find(size => distance <= size.maxKm) || null;

            const equipmentModel = vendor === 'Huawei' && equipment.Huawei.radios.includes(mwEquipmentByBand[frequency])
                ? mwEquipmentByBand[frequency]
                : null;
            const capacityContext = vendor === 'Huawei'
                ? { ...ctx, model: equipmentModel, board: null, odu: equipmentModel && ENG ? ENG.getOdu(vendor, equipmentModel) : null }
                : ctx;
            const pick = pickChannelSpacing(band, capacityContext, requiredCapacity, traffic);
            if (pick.cs == null) return [];
            const channels = band.rows[pick.cs.toFixed(1)] || [];
            const coordinationKnown = Boolean($backhaul('backhaulSiteA').value.trim() && $backhaul('backhaulSiteB').value.trim());
            const clearChannels = coordinationKnown ? channels.filter(channel => !recommendationChannelConflict(channel)) : [];
            const preferredChannel = clearChannels[0] || null;
            let status = null;
            if (ENG && equipmentModel) {
                status = ENG.checkConfiguration({
                    vendor, model: equipmentModel, board: null, ifMode: '',
                    bandName: band.name, cs: pick.cs, modulation: null, config: '1+0',
                    bandCs: band.cs, mode: '',
                }).status;
            }
            return [{
                band,
                frequency,
                dish,
                antennaGuidance: dish
                    ? `${dish.size.toFixed(1)} m MW reference (limit ${dish.maxKm} km); confirm antenna and path in Pathloss.`
                    : antennaSizes.length
                        ? `No listed reference dish covers ${distance} km; this does not prove infeasibility. Verify antenna sizing and link budget in Pathloss.`
                        : `No antenna-distance reference is loaded for ${frequency} GHz. Treat as a candidate requiring antenna sizing and Pathloss verification.`,
                cs: pick.cs,
                channels,
                clearChannels,
                coordinationKnown,
                preferredChannel,
                equipment: mwEquipmentByBand[frequency],
                equipmentModel,
                est: pick.est,
                meets: pick.meets,
                capacityDriven: pick.capacityDriven,
                status,
                manualOnly: vendor === 'Huawei' && frequency === 42,
            }];
        });
        rows.sort((a, b) => {
            const ac = a.clearChannels.length ? 0 : 1;
            const bc = b.clearChannels.length ? 0 : 1;
            const ar = a.status === 'RED' ? 2 : a.status === 'GREEN' ? 0 : 1;
            const br = b.status === 'RED' ? 2 : b.status === 'GREEN' ? 0 : 1;
            const am = a.meets === false ? 1 : 0;
            const bm = b.meets === false ? 1 : 0;
            const ad = a.dish ? 0 : 1;
            const bd = b.dish ? 0 : 1;
            const al = a.frequency === 42 ? 1 : 0;
            const bl = b.frequency === 42 ? 1 : 0;
            return al - bl || ac - bc || ar - br || am - bm || ad - bd
                || (a.dish?.size ?? Infinity) - (b.dish?.size ?? Infinity) || b.frequency - a.frequency;
        });
        return { distance, traffic, rows, requiredCapacity, ctx };
    }

    function applyRecommendedProfile(row, manual) {
        if (!row) return;
        if (manual) designSelectionTouched = true;
        const wasApplying = autoApplyingDesign;
        autoApplyingDesign = true;
        try {
            $backhaul('backhaulBand').value = row.band.name;
            renderDesignChannels();
            $backhaul('backhaulCs').value = String(row.cs);
            renderDesignChannels();

            const channels = JSON.parse($backhaul('backhaulChannel').dataset.channels || '[]');
            const channelIndex = row.preferredChannel
                ? channels.findIndex(channel => Number(channel.low) === Number(row.preferredChannel.low)
                    && Number(channel.high) === Number(row.preferredChannel.high))
                : -1;
            $backhaul('backhaulChannel').value = channelIndex >= 0 ? String(channelIndex) : '';

            if ($backhaul('backhaulVendor').value === 'Huawei') {
                $backhaul('backhaulEquipment').value = row.equipmentModel || '';
            }
        } finally {
            autoApplyingDesign = wasApplying;
        }
        renderAntennaRecommendation();
    }

    function synchronizeAutomaticRecommendation() {
        if (designSelectionTouched || autoApplyingDesign || $backhaul('backhaulScenario').value !== 'new') return false;
        const { rows } = distanceDesignRows();
        const row = rows.find(candidate => !candidate.manualOnly && candidate.status !== 'RED');
        if (!row) return false;

        const selectedChannel = getSelectedChannel();
        const sameChannel = !row.preferredChannel || (selectedChannel
            && Number(selectedChannel.low) === Number(row.preferredChannel.low)
            && Number(selectedChannel.high) === Number(row.preferredChannel.high));
        const sameEquipment = $backhaul('backhaulVendor').value !== 'Huawei'
            || $backhaul('backhaulEquipment').value === (row.equipmentModel || '');
        if ($backhaul('backhaulBand').value === row.band.name
            && Number($backhaul('backhaulCs').value) === row.cs
            && sameChannel && sameEquipment) return false;

        applyRecommendedProfile(row, false);
        return true;
    }

    function renderDistanceRecommendations() {
        const output = $backhaul('backhaulRecommendations');
        const { distance, traffic, rows, requiredCapacity, ctx } = distanceDesignRows();
        const vendor = $backhaul('backhaulVendor').value;
        if (distance === null) {
            output.className = 'backhaul-distance-recommendations backhaul-recommendations-pending';
            output.innerHTML = `<strong><i class="fas fa-ruler-horizontal"></i> Start with hop distance</strong>
                <span>Enter the measured distance. Recommendations rank by capacity fit, smallest covering dish, then lower frequency (better reach). Select a planning modulation and radio configuration for capacity-driven channel spacing.</span>`;
            return;
        }
        if (!rows.length) {
            output.className = 'backhaul-distance-recommendations backhaul-recommendations-warning';
            output.innerHTML = `<strong><i class="fas fa-triangle-exclamation"></i> No preliminary candidate could be assembled for ${backhaulEscape(distance)} km</strong>
                <span>No candidate channel spacing was available for the selected inputs in the loaded OTA plan. This does not establish that a band is infeasible; review the band plan and complete antenna sizing and link-budget checks in Pathloss.</span>`;
            return;
        }

        const targetCapacity = Number($backhaul('backhaulCapacity').value);
        let capacityNote = '';
        if (!ctx?.modulation) {
            capacityNote = ' Select a planning modulation to enable capacity-driven CS selection; the traffic-class heuristic is used meanwhile.';
        } else if (Number.isFinite(targetCapacity) && targetCapacity > traffic.capacity) {
            capacityNote = ` Your ${backhaulEscape(targetCapacity)} Mbit/s target is above this class's reference tier; the capacity-driven CS selection below accounts for the selected equipment and modulation.`;
        }
        if ($backhaul('backhaulFiveG').checked) {
            capacityNote += ' 5G selected: include forecast busy-hour demand and growth; no fixed multiplier is assumed.';
        }
        const statusBadge = status => status
            ? ` <span class="backhaul-status backhaul-status-${String(status).toLowerCase()}">${backhaulEscape(status)}</span>` : '';
        const capacityText = row => {
            const planning = row.est?.planning;
            if (planning == null) return '';
            const theoretical = row.est?.aggregateTheoretical ?? row.est?.perCarrierTheoretical;
            const meets = row.meets === true ? ' · meets demand' : row.meets === false ? ' · below demand' : '';
            const theoreticalText = theoretical == null ? '' : ` · theoretical ~${theoretical} Mbit/s`;
            return ` · planning ~${planning} Mbit/s${theoreticalText}${meets}`;
        };
        const csBasis = row => row.capacityDriven
            ? 'smallest CS meeting the capacity target'
            : (traffic.cs === Infinity ? 'widest available OTA CS for the High class' : traffic.cs === 28 ? 'Terminal class: 28 MHz CS preferred where the band supports it' : 'largest OTA CS not exceeding this class target');
        const recommendationRows = rows.map((row, index) => {
            const channelsToShow = (row.clearChannels.length ? row.clearChannels : row.channels).slice(0, 3);
            const channelText = channelsToShow.map(channel =>
                `${channel.low} / ${channel.high} MHz${recommendationChannelConflict(channel) ? ' (reuse warning)' : ''}`
            ).join(' · ');
            const equipmentText = vendor === 'Huawei'
                ? row.equipmentModel
                    ? `${row.equipmentModel} is the MW reference suggestion for ${row.frequency} GHz. Exact ODU, IF-board, mode and software compatibility still require verification.`
                    : `No approved Huawei model mapping is available for ${row.frequency} GHz in the project data; select equipment from an approved company design.`
                : 'Nokia families are not mapped by the MW reference; verify the exact radio/ODU against approved Nokia design data.';
            const estValue = row.est?.aggregateTheoretical ?? row.est?.perCarrierTheoretical;
            const meetsText = row.meets === true ? ' <span class="backhaul-fit backhaul-fit-ok">✓ meets</span>' : row.meets === false ? ' <span class="backhaul-fit backhaul-fit-bad">✗ below</span>' : '';
            const hardIncompatible = row.status === 'RED';
            const autoFilled = !designSelectionTouched && $backhaul('backhaulBand').value === row.band.name
                && Number($backhaul('backhaulCs').value) === row.cs;
            return `<details class="backhaul-rec${index === 0 ? ' recommended' : ''}"${index === 0 ? ' open' : ''}>
                <summary>
                    <span class="backhaul-rec-rank">${index === 0 ? 'Top preliminary candidate' : `Candidate ${index + 1}`}</span>
                    <strong>${backhaulFreqChip(row.band.name)}</strong>
                    <span class="backhaul-rec-meta">${row.dish ? `${row.dish.size.toFixed(1)} m smallest listed reference` : 'Antenna sizing required'} · CS ${row.cs} MHz${estValue != null ? ` · ~${estValue} Mbit/s${meetsText}` : ''}</span>
                    ${statusBadge(row.status)}
                    ${row.manualOnly ? '<span class="backhaul-fit backhaul-fit-caution">Manual review · limited Huawei use</span>' : ''}
                    <i class="fas fa-chevron-down backhaul-rec-chevron" aria-hidden="true"></i>
                </summary>
                <div class="backhaul-rec-body">
                    <div><b>Traffic / CS:</b> ${backhaulEscape(traffic.description)} · ${row.cs} MHz
                        <small>${backhaulEscape(csBasis(row))}${backhaulEscape(capacityText(row))}</small></div>
                    <div><b>Antenna / reach:</b> ${backhaulEscape(row.antennaGuidance)}</div>
                    <div><b>OTA frequency candidates:</b> ${backhaulEscape(channelText || 'No channel listed')}${!row.coordinationKnown ? ' · enter both endpoints before a channel can be recommended' : row.clearChannels.length === 0 ? ' · no conflict-free pair found in loaded inventory' : ''}</div>
                    <div><b>Equipment to verify:</b> ${backhaulEscape(equipmentText)}</div>
                    ${row.manualOnly ? '<div class="backhaul-alert">42 GHz is deliberately excluded from automatic Huawei selection because it is uncommon in your company. Keep it as a manual option only after local compatibility and deployment checks.</div>' : ''}
                    ${!hardIncompatible ? `<button type="button" class="btn btn-outline backhaul-recommendation-apply" data-backhaul-apply
                        data-band="${backhaulEscape(row.band.name)}" data-cs="${row.cs}"
                        data-low="${row.preferredChannel?.low ?? ''}" data-high="${row.preferredChannel?.high ?? ''}"
                        data-equipment="${backhaulEscape(row.equipmentModel || '')}">${row.manualOnly ? 'Set manual-only candidate' : autoFilled ? 'Recommended band & CS already filled' : row.preferredChannel ? 'Use this candidate' : 'Set band & CS for review'}</button>` : '<span class="backhaul-alert">Equipment rules reject this band/configuration; it cannot be applied.</span>'}
                </div>
            </details>`;
        }).join('');
        const oppositeSite = $backhaul('backhaulSiteB').value.trim();
        const automaticCandidate = rows.find(candidate => !candidate.manualOnly && candidate.status !== 'RED');
        const automaticProfileActive = !designSelectionTouched && $backhaul('backhaulScenario').value === 'new'
            && Boolean(automaticCandidate);
        const endpointNote = oppositeSite
            ? `Exact-frequency reuse was checked against loaded links at opposite site ${oppositeSite}${$backhaul('backhaulSiteA').value.trim() ? ` and Site A ${$backhaul('backhaulSiteA').value.trim()}` : ''}; this does not replace coordination or adjacent-channel review.`
            : $backhaul('backhaulSiteA').value.trim()
                ? `Reuse was checked at Site A ${$backhaul('backhaulSiteA').value.trim()}. Enter the opposite site to inspect its loaded frequencies and CS too.`
                : 'Enter the opposite site to check its loaded frequencies and CS against the OTA candidates.';
        output.className = 'backhaul-distance-recommendations';
        output.innerHTML = `<strong><i class="fas fa-wand-magic-sparkles"></i> Preliminary recommendation for ${backhaulEscape(distance)} km</strong>
            <span>${designSelectionTouched ? 'Manual radio choices are preserved. ' : automaticProfileActive ? 'The recommended band and channel spacing are filled automatically; a duplex channel is filled only when endpoints and the loaded inventory allow it. ' : 'No automatic profile can be applied yet; review candidates and verify the site-specific details. '}Enter the opposite site to check reported frequencies and channel spacing. ${backhaulEscape(capacityNote)} Short hops prefer higher practical common bands; each band uses its smallest listed antenna that covers the entered distance. 42 GHz is manual-only in Huawei recommendations. E-band is reserved for an SDB member, not a standalone recommendation. Expand a candidate for details.</span>
            ${designSelectionTouched ? '<button type="button" class="btn btn-outline backhaul-auto-recommendation" data-backhaul-auto>Restore automatic recommendation</button>' : automaticProfileActive ? '<span class="backhaul-auto-state"><i class="fas fa-wand-magic-sparkles" aria-hidden="true"></i> Automatic profile active · manual radio changes will be preserved</span>' : ''}
            <div class="backhaul-recommendation-list">${recommendationRows}</div>
            <small class="backhaul-recommendation-caveat">${backhaulEscape(endpointNote)} Frequency recommendations are planning guidance, not RF feasibility checks. Dish limits and traffic tiers are preliminary MW references; CS does not certify throughput. Confirm link budget, rain fade, availability, radio/board/ODU compatibility, licenses, and channel coordination in Pathloss.</small>`;
    }

    function applyDistanceRecommendation(button) {
        const band = frequencyPlan.find(item => item.name === button.dataset.band);
        if (!band) return;
        const low = button.dataset.low === '' ? null : Number(button.dataset.low);
        const high = button.dataset.high === '' ? null : Number(button.dataset.high);
        applyRecommendedProfile({
            band,
            cs: Number(button.dataset.cs),
            preferredChannel: low !== null && high !== null ? { low, high } : null,
            equipmentModel: button.dataset.equipment || null,
        }, true);
        renderDesignGuidance();
    }

    function txLineLossSummary(frequency, diameter) {
        if (!ENG?.estimateTxLineLoss || !Number.isFinite(frequency)) return '';
        const model = $backhaul('backhaulEquipment').value;
        const estimate = ENG.estimateTxLineLoss({
            frequencyGHz: frequency,
            antennaDiameterM: diameter,
            model,
        });
        const total = estimate.totalLossDb == null ? null : `${estimate.totalLossDb.toFixed(2)} dB`;
        const detail = estimate.status === 'complete'
            ? `Maximum ${total} allowance for one TX path (${estimate.connectorLossDb.toFixed(2)} dB connector + ${estimate.antennaAttenuationDb.toFixed(2)} dB company-table maximum attenuation).`
            : estimate.status === 'connector-only'
                ? `Maximum ${total} connector-only allowance. ${estimate.note || ''}`
                : `${estimate.connectorLossDb.toFixed(2)} dB connector allowance is known; no exact attenuation row is available for this frequency/antenna combination, so the path total is incomplete.`;
        const modelNote = model
            ? `Selected radio: ${backhaulEscape(model)}.`
            : 'No radio model is selected; the non-XMC company-table assumption is shown where an exact row exists.';
        return `<small class="backhaul-loss-summary ${estimate.status === 'incomplete' ? 'is-unknown' : ''}"><strong>TX-line loss:</strong> ${detail} ${modelNote} Single-path allowance only; the table scope (per-end versus link-total) must be confirmed. This is not a full RSL calculation; validate the complete link budget in Pathloss.</small>`;
    }

    function renderAntennaRecommendation() {
        const band = selectedBand();
        const output = $backhaul('backhaulAntennaRecommendation');
        const existingField = $backhaul('backhaulExistingDishField');
        const isHotSwap = $backhaul('backhaulScenario').value === 'swap';
        existingField.classList.toggle('hidden', !isHotSwap);
        const frequency = band?.name.match(/\d+(?:\.\d+)?/);
        const sizes = frequency ? antennaReference[Number(frequency[0])] || [] : [];
        const dishSelect = $backhaul('backhaulExistingDish');
        setOptions(dishSelect, sizes.map(item => ({
            value: String(item.size),
            label: `${item.size.toFixed(1)} m · reference limit ${item.maxKm} km`,
        })), sizes.length ? 'Select current dish size' : 'No reference sizes for this band');

        if (!band || !sizes.length) {
            output.className = 'backhaul-antenna-recommendation pending';
            output.innerHTML = `<i class="fas fa-satellite-dish"></i><span>${band
                ? 'No antenna-size table is provided for this band in the MW reference. Use the approved antenna/link-budget design.'
                : 'Enter hop distance and apply an MW-style recommendation, or select a band to check its reference antenna size.'}</span>${txLineLossSummary(Number(frequency?.[0]), null)}`;
            return;
        }
        const distance = Number($backhaul('backhaulDistance').value);
        if (!Number.isFinite(distance) || distance <= 0) {
            output.className = 'backhaul-antenna-recommendation pending';
            output.innerHTML = `<i class="fas fa-ruler-horizontal"></i><span><strong>${backhaulFreqChip(band.name)} reference antenna sizes:</strong> ${sizes.map(item => `${item.size.toFixed(1)} m (up to ${item.maxKm} km)`).join(' · ')}. Enter hop distance for a preliminary dish recommendation.</span>${txLineLossSummary(Number(frequency[0]), null)}`;
            return;
        }

        const recommended = sizes.find(item => distance <= item.maxKm);
        if (isHotSwap && dishSelect.value) {
            const existing = sizes.find(item => String(item.size) === dishSelect.value);
            if (existing) {
                const withinReference = distance <= existing.maxKm;
                output.className = `backhaul-antenna-recommendation ${withinReference ? 'available' : 'warning'}`;
                output.innerHTML = `<i class="fas ${withinReference ? 'fa-check' : 'fa-triangle-exclamation'}"></i><span><strong>Existing ${existing.size.toFixed(1)} m dish:</strong> ${distance} km is ${withinReference ? `within its ${existing.maxKm} km MW reference limit` : `beyond its ${existing.maxKm} km MW reference limit`}. Same-antenna replacement still requires an end-to-end link-budget and physical antenna check.</span>${txLineLossSummary(Number(frequency[0]), existing.size)}`;
                return;
            }
        }
        if (recommended) {
            output.className = `backhaul-antenna-recommendation ${isHotSwap ? 'warning' : 'available'}`;
            output.innerHTML = `<i class="fas ${isHotSwap ? 'fa-triangle-exclamation' : 'fa-satellite-dish'}"></i><span><strong>Preliminary reference recommendation: ${recommended.size.toFixed(1)} m at each end</strong> for ${distance} km on ${backhaulFreqChip(band.name)} (smallest listed size covering the entered distance; reference limit ${recommended.maxKm} km). ${isHotSwap ? 'Select the installed diameter above to check its reference limit.' : 'Confirm antenna gain, availability, terrain and link budget before final design.'}</span>${txLineLossSummary(Number(frequency[0]), recommended.size)}`;
        } else {
            const largest = sizes[sizes.length - 1];
            output.className = 'backhaul-antenna-recommendation blocked';
            output.innerHTML = `<i class="fas fa-triangle-exclamation"></i><span><strong>No listed reference dish covers ${distance} km at ${backhaulFreqChip(band.name)}.</strong> This does not prove infeasibility. The largest listed size is ${largest.size.toFixed(1)} m (reference limit ${largest.maxKm} km); verify antenna sizing and the link budget in Pathloss.</span>${txLineLossSummary(Number(frequency[0]), null)}`;
        }
    }

    function selectedDesignLink() {
        const value = $backhaul('backhaulExistingLink').value;
        if (value === '') return null;
        const index = Number(value);
        return Number.isInteger(index) ? backhaulLinks()[index] : null;
    }

    function currentEquipment() {
        const vendor = $backhaul('backhaulVendor').value;
        setOptions($backhaul('backhaulEquipment'), equipment[vendor].radios, 'Select equipment', $backhaul('backhaulEquipment').value);
        const isHuawei = vendor === 'Huawei';
        $backhaul('backhaulBoardField').classList.toggle('hidden', !isHuawei);
        $backhaul('backhaulEbandField').classList.toggle('hidden', !isHuawei || !String($backhaul('backhaulBand').value).toLowerCase().includes('80'));
        setOptions($backhaul('backhaulBoard'), equipment.Huawei.boards, 'Select board', $backhaul('backhaulBoard').value);
        setOptions($backhaul('backhaulEbandOdu'), equipment.Huawei.eband, 'Select E-band ODU', $backhaul('backhaulEbandOdu').value);
        $backhaul('backhaulIfModeField').classList.toggle('hidden', !isHuawei);
        const nokiaModeField = $backhaul('backhaulNokiaModeField');
        if (nokiaModeField) {
            nokiaModeField.classList.toggle('hidden', isHuawei);
            const modeSelect = $backhaul('backhaulNokiaMode');
            if (modeSelect && ENG) {
                const modes = $backhaul('backhaulEquipment').value && ENG.getRadio('Nokia', $backhaul('backhaulEquipment').value)?.modes;
                modeSelect.innerHTML = '<option value="">Select operating mode</option>'
                    + (modes || []).map(mode => `<option value="${backhaulEscape(mode)}">${backhaulEscape(mode)}</option>`).join('');
                modeSelect.disabled = !modes?.length;
            }
        }
        const modSelect = $backhaul('backhaulModulation');
        const previousMod = modSelect.value;
        setOptions(modSelect, MODULATION_OPTIONS, 'Select modulation', previousMod);

        const band = selectedBand();
        const item = $backhaul('backhaulEquipment').value;
        const eband = String($backhaul('backhaulBand').value).toLowerCase().includes('80');
        const note = isHuawei
            ? 'Board/ODU pairing depends on the exact shelf, radio variant, frequency range, software and licenses. This selector records a proposed component; it does not validate interoperability.'
            : 'Nokia families are listed as provided. Verify the exact ODU, indoor unit, software release, channel width and licensed feature set against the installed link.';
        $backhaul('backhaulEquipmentNote').textContent = `${item ? `${vendor} ${item}. ` : ''}${band ? `${band.name} OTA plan selected. ` : ''}${note}${eband && isHuawei ? ' Confirm the selected E-band ODU supports this channel plan.' : ''}`;
    }

    function renderDesignChannels() {
        const band = selectedBand();
        const csSelect = $backhaul('backhaulCs');
        const channelSelect = $backhaul('backhaulChannel');
        if (!band) {
            setOptions(csSelect, [], 'Select a frequency band');
            setOptions(channelSelect, [], 'Select channel spacing');
            currentEquipment();
            renderAntennaRecommendation();
            renderDesignGuidance();
            return;
        }
        const oldCs = csSelect.value;
        setOptions(csSelect, band.cs.map(cs => ({ value: String(cs), label: String(cs) })), 'Select channel spacing', oldCs);
        const spacing = csSelect.value === '' ? null : Number(csSelect.value);
        const channels = spacing == null ? [] : (band.rows[spacing.toFixed(1)] || []);
        setOptions(channelSelect, channels.map((channel, index) => ({
            value: String(index),
            label: `${channel.low} / ${channel.high} MHz · ${channel.cs} MHz CS`,
        })), 'Select a duplex channel');
        channelSelect.dataset.channels = JSON.stringify(channels);
        currentEquipment();
        renderAntennaRecommendation();
        renderDesignGuidance();
    }

    function siteLinkCount(site) {
        const key = String(site || '').trim().toLowerCase();
        if (!key) return 0;
        return backhaulLinks().filter(link => [link.srcNE, link.sinkNE]
            .some(endpoint => String(endpoint || '').trim().toLowerCase() === key)).length;
    }

    function initSiteAutocomplete(inputId, listId) {
        const input = $backhaul(inputId);
        const list = $backhaul(listId);
        if (!input || !list) return;
        let activeIndex = -1;
        let items = [];

        const hide = () => { list.classList.add('hidden'); list.innerHTML = ''; activeIndex = -1; items = []; };
        const render = () => {
            const query = input.value.trim().toLowerCase();
            const matches = backhaulSites()
                .filter(site => !query || String(site).toLowerCase().includes(query))
                .slice(0, 8);
            items = matches;
            activeIndex = -1;
            if (!matches.length) { hide(); return; }
            list.innerHTML = matches.map((site, index) => {
                const count = siteLinkCount(site);
                return `<div class="backhaul-ac-item" role="option" data-index="${index}">
                    <strong>${backhaulEscape(site)}</strong>
                    <span>${count} loaded link${count === 1 ? '' : 's'}</span>
                </div>`;
            }).join('');
            list.classList.remove('hidden');
        };
        const choose = index => {
            const site = items[index];
            if (!site) return;
            input.value = site;
            hide();
            input.dispatchEvent(new Event('input', { bubbles: true }));
            input.dispatchEvent(new Event('change', { bubbles: true }));
        };

        input.addEventListener('input', render);
        input.addEventListener('focus', render);
        input.addEventListener('blur', () => setTimeout(hide, 150));
        input.addEventListener('keydown', event => {
            if (list.classList.contains('hidden')) return;
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                event.preventDefault();
                activeIndex = event.key === 'ArrowDown'
                    ? Math.min(activeIndex + 1, items.length - 1)
                    : Math.max(activeIndex - 1, 0);
                list.querySelectorAll('.backhaul-ac-item').forEach((el, i) => el.classList.toggle('active', i === activeIndex));
            } else if (event.key === 'Enter' && activeIndex >= 0) {
                event.preventDefault();
                choose(activeIndex);
            } else if (event.key === 'Escape') {
                hide();
            }
        });
        list.addEventListener('mousedown', event => {
            const item = event.target.closest('.backhaul-ac-item');
            if (item) { event.preventDefault(); choose(Number(item.dataset.index)); }
        });
    }

    function renderSiteFrequencies() {
        const site = $backhaul('backhaulSiteB').value.trim();
        const output = $backhaul('backhaulOppositeFrequencies');
        if (!site) {
            output.textContent = 'Enter the opposite site to inspect loaded frequencies and channel spacing before choosing a channel.';
            return;
        }
        const attached = backhaulLinks().filter(link => [link.srcNE, link.sinkNE]
            .some(endpoint => String(endpoint || '').trim().toLowerCase() === site.toLowerCase()));
        if (!attached.length) {
            output.textContent = `No loaded link inventory is available for ${site}. Check site frequencies in the network records before assigning a channel.`;
            return;
        }
        const rows = attached.map(link => {
            const frequencies = [link.srcFreqMHz, link.skFreqMHz]
                .filter(value => value !== null && value !== undefined && Number.isFinite(Number(value)))
                .map(value => `${Number(value)} MHz`);
            return `<span><strong>${backhaulEscape(link.linkName || 'Link')}</strong> · ${link.freqKey ? backhaulFreqChip(link.freqKey) : 'Band n/a'} · ${backhaulEscape(frequencies.join(' / ') || 'frequency not reported')} · ${backhaulEscape(linkChannelSpacingSummary(link))}</span>`;
        });
        output.innerHTML = `<strong>Loaded frequencies and CS on opposite site ${backhaulEscape(site)}:</strong><br>${rows.join('<br>')}<br><small>Use a different OTA duplex pair or coordinate reuse and CS with the adjacent path before finalizing.</small>`;
    }

    function linkChannelSpacingSummary(link) {
        const source = numericValue(link?.srcRadio?.bw);
        const sink = numericValue(link?.skRadio?.bw);
        if (source !== null || sink !== null) {
            if (source !== null && sink !== null && source === sink) return `${source} MHz CS reported at both ends`;
            return `source ${source === null ? 'n/a' : `${source} MHz`} / sink ${sink === null ? 'n/a' : `${sink} MHz`} CS reported`;
        }
        const otaCs = numericValue(link?.otaPlan?.current?.cs);
        return otaCs !== null ? `${otaCs} MHz CS associated by OTA plan (not directly reported)` : 'CS not reported';
    }

    function getSelectedChannel() {
        if ($backhaul('backhaulChannel').value === '') return null;
        const channels = JSON.parse($backhaul('backhaulChannel').dataset.channels || '[]');
        return channels[Number($backhaul('backhaulChannel').value)] || null;
    }

    function sharedSiteLinks(siteA, siteB, excludeLink) {
        const sites = [siteA, siteB].filter(Boolean).map(site => site.trim().toLowerCase());
        if (!sites.length) return [];
        return backhaulLinks().filter(link => link !== excludeLink
            && [link.srcNE, link.sinkNE].some(endpoint => sites.includes(String(endpoint || '').trim().toLowerCase())));
    }

    function renderDesignGuidance() {
        renderDistanceRecommendations();
        if (synchronizeAutomaticRecommendation()) renderDistanceRecommendations();
        const alerts = [];
        const siteRole = $backhaul('backhaulSiteRole').value;
        const capacity = Number($backhaul('backhaulCapacity').value);
        const fiveG = $backhaul('backhaulFiveG').checked;
        const channel = getSelectedChannel();
        const siteA = $backhaul('backhaulSiteA').value;
        const siteB = $backhaul('backhaulSiteB').value;
        const existing = selectedDesignLink();
        const output = $backhaul('backhaulDesignSummary');
        renderSdbPlan();

        if (siteRole === 'aggregation') {
            alerts.push('This is a non-terminal/aggregation site: check traffic and remaining capacity across the complete path and every upstream hop, not only this link.');
        }
        if (fiveG) {
            alerts.push('5G service selected: include the forecast busy-hour 5G load and growth in the capacity target. No fixed 5G multiplier is assumed.');
        }
        if (channel && (siteA || siteB)) {
            const conflicts = sharedSiteLinks(siteB, siteA, existing).filter(link => {
                return [link.srcFreqMHz, link.skFreqMHz].some(value =>
                    Number.isFinite(Number(value)) && (
                        Math.abs(Number(value) - channel.low) < 0.1
                        || Math.abs(Number(value) - channel.high) < 0.1
                    ));
            });
            if (conflicts.length) {
                const details = conflicts.map(link => `${link.linkName || 'Loaded link'} (${linkChannelSpacingSummary(link)})`);
                alerts.push(`The selected ${channel.low} / ${channel.high} MHz duplex pair at ${channel.cs} MHz CS is already reported at an entered endpoint: ${details.join('; ')}. Choose another available OTA pair or coordinate the frequency and CS; review adjacent-channel use before approval.`);
            }
        }
        if ($backhaul('backhaulScenario').value === 'swap') {
            alerts.push('Same-antenna hot swap selected: confirm the antenna, feeder/waveguide, polarization, ODU interface, alignment and link budget remain valid for the replacement radio.');
        }
        $backhaul('backhaulDesignAlerts').innerHTML = alerts.map(message =>
            `<div class="backhaul-alert"><i class="fas fa-triangle-exclamation"></i><span>${backhaulEscape(message)}</span></div>`
        ).join('');

        if (!Number.isFinite(capacity) || capacity <= 0) {
            output.textContent = 'Enter a positive capacity target to see planning guidance.';
            renderSiteFrequencies();
            return;
        }

        let tier = 'above the supplied MW reference traffic classes';
        if (capacity <= 450) tier = 'the reference Terminal planning tier (up to 450 Mbit/s)';
        else if (capacity <= 1000) tier = 'the reference Medium planning tier (up to 1 Gbit/s)';
        else if (capacity <= 2000) tier = 'the reference High planning tier (around 2 Gbit/s)';

        const recommendations = [];
        if (capacity > 1000) {
            recommendations.push('Compare a wider available channel spacing and/or carrier aggregation on a second frequency.');
            recommendations.push('If the common-band link cannot meet capacity, assess SDB: retain a suitable common-band link and add E-band as the capacity member. Do not design E-band as the sole backhaul link.');
        }
        if ($backhaul('backhaulDesignMode').value === 'eband' || (bandFrequency(selectedBand()) >= 70 && $backhaul('backhaulDesignMode').value !== 'sdb')) {
            recommendations.unshift('E-band-only operation is not recommended. Switch to SDB and pair E-band with a common-band link for fallback and service continuity.');
        }
        if (capacity > 2000) {
            recommendations.push('A single-carrier estimate is insufficient; model CA or another engineered capacity solution.');
        }
        if ($backhaul('backhaulTrafficClass').value === 'Terminal') {
            recommendations.push('Terminal class: prefer 28 MHz channel spacing where the band supports it.');
        }
        if (fiveG) recommendations.push('Validate the 5G busy-hour forecast, growth allowance and end-to-end path capacity.');
        if (!recommendations.length) recommendations.push('Compare the target with the path availability, channel spacing and the actual radio license/configuration.');
        const band = selectedBand();
        const traffic = trafficClasses[$backhaul('backhaulTrafficClass').value] || trafficClasses.Medium;
        let capacityBlock = '';
        if (ENG && $backhaul('backhaulCs').value && $backhaul('backhaulModulation').value) {
            const ctx = designCapacityContext();
            const est = ENG.estimateCapacity({
                csMHz: Number($backhaul('backhaulCs').value),
                modulation: $backhaul('backhaulModulation').value,
                config: $backhaul('backhaulRadioConfig').value,
                odu: ctx.odu,
            });
            const agg = est.aggregateTheoretical ?? est.perCarrierTheoretical;
            capacityBlock = `<div><strong>Estimated capacity:</strong> ${agg != null ? `~${agg} Mbit/s aggregate theoretical · planning ~${est.planning ?? 'n/a'} Mbit/s` : 'not computable for this configuration'} · manufacturer-documented Ethernet throughput: not available in company data.</div>`;
        }
        output.innerHTML = `<div><strong>Traffic class:</strong> ${backhaulEscape(traffic.description)}.</div>
            <div><strong>Requested:</strong> ${backhaulEscape(capacity)} Mbit/s · ${backhaulEscape(tier)}.</div>
            <div><strong>Selected:</strong> ${backhaulEscape($backhaul('backhaulVendor').value)} ${backhaulEscape($backhaul('backhaulEquipment').value || 'equipment not selected')}${band ? ` · ${backhaulFreqChip(band.name)}` : ''}${$backhaul('backhaulCs').value ? ` · ${backhaulEscape($backhaul('backhaulCs').value)} MHz CS` : ''}.</div>
            ${capacityBlock}
            <ul>${recommendations.map(item => `<li>${backhaulEscape(item)}</li>`).join('')}</ul>`;
        renderSiteFrequencies();
        renderDesignReport();
        renderPlannerProgress();
    }

    function renderSdbPlan() {
        const panel = $backhaul('backhaulSdbPanel');
        if (!panel || !ENG?.evaluateSdb) return;
        const mode = $backhaul('backhaulDesignMode').value;
        const band = selectedBand();
        const ebandOnlyNotice = $backhaul('backhaulEbandOnlyNotice');
        ebandOnlyNotice?.classList.toggle('hidden', !(mode === 'eband' || (band && bandFrequency(band) >= 70 && mode !== 'sdb')));
        panel.classList.toggle('hidden', mode !== 'sdb');
        if (mode !== 'sdb') return;
        const eband = frequencyPlan.find(item => /eband|80\s*ghz/i.test(item.name));
        const csSelect = $backhaul('backhaulSdbCs');
        const channelSelect = $backhaul('backhaulSdbChannel');
        const previousCs = csSelect.value;
        setOptions(csSelect, (eband?.cs || []).map(cs => ({ value: String(cs), label: String(cs) })), 'Select E-band spacing', previousCs);
        const chosenCs = csSelect.value || '';
        const rows = chosenCs ? (eband?.rows?.[Number(chosenCs).toFixed(1)] || []) : [];
        const previousChannel = channelSelect.value;
        setOptions(channelSelect, rows.map((channel, index) => ({
            value: String(index), label: `${channel.low} / ${channel.high} MHz · ${channel.cs} MHz CS`,
        })), 'Select E-band channel', previousChannel);
        channelSelect.dataset.channels = JSON.stringify(rows);
        const ebandChannel = channelSelect.value === '' ? null : rows[Number(channelSelect.value)];
        const commonEquipmentA = $backhaul('backhaulSdbCommonA').value;
        const commonEquipmentB = $backhaul('backhaulSdbCommonB').value;
        const ebandEquipmentA = $backhaul('backhaulSdbEbandA').value;
        const ebandEquipmentB = $backhaul('backhaulSdbEbandB').value;
        const commonCapacity = $backhaul('backhaulSdbCommonCapacity').value;
        const ebandCapacity = $backhaul('backhaulSdbEbandCapacity').value;
        const systemLimit = $backhaul('backhaulSdbSystemLimit').value;
        const result = ENG.evaluateSdb({
            vendor: $backhaul('backhaulVendor').value,
            commonBand: band && !/eband|80\s*ghz/i.test(band.name) ? band.name : '',
            siteA: $backhaul('backhaulSiteA').value,
            siteB: $backhaul('backhaulSiteB').value,
            ebandSiteA: $backhaul('backhaulSdbEbandSiteA').value,
            ebandSiteB: $backhaul('backhaulSdbEbandSiteB').value,
            commonEndpointA: commonEquipmentA,
            commonEndpointB: commonEquipmentB,
            ebandEndpointA: ebandEquipmentA,
            ebandEndpointB: ebandEquipmentB,
            commonChannelSelected: Boolean(getSelectedChannel() && band && !/eband|80\s*ghz/i.test(band.name)),
            ebandChannelSelected: Boolean(ebandChannel),
            commonCapacityMbps: commonCapacity,
            commonCapacitySource: $backhaul('backhaulSdbCommonCapacitySource').value,
            commonCapacityVerified: $backhaul('backhaulSdbCommonCapacityVerified').checked,
            ebandCapacityMbps: ebandCapacity,
            ebandCapacitySource: $backhaul('backhaulSdbEbandCapacitySource').value,
            ebandCapacityVerified: $backhaul('backhaulSdbEbandCapacityVerified').checked,
            systemLimitMbps: systemLimit,
            systemLimitSource: $backhaul('backhaulSdbSystemLimitSource').value,
            systemLimitVerified: $backhaul('backhaulSdbSystemLimitVerified').checked,
            ebandAllocationAvailable: Boolean(eband?.cs?.length && eband?.rows),
            allocationConfirmed: $backhaul('backhaulSdbAllocationConfirmed').checked,
            sdbPlatformVerified: $backhaul('backhaulSdbPlatformVerified').checked,
            aggregationVerified: $backhaul('backhaulSdbAggregationVerified').checked,
            qosVerified: $backhaul('backhaulSdbQosVerified').checked,
            commonFallbackRequiredMbps: Number($backhaul('backhaulCapacity').value),
            samePhysicalRoute: $backhaul('backhaulSdbRouteConfirmed').checked,
            masterEndpoint: $backhaul('backhaulSdbMaster').value,
            sharedAntenna: $backhaul('backhaulSdbSharedAntenna').checked,
            sharedAntennaVerified: false,
        });
        panel.dataset.evaluation = JSON.stringify(result);
        const checkNames = {
            SDB_VENDOR: 'Vendor architecture', SDB_ENDPOINTS: 'Common member endpoints',
            SDB_MEMBER_ENDPOINTS: 'E-band member endpoints',
            SDB_ENDPOINT_EQUIPMENT: 'Endpoint equipment compatibility', SDB_MEMBER_CHANNELS: 'Member duplex channels',
            SDB_COMMON_BAND: 'Common-band member', SDB_EBAND_ALLOCATION: 'E-band channel inventory',
            SDB_EBAND_MEMBER: 'E-band member engineering', SDB_PLATFORM: 'SDB platform compatibility',
            SDB_AGGREGATION: 'Aggregation and master/slave', SDB_QOS: 'QoS and scheduling',
            SDB_ROUTE: 'Physical route', SDB_ANTENNA: 'Shared antenna',
            SDB_CAPACITY: 'Aggregate capacity', SDB_FALLBACK: 'Common-band fallback',
        };
        const equipmentText = `Common ${commonEquipmentA || 'A?'} / ${commonEquipmentB || 'B?'} · E-band ${ebandEquipmentA || 'A?'} / ${ebandEquipmentB || 'B?'}; exact product roles/capabilities remain REQUIRES_VERIFICATION.`;
        const cap = result.capacity;
        const capacityText = cap.combinedMbps == null ? `Verified member sum: ${cap.memberSumMbps ?? 'unavailable'} Mbit/s · usable aggregate: unavailable until platform, aggregation, QoS and system limit are verified.` : `Conditional aggregate ceiling: ${cap.combinedMbps} Mbit/s · E-band unavailable: ${cap.ebandDegradedMbps ?? 'service behavior unverified'} Mbit/s · common-band fallback vs target ${Number($backhaul('backhaulCapacity').value) || 'unset'} Mbit/s.`;
        panel.querySelector('#backhaulSdbSummary').innerHTML = `<p><strong>${backhaulEscape(result.status.replaceAll('_', ' '))}</strong> · ${backhaulEscape(equipmentText)} · E-band OTA pair: ${ebandChannel ? `${ebandChannel.low} / ${ebandChannel.high} MHz, ${ebandChannel.cs} MHz CS` : 'not selected'}; an OTA raster row does not itself grant a site allocation.</p><p>${backhaulEscape(capacityText)}</p><ul>${result.checks.map(check => `<li><strong>${backhaulEscape(checkNames[check.code] || check.code)}:</strong> ${backhaulEscape(check.detail)}</li>`).join('')}</ul>`;
    }

    const STATUS_LABELS = {
        GREEN: 'Preliminary compatibility confirmed',
        AMBER: 'Conditional recommendation',
        RED: 'Incompatible configuration',
        GREY: 'Insufficient information',
    };
    const STATUS_BADGE_LABELS = {
        GREEN: 'Compatible',
        AMBER: 'Conditional',
        RED: 'Incompatible',
        GREY: 'Unverified',
    };

    function checkSummary(check) {
        if (!check) return 'No engineering check available.';
        const issues = (check.checks || []).filter(item => item.result !== 'pass');
        if (!issues.length) return 'Configuration consistent with the available equipment data.';
        const priority = issues.filter(item => !['Software release', 'Feature licenses', 'Pathloss RF validation'].includes(item.label));
        return [...priority, ...issues.filter(item => !priority.includes(item))].slice(0, 3)
            .map(item => `${item.label}: ${item.detail}`).join(' ');
    }

    function matchEquipmentName(vendor, candidates) {
        if (!ENG) return null;
        const names = (vendor === 'Huawei' ? [...ENG.equipmentNames('Huawei'), ...ENG.boardNames('Huawei')] : ENG.equipmentNames('Nokia'))
            .slice().sort((a, b) => b.length - a.length);
        const norm = value => String(value || '').toLowerCase().replace(/[^a-z0-9]/g, '');
        for (const candidate of candidates) {
            const text = norm(candidate);
            if (!text) continue;
            const hit = names.find(name => text.includes(norm(name)));
            if (hit) return hit;
        }
        return null;
    }

    function linkConfigCheck(link, overrides = {}) {
        if (!ENG || !link) return null;
        const vendor = link.vendor || 'Huawei';
        const model = overrides.model ?? matchEquipmentName(vendor, [link.srcEquip, link.skEquip]);
        const board = overrides.board ?? matchEquipmentName(vendor, [link.srcBoard, link.sinkBoard]);
        const hasXpic = linkHasXpicConfiguration(link);
        const protection = linkProtection(link);
        const config = hasXpic ? 'XPIC' : (['1+0', '1+1', '2+0', '4+0'].includes(protection) ? protection : '1+0');
        const srcModel = matchEquipmentName(vendor, [link.srcEquip]);
        const skModel = matchEquipmentName(vendor, [link.skEquip]);
        const peerModel = overrides.peerModel ?? (model && srcModel === model ? skModel : (model && skModel === model ? srcModel : null));
        return ENG.checkConfiguration({
            vendor,
            model,
            board,
            ifMode: overrides.ifMode || '',
            bandName: overrides.bandName ?? (link.otaPlan?.band || (link.freqKey ? `${link.freqKey} GHz` : '')),
            cs: overrides.cs ?? ($backhaul('backhaulSoftwareCs')?.value || link.otaPlan?.current?.cs || ''),
            modulation: overrides.modulation ?? '',
            config,
            bandCs: overrides.bandCs ?? null,
            mode: overrides.mode ?? ($backhaul('backhaulNokiaMode')?.value || ''),
            peerModel,
            peerMode: overrides.peerMode ?? '',
        });
    }

    function renderDesignReport() {
        const statusEl = $backhaul('backhaulValidationStatus');
        const body = $backhaul('backhaulDesignReport');
        if (!statusEl || !body) return;
        const band = selectedBand();
        const channel = getSelectedChannel();
        const ctx = designCapacityContext();
        const siteA = $backhaul('backhaulSiteA').value.trim();
        const siteB = $backhaul('backhaulSiteB').value.trim();
        const existing = selectedDesignLink();
        const capacityTarget = Number($backhaul('backhaulCapacity').value);
        const distance = Number($backhaul('backhaulDistance').value);

        // Frequency coordination classification
        let coordResult = 'Insufficient data for a reliable assessment - select a channel and at least one endpoint site.';
        let coordClass = 'grey';
        if (channel && (siteA || siteB)) {
            const conflicts = sharedSiteLinks(siteB, siteA, existing).filter(link =>
                [link.srcFreqMHz, link.skFreqMHz].some(value =>
                    Number.isFinite(Number(value)) && (
                        Math.abs(Number(value) - channel.low) < 0.1
                        || Math.abs(Number(value) - channel.high) < 0.1)));
            if (conflicts.length) {
                coordResult = `Potential frequency conflict - ${conflicts.length} link(s) sharing an endpoint report this frequency (${conflicts.map(l => l.linkName || 'link').join(', ')}). Requires engineering review; not proof of interference.`;
                coordClass = 'amber';
            } else {
                coordResult = 'No obvious frequency conflict found in the available data (exact-frequency match on shared endpoints). Adjacent-channel coordination remains an engineering task.';
                coordClass = 'green';
            }
        } else if (band && $backhaul('backhaulCs').value) {
            coordResult = 'Channel not selected - frequency coordination pending.';
        }

        // Compatibility / validation status
        let check = null;
        if (ENG && band && $backhaul('backhaulCs').value) {
            check = ENG.checkConfiguration({
                vendor: ctx.vendor, model: ctx.model, board: ctx.board, ifMode: ctx.ifMode,
                bandName: band.name, cs: $backhaul('backhaulCs').value,
                modulation: $backhaul('backhaulModulation').value, config: $backhaul('backhaulRadioConfig').value,
                bandCs: band.cs, mode: ctx.mode,
                peerModel: ctx.vendor === 'Nokia' && ctx.model ? ctx.model : null, peerMode: ctx.mode,
            });
        }
        const designMode = $backhaul('backhaulDesignMode').value;
        const sdbMode = designMode === 'sdb';
        const status = designMode !== 'conventional' ? 'GREY' : (check?.status || 'GREY');
        statusEl.innerHTML = `<span class="backhaul-status backhaul-status-${status.toLowerCase()}">${backhaulEscape(STATUS_LABELS[status] || status)}</span><span class="backhaul-status-note">Preliminary decision support only — all RF validation is performed in Pathloss.</span>`;

        const est = check?.capacity || (ENG ? ENG.estimateCapacity({
            csMHz: $backhaul('backhaulCs').value,
            modulation: $backhaul('backhaulModulation').value,
            config: $backhaul('backhaulRadioConfig').value,
            odu: ctx.odu,
        }) : null);

        // Preliminary antenna reference (NOT a final decision)
        let antennaText = 'Not assessed';
        if (Number.isFinite(distance) && distance > 0 && band) {
            const freq = bandFrequency(band);
            const sizes = freq != null ? (antennaReference[freq] || []) : [];
            const dish = sizes.find(s => distance <= s.maxKm);
            antennaText = dish
                ? `${dish.size.toFixed(1)} m reference (limit ${dish.maxKm} km) — Pathloss to confirm`
                : 'No listed reference dish covers this distance; this does not prove infeasibility — antenna sizing and Pathloss/link-budget verification required';
        }

        const row = (k, v) => `<div class="backhaul-report-row"><span>${backhaulEscape(k)}</span><strong>${v}</strong></div>`;
        const fmtCap = value => value == null ? 'not computable' : `~${value} Mbit/s`;

        const currentBlock = existing ? `<div class="backhaul-report-block"><h4>Current configuration (from inventory)</h4>
            ${row('Link', `${existing.linkName || 'Unnamed'} · ${existing.srcNE || '?'} → ${existing.sinkNE || '?'}`)}
            ${row('Band / duplex', `${existing.otaPlan?.band || existing.freqKey || 'n/a'} · ${existing.srcFreqMHz ?? 'n/a'} / ${existing.skFreqMHz ?? 'n/a'} MHz`)}
            ${row('CS / modulation', `${existing.otaPlan?.current?.cs ?? existing.srcRadio?.bw ?? 'n/a'} MHz · ${existing.srcRadio?.mod || existing.nokiaModulation || existing.skRadio?.mod || 'n/a'}`)}
            ${row('Equipment', [existing.srcEquip, existing.skEquip].filter(Boolean).join(' / ') || 'n/a')}
            ${row('Protection / XPIC', `${linkProtection(existing)} · ${[existing.srcXPICPolarization, existing.skXPICPolarization].filter(Boolean).join(' / ') || 'none reported'}`)}
        </div>` : '';

        const proposedBlock = `<div class="backhaul-report-block"><h4>Proposed configuration</h4>
            ${row('Frequency band', band ? backhaulFreqChip(band.name) : 'not selected')}
            ${row('Duplex frequencies', channel ? `${channel.low} / ${channel.high} MHz` : 'not selected')}
            ${row('Channel spacing', $backhaul('backhaulCs').value ? `${backhaulEscape($backhaul('backhaulCs').value)} MHz` : 'not selected')}
            ${row('Radio / ODU', ctx.model ? `${backhaulEscape(ctx.vendor)} ${backhaulEscape(ctx.model)}` : 'not selected')}
            ${row('IF board / mode', ctx.vendor === 'Huawei' ? `${backhaulEscape(ctx.board || 'not selected')} / ${backhaulEscape(ctx.ifMode || 'not specified')}` : `n/a · Nokia mode: ${backhaulEscape(ctx.mode || 'not specified')}`)}
            ${row('Modulation', $backhaul('backhaulModulation').value ? backhaulEscape($backhaul('backhaulModulation').value) : 'not selected')}
            ${row('Radio configuration', backhaulEscape($backhaul('backhaulRadioConfig').value))}
            ${row('Antenna (preliminary)', backhaulEscape(antennaText))}
        </div>`;

        const capacityBlock = `<div class="backhaul-report-block"><h4>Capacity (three distinct values)</h4>
            ${row('Theoretical per-carrier', fmtCap(est?.perCarrierTheoretical))}
            ${row('Theoretical aggregate', fmtCap(est?.aggregateTheoretical))}
            ${row('Planning capacity (headroom)', fmtCap(est?.planning))}
            ${row('Manufacturer-documented Ethernet', 'not available in company data — not invented')}
            ${row('Required target', Number.isFinite(capacityTarget) && capacityTarget > 0 ? `${capacityTarget} Mbit/s` : 'not set')}
        </div>`;

        const checksBlock = check ? `<div class="backhaul-report-block"><h4>Compatibility checks</h4>
            ${check.checks.map(item => `<div class="backhaul-report-check ${item.result}"><i class="fas ${item.result === 'pass' ? 'fa-check' : item.result === 'fail' ? 'fa-xmark' : 'fa-triangle-exclamation'}"></i><div><strong>${backhaulEscape(item.label)}</strong><p>${backhaulEscape(item.detail)}</p></div></div>`).join('')}
        </div>` : '';
        const sdbChannels = JSON.parse($backhaul('backhaulSdbChannel').dataset.channels || '[]');
        const sdbChannelIndex = $backhaul('backhaulSdbChannel').value;
        const sdbChannel = sdbChannelIndex === '' ? null : sdbChannels[Number(sdbChannelIndex)];
        const sdbEvaluation = sdbMode ? JSON.parse($backhaul('backhaulSdbPanel').dataset.evaluation || '{}') : null;
        const sdbCap = sdbEvaluation?.capacity || {};
        const sdbBlock = sdbMode ? `<div class="backhaul-report-block"><h4>Super Dual Band member evaluation · ${backhaulEscape(sdbEvaluation?.status || 'SDB_COMPATIBILITY_UNKNOWN')}</h4><p>Common member: ${backhaulEscape(band?.name || 'no common band selected')} · OTA duplex ${channel ? `${channel.low} / ${channel.high} MHz` : 'not selected'} · endpoint equipment ${backhaulEscape($backhaul('backhaulSdbCommonA').value || 'unknown')} / ${backhaulEscape($backhaul('backhaulSdbCommonB').value || 'unknown')}.</p><p>E-band member: ${backhaulEscape($backhaul('backhaulSdbEbandA').value || 'unknown')} / ${backhaulEscape($backhaul('backhaulSdbEbandB').value || 'unknown')} · ${sdbChannel ? `${sdbChannel.low} / ${sdbChannel.high} MHz, ${sdbChannel.cs} MHz CS` : 'OTA channel not selected'} · allocation ${$backhaul('backhaulSdbAllocationConfirmed').checked ? 'operator-confirmed' : 'REQUIRES_VERIFICATION'}.</p><p>Verified member sum: ${sdbCap.memberSumMbps ?? 'unavailable'} Mbit/s · usable aggregate: ${sdbCap.combinedMbps ?? 'unavailable'} Mbit/s · E-band unavailable service capacity: ${sdbCap.ebandDegradedMbps ?? 'REQUIRES_VERIFICATION'} Mbit/s · common fallback requirement: ${capacityTarget || 'not set'} Mbit/s.</p><p>Master endpoint: Site ${backhaulEscape($backhaul('backhaulSdbMaster').value)}. Aggregation, QoS/degradation, system limit, exact endpoint compatibility, physical installation and antenna combinations require documented verification. A user check is not manufacturer proof.</p></div>` : '';
        const ebandBlock = designMode === 'eband' ? `<div class="backhaul-report-block"><h4>E-band member · conditional planning</h4><p>OTA raster selection: ${backhaulEscape(band?.name || 'not selected')} · ${channel ? `${channel.low} / ${channel.high} MHz, ${channel.cs} MHz CS` : 'duplex channel not selected'}.</p><p>Equipment ${backhaulEscape(ctx.model || 'not selected')} · channel allocation, exact variant capability, antenna, weather/availability link budget and net throughput require verification. No verified capacity is claimed.</p></div>` : '';

        const warnings = [];
        if (check) {
            check.checks.filter(item => item.result === 'fail' || item.result === 'warn').forEach(item => warnings.push(`${item.label}: ${item.detail}`));
        }
        if (!ctx.model) warnings.push('No radio/ODU selected — equipment compatibility is unverified.');
        if (!ctx.modulation) warnings.push('No planning modulation selected — capacity estimate unavailable.');
        if ($backhaul('backhaulFiveG').checked) warnings.push('5G service: include busy-hour forecast and growth; no fixed multiplier assumed.');
        const warningsBlock = warnings.length
            ? `<div class="backhaul-report-block backhaul-report-warnings"><h4>Warnings &amp; missing information</h4><ul>${warnings.map(w => `<li>${backhaulEscape(w)}</li>`).join('')}</ul></div>` : '';

        const handover = `<div class="backhaul-report-block backhaul-pathloss"><h4><i class="fas fa-satellite-dish"></i> Pathloss handover</h4>
            <p class="backhaul-pathloss-note">Preliminary configuration only — perform link budget, propagation, rain-fade, RSL, fade-margin and availability validation in Pathloss before approval.</p>
            ${row('Link name', existing?.linkName || `${siteA || 'Site A'} → ${siteB || 'Site B'}`)}
            ${row('Source / destination', `${siteA || 'not set'} → ${siteB || 'not set'}`)}
            ${row('Band', band ? backhaulFreqChip(band.name) : 'not set')}
            ${row('Tx / Rx frequency', channel ? `${channel.low} / ${channel.high} MHz` : 'not set')}
            ${row('Channel spacing', $backhaul('backhaulCs').value ? `${backhaulEscape($backhaul('backhaulCs').value)} MHz` : 'not set')}
            ${row('Radio model', ctx.model ? `${backhaulEscape(ctx.vendor)} ${backhaulEscape(ctx.model)}` : 'not set')}
            ${row('IF board / mode', ctx.vendor === 'Huawei' ? `${backhaulEscape(ctx.board || 'n/a')} / ${backhaulEscape(ctx.ifMode || 'n/a')}` : `n/a · mode ${backhaulEscape(ctx.mode || 'n/a')}`)}
            ${row('Modulation / config', `${$backhaul('backhaulModulation').value || 'n/a'} / ${$backhaul('backhaulRadioConfig').value}`)}
            ${row('Antenna', backhaulEscape(antennaText))}
            ${row('Required capacity', Number.isFinite(capacityTarget) && capacityTarget > 0 ? `${capacityTarget} Mbit/s` : 'not set')}
            ${row('Frequency coordination', backhaulEscape(coordResult))}
        </div>`;

        body.innerHTML = `<div class="backhaul-report-grid">
            <div class="backhaul-report-col"><h4>Link identification</h4>
                ${row('Link', existing?.linkName || 'New link design')}
                ${row('Endpoints', `${siteA || 'Site A not set'} → ${siteB || 'Site B not set'}`)}
                ${row('Scenario', backhaulEscape($backhaul('backhaulScenario').value))}
                ${row('Site role', backhaulEscape($backhaul('backhaulSiteRole').value))}
            </div>
            ${currentBlock}
            ${proposedBlock}
            ${sdbBlock}
            ${ebandBlock}
            ${capacityBlock}
            <div class="backhaul-report-col"><h4>Frequency coordination</h4>
                <div class="backhaul-coord backhaul-coord-${coordClass}">${backhaulEscape(coordResult)}</div>
            </div>
            ${checksBlock}
            ${warningsBlock}
            ${handover}
        </div>`;
    }

    function refreshInventoryOptions() {
        const links = backhaulLinks();
        const sites = backhaulSites();
        const priorDesignLink = $backhaul('backhaulExistingLink').value;
        const format = (link, index) => ({
            value: String(index),
            label: `${link.linkName || `Link ${index + 1}`} · ${link.vendor || 'Unknown'} · ${link.srcNE || '?'} → ${link.sinkNE || '?'}`,
        });
        setOptions($backhaul('backhaulExistingLink'), links.map(format), 'Select a loaded link', priorDesignLink);
        $backhaul('backhaulSites').replaceChildren(...sites.map(site => {
            const option = document.createElement('option');
            option.value = site;
            return option;
        }));
        renderSiteFrequencies();
        populateUpgradeFilters();
        renderSoftwareLinkOptions(true);
        populateHwLinkOptions();
    }

    function fillDesignBands() {
        const select = $backhaul('backhaulBand');
        const previous = select.value;
        setOptions(select, frequencyPlan.map(band => band.name), 'Select a frequency band', previous);
        renderDesignChannels();
    }

    function modulationCapacityRank(mode) {
        const text = String(mode || '');
        const qam = text.match(/(\d+)\s*QAM/i);
        if (!qam) return ENG ? Number(ENG.modulationOrder(text)?.order) || 0 : 0;
        const order = Number(qam[1]);
        if (!Number.isFinite(order)) return 0;
        return order * 10 + (/light|qam[\s-]*l\b/i.test(text) ? 1 : 0);
    }

    function csStatusSuffix(link, cs) {
        if (!ENG || !link) return '';
        const check = linkConfigCheck(link, { cs: String(cs), modulation: '' });
        if (!check) return '';
        return check.status === 'RED' ? ' · not supported' : check.status === 'GREEN' ? ' · compatible' : ' · verify';
    }

    function modStatusSuffix(link, mode) {
        if (!ENG || !link) return '';
        const check = linkConfigCheck(link, { modulation: mode, cs: $backhaul('backhaulSoftwareCs').value || link.otaPlan?.current?.cs || '' });
        if (!check) return '';
        return check.status === 'RED' ? ' · not supported' : check.status === 'GREEN' ? ' · config OK' : ' · verify';
    }

    function fillModulations(link) {
        const target = $backhaul('backhaulSoftwareMod');
        const current = link?.srcRadio?.mod || link?.nokiaModulation || link?.skRadio?.mod || '';
        const equipmentNames = [link?.srcEquip, link?.skEquip].filter(Boolean).map(name => String(name).trim().toLowerCase());
        const observed = backhaulLinks().filter(candidate => candidate !== link
            && candidate.freqKey === link?.freqKey
            && [candidate.srcEquip, candidate.skEquip].some(name =>
                equipmentNames.includes(String(name || '').trim().toLowerCase())))
            .flatMap(candidate => [candidate.srcRadio?.mod, candidate.skRadio?.mod, candidate.nokiaModulation])
            .filter(Boolean);
        const modes = [...new Set([current, ...observed].filter(Boolean))]
            .sort((a, b) => modulationCapacityRank(b) - modulationCapacityRank(a)
                || (a === current ? -1 : b === current ? 1 : String(a).localeCompare(String(b))));
        const previous = target.value;
        setOptions(target, modes.map(mode => ({ value: mode, label: `${mode}${mode === current ? ' · reported on this link' : ' · observed in inventory'}${modStatusSuffix(link, mode)}` })),
            modes.length ? 'Select a reported modulation' : 'No modulation reported',
            modes.includes(previous) ? previous : current);
        target.disabled = !modes.length;
    }

    function renderSoftwarePlan() {
        const link = selectedSoftwareLink();
        const bandChip = $backhaul('backhaulSoftwareBandChip');
        if (bandChip) bandChip.innerHTML = link
            ? backhaulFreqChip(link.otaPlan?.band || (link.freqKey ? (typeof getFreqDisplay === 'function' ? getFreqDisplay(link.freqKey).label : link.freqKey) : ''))
            : '';
        const csSelect = $backhaul('backhaulSoftwareCs');
        const channelSelect = $backhaul('backhaulSoftwareChannel');
        softwareCandidates = [];
        setOptions(csSelect, [], link ? 'No OTA upgrade data' : 'Select a link');
        setOptions(channelSelect, [], 'Select channel spacing');
        csSelect.disabled = true;
        channelSelect.disabled = true;
        $backhaul('backhaulSoftwareAlerts').replaceChildren();
        fillModulations(link);
        softwareRecommendations = [];
        if (!link) {
            renderSoftwareRecommendation(null);
            renderUpgradeConfigs();
            return;
        }

        const plan = link.otaPlan;
        const layers = plan?.layers || [];
        softwareCandidates = layers.flatMap(layer => {
            const channels = (layer.channels || []).filter(channel => channel.isCurrent || channel.isUpgrade);
            return channels.length ? [{ cs: layer.cs, channels }] : [];
        });
        renderSoftwareRecommendation(link);
        const uniqueCs = [...new Set(softwareCandidates.map(candidate => String(candidate.cs)))];
        setOptions(csSelect, uniqueCs.map(cs => ({ value: cs, label: `${cs} MHz${csStatusSuffix(link, cs)}` })), uniqueCs.length ? 'Select channel spacing' : 'No compatible OTA CS in plan');
        const currentCs = link.otaPlan?.current?.cs || link.srcRadio?.bw || link.skRadio?.bw;
        const csMatch = uniqueCs.find(cs => Number(cs) === Number(currentCs));
        if (csMatch) csSelect.value = csMatch;
        csSelect.disabled = uniqueCs.length === 0;
        if (!uniqueCs.length) {
            $backhaul('backhaulSoftwareAlerts').innerHTML = '<div class="backhaul-alert"><i class="fas fa-circle-info"></i><span>This link has no parsed OTA channel-upgrade plan. Check the link frequency/CS and Frequencies_OTA.csv.</span></div>';
            renderSoftwareOtaLayers(link);
            renderUpgradeConfigs();
            return;
        }
        renderSoftwareChannels();
        renderSoftwareOtaLayers(link);
    }

    function findSoftwareRecommendations(link) {
        if (!link) return [];
        const currentCs = numericValue(link.otaPlan?.current?.cs)
            ?? numericValue(link.srcRadio?.bw)
            ?? numericValue(link.skRadio?.bw);
        if (currentCs === null) return [];

        const currentModulationRank = modulationCapacityRank(currentSoftwareModulation(link));
        const modulationOptions = [...$backhaul('backhaulSoftwareMod').options]
            .filter(option => option.value)
            .map(option => option.value);
        const profiles = [];

        softwareCandidates.forEach(candidate => {
            const cs = numericValue(candidate.cs);
            if (cs === null) return;
            const isWiderChannel = cs > currentCs;
            modulationOptions.forEach(modulation => {
                const isHigherModulation = modulationCapacityRank(modulation) > currentModulationRank;
                if (!isWiderChannel && !isHigherModulation) return;

                const equipmentCheck = linkConfigCheck(link, { cs: String(cs), modulation });
                if (equipmentCheck?.status === 'RED') return;

                const channelIndex = candidate.channels.findIndex(channel => {
                    if (isWiderChannel ? !channel.isUpgrade : !channel.isCurrent) return false;
                    return channel.isCurrent || softwareFrequencyConflicts(link, channel).length === 0;
                });
                if (channelIndex < 0) return;

                profiles.push({
                    cs: String(cs),
                    channelIndex,
                    channel: candidate.channels[channelIndex],
                    modulation,
                    equipmentStatus: equipmentCheck?.status || 'UNKNOWN',
                    score: cs * Math.max(modulationCapacityRank(modulation), 1),
                });
            });
        });

        const seen = new Set();
        return profiles
            .sort((first, second) => second.score - first.score)
            .filter(profile => {
                const key = `${profile.cs}:${profile.modulation}`;
                if (seen.has(key)) return false;
                seen.add(key);
                return true;
            })
            .slice(0, 3);
    }

    function renderSoftwareRecommendation(link) {
        const container = $backhaul('backhaulSoftwareRecommendation');
        if (!container) return;
        container.classList.toggle('hidden', !link);
        if (!link) {
            container.replaceChildren();
            return;
        }

        softwareRecommendations = findSoftwareRecommendations(link);
        if (!softwareRecommendations.length) {
            container.innerHTML = `<div class="backhaul-software-rec-empty">
                <span class="backhaul-software-rec-icon"><i class="fas fa-circle-info" aria-hidden="true"></i></span>
                <div><p class="eyebrow">NO PROFILE TO SUGGEST</p><strong>More verified link data is needed</strong>
                <p>Check that the link has a parsed OTA upgrade layer and a reported modulation. Known frequency conflicts and configurations explicitly marked unsupported are excluded.</p></div>
            </div>`;
            return;
        }

        const profiles = softwareRecommendations.map((profile, index) => {
            const statusLabel = profile.equipmentStatus === 'GREEN' ? 'Equipment checks consistent' : 'Vendor verification needed';
            const frequency = `${profile.channel.low} / ${profile.channel.high} MHz`;
            return `<article class="backhaul-software-rec-card${index === 0 ? ' recommended' : ''}">
                <div class="backhaul-software-rec-top"><span class="backhaul-software-rec-rank">${index === 0 ? 'Top candidate' : `Option ${index + 1}`}</span><span class="backhaul-software-rec-status">${backhaulEscape(statusLabel)}</span></div>
                <div class="backhaul-software-rec-values"><span>${backhaulEscape(profile.cs)} MHz CS</span><span>${backhaulEscape(profile.modulation)}</span><span>${backhaulEscape(frequency)}</span></div>
                <small>${index === 0 ? 'Highest-ranked profile in the current OTA and equipment data.' : 'Alternative available profile.'}</small>
                <button type="button" class="btn btn-outline backhaul-software-rec-apply" data-software-recommendation-index="${index}"><i class="fas fa-check" aria-hidden="true"></i> Use this profile</button>
            </article>`;
        }).join('');

        container.innerHTML = `<div class="backhaul-software-rec-heading">
            <span class="backhaul-software-rec-icon"><i class="fas fa-wand-magic-sparkles" aria-hidden="true"></i></span>
            <div><p class="eyebrow">STEP 2 · REVIEW SUGGESTIONS</p><h4>Recommended configuration profiles</h4>
            <p>Ranked by channel spacing and modulation observed in the loaded inventory. Review a candidate before selecting it.</p></div>
        </div>
        <div class="backhaul-software-rec-list">${profiles}</div>
        <p class="backhaul-software-rec-caveat"><i class="fas fa-triangle-exclamation" aria-hidden="true"></i>
            These are capacity-seeking radio settings, not firmware releases or deployment approval. The installed software version, licenses and field RF margin are not established by this inventory.
            Check <a href="https://support.huawei.com/enterprise/en/transmission-network/rtn-xmc-pid-16321" target="_blank" rel="noopener noreferrer">Huawei RTN XMC guidance</a> or the
            <a href="https://documentation.nokia.com/nsp/26-4/Wavence_Device_Support_Guide/Wavence_Device_Support_Guide_Issue_1.pdf" target="_blank" rel="noopener noreferrer">Nokia Wavence support guide</a>, then validate in Pathloss.</p>`;
    }

    function applySoftwareRecommendation(event) {
        const button = event.target.closest('[data-software-recommendation-index]');
        if (!button) return;
        const profile = softwareRecommendations[Number(button.dataset.softwareRecommendationIndex)];
        if (!profile) return;

        $backhaul('backhaulSoftwareCs').value = profile.cs;
        renderSoftwareChannels(true);
        $backhaul('backhaulSoftwareChannel').value = String(profile.channelIndex);
        $backhaul('backhaulSoftwareMod').value = profile.modulation;
        renderUpgradeConfigs();
        showToast('Candidate selected. Complete vendor and RF validation before deployment.', 'success');
    }

    function renderSoftwareChannels(resetSelection = false) {
        const selectedCs = $backhaul('backhaulSoftwareCs').value;
        const match = softwareCandidates.find(candidate => String(candidate.cs) === selectedCs);
        const channels = match?.channels || [];
        const currentIndex = channels.findIndex(channel => channel.isCurrent);
        setOptions($backhaul('backhaulSoftwareChannel'), channels.map((channel, index) => ({
            value: String(index),
            label: `${channel.low} / ${channel.high} MHz${channel.isCurrent ? ' · current' : ' · OTA plan upgrade'}`,
        })), channels.length ? 'Select a duplex channel' : 'No OTA channel available',
            resetSelection ? '' : (currentIndex >= 0 ? String(currentIndex) : undefined));
        $backhaul('backhaulSoftwareChannel').dataset.channels = JSON.stringify(channels);
        $backhaul('backhaulSoftwareChannel').disabled = channels.length === 0;
        renderUpgradeConfigs();
        const link = selectedSoftwareLink();
        if (link) renderSoftwareOtaLayers(link);
    }

    function renderSoftwareOtaLayers(link) {
        const container = $backhaul('backhaulSoftwareOtaLayers');
        if (!container) return;
        if (!link || !link.otaPlan) {
            container.innerHTML = '';
            return;
        }

        const plan = link.otaPlan;
        const current = plan.current;
        const used = plan.used || {};
        const layers = [...(plan.layers || [])].sort((first, second) => second.cs - first.cs);

        if (!layers.length) {
            container.innerHTML = '';
            return;
        }

        const selectedCs = $backhaul('backhaulSoftwareCs').value;
        const selectedChannel = selectedSoftwareChannel();

        const layersHtml = layers.map((layer, layerIndex) => {
            const channels = (layer.channels || []).map(channel => {
                let state = '';
                let description = `${channel.cs || layer.cs} MHz channel`;
                let isClickable = false;
                let channelIndex = -1;

                if (channel.isCurrent) {
                    state = ' current';
                    description = 'Current link frequency';
                } else if (channel.isUpgrade) {
                    state = ' upgrade';
                    description = 'Compatible upgrade destination';
                    isClickable = true;
                } else if (channel.isDowngrade || channel.isDowngradeable || (layer.cs < current.cs && channel.isAssociated)) {
                    state = ' downgrade';
                    description = 'Occupied + Downgradeable';
                } else if (channel.isAssociatedUpgrade) {
                    state = ' associated-upgrade';
                    description = 'Associated frequency that can also upgrade';
                    isClickable = true;
                } else if (channel.isAssociated) {
                    state = ' associated';
                    description = 'Associated / occupied';
                }

                // Find channel index in softwareCandidates for this CS
                const candidate = softwareCandidates.find(item => String(item.cs) === String(layer.cs));
                if (candidate && isClickable) {
                    channelIndex = candidate.channels.findIndex(ch => 
                        Number(ch.low) === Number(channel.low) && Number(ch.high) === Number(channel.high));
                }

                const label = `${channel.low} / ${channel.high}`;
                const isSelected = selectedChannel && 
                    Number(selectedChannel.low) === Number(channel.low) && 
                    Number(selectedChannel.high) === Number(channel.high) &&
                    String(selectedCs) === String(layer.cs);

                const clickableClass = isClickable ? ' clickable' : '';
                const selectedClass = isSelected ? ' selected' : '';
                const dataAttrs = isClickable && channelIndex >= 0 
                    ? ` data-cs="${backhaulEscape(layer.cs)}" data-channel-index="${channelIndex}"` 
                    : '';

                return `<span class="ota-capsule ota-level-${Math.min(layerIndex, 5)}${state}${clickableClass}${selectedClass}" title="${description}"${dataAttrs}>${label}</span>`;
            }).join('');

            return `<div class="ota-layer">
                <div class="ota-layer-label"><strong>${layer.cs} MHz</strong><small>${layer.channels.length} channels</small></div>
                <div class="ota-capsules">${channels}</div>
            </div>`;
        }).join('');

        container.innerHTML = `<details class="ota-plan" open>
            <summary><i class="fas fa-arrows-up-to-line"></i> OTA frequency layers <span>${plan.band} · current ${current.cs} MHz</span></summary>
            <div class="ota-plan-body">
                <div class="ota-current">Used by this link: <strong>Source ${used.source} · Sink ${used.sink}</strong></div>
                <div class="ota-legend">
                    <span><b class="legend-dot current-dot"></b> Current link</span>
                    <span><b class="legend-dot downgrade-dot"></b> Occupied + Downgradeable</span>
                    <span><b class="legend-dot upgrade-dot"></b> Upgrade destination</span>
                    <span><b class="legend-dot neutral-dot"></b> Available</span>
                </div>
                <div class="ota-layers">${layersHtml}</div>
            </div>
        </details>`;

        // Add click handlers for clickable channels
        container.querySelectorAll('.ota-capsule.clickable').forEach(capsule => {
            capsule.addEventListener('click', () => {
                const cs = capsule.dataset.cs;
                const channelIndex = capsule.dataset.channelIndex;
                if (cs && channelIndex !== undefined) {
                    $backhaul('backhaulSoftwareCs').value = cs;
                    renderSoftwareChannels();
                    $backhaul('backhaulSoftwareChannel').value = channelIndex;
                    renderUpgradeConfigs();
                }
            });
        });
    }

    function selectedSoftwareChannel() {
        const channelValue = $backhaul('backhaulSoftwareChannel').value;
        return channelValue === ''
            ? null
            : JSON.parse($backhaul('backhaulSoftwareChannel').dataset.channels || '[]')[Number(channelValue)] || null;
    }

    function currentSoftwareModulation(link) {
        return link?.srcRadio?.mod || link?.nokiaModulation || link?.skRadio?.mod || 'Not reported';
    }

    function getLinkRslValues(link) {
        if (!link) return { src: null, sink: null, min: null };
        const src = numericValue(link.srcRx);
        const sink = numericValue(link.skRx);
        const min = src !== null && sink !== null ? Math.min(src, sink) : (src ?? sink);
        return { src, sink, min };
    }

    function getCapacityRecommendation(link, selectedCs, selectedMod, channel) {
        const demand = numericValue($backhaul('backhaulSoftwareDemand')?.value);
        const source = $backhaul('backhaulSoftwareDemandSource')?.value.trim();
        const recommendations = [];
        if (demand === null || demand < 0 || !source) {
            recommendations.push({ type: 'capacity', priority: 'low', feasible: false,
                message: 'Enter measured busy-hour traffic demand and its source/period. Radio level/capacity and neighboring links are not treated as traffic demand.' });
        } else if (ENG && selectedCs && selectedMod) {
            const model = matchEquipmentName(link.vendor || 'Huawei', [link.srcEquip, link.skEquip]);
            const odu = link.vendor === 'Huawei' ? ENG.getOdu('Huawei', model) : ENG.getRadio('Nokia', model);
            const reportedConfig = String(link.protection || link.nokiaConfig || '1+0').toUpperCase();
            const config = linkHasXpicConfiguration(link)
                ? 'XPIC' : ['1+1', '2+0', '4+0', 'CA'].find(value => reportedConfig.includes(value)) || '1+0';
            const estimate = ENG.estimateCapacity({ csMHz: numericValue(selectedCs), modulation: selectedMod,
                config, odu, vendor: link.vendor, model });
            if (estimate.planning == null) {
                recommendations.push({ type: 'capacity', priority: 'low', feasible: false,
                    message: `Measured demand ${demand} Mbit/s from ${source} is recorded, but the selected modulation/CS has no planning estimate. Use approved vendor capacity data.` });
            } else {
                const utilization = estimate.planning > 0 ? demand / estimate.planning * 100 : null;
                recommendations.push({ type: 'capacity', priority: 'medium', feasible: false,
                    message: `Measured busy-hour demand ${demand} Mbit/s (${source}) is ${utilization?.toFixed(0)}% of the model planning estimate ${estimate.planning} Mbit/s. This comparison is indicative only; planning estimate is not verified net radio capacity.` });
            }
        } else {
            recommendations.push({ type: 'capacity', priority: 'low', feasible: false,
                message: 'Select a proposed CS and modulation before comparing measured demand with the planning estimate.' });
        }
        const currentCs = numericValue(link.otaPlan?.current?.cs) ?? numericValue(link.srcRadio?.bw) ?? numericValue(link.skRadio?.bw);
        const selectedCsNum = numericValue(selectedCs);
        if (selectedCsNum && currentCs && selectedCsNum > currentCs && channel) {
            const conflicts = softwareFrequencyConflicts(link, channel);
            recommendations.push(conflicts.length
                ? { type: 'cs', priority: 'high', feasible: false,
                    message: `The proposed OTA pair matches ${conflicts.length} loaded link(s) at the endpoint(s); resolve frequency coordination before recommending this candidate.` }
                : { type: 'cs', priority: 'medium', feasible: true,
                    message: `CS ${selectedCsNum} MHz is listed in the OTA upgrade plan and no exact reuse was found in loaded inventory. This is not a capacity or coordination approval.` });
        }
        return recommendations;
    }

    function getRslRecommendation(link, selectedMod, selectedCs, channel) {
        const rsl = getLinkRslValues(link);
        if (rsl.min === null) return null;
        const currentOrder = ENG ? ENG.modulationOrder(currentSoftwareModulation(link)) : null;
        const proposedOrder = ENG ? ENG.modulationOrder(selectedMod) : null;
        if (currentOrder == null || proposedOrder == null || proposedOrder <= currentOrder) return null;
        return [{ type: 'modulation', priority: 'medium', feasible: false,
            message: `Measured RSL is ${rsl.min.toFixed(1)} dBm, but receiver sensitivity for ${selectedMod} at the proposed channel width and exact equipment is unavailable. Fade margin and a modulation recommendation cannot be calculated; validate in Pathloss.` }];
    }

    function configDetail(label, value) {
        return `<div class="backhaul-config-row"><span>${backhaulEscape(label)}</span><strong>${backhaulEscape(value || 'Not reported')}</strong></div>`;
    }

    function softwareFrequencyConflicts(link, channel) {
        if (!link || !channel) return [];
        const endpoints = [link.srcNE, link.sinkNE].filter(Boolean);
        return sharedSiteLinks(endpoints[0], endpoints[1], link).filter(adjacent =>
            [adjacent.srcFreqMHz, adjacent.skFreqMHz].some(value =>
                Number.isFinite(Number(value)) && (
                    Math.abs(Number(value) - channel.low) < 0.1
                    || Math.abs(Number(value) - channel.high) < 0.1
                )));
    }

    function renderSoftwareAlerts(link, channel, conflicts) {
        const messages = [];
        if (conflicts.length) {
            messages.push(`Selected frequency appears on a link sharing an endpoint: ${conflicts.map(item => item.linkName || 'adjacent link').join(', ')}. Check frequency reuse and choose a suitable CS.`);
        }
        if (link?.otaMismatch) messages.push('The reported channel spacing differs from the OTA plan; reconcile inventory before proceeding.');
        if (link && !channel) messages.push('Select a target duplex channel to complete the OTA frequency check.');
        $backhaul('backhaulSoftwareAlerts').innerHTML = messages.map(message =>
            `<div class="backhaul-alert"><i class="fas fa-triangle-exclamation"></i><span>${backhaulEscape(message)}</span></div>`
        ).join('');
    }

    function compatibilityItem(label, detail, state) {
        return `<div class="backhaul-compat-item ${state}"><span class="backhaul-compat-icon"><i class="fas ${state === 'available' ? 'fa-check' : state === 'blocked' ? 'fa-xmark' : 'fa-triangle-exclamation'}"></i></span><div><strong>${backhaulEscape(label)}</strong><p>${backhaulEscape(detail)}</p></div></div>`;
    }

    function renderUpgradeConfigs() {
        const link = selectedSoftwareLink();
        const currentTitle = $backhaul('backhaulCurrentConfigTitle');
        const currentConfig = $backhaul('backhaulCurrentConfig');
        const targetTitle = $backhaul('backhaulTargetConfigTitle');
        const targetConfig = $backhaul('backhaulTargetConfig');
        const compatibility = $backhaul('backhaulCompatibility');
        if (!link) {
            currentTitle.textContent = 'Select a link to inspect its current configuration';
            currentConfig.textContent = 'Current radio, frequency, channel spacing and modulation will be shown from the loaded inventory.';
            targetTitle.textContent = 'Choose an available CS, channel and modulation';
            targetConfig.textContent = 'Your selected upgrade will appear here before any work order is generated.';
            compatibility.innerHTML = '<div class="backhaul-compatibility-heading"><i class="fas fa-shield-halved"></i><strong>Compatibility review</strong></div><p>Select an inventoried link and a candidate configuration to review available evidence and required checks.</p>';
            $backhaul('backhaulSoftwareAlerts').replaceChildren();
            return;
        }

        const srcFrequency = numericValue(link.srcFreqMHz) ?? 'Not reported';
        const sinkFrequency = numericValue(link.skFreqMHz) ?? 'Not reported';
        const currentCs = link.otaPlan?.current?.cs || link.srcRadio?.bw || link.skRadio?.bw || 'Not reported';
        const modulation = currentSoftwareModulation(link);
        const equipmentText = [link.srcEquip, link.skEquip].filter(Boolean).join(' / ') || 'Not reported';
        const boardText = [link.srcBoard, link.sinkBoard].filter(Boolean).join(' / ') || 'Not reported';
        const currentBand = link.otaPlan?.band || (link.freqKey ? (typeof getFreqDisplay === 'function' ? getFreqDisplay(link.freqKey).label : link.freqKey) : 'Not reported');
        const capacity = link.level ?? link.levelRaw ?? link.radioCapacity ?? 'Not reported';
        const protection = link.protection || link.nokiaConfig || 'Not reported';
        const xpic = [link.srcXPICPolarization, link.skXPICPolarization].filter(Boolean).join(' / ') || 'Not reported';
        currentTitle.textContent = `${link.linkName || 'Selected link'} · ${link.srcNE || '?'} → ${link.sinkNE || '?'}`;
        currentConfig.innerHTML = [
            configDetail('Vendor / equipment', `${link.vendor || 'Unknown'} · ${equipmentText}`),
            configDetail('Boards / protection', `${boardText} · ${protection}`),
            `<div class="backhaul-config-row"><span>Band / current duplex</span><strong>${backhaulFreqChip(currentBand)} · ${srcFrequency} / ${sinkFrequency} MHz</strong></div>`,
            configDetail('Current CS / modulation', `${currentCs} MHz · ${modulation}`),
            configDetail('Reported radio capacity / XPIC', `${capacity}${Number.isFinite(Number(capacity)) ? ' Mbit/s' : ''} · ${xpic}`),
        ].join('');

        const selectedCs = $backhaul('backhaulSoftwareCs').value;
        const channel = selectedSoftwareChannel();
        const selectedMod = $backhaul('backhaulSoftwareMod').value;
        const targetBand = link.otaPlan?.band || currentBand;
        const targetFrequency = channel ? `${channel.low} / ${channel.high} MHz` : 'Select a channel';
        const targetCs = selectedCs ? `${selectedCs} MHz` : 'Select a CS';
        const targetMod = selectedMod || 'Select a reported modulation';
        targetTitle.textContent = `${link.linkName || 'Selected link'} · planned target`;
        targetConfig.innerHTML = [
            configDetail('Radio hardware', `${link.vendor || 'Unknown'} · ${equipmentText} (unchanged)`),
            `<div class="backhaul-config-row"><span>Band / target duplex</span><strong>${backhaulFreqChip(targetBand)} · ${targetFrequency}</strong></div>`,
            configDetail('Target CS / modulation', `${targetCs} · ${targetMod}`),
            configDetail('Observed busy-hour demand', $backhaul('backhaulSoftwareDemand').value
                ? `${$backhaul('backhaulSoftwareDemand').value} Mbit/s · ${$backhaul('backhaulSoftwareDemandSource').value || 'source/period missing'}`
                : 'not entered; radio level/capacity is not used as traffic demand'),
            configDetail('Capacity impact', 'Estimated only in the compatibility review; not manufacturer net throughput. Confirm with approved vendor data and Pathloss.'),
        ].join('');

        const candidate = softwareCandidates.find(item => String(item.cs) === String(selectedCs));
        const channelValid = Boolean(channel && candidate?.channels.some(item =>
            Number(item.low) === Number(channel.low) && Number(item.high) === Number(channel.high)));
        const currentChannel = Boolean(channel?.isCurrent);
        const modOptions = [...$backhaul('backhaulSoftwareMod').options].map(option => option.value).filter(Boolean);
        const modulationObserved = Boolean(selectedMod && modOptions.includes(selectedMod));
        const conflicts = softwareFrequencyConflicts(link, channel);
        const equipCheck = linkConfigCheck(link, {
            modulation: selectedMod && selectedMod !== 'Not reported' ? selectedMod : '',
            cs: selectedCs || link.otaPlan?.current?.cs || '',
        });
        const equipState = !equipCheck ? 'pending'
            : equipCheck.status === 'GREEN' ? 'available'
            : equipCheck.status === 'RED' ? 'blocked'
            : equipCheck.status === 'AMBER' ? 'warning' : 'pending';
        const equipDetail = !equipCheck ? 'Engineering data layer unavailable.'
            : equipCheck.status === 'GREEN' ? 'Configuration consistent with the available equipment data.'
            : equipCheck.checks.filter(item => item.result !== 'pass').slice(0, 3).map(item => item.detail).join(' ') || 'See compatibility checks.';
        const items = [
            compatibilityItem('OTA channel spacing', selectedCs
                ? (currentChannel ? 'Current CS is present in the parsed OTA plan.' : 'Selected CS is listed as a direct upgrade candidate in the parsed OTA plan.')
                : 'Choose a CS from this link’s parsed OTA layers.', selectedCs ? 'available' : 'pending'),
            compatibilityItem('Duplex frequency', channelValid
                ? `${channel.low} / ${channel.high} MHz is listed for this selected CS in the OTA plan.`
                : 'Select a channel listed under the selected channel spacing.', channelValid ? 'available' : 'pending'),
            compatibilityItem('Modulation', modulationObserved
                ? `${selectedMod} is reported on this link or observed on matching equipment in the loaded inventory; that does not prove it is enabled or supported here.`
                : 'Choose a modulation reported in the inventory; verify the radio’s supported/ licensed modes.', modulationObserved ? 'warning' : 'pending'),
            compatibilityItem('Equipment / IF-board configuration', equipDetail, equipState),
            compatibilityItem('Frequency reuse', conflicts.length
                ? `${conflicts.length} link(s) sharing an endpoint report this frequency. Review the path and coordination before selection.`
                : (channel ? 'No exact same-frequency match found on links sharing either endpoint in the loaded inventory.' : 'A frequency reuse check is pending channel selection.'),
                conflicts.length ? 'blocked' : channel ? 'available' : 'pending'),
            compatibilityItem('Hardware / software / capacity', 'The imported data cannot verify board-radio interoperability, feature licenses, software release compatibility or the resulting throughput. Confirm against approved vendor data and the link budget.', 'warning'),
        ];
        items.push(compatibilityItem('SDB cross-band upgrade', link.vendor === 'Huawei'
            ? 'Conditional candidate only: this workflow does not validate SDB hardware, member roles, E-band allocation, aggregation, QoS, failover or two-member capacity. Open New Link Design in SDB mode and verify both member links before planning an upgrade.'
            : 'Unsupported: no Nokia SDB interoperability is established. Do not infer Huawei SDB support.', 'warning'));
        const equipBadge = equipCheck ? ` <span class="backhaul-status backhaul-status-${equipCheck.status.toLowerCase()}" title="${backhaulEscape(STATUS_LABELS[equipCheck.status] || equipCheck.status)}">${backhaulEscape(STATUS_BADGE_LABELS[equipCheck.status] || equipCheck.status)}</span>` : '';
        
        // Add RSL-based recommendations
        const rslRecs = getRslRecommendation(link, selectedMod, selectedCs, channel);
        const rslItems = rslRecs ? rslRecs.map(rec => 
            compatibilityItem(`RSL Analysis (${rec.type.toUpperCase()})`, rec.message, rec.feasible ? 'available' : 'warning')
        ) : [];
        
        // Add capacity recommendations
        const capRecs = getCapacityRecommendation(link, selectedCs, selectedMod, channel);
        const capItems = capRecs ? capRecs.map(rec => 
            compatibilityItem(`Capacity Analysis (${rec.type.toUpperCase()})`, rec.message, rec.feasible ? 'available' : 'warning')
        ) : [];
        
        compatibility.innerHTML = `<div class="backhaul-compatibility-heading"><i class="fas fa-shield-halved"></i><strong>Compatibility review</strong><span>Inventory / OTA evidence${equipBadge}</span></div><div class="backhaul-compatibility-list">${[...items, ...rslItems, ...capItems].join('')}</div>`;
        renderSoftwareAlerts(link, channel, conflicts);
        renderSoftwareOtaLayers(link);
    }


    const HW_DISH_SIZES = [0.3, 0.4, 0.6, 0.9, 1.2, 1.8];

    function populateHwLinkOptions() {
        const select = $backhaul('backhaulHwLink');
        if (!select) return;
        const previous = select.value;
        const links = backhaulLinks();
        const query = $backhaul('backhaulHwSearch')?.value.trim().toLowerCase() || '';
        const matches = links.map((link, index) => ({ link, index })).filter(({ link }) => [
            link.linkName, link.subLinkName, link.srcNE, link.sinkNE, link.vendor, link.freqKey,
        ].some(value => String(value || '').toLowerCase().includes(query)));
        const selectedIndex = previous === '' ? -1 : Number(previous);
        const selectedLink = Number.isInteger(selectedIndex) ? links[selectedIndex] : null;
        const selectedOutsideFilter = Boolean(selectedLink && !matches.some(item => item.index === selectedIndex));
        const visibleLinks = selectedOutsideFilter
            ? [{ link: selectedLink, index: selectedIndex }, ...matches]
            : matches;
        setOptions(select, visibleLinks.map(({ link, index }) => ({
            value: String(index),
            label: `${selectedOutsideFilter && link === selectedLink ? 'Current selection · ' : ''}${link.linkName || `Link ${index + 1}`} · ${link.vendor || 'Unknown'} · ${link.srcNE || '?'} ↔ ${link.sinkNE || '?'}`,
        })), matches.length ? `Select a link (${matches.length} found)` : 'No links match this search', previous);
        $backhaul('backhaulHwLinkCount').textContent = links.length
            ? `Showing ${matches.length} of ${links.length} links${selectedOutsideFilter ? '; the current selection is kept available.' : '.'}`
            : 'Load an inventory to search hardware upgrade links.';
        renderPlannerProgress();
    }

    function selectedHwLink() {
        const value = $backhaul('backhaulHwLink')?.value;
        if (value === '' || value == null) return null;
        const index = Number(value);
        return Number.isInteger(index) ? backhaulLinks()[index] : null;
    }

    function selectedHwBand() {
        return frequencyPlan.find(band => band.name === $backhaul('backhaulHwBand').value);
    }

    function selectedHwChannel() {
        const select = $backhaul('backhaulHwChannel');
        const index = Number(select.value);
        if (!Number.isInteger(index)) return null;
        const channels = JSON.parse(select.dataset.channels || '[]');
        return channels[index] || null;
    }

    function fillHwBands() {
        const select = $backhaul('backhaulHwBand');
        if (!select) return;
        const previous = select.value;
        setOptions(select, frequencyPlan.map(band => band.name), 'Select a frequency band', previous);
    }

    function renderHwChannels() {
        const band = selectedHwBand();
        const csSelect = $backhaul('backhaulHwCs');
        const channelSelect = $backhaul('backhaulHwChannel');
        if (!band) {
            setOptions(csSelect, [], 'Select a frequency band');
            setOptions(channelSelect, [], 'Select channel spacing');
            return;
        }
        const oldCs = csSelect.value;
        setOptions(csSelect, band.cs.map(cs => ({ value: String(cs), label: String(cs) })), 'Select channel spacing', oldCs);
        const spacing = csSelect.value === '' ? null : Number(csSelect.value);
        const channels = spacing == null ? [] : (band.rows[spacing.toFixed(1)] || []);
        setOptions(channelSelect, channels.map((channel, index) => ({
            value: String(index),
            label: `${channel.low} / ${channel.high} MHz · ${channel.cs} MHz CS`,
        })), 'Select a duplex channel');
        channelSelect.dataset.channels = JSON.stringify(channels);
    }

    function fillHwNokiaModes() {
        const modeSelect = $backhaul('backhaulHwNokiaMode');
        if (!modeSelect || !ENG) return;
        const modes = $backhaul('backhaulHwEquipment').value && ENG.getRadio('Nokia', $backhaul('backhaulHwEquipment').value)?.modes;
        modeSelect.innerHTML = '<option value="">Select operating mode</option>'
            + (modes || []).map(mode => `<option value="${backhaulEscape(mode)}">${backhaulEscape(mode)}</option>`).join('');
        modeSelect.disabled = !modes?.length;
    }

    function fillHwEquipmentOptions() {
        const vendor = $backhaul('backhaulHwVendor').value;
        const isHuawei = vendor === 'Huawei';
        setOptions($backhaul('backhaulHwEquipment'), equipment[vendor].radios, 'Select equipment', $backhaul('backhaulHwEquipment').value);
        $backhaul('backhaulHwBoardField').classList.toggle('hidden', !isHuawei);
        setOptions($backhaul('backhaulHwBoard'), equipment.Huawei.boards, 'Select board', $backhaul('backhaulHwBoard').value);
        $backhaul('backhaulHwEbandField').classList.toggle('hidden', !isHuawei);
        setOptions($backhaul('backhaulHwEband'), equipment.Huawei.eband, 'Select E-band ODU', $backhaul('backhaulHwEband').value);
        $backhaul('backhaulHwNokiaModeField').classList.toggle('hidden', isHuawei);
        fillHwNokiaModes();
        setOptions($backhaul('backhaulHwModulation'), MODULATION_OPTIONS, 'Select modulation', $backhaul('backhaulHwModulation').value);
        const dishOptions = [{ value: '', label: 'Keep existing / not reported' },
            ...HW_DISH_SIZES.map(size => ({ value: String(size), label: `${size.toFixed(1)} m` }))];
        setOptions($backhaul('backhaulHwDishA'), dishOptions, 'Antenna A diameter', $backhaul('backhaulHwDishA').value);
        setOptions($backhaul('backhaulHwDishB'), dishOptions, 'Antenna B diameter', $backhaul('backhaulHwDishB').value);
        $backhaul('backhaulHwNote').textContent = isHuawei
            ? 'Board/ODU pairing depends on the exact shelf, radio variant, frequency range, software and licenses. This selector records a proposed component; it does not validate interoperability.'
            : 'Nokia families are listed as provided. Verify the exact ODU, indoor unit, software release, channel width and licensed feature set against the installed link.';
    }

    function applyHwLink(link) {
        if (!link) { renderHwConfigs(); return; }
        const vendor = link.vendor === 'Nokia' ? 'Nokia' : 'Huawei';
        $backhaul('backhaulHwVendor').value = vendor;
        fillHwEquipmentOptions();
        const equip = link.srcEquip || link.skEquip || '';
        if ([...$backhaul('backhaulHwEquipment').options].some(option => option.value === equip)) $backhaul('backhaulHwEquipment').value = equip;
        if (vendor === 'Nokia') fillHwNokiaModes();
        const board = link.srcBoard || link.sinkBoard || '';
        if ([...$backhaul('backhaulHwBoard').options].some(option => option.value === board)) $backhaul('backhaulHwBoard').value = board;
        const mod = link.srcRadio?.mod || link.nokiaModulation || link.skRadio?.mod || '';
        if ([...$backhaul('backhaulHwModulation').options].some(option => option.value === mod)) $backhaul('backhaulHwModulation').value = mod;
        const config = String(link.protection || link.nokiaConfig || '1+0');
        if ([...$backhaul('backhaulHwRadioConfig').options].some(option => option.value === config)) $backhaul('backhaulHwRadioConfig').value = config;
        const frequency = numericValue(link.freqKey)
            ?? numericValue(String(link.freqKey || '').match(/\d+(?:\.\d+)?/)?.[0]);
        const band = frequencyPlan.find(item => item.name === link.otaPlan?.band
            || (frequency !== null && bandFrequency(item) === frequency));
        $backhaul('backhaulHwBand').value = band?.name || '';
        $backhaul('backhaulHwChannel').value = '';
        renderHwChannels();
        if (band) {
            const currentCs = numericValue(link.otaPlan?.current?.cs)
                ?? numericValue(link.srcRadio?.bw)
                ?? numericValue(link.skRadio?.bw);
            const csOption = [...$backhaul('backhaulHwCs').options]
                .find(option => option.value && Number(option.value) === currentCs);
            if (csOption) {
                $backhaul('backhaulHwCs').value = csOption.value;
                renderHwChannels();
                const sourceFrequency = numericValue(link.srcFreqMHz);
                const sinkFrequency = numericValue(link.skFreqMHz);
                if (sourceFrequency !== null && sinkFrequency !== null) {
                    const channels = JSON.parse($backhaul('backhaulHwChannel').dataset.channels || '[]');
                    const channelIndex = channels.findIndex(channel =>
                        (Math.abs(sourceFrequency - channel.low) < 0.1 && Math.abs(sinkFrequency - channel.high) < 0.1)
                        || (Math.abs(sourceFrequency - channel.high) < 0.1 && Math.abs(sinkFrequency - channel.low) < 0.1));
                    if (channelIndex >= 0) $backhaul('backhaulHwChannel').value = String(channelIndex);
                }
            }
        }
        renderHwConfigs();
    }

    function renderHwConfigs() {
        const link = selectedHwLink();
        const currentTitle = $backhaul('backhaulHwCurrentTitle');
        const currentConfig = $backhaul('backhaulHwCurrent');
        const targetTitle = $backhaul('backhaulHwTargetTitle');
        const targetConfig = $backhaul('backhaulHwTarget');
        if (!link) {
            currentTitle.textContent = 'Select a link to inspect its reported hardware';
            currentConfig.textContent = 'Reported radio, board/ODU, band, duplex, CS, modulation, protection and capacity will appear here.';
            targetTitle.textContent = 'Adjust the fields below';
            targetConfig.textContent = 'Your proposed hardware changes will appear here.';
            $backhaul('backhaulHwAlerts').replaceChildren();
            $backhaul('backhaulHwTargetStatus').className = 'backhaul-status backhaul-status-grey';
            $backhaul('backhaulHwTargetStatus').textContent = 'Awaiting link';
            $backhaul('backhaulHwRestore').disabled = true;
            renderPlannerProgress();
            return;
        }
        $backhaul('backhaulHwRestore').disabled = false;
        const srcFrequency = numericValue(link.srcFreqMHz) ?? 'Not reported';
        const sinkFrequency = numericValue(link.skFreqMHz) ?? 'Not reported';
        const cs = link.otaPlan?.current?.cs || link.srcRadio?.bw || link.skRadio?.bw || 'Not reported';
        const mod = link.srcRadio?.mod || link.nokiaModulation || link.skRadio?.mod || 'Not reported';
        const band = link.otaPlan?.band || (link.freqKey ? (typeof getFreqDisplay === 'function' ? getFreqDisplay(link.freqKey).label : link.freqKey) : 'Not reported');
        const equipText = [link.srcEquip, link.skEquip].filter(Boolean).join(' / ') || 'Not reported';
        const boardText = [link.srcBoard, link.sinkBoard].filter(Boolean).join(' / ') || 'Not reported';
        const protection = link.protection || link.nokiaConfig || 'Not reported';
        const capacity = link.level ?? link.levelRaw ?? link.radioCapacity ?? 'Not reported';
        currentTitle.textContent = `${link.linkName || 'Selected link'} · ${link.srcNE || '?'} ↔ ${link.sinkNE || '?'}`;
        currentConfig.innerHTML = [
            configDetail('Vendor / equipment', `${link.vendor || 'Unknown'} · ${equipText}`),
            configDetail('Boards / protection', `${boardText} · ${protection}`),
            configDetail('Band / duplex', `${band} · ${srcFrequency} / ${sinkFrequency} MHz`),
            configDetail('CS / modulation', `${cs} MHz · ${mod}`),
            configDetail('Reported capacity', `${capacity}${Number.isFinite(Number(capacity)) ? ' Mbit/s' : ''}`),
        ].join('');
        const hwVendor = $backhaul('backhaulHwVendor').value;
        const hwEquip = $backhaul('backhaulHwEquipment').value;
        const hwBoard = hwVendor === 'Huawei'
            ? ($backhaul('backhaulHwBoard').value || 'not selected')
            : `Nokia mode: ${$backhaul('backhaulHwNokiaMode').value || 'not selected'}`;
        const hwEband = $backhaul('backhaulHwEband').value;
        const hwBand = $backhaul('backhaulHwBand').value;
        const hwCs = $backhaul('backhaulHwCs').value;
        const hwChannel = selectedHwChannel();
        const hwChannelText = hwChannel ? `${hwChannel.low} / ${hwChannel.high} MHz` : 'not selected';
        const hwMod = $backhaul('backhaulHwModulation').value;
        const hwConfig = $backhaul('backhaulHwRadioConfig').value;
        const hwDishA = $backhaul('backhaulHwDishA').value;
        const hwDishB = $backhaul('backhaulHwDishB').value;
        targetTitle.textContent = `${link.linkName || 'Selected link'} · proposed hardware`;
        targetConfig.innerHTML = [
            configDetail('Vendor / radio', `${hwVendor} · ${hwEquip || 'not selected'}${hwEband ? ` · E-band ${hwEband}` : ''}`),
            configDetail('Board / Nokia mode', hwBoard),
            configDetail('Band / CS / channel', `${hwBand || 'unchanged'} · ${hwCs ? `${hwCs} MHz` : 'current CS'} · ${hwChannelText}`),
            configDetail('Modulation / config', `${hwMod || 'not selected'} / ${hwConfig}`),
            configDetail('Antennas A / B', `${hwDishA ? `${hwDishA} m` : 'keep existing'} / ${hwDishB ? `${hwDishB} m` : 'keep existing'}`),
        ].join('');
        const check = linkConfigCheck(link, {
            model: matchEquipmentName(hwVendor, [hwEquip]) || hwEquip,
            peerModel: matchEquipmentName(hwVendor, [hwEquip]) || hwEquip,
            board: matchEquipmentName(hwVendor, [$backhaul('backhaulHwBoard').value]) || $backhaul('backhaulHwBoard').value,
            mode: hwVendor === 'Nokia' ? $backhaul('backhaulHwNokiaMode').value : '',
            peerMode: hwVendor === 'Nokia' ? $backhaul('backhaulHwNokiaMode').value : '',
            modulation: hwMod,
            config: hwConfig,
            bandName: hwBand || null,
            cs: hwCs || String(cs),
        });
        const targetStatus = $backhaul('backhaulHwTargetStatus');
        const status = check?.status || 'GREY';
        targetStatus.className = `backhaul-status backhaul-status-${status.toLowerCase()}`;
        targetStatus.textContent = STATUS_LABELS[status] || status;
        const alerts = $backhaul('backhaulHwAlerts');
        alerts.replaceChildren();
        if (check) {
            const statusClass = check.status === 'GREEN' ? 'backhaul-status-green' : check.status === 'AMBER' ? 'backhaul-status-amber' : check.status === 'RED' ? 'backhaul-status-red' : 'backhaul-status-grey';
            const icon = check.status === 'GREEN' ? 'fa-circle-check' : check.status === 'AMBER' ? 'fa-triangle-exclamation' : check.status === 'RED' ? 'fa-circle-xmark' : 'fa-circle-info';
            const alert = document.createElement('div');
            alert.className = 'backhaul-alert';
            alert.innerHTML = `<i class="fas ${icon}"></i><span><strong>Proposed configuration: <span class="${statusClass}">${backhaulEscape(STATUS_LABELS[check.status] || check.status)}</span></strong> — ${backhaulEscape(checkSummary(check))}</span>`;
            alerts.append(alert);
        }
        renderPlannerProgress();
    }

    function getFrequencyOveruseWarnings(link, proposedChannel) {
        if (!link || !proposedChannel) return [];
        
        const warnings = [];
        const endpoints = [link.srcNE, link.sinkNE].filter(Boolean);
        const proposedFreqs = [proposedChannel.low, proposedChannel.high];
        
        // Check frequencies at the same sites (linked links)
        const sameSiteLinks = backhaulLinks().filter(candidate => 
            candidate !== link && endpoints.some(endpoint => 
                [candidate.srcNE, candidate.sinkNE].includes(endpoint)));
        
        const sameSiteConflicts = sameSiteLinks.filter(candidate =>
            [candidate.srcFreqMHz, candidate.skFreqMHz].some(freq =>
                proposedFreqs.some(proposed => 
                    Math.abs(Number(freq) - proposed) < 0.1)));
        
        if (sameSiteConflicts.length) {
            warnings.push({
                type: 'same-site',
                severity: 'high',
                message: `Frequency overuse detected: ${sameSiteConflicts.length} link(s) at the same sites already use the proposed frequencies (${proposedFreqs.join(' / ')} MHz). Links: ${sameSiteConflicts.map(l => l.linkName || 'unnamed').join(', ')}`,
                links: sameSiteConflicts
            });
        }
        
        // Check frequencies at opposite sites (adjacent links)
        const oppositeSiteLinks = backhaulLinks().filter(candidate =>
            candidate !== link && !endpoints.some(endpoint => 
                [candidate.srcNE, candidate.sinkNE].includes(endpoint)));
        
        const oppositeConflicts = oppositeSiteLinks.filter(candidate =>
            [candidate.srcFreqMHz, candidate.skFreqMHz].some(freq =>
                proposedFreqs.some(proposed => 
                    Math.abs(Number(freq) - proposed) < 0.1)));
        
        if (oppositeConflicts.length) {
            warnings.push({
                type: 'opposite-site',
                severity: 'medium',
                message: `Adjacent frequency use detected: ${oppositeConflicts.length} link(s) at other sites use similar frequencies. Review coordination requirements.`,
                links: oppositeConflicts
            });
        }
        
        return warnings;
    }

    function renderHwReport() {
        const link = selectedHwLink();
        const output = $backhaul('backhaulHwReport');
        if (!link) {
            output.innerHTML = '<p>Select a link to generate a hardware upgrade plan.</p>';
            return;
        }
        const vendor = $backhaul('backhaulHwVendor').value;
        const model = $backhaul('backhaulHwEquipment').value;
        const board = vendor === 'Huawei' ? $backhaul('backhaulHwBoard').value : '';
        const mode = vendor === 'Nokia' ? $backhaul('backhaulHwNokiaMode').value : '';
        const hwBand = $backhaul('backhaulHwBand').value;
        const hwCs = $backhaul('backhaulHwCs').value;
        const hwChannel = selectedHwChannel();
        const hwChannelText = hwChannel ? `${hwChannel.low} / ${hwChannel.high} MHz` : 'not selected';
        const modulation = $backhaul('backhaulHwModulation').value;
        const config = $backhaul('backhaulHwRadioConfig').value;
        const dishA = $backhaul('backhaulHwDishA').value;
        const dishB = $backhaul('backhaulHwDishB').value;
        const check = linkConfigCheck(link, {
            model: matchEquipmentName(vendor, [model]) || model,
            peerModel: matchEquipmentName(vendor, [model]) || model,
            board: matchEquipmentName(vendor, [board]) || board,
            mode,
            peerMode: mode,
            modulation,
            config,
            bandName: hwBand || null,
            cs: hwCs || link.otaPlan?.current?.cs || link.srcRadio?.bw || '',
        });
        
        // Check frequency overuse
        const freqWarnings = getFrequencyOveruseWarnings(link, hwChannel);
        const freqWarningHtml = freqWarnings.length ? `
            <div class="backhaul-report-block backhaul-report-warnings">
                <h4>Frequency Coordination Warnings</h4>
                <ul>${freqWarnings.map(w => `<li class="${w.severity === 'high' ? 'warning-high' : 'warning-medium'}">${backhaulEscape(w.message)}</li>`).join('')}</ul>
            </div>` : '';
        
        const status = check?.status || 'GREY';
        const statusClass = status === 'GREEN' ? 'backhaul-status-green' : status === 'AMBER' ? 'backhaul-status-amber' : status === 'RED' ? 'backhaul-status-red' : 'backhaul-status-grey';
        const srcFreq = numericValue(link.srcFreqMHz) ?? 'Not reported';
        const sinkFreq = numericValue(link.skFreqMHz) ?? 'Not reported';
        const band = link.otaPlan?.band || (link.freqKey ? (typeof getFreqDisplay === 'function' ? getFreqDisplay(link.freqKey).label : link.freqKey) : 'Not reported');
        const row = (label, value) => `<div class="backhaul-report-row"><span>${backhaulEscape(label)}</span><strong>${value}</strong></div>`;
        const sdbUpgradeHtml = `<div class="backhaul-report-block"><h4>SDB upgrade assessment</h4><p>${link.vendor === 'Huawei'
            ? 'Conditional candidate only. This hardware workflow cannot validate RTN/SDB platform compatibility from the selected inventory IDs. Assess both member links, member roles, E-band allocation, aggregation/QoS, capacity fallback and antenna installation in the SDB planner with approved vendor records.'
            : 'Unsupported: no documented Nokia interoperability with Huawei SDB is available in this project.'}</p></div>`;
        output.innerHTML = `
            <div class="backhaul-report-block">
                <div class="backhaul-report-title"><i class="fas fa-screwdriver-wrench"></i><span>Hardware upgrade plan</span><span class="${statusClass}">${backhaulEscape(STATUS_LABELS[status] || status)}</span></div>
                ${row('Link', `${backhaulEscape(link.linkName || 'Link')} · ${backhaulEscape(link.srcNE || '?')} ↔ ${backhaulEscape(link.sinkNE || '?')}`)}
                ${row('Current vendor / equipment', `${backhaulEscape(link.vendor || 'Unknown')} · ${backhaulEscape([link.srcEquip, link.skEquip].filter(Boolean).join(' / ') || 'Not reported')}`)}
                ${row('Current band / duplex', `${backhaulFreqChip(band)} · ${srcFreq} / ${sinkFreq} MHz`)}
                ${row('Proposed vendor / radio', `${backhaulEscape(vendor)} · ${backhaulEscape(model || 'not selected')}${board ? ` · ${backhaulEscape(board)}` : ''}${mode ? ` · mode ${backhaulEscape(mode)}` : ''}`)}
                ${row('Proposed band / CS / channel', `${backhaulEscape(hwBand || 'unchanged')} · ${hwCs ? `${hwCs} MHz` : 'current CS'} · ${backhaulEscape(hwChannelText)}`)}
                ${row('Proposed modulation / config', `${backhaulEscape(modulation || 'not selected')} / ${backhaulEscape(config)}`)}
                ${row('Proposed antennas A / B', `${dishA ? `${dishA} m` : 'keep existing'} / ${dishB ? `${dishB} m` : 'keep existing'}`)}
                ${check ? row('Engineering check', backhaulEscape(checkSummary(check))) : row('Engineering check', 'No check available — ENG data not loaded.')}
                <div class="backhaul-report-note"><strong>Before ordering:</strong> confirm board/radio pairing, software release, licensed features and the link budget in Pathloss. Antenna changes require new mounting and alignment; keep-existing entries reuse the installed dishes.</div>
            </div>
            ${sdbUpgradeHtml}
            ${freqWarningHtml}`;
        output.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }

    function populateDesignFromLink(link) {
        $backhaul('backhaulSiteA').value = link.srcNE || '';
        $backhaul('backhaulSiteB').value = link.sinkNE || '';
        if (link.vendor && [...$backhaul('backhaulVendor').options].some(option => option.value === link.vendor)) {
            $backhaul('backhaulVendor').value = link.vendor;
        }
        currentEquipment();
        const candidate = [...(equipment[link.vendor]?.radios || [])]
            .sort((a, b) => b.length - a.length)
            .find(item =>
                [link.srcEquip, link.skEquip].some(value => String(value || '').toLowerCase().includes(item.toLowerCase())));
        if (candidate) $backhaul('backhaulEquipment').value = candidate;
        const board = equipment.Huawei.boards.find(item =>
            [link.srcBoard, link.sinkBoard].some(value => String(value || '').toLowerCase() === item.toLowerCase()));
        if (link.vendor === 'Huawei' && board) $backhaul('backhaulBoard').value = board;
        const ebandOdu = equipment.Huawei.eband.find(item =>
            [link.srcEquip, link.skEquip].some(value => String(value || '').toLowerCase().includes(item.toLowerCase())));
        if (ebandOdu) $backhaul('backhaulEbandOdu').value = ebandOdu;

        const linkMod = link.srcRadio?.mod || link.nokiaModulation || link.skRadio?.mod || '';
        if (linkMod && ![...$backhaul('backhaulModulation').options].some(option => option.value === linkMod)) {
            $backhaul('backhaulModulation').add(new Option(linkMod, linkMod));
        }
        $backhaul('backhaulModulation').value = linkMod;
        const hasXpic = linkHasXpicConfiguration(link);
        const protection = linkProtection(link);
        $backhaul('backhaulRadioConfig').value = hasXpic ? 'XPIC' : (['1+0', '1+1', '2+0', '4+0'].includes(protection) ? protection : '1+0');
        $backhaul('backhaulIfMode').value = '';

        const frequency = numericValue(link.freqKey)
            ?? numericValue(String(link.freqKey || '').match(/\d+(?:\.\d+)?/)?.[0]);
        const band = frequencyPlan.find(item => item.name === link.otaPlan?.band
            || (frequency !== null && bandFrequency(item) === frequency));
        $backhaul('backhaulBand').value = band?.name || '';
        $backhaul('backhaulChannel').value = '';
        renderDesignChannels();

        if (band) {
            const currentCs = numericValue(link.otaPlan?.current?.cs)
                ?? numericValue(link.srcRadio?.bw)
                ?? numericValue(link.skRadio?.bw);
            const csOption = [...$backhaul('backhaulCs').options]
                .find(option => option.value && Number(option.value) === currentCs);
            if (csOption) {
                $backhaul('backhaulCs').value = csOption.value;
                renderDesignChannels();
                const sourceFrequency = numericValue(link.srcFreqMHz);
                const sinkFrequency = numericValue(link.skFreqMHz);
                if (sourceFrequency !== null && sinkFrequency !== null) {
                    const channels = JSON.parse($backhaul('backhaulChannel').dataset.channels || '[]');
                    const channelIndex = channels.findIndex(channel =>
                        (Math.abs(sourceFrequency - channel.low) < 0.1 && Math.abs(sinkFrequency - channel.high) < 0.1)
                        || (Math.abs(sourceFrequency - channel.high) < 0.1 && Math.abs(sinkFrequency - channel.low) < 0.1));
                    if (channelIndex >= 0) $backhaul('backhaulChannel').value = String(channelIndex);
                }
            }
        }
        renderSiteFrequencies();
        renderDesignGuidance();
    }

    function applyExistingLink() {
        const link = selectedDesignLink();
        if (link) populateDesignFromLink(link);
    }

    function init() {
        const planRequest = fetch('/alpha/frequency-plan')
            .then(response => response.json().then(data => {
                if (!response.ok || data.error) throw new Error(data.error || `HTTP ${response.status}`);
                return data;
            }))
            .then(data => {
                frequencyPlan.splice(0, frequencyPlan.length, ...(data.bands || []));
                setOptions($backhaul('backhaulSdbCommonA'), equipment.Huawei.radios, 'Select common-band radio');
                setOptions($backhaul('backhaulSdbCommonB'), equipment.Huawei.radios, 'Select common-band radio');
                setOptions($backhaul('backhaulSdbEbandA'), equipment.Huawei.eband, 'Select inventory identifier');
                setOptions($backhaul('backhaulSdbEbandB'), equipment.Huawei.eband, 'Select inventory identifier');
                fillDesignBands();
                fillHwBands();
                renderHwChannels();
            })
            .catch(error => {
                $backhaul('backhaulBand').replaceChildren(new Option('OTA plan unavailable', ''));
                showToast('Backhaul Design Studio could not load the frequency plan: ' + error.message, 'error');
            });

        window.openBackhaulUpgradeForLink = async (link, mode) => {
            if (!link || !['software', 'hardware'].includes(mode)) {
                showToast('Could not open the upgrade planner for this link.', 'error');
                return;
            }
            await planRequest;
            const links = backhaulLinks();
            const key = softwareLinkKey(link);
            const selectedLink = links.find(item => item === link)
                || links.find(item => softwareLinkKey(item) === key);
            if (!selectedLink) {
                showToast('The selected link is no longer in the loaded inventory.', 'error');
                return;
            }
            if (typeof switchAnalyzerView !== 'function') {
                showToast('The Backhaul Design Studio is not available.', 'error');
                return;
            }

            if (mode === 'software') {
                $backhaul('backhaulUpgradeSearch').value = '';
                ['backhaulUpgradeRegion', 'backhaulUpgradeWilaya', 'backhaulUpgradeVendor', 'backhaulUpgradeFrequency',
                    'backhaulUpgradeType', 'backhaulUpgradeProtection', 'backhaulUpgradeCongestion'].forEach(id => {
                    $backhaul(id).value = '';
                });
                $backhaul('backhaulUpgradeSort').value = 'name';
                $backhaul('backhaulUpgradeMismatch').checked = false;
            }

            switchAnalyzerView('backhaul');
            refreshInventoryOptions();
            const linkIndex = links.indexOf(selectedLink);
            document.querySelector(`[data-backhaul-subtab="${mode === 'software' ? 'software' : 'hardware'}"]`)?.click();
            if (mode === 'hardware') {
                populateHwLinkOptions();
                const hwSelect = $backhaul('backhaulHwLink');
                if ([...hwSelect.options].some(option => option.value === String(linkIndex))) {
                    hwSelect.value = String(linkIndex);
                    applyHwLink(selectedLink);
                }
                renderHwConfigs();
                $backhaul('backhaulHardwareSection').scrollIntoView({ behavior: 'smooth', block: 'start' });
                return;
            }
            $backhaul('backhaulScenario').value = 'new';
            $backhaul('backhaulScenario').dispatchEvent(new Event('change', { bubbles: true }));
            $backhaul('backhaulExistingLink').value = String(linkIndex);
            populateDesignFromLink(selectedLink);

            if (mode === 'software') {
                renderSoftwareLinkOptions(true);
                const softwareLink = $backhaul('backhaulSoftwareLink');
                if (![...softwareLink.options].some(option => option.value === key)) {
                    showToast('The selected link is not available in the software-upgrade filters.', 'error');
                    return;
                }
                softwareLink.value = key;
                renderSoftwarePlan();
                $backhaul('backhaulSoftwareSection').scrollIntoView({ behavior: 'smooth', block: 'start' });
                softwareLink.focus({ preventScroll: true });
                return;
            }
            $backhaul('backhaulLinkDesign').scrollIntoView({ behavior: 'smooth', block: 'start' });
            $backhaul('backhaulDistance').focus({ preventScroll: true });
        };

        document.querySelectorAll('[data-backhaul-flow-step]').forEach(step => step.addEventListener('click', () => {
            const target = document.getElementById(step.dataset.stepTarget);
            if (!target) return;
            const settings = target.closest('details');
            if (settings) settings.open = true;
            target.scrollIntoView({ behavior: 'smooth', block: 'center' });
            if (target.matches('input, select, button')) target.focus({ preventScroll: true });
        }));
        refreshInventoryOptions();
        populateHwLinkOptions();
        fillHwEquipmentOptions();
        fillHwBands();
        renderHwChannels();
        $backhaul('backhaulHwLink').addEventListener('change', () => { applyHwLink(selectedHwLink()); renderHwConfigs(); });
        $backhaul('backhaulHwSearch').addEventListener('input', populateHwLinkOptions);
        $backhaul('backhaulHwSearchReset').addEventListener('click', () => {
            $backhaul('backhaulHwSearch').value = '';
            populateHwLinkOptions();
            $backhaul('backhaulHwSearch').focus();
        });
        $backhaul('backhaulHwRestore').addEventListener('click', () => {
            const link = selectedHwLink();
            if (!link) {
                showToast('Select a link before restoring its reported setup.', 'error');
                return;
            }
            applyHwLink(link);
            showToast('Reported hardware restored as the proposal starting point.', 'success');
        });
        $backhaul('backhaulHwVendor').addEventListener('change', () => { fillHwEquipmentOptions(); renderHwConfigs(); });
        $backhaul('backhaulHwEquipment').addEventListener('change', () => { fillHwNokiaModes(); renderHwConfigs(); });
        ['backhaulHwBoard', 'backhaulHwNokiaMode', 'backhaulHwEband', 'backhaulHwModulation', 'backhaulHwRadioConfig', 'backhaulHwDishA', 'backhaulHwDishB', 'backhaulHwChannel']
            .forEach(id => $backhaul(id).addEventListener('change', renderHwConfigs));
        $backhaul('backhaulHwBand').addEventListener('change', () => { renderHwChannels(); renderHwConfigs(); });
        $backhaul('backhaulHwCs').addEventListener('change', () => { renderHwChannels(); renderHwConfigs(); });
        $backhaul('backhaulHwGenerate').addEventListener('click', renderHwReport);
        $backhaul('backhaulScenario').addEventListener('change', () => {
            const needsExistingLink = $backhaul('backhaulScenario').value !== 'new';
            $backhaul('backhaulExistingLink').closest('.backhaul-field').classList.toggle('hidden', !needsExistingLink);
            renderAntennaRecommendation();
            renderDesignGuidance();
        });
        $backhaul('backhaulExistingLink').addEventListener('change', applyExistingLink);
        $backhaul('backhaulVendor').addEventListener('change', () => {
            currentEquipment();
            renderDesignGuidance();
        });
        $backhaul('backhaulSwitchToSdb').addEventListener('click', () => {
            const siteA = $backhaul('backhaulSiteA').value.trim();
            const siteB = $backhaul('backhaulSiteB').value.trim();
            if (!$backhaul('backhaulSdbEbandSiteA').value.trim()) $backhaul('backhaulSdbEbandSiteA').value = siteA;
            if (!$backhaul('backhaulSdbEbandSiteB').value.trim()) $backhaul('backhaulSdbEbandSiteB').value = siteB;
            $backhaul('backhaulDesignMode').value = 'sdb';
            renderDesignGuidance();
            renderDesignReport();
        });
        ['backhaulDesignMode', 'backhaulSdbCommonA', 'backhaulSdbCommonB', 'backhaulSdbEbandA', 'backhaulSdbEbandB', 'backhaulSdbEbandSiteA', 'backhaulSdbEbandSiteB', 'backhaulSdbCs', 'backhaulSdbChannel', 'backhaulSdbMaster',
            'backhaulSdbAllocationConfirmed', 'backhaulSdbCommonCapacityVerified', 'backhaulSdbEbandCapacityVerified',
            'backhaulSdbSystemLimitVerified', 'backhaulSdbPlatformVerified', 'backhaulSdbAggregationVerified',
            'backhaulSdbQosVerified', 'backhaulSdbRouteConfirmed', 'backhaulSdbSharedAntenna']
            .forEach(id => $backhaul(id).addEventListener('change', () => { renderDesignGuidance(); renderDesignReport(); }));
        ['backhaulSdbCommonCapacity', 'backhaulSdbCommonCapacitySource', 'backhaulSdbEbandCapacity',
            'backhaulSdbEbandCapacitySource', 'backhaulSdbSystemLimit', 'backhaulSdbSystemLimitSource'].forEach(id =>
            $backhaul(id).addEventListener('input', () => { renderDesignGuidance(); renderDesignReport(); }));
        ['backhaulBand', 'backhaulCs', 'backhaulChannel', 'backhaulEquipment', 'backhaulBoard', 'backhaulEbandOdu',
            'backhaulModulation', 'backhaulRadioConfig', 'backhaulIfMode', 'backhaulNokiaMode']
            .forEach(id => $backhaul(id).addEventListener('change', () => {
                if (!autoApplyingDesign) designSelectionTouched = true;
            }));
        $backhaul('backhaulBand').addEventListener('change', () => {
            $backhaul('backhaulChannel').value = '';
            renderDesignChannels();
        });
        $backhaul('backhaulCs').addEventListener('change', () => {
            $backhaul('backhaulChannel').value = '';
            renderDesignChannels();
        });
        ['backhaulSiteA', 'backhaulSiteB', 'backhaulSiteRole', 'backhaulCapacity', 'backhaulFiveG', 'backhaulChannel', 'backhaulEquipment', 'backhaulBoard', 'backhaulEbandOdu', 'backhaulModulation', 'backhaulRadioConfig', 'backhaulIfMode', 'backhaulNokiaMode']
            .forEach(id => $backhaul(id).addEventListener('input', renderDesignGuidance));
        $backhaul('backhaulTrafficClass').addEventListener('change', () => {
            $backhaul('backhaulCapacity').value = String(trafficClasses[$backhaul('backhaulTrafficClass').value].capacity);
            renderDesignGuidance();
        });
        ['backhaulDistance', 'backhaulExistingDish'].forEach(id =>
            $backhaul(id).addEventListener('input', () => {
                renderAntennaRecommendation();
                renderDesignGuidance();
            }));
        ['backhaulSiteB', 'backhaulSiteRole', 'backhaulCapacity', 'backhaulFiveG', 'backhaulChannel', 'backhaulModulation', 'backhaulRadioConfig', 'backhaulIfMode', 'backhaulNokiaMode']
            .forEach(id => $backhaul(id).addEventListener('change', renderDesignGuidance));
        ['backhaulDistance', 'backhaulExistingDish'].forEach(id =>
            $backhaul(id).addEventListener('change', renderAntennaRecommendation));
        initSiteAutocomplete('backhaulSiteB', 'backhaulSiteBList');
        initSiteAutocomplete('backhaulSiteA', 'backhaulSiteAList');
        document.querySelectorAll('[data-backhaul-subtab]').forEach(tab => tab.addEventListener('click', () => {
            const name = tab.dataset.backhaulSubtab;
            document.querySelectorAll('[data-backhaul-subtab]').forEach(item => item.classList.toggle('active', item === tab));
            document.querySelectorAll('[data-backhaul-subtab-panel]').forEach(panel =>
                panel.classList.toggle('hidden', !panel.dataset.backhaulSubtabPanel.split(' ').includes(name)));
            if (tab.dataset.backhaulScenario && $backhaul('backhaulScenario')) {
                $backhaul('backhaulScenario').value = tab.dataset.backhaulScenario;
                $backhaul('backhaulScenario').dispatchEvent(new Event('change', { bubbles: true }));
            }
        }));
        $backhaul('backhaulSoftwareLink').addEventListener('change', () => {
            const settings = $backhaul('backhaulSoftwareSettings');
            if ($backhaul('backhaulSoftwareLink').value && settings) settings.open = true;
            renderSoftwarePlan();
        });
        $backhaul('backhaulSoftwareRecommendation').addEventListener('click', applySoftwareRecommendation);
        $backhaul('backhaulSoftwareCs').addEventListener('change', () => renderSoftwareChannels(true));
        $backhaul('backhaulSoftwareChannel').addEventListener('change', renderUpgradeConfigs);
        $backhaul('backhaulSoftwareMod').addEventListener('change', renderUpgradeConfigs);
        ['backhaulSoftwareDemand', 'backhaulSoftwareDemandSource'].forEach(id => {
            $backhaul(id).addEventListener('input', renderUpgradeConfigs);
            $backhaul(id).addEventListener('change', renderUpgradeConfigs);
        });
        $backhaul('backhaulRecommendations').addEventListener('click', event => {
            const button = event.target.closest('[data-backhaul-apply]');
            if (button) applyDistanceRecommendation(button);
            if (event.target.closest('[data-backhaul-auto]')) {
                designSelectionTouched = false;
                renderDesignGuidance();
            }
        });
        [
            'backhaulUpgradeRegion', 'backhaulUpgradeWilaya', 'backhaulUpgradeVendor',
            'backhaulUpgradeFrequency', 'backhaulUpgradeType', 'backhaulUpgradeProtection',
            'backhaulUpgradeCongestion', 'backhaulUpgradeSort', 'backhaulUpgradeMismatch',
        ].forEach(id => $backhaul(id).addEventListener('change', () => renderSoftwareLinkOptions()));
        $backhaul('backhaulUpgradeSearch').addEventListener('input', () => renderSoftwareLinkOptions());
        $backhaul('backhaulUpgradeReset').addEventListener('click', () => {
            $backhaul('backhaulUpgradeSearch').value = '';
            ['backhaulUpgradeRegion', 'backhaulUpgradeWilaya', 'backhaulUpgradeVendor', 'backhaulUpgradeFrequency',
                'backhaulUpgradeType', 'backhaulUpgradeProtection', 'backhaulUpgradeCongestion'].forEach(id => {
                $backhaul(id).value = '';
            });
            $backhaul('backhaulUpgradeSort').value = 'name';
            $backhaul('backhaulUpgradeMismatch').checked = false;
            renderSoftwareLinkOptions();
        });
        backhaulTab.addEventListener('click', refreshInventoryOptions);
        $backhaul('backhaulExistingLink').closest('.backhaul-field').classList.add('hidden');
        currentEquipment();
        renderDesignGuidance();
        planRequest.then(refreshInventoryOptions);
    }

    window.matchEquipmentName = matchEquipmentName;

    init();
})();
