// ============================================================
//  GLOBALS
// ============================================================
let allData = [];
let congestionData = {};
let mergedData = [];
let filteredData = [];
let chartInstance = null;
let congestionChartInstance = null;
let wilayaChartInstance = null;
let wilayaChartSortMode = 'total-desc'; // Track wilaya chart sorting mode
let currentPage = 1;
const pageSize = 24;

const freqColorMap = {
    '7':  { bg: '#8f2d2d', label: '7 GHz', cls: 'seven' },
    '15': { bg: '#1a237e', label: '15 GHz', cls: 'dark' },
    '18': { bg: '#2e7d32', label: '18 GHz', cls: 'green' },
    '26': { bg: '#1e88e5', label: '26 GHz', cls: 'sky' },
    '38': { bg: '#9c27b0', label: '38 GHz', cls: 'purple' },
    '42': { bg: '#795548', label: '42 GHz', cls: 'brown' },
    '81': { bg: '#f9a825', label: '70/80 GHz E-band', cls: 'yellow' },
};
const freqOrder = ['7', '15', '18', '26', '38', '42', '81'];

// ============================================================
//  DOM REFS
// ============================================================
const $ = id => document.getElementById(id);
const fileInputMLR = $('fileInputMLR');
const fileInputCongestion = $('fileInputCongestion');
const uploadZoneMLR = $('uploadZoneMLR');
const uploadZoneCongestion = $('uploadZoneCongestion');
const statsRow = $('statsRow');
const chartCard = $('chartCard');
const congestionCard = $('congestionCard');
const controlsWrap = $('controlsWrap');
const cardContainer = $('cardContainer');
const searchInput = $('searchInput');
const wilayaFilter = $('wilayaFilter');
const freqFilter = $('freqFilter');
const typeFilter = $('typeFilter');
const congestionFilter = $('congestionFilter');
const sortSelect = $('sortSelect');
const clearBtn = $('clearBtn');
const exportBtn = $('exportBtn');
const cardGrid = $('cardGrid');
const cardEmpty = $('cardEmpty');
const resultCount = $('resultCount');
const toast = $('toast');
const themeIcon = $('themeIcon');
const paginationDiv = $('pagination');
const cong00 = $('cong00');
const cong70 = $('cong70');
const cong80 = $('cong80');
const cong90 = $('cong90');
const congTotal = $('congTotal');
const statLinks = $('statLinks');
const statFreqs = $('statFreqs');
const statPLA = $('statPLA');
const statPorts = $('statPorts');
const statCongested = $('statCongested');

// ============================================================
//  THEME
// ============================================================
function getTheme() { return document.documentElement.getAttribute('data-theme') || 'light'; }
function setTheme(t) {
    document.documentElement.setAttribute('data-theme', t);
    localStorage.setItem('mw-theme', t);
    themeIcon.className = t === 'dark' ? 'fas fa-sun' : 'fas fa-moon';
    if (chartInstance) updateChartColors();
    if (congestionChartInstance) updateCongestionChartColors();
    if (wilayaChartInstance) updateWilayaChartColors();
}
function toggleTheme() { setTheme(getTheme() === 'light' ? 'dark' : 'light'); }
const saved = localStorage.getItem('mw-theme');
if (saved) setTheme(saved);
else if (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) setTheme('dark');
else setTheme('light');

// ============================================================
//  TOAST
// ============================================================
let toastTimer = null;
function showToast(msg, type='info') {
    toast.textContent = msg;
    toast.className = 'toast ' + type + ' show';
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toast.classList.remove('show'), 3800);
}

// ============================================================
// ============================================================
//  UPLOAD
// ============================================================
function uploadMLR(file) {
    const formData = new FormData();
    formData.append('file', file);
    fetch('/upload', { method: 'POST', body: formData })
        .then(r => r.json())
        .then(data => {
            if (data.error) { showToast('MLR upload error: '+data.error, 'error'); return; }
            allData = data;
            mergeAndRender();
            showToast('Loaded '+data.length+' links from MLR CSV', 'success');
            $('mlrUploadLabel').textContent = 'MLR loaded — ' + data.length + ' links';
        })
        .catch(e => showToast('MLR upload failed: '+e, 'error'));
}

function uploadCongestion(file) {
    const formData = new FormData();
    formData.append('file', file);
    fetch('/upload_congestion', { method: 'POST', body: formData })
        .then(r => r.json())
        .then(data => {
            if (data.error) { showToast('Congestion upload error: '+data.error, 'error'); return; }
            congestionData = data;
            mergeAndRender();
            showToast('Loaded congestion data for '+data.links.length+' links', 'success');
            $('congestionUploadLabel').textContent = 'Congestion loaded — ' + data.links.length + ' links';
        })
        .catch(e => showToast('Congestion upload failed: '+e, 'error')

    );
}

