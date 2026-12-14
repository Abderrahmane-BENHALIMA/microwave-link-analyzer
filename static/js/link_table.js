(() => {
    if (!window.Vue || typeof window.Vue.createApp !== 'function') {
        console.error('Vue failed to load; the link table cannot be initialized.');
        return;
    }

    const app = window.Vue.createApp({
        delimiters: ['[[', ']]'],
        data() {
            return { rows: [], expandedRow: null };
        },
        methods: {
            rowKey(row, index) {
                return `${row.vendor || 'Huawei'}:${row.linkName || ''}:${row.subLinkName || ''}:${index}`;
            },
            toggleDetails(row) {
                this.expandedRow = this.expandedRow === row ? null : row;
            },
            frequencyInfo(row) {
                return window.getFreqDisplay(row.freqKey);
            },
            frequencyNotes(row) {
                const notes = [];
                if (row.freqMismatch) notes.push('Frequency mismatch');
                if (row.otaMismatch) {
                    const otaCs = row.otaMismatch.otaCs == null ? 'not found' : `${row.otaMismatch.otaCs} MHz`;
                    notes.push(`Channel spacing mismatch (MLR ${row.otaMismatch.mlrCs} MHz, OTA ${otaCs})`);
                }
                if (row.srcFreqPredicted) notes.push('Source frequency is predicted; not found in the MLR');
                if (row.skFreqPredicted) notes.push('Sink frequency is predicted; not found in the MLR');
                return notes.join('; ') || 'No frequency or channel-spacing mismatch flagged';
            },
            frequencyValue(row, endpoint) {
                const isSource = endpoint === 'source';
                return window.renderFrequencyValue(
                    (isSource ? row.srcFreqMHz : row.skFreqMHz) || '—',
                    isSource ? row.srcFreqPredicted : row.skFreqPredicted,
                    true
                );
            },
            congestionValue(row, field) {
                const congestion = row.congestion;
                if (!congestion) return '—';
                if (window.isNoTrafficLink(congestion)) return 'NA';
                const value = congestion[field];
                if (value === null || value === undefined || value === '') return '—';
                if (field === 'bwUtil' || field === 'drop') {
                    if (!Number.isFinite(Number.parseFloat(value))) return '—';
                    return `${value}%`;
                }
                return value;
            },
            congestionClass(row) {
                if (!row.congestion || window.isNoTrafficLink(row.congestion)) return 'util-na';
                const util = Number.parseFloat(row.congestion.bwUtil);
                return Number.isFinite(util) ? window.getGneUtilizationClass(util) : 'util-na';
            },
            congestionStatus(row) {
                if (row.congestion && window.isNoTrafficLink(row.congestion)) return 'No traffic recorded';
                if (row.congestion) {
                    if (!Number.isFinite(Number.parseFloat(row.congestion.bwUtil))) return 'Utilization unavailable';
                    return row.congestion.rang || 'Measured';
                }
                return row.congestionStatus === 'No matching report' ? 'No matching report' : 'Not loaded';
            },
            throughput(row) {
                if (!row.congestion) return '—';
                if (window.isNoTrafficLink(row.congestion)) return 'NA';
                const mbps = Number.parseFloat(row.congestion.throughputMbps);
                if (Number.isFinite(mbps)) return `${row.congestion.throughputMbps} Mbps`;
                const kbps = Number.parseFloat(row.congestion.bwKbps);
                return Number.isFinite(kbps) ? `${row.congestion.bwKbps} kbps` : '—';
            },
            capacity(row) {
                if (row.level !== null && row.level !== undefined && Number.isFinite(Number(row.level))) {
                    return `${Number(row.level).toFixed(1)} Mbit/s`;
                }
                return row.levelRaw || '—';
            },
            power(value) {
                if (value === null || value === undefined || value === '') return '—';
                const numeric = Number(value);
                return Number.isFinite(numeric) ? `${numeric.toFixed(1)} dBm` : '—';
            },
            rxClass(row) {
                if (row.srcRx === null || row.srcRx === undefined || row.srcRx === '') return 'rsl-na';
                return window.getGneRslClass(row.srcRx, row.srcRx);
            },
            vendorClass(row) {
                return (row.vendor || 'Huawei') === 'Nokia' ? 'vendor-nokia' : 'vendor-huawei';
            },
            typeClass(row) {
                return row.type === 'PLA' ? 'pla' : 'port';
            },
            radioMode(row) {
                if (row.srcRadio && row.srcRadio.mod) {
                    return `${row.srcRadio.e1 || ''}E1, ${row.srcRadio.bw || ''} MHz, ${row.srcRadio.mod}`;
                }
                return row.nokiaModulation ? `${row.srcRadio?.bw || ''} MHz ${row.nokiaModulation}` : '—';
            },
            otaPlanMarkup(row) {
                return window.renderOtaPlan(row.otaPlan);
            },
            otaMismatchMarkup(row) {
                return window.renderOtaMismatch(row.otaMismatch);
            },
            canSoftwareUpgrade(row) {
                return window.hasSoftwareUpgradePath(row);
            },
            softwareUpgradeDisabled(row) {
                return window.isLinkAtMaxCapacity(row);
            },
            softwareUpgradeTitle(row) {
                if (!this.softwareUpgradeDisabled(row)) return 'Open the software upgrade planner for this link';
                const info = window.getMaxCapacityInfo(row);
                return `Max CS (${info?.currentCs || 'unknown'} MHz) and Max Modulation (${info?.currentMod || 'unknown'}) reached. Hardware upgrade recommended.`;
            },
            openUpgrade(row, mode) {
                if (typeof window.openBackhaulUpgradeForLink !== 'function') {
                    window.showToast('The upgrade planner is not available.', 'error');
                    return;
                }
                window.openBackhaulUpgradeForLink(row, mode);
            },
            async copyReport(event, format) {
                const row = event.currentTarget.closest('.link-table-row');
                try {
                    if (format === 'image') {
                        await window.copyLinkAsImage(row);
                        window.showToast('Link data image copied', 'success');
                        return;
                    }
                    const report = window.getLinkDisplayReport(row, `Link: ${row.querySelector('.td-link-name strong')?.textContent || 'Microwave link'}`);
                    await window.copyFormattedData(report);
                    window.showToast('Link data copied as text', 'success');
                } catch (error) {
                    window.showToast(`Could not copy link data: ${error.message}`, 'error');
                }
            },
        },
        template: `
            <div class="link-table-shell">
                <table class="links-table" id="linksTable">
                    <colgroup>
                        <col class="col-expand">
                        <col class="col-link">
                        <col class="col-band">
                        <col class="col-frequency">
                        <col class="col-protection">
                        <col class="col-capacity">
                        <col class="col-radio">
                        <col class="col-power">
                        <col class="col-util">
                        <col class="col-drop">
                        <col class="col-actions">
                    </colgroup>
                    <thead>
                        <tr>
                            <th class="th-expand"><span class="visually-hidden">Details</span></th>
                            <th>Link</th>
                            <th>Band</th>
                            <th>Frequencies (MHz)</th>
                            <th>Protection</th>
                            <th>Capacity</th>
                            <th>Type / Radio mode</th>
                            <th>Tx / Rx power</th>
                            <th>Utilization</th>
                            <th>Drop</th>
                            <th class="th-actions">Actions</th>
                        </tr>
                    </thead>
                    <tbody>
                        <template v-for="(row, index) in rows" :key="rowKey(row, index)">
                            <tr class="link-table-row">
                                <td class="td-expand">
                                    <button type="button" class="table-expand-btn"
                                        :aria-label="expandedRow === row ? 'Hide details' : 'Show details'"
                                        :aria-expanded="String(expandedRow === row)"
                                        @click="toggleDetails(row)">
                                        <i class="fas fa-chevron-right" aria-hidden="true"></i>
                                    </button>
                                </td>
                                <td class="td-link-name">
                                    <div class="link-name-cell">
                                        <strong>[[ row.linkName || 'Unnamed link' ]]
                                            <span v-if="row.freqMismatch || row.otaMismatch" class="mismatch-icon"
                                                :title="frequencyNotes(row)" aria-label="Frequency mismatch">⚠</span>
                                        </strong>
                                        <small class="link-endpoints">[[ row.srcNE || '—' ]] <i class="fas fa-arrow-right" aria-hidden="true"></i> [[ row.sinkNE || '—' ]]</small>
                                        <small class="link-meta"><span class="vendor-badge" :class="vendorClass(row)">[[ row.vendor || 'Huawei' ]]</span> · [[ row.wilaya || 'Wilaya unknown' ]]<span v-if="row.subLinkName"> · Sub-link [[ row.subLinkName ]]</span></small>
                                    </div>
                                </td>
                                <td><span class="freq-badge" :class="frequencyInfo(row).cls">[[ frequencyInfo(row).label ]]</span></td>
                                <td class="td-frequency"
                                    :class="{ 'frequency-mismatch': row.freqMismatch || row.otaMismatch }"
                                    :title="frequencyNotes(row)">
                                    <span v-html="frequencyValue(row, 'source')"></span>
                                    <span class="frequency-separator"> / </span>
                                    <span v-html="frequencyValue(row, 'sink')"></span>
                                </td>
                                <td><span class="prot-badge">[[ row.protection || '1+0' ]]</span></td>
                                <td>[[ capacity(row) ]]</td>
                                <td class="td-type-radio">
                                    <span class="type-badge" :class="typeClass(row)">[[ row.type || '—' ]]</span>
                                    <span class="td-radio">[[ radioMode(row) ]]</span>
                                </td>
                                <td class="td-power">
                                    <span>Tx: [[ power(row.srcTx) ]]</span>
                                    <span class="rx-power" :class="rxClass(row)">Rx: [[ power(row.srcRx) ]]</span>
                                </td>
                                <td>
                                    <span :class="congestionClass(row)">[[ congestionValue(row, 'bwUtil') ]]</span>
                                    <small class="congestion-status">[[ congestionStatus(row) ]]</small>
                                </td>
                                <td>[[ congestionValue(row, 'drop') ]]</td>
                                <td class="td-actions">
                                    <div class="td-actions-inner">
                                        <button v-if="canSoftwareUpgrade(row)" type="button"
                                            class="backhaul-link-upgrade-btn backhaul-link-upgrade-sw"
                                            :class="{ 'backhaul-link-upgrade-disabled': softwareUpgradeDisabled(row) }"
                                            :disabled="softwareUpgradeDisabled(row)"
                                            :title="softwareUpgradeTitle(row)"
                                            aria-label="Software upgrade planner"
                                            @click="openUpgrade(row, 'software')">
                                            <i class="fas fa-sliders" aria-hidden="true"></i>
                                        </button>
                                        <button type="button" class="backhaul-link-upgrade-btn backhaul-link-upgrade-hw"
                                            title="Open the hardware upgrade planner for this link"
                                            aria-label="Hardware upgrade planner"
                                            @click="openUpgrade(row, 'hardware')">
                                            <i class="fas fa-screwdriver-wrench" aria-hidden="true"></i>
                                        </button>
                                        <button type="button" class="card-share-btn" title="Copy formatted link report"
                                            aria-label="Copy formatted link report" @click="copyReport($event, 'text')">
                                            <i class="fas fa-copy" aria-hidden="true"></i>
                                        </button>
                                        <button type="button" class="card-share-btn" title="Copy link image"
                                            aria-label="Copy link image" @click="copyReport($event, 'image')">
                                            <i class="fas fa-image" aria-hidden="true"></i>
                                        </button>
                                    </div>
                                </td>
                            </tr>
                            <tr v-if="expandedRow === row" class="table-details-row">
                                <td colspan="11">
                                    <div class="table-details-inner">
                                        <div class="table-details-endpoints">
                                            <section class="table-endpoint">
                                                <h4>Source</h4>
                                                <dl class="table-details-grid">
                                                    <div class="field"><dt class="label">Network element</dt><dd class="value">[[ row.srcNE || '—' ]]</dd></div>
                                                    <div class="field"><dt class="label">Board</dt><dd class="value">[[ row.srcBoard || '—' ]]</dd></div>
                                                    <div class="field"><dt class="label">Equipment</dt><dd class="value">[[ row.srcEquip || '—' ]]</dd></div>
                                                    <div class="field"><dt class="label">Station</dt><dd class="value">[[ row.srcStation || '—' ]]</dd></div>
                                                    <div class="field"><dt class="label">Frequency (MHz)</dt><dd class="value">[[ row.srcFreqMHz || '—' ]]</dd></div>
                                                    <div class="field"><dt class="label">Tx power</dt><dd class="value">[[ power(row.srcTx) ]]</dd></div>
                                                </dl>
                                            </section>
                                            <section class="table-endpoint">
                                                <h4>Sink</h4>
                                                <dl class="table-details-grid">
                                                    <div class="field"><dt class="label">Network element</dt><dd class="value">[[ row.sinkNE || '—' ]]</dd></div>
                                                    <div class="field"><dt class="label">Board</dt><dd class="value">[[ row.sinkBoard || '—' ]]</dd></div>
                                                    <div class="field"><dt class="label">Equipment</dt><dd class="value">[[ row.skEquip || '—' ]]</dd></div>
                                                    <div class="field"><dt class="label">Station</dt><dd class="value">[[ row.skStation || '—' ]]</dd></div>
                                                    <div class="field"><dt class="label">Frequency (MHz)</dt><dd class="value">[[ row.skFreqMHz || '—' ]]</dd></div>
                                                    <div class="field"><dt class="label">Rx power</dt><dd class="value">[[ power(row.skRx) ]]</dd></div>
                                                </dl>
                                            </section>
                                        </div>
                                        <dl class="table-details-grid table-details-extra">
                                            <div class="field"><dt class="label">Range</dt><dd class="value">[[ row.congestion?.rang || '—' ]]</dd></div>
                                            <div v-if="row.subLinkName" class="field"><dt class="label">Nokia sub-link</dt><dd class="value">[[ row.subLinkName ]]</dd></div>
                                            <div class="field"><dt class="label">Link type</dt><dd class="value">[[ row.type || '—' ]]</dd></div>
                                            <div class="field"><dt class="label">Radio mode</dt><dd class="value">[[ radioMode(row) ]]</dd></div>
                                            <div class="field"><dt class="label">Level</dt><dd class="value">[[ capacity(row) ]]</dd></div>
                                            <div class="field"><dt class="label">PLA ID</dt><dd class="value">[[ row.plaId || '—' ]]</dd></div>
                                            <div class="field"><dt class="label">Source PLA ID / Type</dt><dd class="value">[[ row.srcPLAId || '—' ]] / [[ row.srcPLAType || '—' ]]</dd></div>
                                            <div class="field"><dt class="label">Sink PLA ID / Type</dt><dd class="value">[[ row.skPLAId || '—' ]] / [[ row.skPLAType || '—' ]]</dd></div>
                                            <div class="field"><dt class="label">Throughput</dt><dd class="value">[[ throughput(row) ]]</dd></div>
                                        </dl>
                                        <div v-html="otaMismatchMarkup(row)"></div>
                                        <div v-html="otaPlanMarkup(row)"></div>
                                    </div>
                                </td>
                            </tr>
                        </template>
                    </tbody>
                </table>
            </div>`,
    });

    const vm = app.mount('#linkTableApp');
    window.MwLinkTable = {
        setRows(rows) {
            vm.rows = Array.isArray(rows) ? rows : [];
            if (vm.expandedRow && !vm.rows.includes(vm.expandedRow)) vm.expandedRow = null;
        },
    };
    window.MwLinkTable.setRows(window.linkTableItems || []);
})();