// ============================================================
//  MERGE & RENDER
// ============================================================
function mergeAndRender() {
    if (!allData.length || !congestionData.links) {
        $('uploadRequired').textContent = allData.length
            ? 'Now select the congestion file to start the analysis.'
            : 'Select both files above to start the analysis.';
        return;
    }

    const congMap = {};
    congestionData.links.forEach(c => {
        const key = String(c.linkName || '').trim().replace(/\s+/g, '').toLowerCase();
        if (key && !congMap[key]) congMap[key] = c;
    });
    const normalizeMatchText = value => String(value || '')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '');
    const findCongestionMatches = link => {
        const linkName = String(link.linkName || '').trim();
        const exact = congMap[linkName.toLowerCase()];
        if (exact) return [exact];
        if (linkName.length >= 5) return [];

        const sourceNE = normalizeMatchText(link.srcNE);
        const sinkNE = normalizeMatchText(link.sinkNE);
        if (!sourceNE || !sinkNE) return [];
        return congestionData.links.filter(congestionLink => {
            const congestionName = normalizeMatchText(congestionLink.linkName);
            const forwardMatch = congestionName.includes(sourceNE) && congestionName.includes(sinkNE);
            return forwardMatch;
        });
    };
    const seenLinks = new Set();
    mergedData = allData.reduce((uniqueLinks, link) => {
        const key = String(link.linkName || '').trim().replace(/\s+/g, '').toLowerCase();
        if (!key || seenLinks.has(key)) return uniqueLinks;
        seenLinks.add(key);
        const congestionMatches = findCongestionMatches(link);
        const congestion = congestionMatches[0] || null;
        uniqueLinks.push({
            ...link,
            congestion,
            congestionVariants: congestion
                ? (Array.isArray(congestion.variants) ? congestion.variants : [])
                    .concat(congestionMatches.slice(1))
                : []
        });
        return uniqueLinks;
    }, []);
    $('uploadRequired').textContent = 'Both files loaded. Analysis ready.';
    renderAll();
}

function renderAll() {
    // Populate wilaya filter dropdown from congestion data
    populateWilayaFilter();
    // Show stats and charts with all data
    renderStats(mergedData);
    renderChart(mergedData);
    renderCongestionStats(mergedData);
    renderWilayaCongestionChart(mergedData);
    // Then apply filters (which will update everything including stats/charts)
    applyFiltersAndRender();
    controlsWrap.classList.remove('hidden');
    cardContainer.classList.remove('hidden');
    chartCard.classList.remove('hidden');
    congestionCard.classList.remove('hidden');
    statsRow.classList.remove('hidden');
}

function populateWilayaFilter() {
    const wilayas = new Set();
    mergedData.forEach(l => {
        if (l.congestion && l.congestion.wilaya) {
            wilayas.add(l.congestion.wilaya);
        }
    });
    const currentVal = wilayaFilter.value;
    wilayaFilter.innerHTML = '<option value="">All Wilayas</option>';
    const sorted = Array.from(wilayas).sort();
    sorted.forEach(w => {
        const opt = document.createElement('option');
        opt.value = w;
        opt.textContent = w;
        if (w === currentVal) opt.selected = true;
        wilayaFilter.appendChild(opt);
    });
}

function renderStats(links) {
    const total = links.length;
    const freqSet = new Set();
    let pla=0, port=0, congested=0;
    links.forEach(l => {
        if (l.freqKey) freqSet.add(l.freqKey);
        if (l.type === 'PLA') pla++; else port++;
        if (l.congestion && parseFloat(l.congestion.bwUtil) >= 70) congested++;
    });
    statLinks.textContent = total;
    statFreqs.textContent = freqSet.size;
    statPLA.textContent = pla;
    statPorts.textContent = port;
    statCongested.textContent = congested;
}

function renderChart(links) {
    const counts = {};
    freqOrder.forEach(k => counts[k] = 0);
    links.forEach(l => { if (l.freqKey && counts[l.freqKey] !== undefined) counts[l.freqKey]++; });
    const labels=[], data=[], bgColors=[], borderColors=[];
    freqOrder.forEach(k => {
        if (counts[k] > 0) {
            const info = freqColorMap[k];
            labels.push(info.label);
            data.push(counts[k]);
            bgColors.push(info.bg);
            borderColors.push(info.bg);
        }
    });
    if (data.length === 0) {
        labels.push('No data'); data.push(0); bgColors.push('#ccc'); borderColors.push('#ccc');
    }
    const ctx = document.getElementById('freqChart').getContext('2d');
    if (chartInstance) { chartInstance.destroy(); chartInstance = null; }
    const isDark = getTheme() === 'dark';
    const gridColor = isDark ? '#2e2e44' : '#e8ecf4';
    const textColor = isDark ? '#a8a8b8' : '#6b6b7a';
    chartInstance = new Chart(ctx, {
        type: 'bar',
        data: {
            labels: labels,
            datasets: [{
                label: 'Links',
                data: data,
                backgroundColor: bgColors,
                borderColor: borderColors,
                borderWidth: 0,
                borderRadius: 4,
                barPercentage: 0.65,
            }]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            plugins: {
                legend: { display: false },
                tooltip: {
                    backgroundColor: isDark ? '#1e1e2a' : '#fff',
                    titleColor: isDark ? '#ececf0' : '#0d0d0d',
                    bodyColor: isDark ? '#a8a8b8' : '#3d3d4a',
                    borderColor: isDark ? '#33334a' : '#e2e6ee',
                    borderWidth: 1,
                    cornerRadius: 10,
                    padding: 12,
                    callbacks: { label: ctx => ctx.parsed.y + ' links' }
                }
            },
            scales: {
                y: { beginAtZero: true, grid: { color: gridColor, drawBorder: false }, ticks: { color: textColor, font: { size: 12 } } },
                x: { grid: { display: false }, ticks: { color: textColor, font: { size: 12 } } }
            },
            animation: { duration: 600 },
        }
    });
    const legendEl = $('freqLegend');
    legendEl.innerHTML = '';
    freqOrder.forEach(k => {
        if (counts[k] > 0) {
            const info = freqColorMap[k];
            const span = document.createElement('span');
            span.innerHTML = `<span class="dot" style="background:${info.bg}"></span><span class="label">${info.label} (${counts[k]})</span>`;
            legendEl.appendChild(span);
        }
    });
}

function updateChartColors() {
    if (!chartInstance) return;
    const isDark = getTheme() === 'dark';
    const gridColor = isDark ? '#2e2e44' : '#e8ecf4';
    const textColor = isDark ? '#a8a8b8' : '#6b6b7a';
    chartInstance.options.scales.y.grid.color = gridColor;
    chartInstance.options.scales.y.ticks.color = textColor;
    chartInstance.options.scales.x.ticks.color = textColor;
    chartInstance.options.plugins.tooltip.backgroundColor = isDark ? '#1e1e2a' : '#fff';
    chartInstance.options.plugins.tooltip.titleColor = isDark ? '#ececf0' : '#0d0d0d';
    chartInstance.options.plugins.tooltip.bodyColor = isDark ? '#a8a8b8' : '#3d3d4a';
    chartInstance.options.plugins.tooltip.borderColor = isDark ? '#33334a' : '#e2e6ee';
    chartInstance.update();
}

function renderCongestionStats(links) {
    let c00 = 0, c70 = 0, c80 = 0, c90 = 0;
    links.forEach(l => {
        if (l.congestion) {
            const util = parseFloat(l.congestion.bwUtil);
            if (!isNaN(util) && util >= 0) {
                if (util >= 90) c90++;
                else if (util >= 80) c80++;
                else if (util >= 70) c70++;
                else c00++;
            }
        }
    });
    const totalCongested = c70 + c80 + c90;
    cong00.textContent = c00;
    cong70.textContent = c70;
    cong80.textContent = c80;
    cong90.textContent = c90;
    congTotal.textContent = totalCongested;

    // Update chart - show all 4 ranges
    const ctx = document.getElementById('congestionChart').getContext('2d');
    if (congestionChartInstance) { congestionChartInstance.destroy(); congestionChartInstance = null; }
    const isDark = getTheme() === 'dark';
    const gridColor = isDark ? '#2e2e44' : '#e8ecf4';
    const textColor = isDark ? '#a8a8b8' : '#6b6b7a';
    congestionChartInstance = new Chart(ctx, {
        type: 'bar',
        data: {
            labels: ['00%-70%', '70%-80%', '80%-90%', '90%-100%'],
            datasets: [{
                label: 'Links',
                data: [c00, c70, c80, c90],
                backgroundColor: ['#4caf50', '#ff9800', '#f44336', '#b71c1c'],
                borderRadius: 4,
                barPercentage: 0.6,
            }]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            plugins: {
                legend: { display: false },
                tooltip: {
                    backgroundColor: isDark ? '#1e1e2a' : '#fff',
                    titleColor: isDark ? '#ececf0' : '#0d0d0d',
                    bodyColor: isDark ? '#a8a8b8' : '#3d3d4a',
                    borderColor: isDark ? '#33334a' : '#e2e6ee',
                    borderWidth: 1,
                    cornerRadius: 10,
                    padding: 12,
                    callbacks: { label: ctx => ctx.parsed.y + ' links' }
                }
            },
            scales: {
                y: { beginAtZero: true, grid: { color: gridColor, drawBorder: false }, ticks: { color: textColor, font: { size: 12 } } },
                x: { grid: { display: false }, ticks: { color: textColor, font: { size: 12 } } }
            },
            animation: { duration: 600 },
        }
    });
}

function updateCongestionChartColors() {
    if (!congestionChartInstance) return;
    const isDark = getTheme() === 'dark';
    const gridColor = isDark ? '#2e2e44' : '#e8ecf4';
    const textColor = isDark ? '#a8a8b8' : '#6b6b7a';
    congestionChartInstance.options.scales.y.grid.color = gridColor;
    congestionChartInstance.options.scales.y.ticks.color = textColor;
    congestionChartInstance.options.scales.x.ticks.color = textColor;
    congestionChartInstance.options.plugins.tooltip.backgroundColor = isDark ? '#1e1e2a' : '#fff';
    congestionChartInstance.options.plugins.tooltip.titleColor = isDark ? '#ececf0' : '#0d0d0d';
    congestionChartInstance.options.plugins.tooltip.bodyColor = isDark ? '#a8a8b8' : '#3d3d4a';
    congestionChartInstance.options.plugins.tooltip.borderColor = isDark ? '#33334a' : '#e2e6ee';
    congestionChartInstance.update();
}

function renderWilayaCongestionChart(links) {
    // Group links by wilaya and count links in each congestion range
    const wilayaData = {};
    links.forEach(l => {
        if (l.congestion && l.congestion.wilaya) {
            const wilaya = l.congestion.wilaya;
            const util = parseFloat(l.congestion.bwUtil) || 0;
            if (!wilayaData[wilaya]) {
                wilayaData[wilaya] = { '00-70': 0, '70-80': 0, '80-90': 0, '90-100': 0 };
            }
            if (util < 70) wilayaData[wilaya]['00-70']++;
            else if (util < 80) wilayaData[wilaya]['70-80']++;
            else if (util < 90) wilayaData[wilaya]['80-90']++;
            else wilayaData[wilaya]['90-100']++;
        }
    });

    // Calculate totals per wilaya
    const wilayaArray = Object.entries(wilayaData)
        .map(([wilaya, data]) => ({
            wilaya,
            '00-70': data['00-70'],
            '70-80': data['70-80'],
            '80-90': data['80-90'],
            '90-100': data['90-100'],
            totalLinks: data['00-70'] + data['70-80'] + data['80-90'] + data['90-100'],
            totalCongested: data['70-80'] + data['80-90'] + data['90-100']
        }));

    if (wilayaArray.length === 0) {
        const card = $('wilayaChartCard');
        if (card) card.classList.add('hidden');
        return;
    }

    // Apply sorting based on current mode
    const sortMode = wilayaChartSortMode;
    switch (sortMode) {
        case 'total-asc':
            wilayaArray.sort((a, b) => a.totalLinks - b.totalLinks);
            break;
        case 'total-desc':
            wilayaArray.sort((a, b) => b.totalLinks - a.totalLinks);
            break;
        case 'congestion-asc':
            wilayaArray.sort((a, b) => a.totalCongested - b.totalCongested);
            break;
        case 'congestion-desc':
            wilayaArray.sort((a, b) => b.totalCongested - a.totalCongested);
            break;
        case 'alphabetical':
            wilayaArray.sort((a, b) => a.wilaya.localeCompare(b.wilaya));
            break;
        default:
            wilayaArray.sort((a, b) => b.totalLinks - a.totalLinks);
    }

    const labels = wilayaArray.map(w => w.wilaya);
    const data00_70 = wilayaArray.map(w => w['00-70']);
    const data70_80 = wilayaArray.map(w => w['70-80']);
    const data80_90 = wilayaArray.map(w => w['80-90']);
    const data90_100 = wilayaArray.map(w => w['90-100']);

    const ctx = document.getElementById('wilayaChart').getContext('2d');
    if (wilayaChartInstance) { wilayaChartInstance.destroy(); wilayaChartInstance = null; }

    const isDark = getTheme() === 'dark';
    const gridColor = isDark ? '#2e2e44' : '#e8ecf4';
    const textColor = isDark ? '#a8a8b8' : '#6b6b7a';

    wilayaChartInstance = new Chart(ctx, {
        type: 'bar',
        data: {
            labels: labels,
            datasets: [
                {
                    label: '00%-70%',
                    data: data00_70,
                    backgroundColor: '#4caf50',
                    borderRadius: [4, 0, 0, 4],
                    borderSkipped: false,
                },
                {
                    label: '70%-80%',
                    data: data70_80,
                    backgroundColor: '#ffc107',
                    borderRadius: 0,
                    borderSkipped: false,
                },
                {
                    label: '80%-90%',
                    data: data80_90,
                    backgroundColor: '#ff9800',
                    borderRadius: 0,
                    borderSkipped: false,
                },
                {
                    label: '90%-100%',
                    data: data90_100,
                    backgroundColor: '#f44336',
                    borderRadius: [0, 4, 4, 0],
                    borderSkipped: false,
                }
            ]
        },
        options: {
            indexAxis: 'y',
            responsive: true,
            maintainAspectRatio: false,
            plugins: {
                legend: {
                    display: true,
                    position: 'top',
                    labels: { color: textColor, font: { size: 12 }, padding: 15 }
                },
                tooltip: {
                    backgroundColor: isDark ? '#1e1e2a' : '#fff',
                    titleColor: isDark ? '#ececf0' : '#0d0d0d',
                    bodyColor: isDark ? '#a8a8b8' : '#3d3d4a',
                    borderColor: isDark ? '#33334a' : '#e2e6ee',
                    borderWidth: 1,
                    cornerRadius: 10,
                    padding: 12,
                    callbacks: {
                        label: ctx => `${ctx.dataset.label}: ${ctx.parsed.x} links`
                    }
                },
                datalabels: {
                    display: false
                }
            },
            scales: {
                x: {
                    type: 'logarithmic',
                    stacked: true,
                    grid: { color: gridColor, drawBorder: false },
                    ticks: { color: textColor, font: { size: 11 } },
                    min: 1
                },
                y: {
                    stacked: true,
                    grid: { display: false },
                    ticks: { color: textColor, font: { size: 12 } }
                }
            },
            animation: { duration: 600 },
        },
        plugins: [{
            afterDatasetsDraw(chart) {
                const { ctx, chartArea: { left, top, width, height }, scales: { x, y } } = chart;
                ctx.font = '11px sans-serif';
                ctx.textAlign = 'center';
                ctx.textBaseline = 'middle';

                chart.data.datasets.forEach((dataset, datasetIndex) => {
                    const meta = chart.getDatasetMeta(datasetIndex);
                    meta.data.forEach((datapoint, index) => {
                        if (datapoint.x === undefined || datapoint.x === 0) return;

                        const value = dataset.data[index];
                        if (value === 0) return;

                        const xPos = (datapoint.x - x.min) / (x.max - x.min) * width + left;
                        const yPos = (datapoint.y) * (height / chart.data.labels.length) + top + height / chart.data.labels.length / 2;

                        ctx.fillStyle = isDark ? '#ffffff' : '#000000';
                        ctx.globalAlpha = 0.8;
                        ctx.fillText(String(value), xPos, yPos);
                        ctx.globalAlpha = 1;
                    });
                });
            }
        }]
    });

    const card = $('wilayaChartCard');
    if (card) card.classList.remove('hidden');
}

function updateWilayaChartColors() {
    if (!wilayaChartInstance) return;
    const isDark = getTheme() === 'dark';
    const gridColor = isDark ? '#2e2e44' : '#e8ecf4';
    const textColor = isDark ? '#a8a8b8' : '#6b6b7a';
    wilayaChartInstance.options.scales.x.grid.color = gridColor;
    wilayaChartInstance.options.scales.x.ticks.color = textColor;
    wilayaChartInstance.options.scales.y.ticks.color = textColor;
    wilayaChartInstance.options.plugins.tooltip.backgroundColor = isDark ? '#1e1e2a' : '#fff';
    wilayaChartInstance.options.plugins.tooltip.titleColor = isDark ? '#ececf0' : '#0d0d0d';
    wilayaChartInstance.options.plugins.tooltip.bodyColor = isDark ? '#a8a8b8' : '#3d3d4a';
    wilayaChartInstance.options.plugins.tooltip.borderColor = isDark ? '#33334a' : '#e2e6ee';
    wilayaChartInstance.update();
}

function applyFiltersAndRender() {
    const search = searchInput.value.trim().toLowerCase();
    const wilayaVal = wilayaFilter.value;
    const freqVal = freqFilter.value;
    const typeVal = typeFilter.value;
    const congVal = congestionFilter.value;
    const sortVal = sortSelect.value;

    let filtered = mergedData;
    // Apply search
    if (search) {
        filtered = filtered.filter(l =>
            String(l.linkName || '').toLowerCase().includes(search) ||
            String(l.srcNE || '').toLowerCase().includes(search) ||
            String(l.sinkNE || '').toLowerCase().includes(search)
        );
    }
    // Apply wilaya filter
    if (wilayaVal) {
        filtered = filtered.filter(l => l.congestion && l.congestion.wilaya === wilayaVal);
    }
    // Apply frequency filter
    if (freqVal) filtered = filtered.filter(l => l.freqKey === freqVal);
    // Apply type filter
    if (typeVal) filtered = filtered.filter(l => l.type === typeVal);
    // Apply congestion filter
    if (congVal) {
        filtered = filtered.filter(l => l.congestion && l.congestion.rang === congVal);
    }

    // Apply sorting
    switch (sortVal) {
        case 'bwUtil-desc':
            filtered.sort((a, b) => (b.congestion ? parseFloat(b.congestion.bwUtil) : -1) - (a.congestion ? parseFloat(a.congestion.bwUtil) : -1));
            break;
        case 'bwUtil-asc':
            filtered.sort((a, b) => (a.congestion ? parseFloat(a.congestion.bwUtil) : -1) - (b.congestion ? parseFloat(b.congestion.bwUtil) : -1));
            break;
        case 'drop-desc':
            filtered.sort((a, b) => (b.congestion ? parseFloat(b.congestion.drop) : -1) - (a.congestion ? parseFloat(a.congestion.drop) : -1));
            break;
        case 'drop-asc':
            filtered.sort((a, b) => (a.congestion ? parseFloat(a.congestion.drop) : -1) - (b.congestion ? parseFloat(b.congestion.drop) : -1));
            break;
        case 'name-asc':
            filtered.sort((a, b) => String(a.linkName || '').localeCompare(String(b.linkName || '')));
            break;
        case 'name-desc':
            filtered.sort((a, b) => String(b.linkName || '').localeCompare(String(a.linkName || '')));
            break;
        case 'rang':
            // Sort by the rang string (e.g., [00%-70%] < [70%-80%] < [80%-90%] < [90%-100%])
            const rangOrder = {'[00%-70%]': 0, '[70%-80%]': 1, '[80%-90%]': 2, '[90%-100%]': 3};
            filtered.sort((a, b) => {
                const aRang = a.congestion ? a.congestion.rang : '';
                const bRang = b.congestion ? b.congestion.rang : '';
                return (rangOrder[aRang] || -1) - (rangOrder[bRang] || -1);
            });
            break;
        default:
            break;
    }

    filteredData = filtered;

    // Update stats, charts, and cards with filtered data
    renderStats(filtered);
    renderChart(filtered);
    renderCongestionStats(filtered);

    // Update filter pills and dropdowns (only show relevant ones)
    updateFilterUI();

    // Paginate
    const totalPages = Math.ceil(filtered.length / pageSize);
    if (currentPage > totalPages) currentPage = totalPages || 1;
    const start = (currentPage - 1) * pageSize;
    const end = start + pageSize;
    const pageItems = filtered.slice(start, end);

    renderCards(pageItems, filtered.length);
    renderPagination(totalPages);
}

function updateFilterUI() {
    // Update filter pills for type (still useful)
    const pills = $('filterPills');
    pills.innerHTML = '';
    const types = [...new Set(mergedData.map(l => l.type))];
    const currentType = typeFilter.value;
    types.forEach(t => {
        const pill = document.createElement('span');
        pill.className = 'pill' + (currentType === t ? ' active' : '');
        pill.textContent = t + ' (' + mergedData.filter(l => l.type === t).length + ')';
        pill.dataset.type = t;
        pill.onclick = () => { typeFilter.value = typeFilter.value === t ? '' : t; currentPage = 1; applyFiltersAndRender(); };
        pills.appendChild(pill);
    });

    // Update frequency dropdown
    const currentFreqVal = freqFilter.value;
    const freqOpts = [...new Set(mergedData.map(l => l.freqKey).filter(Boolean))];
    freqFilter.innerHTML = '<option value="">All Frequencies</option>';
    freqOrder.forEach(k => {
        if (freqOpts.includes(k)) {
            const info = freqColorMap[k];
            freqFilter.innerHTML += `<option value="${k}" ${k===currentFreqVal?'selected':''}>${info.label}</option>`;
        }
    });

    // Wilaya dropdown is already populated, no need to update options
}

// Helper to determine High/Low based on frequency comparison
function getHighLowInfo(srcFreqMHz, skFreqMHz) {
    const srcNum = parseFloat(srcFreqMHz);
    const skNum = parseFloat(skFreqMHz);
    let srcIsHigh = false, skIsHigh = false;
    let highLabel = '—', lowLabel = '—';
    if (!isNaN(srcNum) && !isNaN(skNum) && srcNum !== skNum) {
        if (srcNum > skNum) {
            srcIsHigh = true;
            skIsHigh = false;
            highLabel = 'Source';
            lowLabel = 'Sink';
        } else {
            srcIsHigh = false;
            skIsHigh = true;
            highLabel = 'Sink';
            lowLabel = 'Source';
        }
    }
    return { srcIsHigh, skIsHigh, highLabel, lowLabel };
}

function isStationAvailable(station) {
    return station && !['—', '-', '/', 'none', 'null', 'n/a'].includes(String(station).trim().toLowerCase());
}

function renderCards(items, totalCount) {
    const grid = cardGrid;
    grid.innerHTML = '';
    if (items.length === 0) {
        cardEmpty.classList.remove('hidden');
        resultCount.textContent = '0 results';
        cardContainer.classList.remove('hidden');
        return;
    }
    cardEmpty.classList.add('hidden');
    resultCount.textContent = totalCount + ' results (page ' + currentPage + '/' + Math.ceil(totalCount/pageSize) + ')';

    items.forEach(l => {
        const freqInfo = getFreqDisplay(l.freqKey);
        const freqBadge = `<span class="freq-badge ${freqInfo.cls}">${freqInfo.label}</span>`;
        const mismatchBadge = l.freqMismatch ? ' <span class="mismatch-icon" title="Freq mismatch!">⚠</span>' : '';
        const levelStr = l.level !== null ? l.level.toFixed(1) + ' Mbit/s' : l.levelRaw;
        const typeBadgeClass = l.type === 'PLA' ? 'pla' : 'port';
        const radioStr = l.srcRadio && l.srcRadio.mod ? `${l.srcRadio.e1||''}E1, ${l.srcRadio.bw||''}MHz, ${l.srcRadio.mod}` : '—';
        const txStr = l.srcTx !== null ? l.srcTx.toFixed(1) + ' dBm' : '—';
        const rxStr = l.srcRx !== null ? l.srcRx.toFixed(1) + ' dBm' : '—';

        // Additional fields
        const srcEquip = l.srcEquip || '—';
        const skEquip = l.skEquip || '—';
        const srcStation = l.srcStation || '—';
        const skStation = l.skStation || '—';
        const srcFreqMHz = l.srcFreqMHz || '—';
        const skFreqMHz = l.skFreqMHz || '—';
        const srcXPIC = l.srcXPICPolarization || '—';
        const skXPIC = l.skXPICPolarization || '—';

        // Determine High/Low based on frequencies
        const highLow = getHighLowInfo(srcFreqMHz, skFreqMHz);
        const srcIsHigh = highLow.srcIsHigh;
        const skIsHigh = highLow.skIsHigh;

        // Build station display with High/Low indicator
        const srcStationText = isStationAvailable(srcStation)
            ? srcStation
            : (srcIsHigh ? 'TX high' : (skIsHigh ? 'TX low' : srcStation));
        const skStationText = isStationAvailable(skStation)
            ? skStation
            : (skIsHigh ? 'TX high' : (srcIsHigh ? 'TX low' : skStation));
        const srcStationDisplay = srcIsHigh ?
            `<span class="station-high">${srcStationText}</span>` :
            (skIsHigh ? `<span class="station-low">${srcStationText}</span>` : srcStationText);
        const skStationDisplay = skIsHigh ?
            `<span class="station-high">${skStationText}</span>` :
            (srcIsHigh ? `<span class="station-low">${skStationText}</span>` : skStationText);

        // Congestion info
        let congestionHtml = '';
        if (l.congestion) {
            const util = parseFloat(l.congestion.bwUtil);
            const utilClass = util >= 90 ? 'util-critical' : (util >= 80 ? 'util-high' : (util >= 70 ? 'util-mid' : 'util-low'));
            congestionHtml = `
                <span class="${utilClass}"><i class="fas fa-arrow-up"></i> ${l.congestion.bwUtil}%</span>
                <span><i class="fas fa-tachometer-alt"></i> ${l.congestion.bwKbps} kbps</span>
                <span><i class="fas fa-exclamation-circle"></i> ${l.congestion.drop}%</span>
                <span class="${utilClass}">${l.congestion.rang}</span>
            `;
        }

        const variants = Array.isArray(l.variants) ? l.variants : [];
        const congestionVariants = Array.isArray(l.congestionVariants) ? l.congestionVariants : [];
        const totalRecords = 1 + variants.length + congestionVariants.length;
        const variantsHtml = totalRecords > 1 ? `
            <details class="merged-records">
                <summary><i class="fas fa-layer-group"></i> ${totalRecords} records merged by link name</summary>
                <div class="merged-record-list">
                    <div class="merged-record primary-record"><span>Primary</span><strong>${l.srcBoard || '—'} → ${l.sinkBoard || '—'}</strong><small>${l.srcFreqMHz || '—'} / ${l.skFreqMHz || '—'} MHz</small></div>
                    ${variants.map((variant, index) => `
                        <div class="merged-record"><span>Record ${index + 2}</span><strong>${variant.srcBoard || '—'} → ${variant.sinkBoard || '—'}</strong><small>${variant.srcFreqMHz || '—'} / ${variant.skFreqMHz || '—'} MHz</small></div>
                    `).join('')}
                    ${congestionVariants.map((variant, index) => `
                        <div class="merged-record congestion-record"><span>Congestion ${index + 1}</span><strong>${variant.bwUtil ?? '—'}% utilization · ${variant.drop ?? '—'}% drop</strong><small>${variant.bwKbps ?? '—'} kbps · ${variant.rang || '—'} · ${variant.wilaya || '—'}</small></div>
                    `).join('')}
                </div>
            </details>
        ` : '';

        const card = document.createElement('div');
        card.className = 'link-card';
        card.innerHTML = `
            <div class="card-header">
                <span class="link-name">${l.linkName} ${mismatchBadge}</span>
                ${freqBadge}
            </div>
            <div class="card-body">
                <div class="field"><span class="label">Source NE</span><span class="value">${l.srcNE}</span></div>
                <div class="field"><span class="label">Sink NE</span><span class="value">${l.sinkNE}</span></div>
                <div class="field"><span class="label">Source Board</span><span class="value">${l.srcBoard}</span></div>
                <div class="field"><span class="label">Sink Board</span><span class="value">${l.sinkBoard}</span></div>
                <div class="field"><span class="label">Level</span><span class="value">${levelStr}</span></div>
                <div class="field"><span class="label">Tx / Rx</span><span class="value">${txStr} / ${rxStr}</span></div>
                <div class="field"><span class="label">Src Equip</span><span class="value">${srcEquip}</span></div>
                <div class="field"><span class="label">Sink Equip</span><span class="value">${skEquip}</span></div>
                <div class="field"><span class="label">Src Station</span><span class="value">${srcStationDisplay}</span></div>
                <div class="field"><span class="label">Sink Station</span><span class="value">${skStationDisplay}</span></div>
                <div class="field"><span class="label">Src Freq (MHz)</span><span class="value">${srcFreqMHz}</span></div>
                <div class="field"><span class="label">Sink Freq (MHz)</span><span class="value">${skFreqMHz}</span></div>
                <div class="field"><span class="label">Src XPIC</span><span class="value">${srcXPIC}</span></div>
                <div class="field"><span class="label">Sink XPIC</span><span class="value">${skXPIC}</span></div>
            </div>
            <div class="card-footer">
                <span class="type-badge ${typeBadgeClass}"><i class="fas ${l.type === 'PLA' ? 'fa-link' : 'fa-plug'}"></i> ${l.type}</span>
                <span class="pla-id"><i class="fas fa-hashtag"></i> ${l.plaId}</span>
                <span class="radio-mode"><i class="fas fa-wave-square"></i> ${radioStr}</span>
                ${l.congestion ? `<div class="congestion-info">${congestionHtml}</div>` : ''}
            </div>
            ${variantsHtml}
        `;
        grid.appendChild(card);
    });
    cardContainer.classList.remove('hidden');
}

function renderPagination(totalPages) {
    if (totalPages <= 1) {
        paginationDiv.innerHTML = '';
        return;
    }
    let html = '<button class="page-btn" data-page="prev" ' + (currentPage === 1 ? 'disabled' : '') + '>Prev</button>';
    const pages = new Set([1, totalPages]);
    for (let page = currentPage - 1; page <= currentPage + 1; page++) {
        if (page > 0 && page <= totalPages) pages.add(page);
    }
    let previousPage = 0;
    [...pages].sort((a, b) => a - b).forEach(page => {
        if (page - previousPage > 1) html += '<span class="page-gap">…</span>';
        html += `<button class="page-btn ${page === currentPage ? 'active' : ''}" data-page="${page}">${page}</button>`;
        previousPage = page;
    });
    html += '<button class="page-btn" data-page="next" ' + (currentPage === totalPages ? 'disabled' : '') + '>Next</button>';
    paginationDiv.innerHTML = html;
    paginationDiv.querySelectorAll('.page-btn').forEach(btn => {
        btn.addEventListener('click', function(e) {
            const page = this.dataset.page;
            if (page === 'prev' && currentPage > 1) { currentPage--; applyFiltersAndRender(); }
            else if (page === 'next' && currentPage < totalPages) { currentPage++; applyFiltersAndRender(); }
            else if (!isNaN(page)) { currentPage = parseInt(page); applyFiltersAndRender(); }
        });
    });
}

function getFreqDisplay(val) {
    if (!val) return { label: '—', cls: 'unknown' };
    const key = String(val);
    if (freqColorMap[key]) {
        const info = freqColorMap[key];
        return { label: info.label, cls: info.cls };
    }
    return { label: String(val), cls: 'unknown' };
}

// ============================================================
//  EXPORT
// ============================================================
function exportData() {
    if (!mergedData || mergedData.length === 0) {
        showToast('No data to export. Please load MLR and congestion data first.', 'error');
        return;
    }

    // Prepare data for export
    const payload = {
        links: mergedData,
        summary: congestionData.summary || {}
    };

    // Show loading indicator
    exportBtn.disabled = true;
    exportBtn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Exporting...';

    fetch('/export', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
    })
    .then(response => {
        if (!response.ok) {
            return response.json().then(err => { throw new Error(err.error || 'Export failed'); });
        }
        return response.blob();
    })
    .then(blob => {
        const url = window.URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = 'microwave_links_export.xlsx';
        document.body.appendChild(a);
        a.click();
        window.URL.revokeObjectURL(url);
        a.remove();
        showToast('Export successful!', 'success');
    })
    .catch(err => {
        showToast('Export error: ' + err.message, 'error');
    })
    .finally(() => {
        exportBtn.disabled = false;
        exportBtn.innerHTML = '<i class="fas fa-file-excel"></i> Export Excel';
    });
}

// ============================================================
//  EVENTS
// ============================================================
fileInputMLR.addEventListener('change', function(e) {
    const file = this.files[0];
    if (!file) return;
    uploadMLR(file);
    this.value = '';
});

fileInputCongestion.addEventListener('change', function(e) {
    const file = this.files[0];
    if (!file) return;
    uploadCongestion(file);
    this.value = '';
});

exportBtn.addEventListener('click', exportData);

uploadZoneMLR.addEventListener('click', () => fileInputMLR.click());
uploadZoneMLR.addEventListener('dragover', e => { e.preventDefault(); uploadZoneMLR.style.borderColor = 'var(--accent)'; });
uploadZoneMLR.addEventListener('dragleave', () => { uploadZoneMLR.style.borderColor = ''; });
uploadZoneMLR.addEventListener('drop', e => {
    e.preventDefault();
    uploadZoneMLR.style.borderColor = '';
    const file = e.dataTransfer.files[0];
    if (file && file.name.endsWith('.csv')) uploadMLR(file);
    else showToast('Please drop a CSV file', 'error');
});

uploadZoneCongestion.addEventListener('click', () => fileInputCongestion.click());
uploadZoneCongestion.addEventListener('dragover', e => { e.preventDefault(); uploadZoneCongestion.style.borderColor = 'var(--accent)'; });
uploadZoneCongestion.addEventListener('dragleave', () => { uploadZoneCongestion.style.borderColor = ''; });
uploadZoneCongestion.addEventListener('drop', e => {
    e.preventDefault();
    uploadZoneCongestion.style.borderColor = '';
    const file = e.dataTransfer.files[0];
    if (file && (file.name.endsWith('.xlsx') || file.name.endsWith('.xls'))) uploadCongestion(file);
    else showToast('Please drop an Excel file (.xlsx/.xls)', 'error');
});

searchInput.addEventListener('input', () => { currentPage = 1; applyFiltersAndRender(); });
wilayaFilter.addEventListener('change', () => { currentPage = 1; applyFiltersAndRender(); });
freqFilter.addEventListener('change', () => { currentPage = 1; applyFiltersAndRender(); });
typeFilter.addEventListener('change', () => { currentPage = 1; applyFiltersAndRender(); });
congestionFilter.addEventListener('change', () => { currentPage = 1; applyFiltersAndRender(); });
sortSelect.addEventListener('change', () => { currentPage = 1; applyFiltersAndRender(); });

// Wilaya chart sort selector
const wilayaSortSelect = $('wilayaSortSelect');
if (wilayaSortSelect) {
    wilayaSortSelect.addEventListener('change', (e) => {
        wilayaChartSortMode = e.target.value;
        renderWilayaCongestionChart(filteredData.length > 0 ? filteredData : mergedData);
    });
}

clearBtn.addEventListener('click', () => {
    searchInput.value = '';
    wilayaFilter.value = '';
    freqFilter.value = '';
    typeFilter.value = '';
    congestionFilter.value = '';
    sortSelect.value = 'bwUtil-desc';
    currentPage = 1;
    applyFiltersAndRender();
});

window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', (e) => {
    if (!localStorage.getItem('mw-theme')) {
        setTheme(e.matches ? 'dark' : 'light');
        if (chartInstance) updateChartColors();
        if (congestionChartInstance) updateCongestionChartColors();
    }
});

